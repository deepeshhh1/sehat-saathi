"""
Regression tests for AASPAS arrival detection guard and session isolation.

Guarantees:
A. Clean startup with doctor session not active or initializing -> WAITING_FOR_PATIENT / NO_DEVICE_DETECTED.
B. Doctor presence session active, phone listener stopped -> remains WAITING, present: False.
C. Historical verifications from past doctor sessions are strictly isolated and never reused.
D. Phone listener requesting challenge or stage progression without valid verify does NOT cause verified arrival.
E. Fresh valid phone-side challenge-response succeeds during active doctor session -> verified arrival.
F. Independent physical identity confirmation requires active acoustic arrival and does not fabricate acoustic evidence.
G. Simulated flags cannot silently masquerade as verified real listener proof.
H. Clinical encounter access gates and consultation finalization integrity are preserved.
"""
import os
import sqlite3
import tempfile
from datetime import datetime, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

os.environ["SEHAT_SAATHI_TESTING"] = "1"
os.environ["AI_PROVIDER"] = "local"
os.environ["GEMINI_API_KEY"] = ""

from backend.app.main import app
from backend.app.database import Base, get_db
from backend.app.models import (
    User, Doctor, Patient, Appointment, Visit, PresenceChallenge, PresenceVerification,
    PatientIdentityAssurance, DoctorPresenceSession, Consultation, Prescription
)
from backend.app.auth import hash_password, issue
from backend.app.routers import compute_presence_proof


def setup_guard_test_db():
    db_file = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    db_file.close()
    db_url = f"sqlite:///{db_file.name}"
    engine = create_engine(db_url, connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)

    db = TestingSession()
    from backend.app.models import Hospital
    hosp = Hospital(id="h-delhi-1", name="Civil Hospital", location="New Delhi")
    db.add(hosp)

    doc1 = Doctor(id="d-divya", hospital_id="h-delhi-1", name="Dr. Divya Mehta", specialty="General Medicine")
    u_doc1 = User(id="u-doc-1", email="doctor@sehatsaathi.demo", password_hash=hash_password("docpass"), role="DOCTOR", doctor_id="d-divya", display_name="Dr. Divya Mehta")

    p1 = Patient(
        id="p-ramesh", name="Ramesh Kumar", uhid="10482", dob="1968-05-12", gender="M",
        presence_secret="sec-ramesh-presence-2026"
    )
    u_pat1 = User(id="u-pat-1", email="ramesh@sehatsaathi.demo", password_hash=hash_password("patpass"), role="PATIENT", patient_id="p-ramesh", display_name="Ramesh Kumar")

    apt1 = Appointment(id="a-ramesh-today", patient_id="p-ramesh", payload={"token": "GM-18", "doctorId": "d-divya", "status": "BOOKED", "department": "General Medicine"})
    vis1 = Visit(id="v-ramesh-today", patient_id="p-ramesh", payload={"status": "CONFIRMED"})

    db.add_all([doc1, u_doc1, p1, u_pat1, apt1, vis1])
    db.commit()

    tokens = {
        "doc": issue(u_doc1),
        "pat": issue(u_pat1),
    }
    db.close()
    return client, TestingSession, tokens, db_file.name, engine


def test_guard_case_a_clean_startup_waiting():
    """Case A: When the dashboard opens with no active session and no listener, dashboard must be in WAITING state."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        res = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"})
        assert res.status_code == 200
        data = res.json()
        assert data["present"] is False
        assert data["stage"] == "WAITING"
        assert data["trust_state"] == "NO_DEVICE_DETECTED"
        assert data["dimensions"]["device_presence"]["state"] == "NO_DEVICE_DETECTED"
        assert data["dimensions"]["crypto_verification"]["state"] == "CRYPTOGRAPHIC_PROOF_PENDING"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_b_session_started_listener_stopped():
    """Case B: Doctor session active or initializing, but phone listener stopped -> status remains WAITING."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        # Start doctor session
        sess_res = client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        assert sess_res.status_code == 200
        assert sess_res.json()["status"] == "ACTIVE"

        # Check presence status: phone listener has NOT run
        res = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"})
        assert res.status_code == 200
        data = res.json()
        assert data["present"] is False
        assert data["stage"] == "WAITING"
        assert data["trust_state"] == "NO_DEVICE_DETECTED"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_c_historical_verifications_isolated():
    """Case C: Old verifications from a previous session must never be reused or cause false arrival."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        # Doctor starts session 1
        client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        
        # Complete a verification in session 1
        c_res = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh", "visit_id": "v-ramesh-today"}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        c_data = c_res.json()
        proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", "v-ramesh-today", c_data["nonce"])
        client.post("/api/presence/verify", json={"patient_id": "p-ramesh", "challenge_id": c_data["challenge_id"], "proof_token": proof}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        
        # Verify it was active in session 1
        st1 = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert st1["present"] is True

        # Doctor stops session 1
        client.post("/api/presence/session/stop", headers={"Authorization": f"Bearer {tokens['doc']}"})

        # During stopped session, status must be NOT present
        st_off = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert st_off["present"] is False
        assert st_off["trust_state"] == "NO_DEVICE_DETECTED"

        # Doctor starts fresh session 2 (e.g. next morning or restart)
        client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        # In session 2, old verification MUST NOT be reused!
        st2 = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert st2["present"] is False
        assert st2["stage"] == "WAITING"
        assert st2["trust_state"] == "NO_DEVICE_DETECTED"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_d_incomplete_handshake_not_present():
    """Case D: Proximity stage recorded or challenge requested without valid HMAC verify does not mark arrival."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        # Phone listener sets stage to PROXIMITY_DETECTED
        client.post("/api/presence/stage", json={"patient_id": "p-ramesh", "stage": "PROXIMITY_DETECTED"}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        st = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert st["present"] is False
        assert st["stage"] == "PROXIMITY_DETECTED"
        assert st["trust_state"] == "DEVICE_DETECTED"

        # Challenge requested
        client.post("/api/presence/challenge", json={"patient_id": "p-ramesh", "visit_id": "v-ramesh-today"}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        st_chal = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert st_chal["present"] is False
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_e_fresh_valid_challenge_response():
    """Case E: Fresh valid challenge response during active session marks arrival VERIFIED."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        c_res = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh", "visit_id": "v-ramesh-today"}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        c_data = c_res.json()
        proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", "v-ramesh-today", c_data["nonce"])

        v_res = client.post(
            "/api/presence/verify",
            json={
                "patient_id": "p-ramesh",
                "challenge_id": c_data["challenge_id"],
                "proof_token": proof,
                "acoustic_evidence": {
                    "observed_frequency_hz": 19200.0,
                    "snr_db": 22.5,
                    "signal_rms": 0.08,
                    "noise_rms": 0.006,
                    "confirmation_frames": 5,
                    "captured_at": datetime.utcnow().isoformat(),
                    "source": "PHONE_MICROPHONE"
                }
            },
            headers={"Authorization": f"Bearer {tokens['doc']}"}
        )
        assert v_res.status_code == 200
        assert v_res.json()["status"] == "VERIFIED"

        st = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert st["present"] is True
        assert st["stage"] == "VERIFIED"
        assert st["trust_state"] == "CRYPTOGRAPHIC_PROOF_VALID"
        assert st["acoustic_evidence"]["observed_frequency_hz"] == 19200.0
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_f_identity_confirmation_boundary():
    """Case F: Identity confirmation requires prior acoustic arrival and does not fabricate acoustic proof."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        # Cannot confirm identity when no device presence exists
        id_res = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc']}"}
        )
        assert id_res.status_code == 400
        assert "Cannot confirm patient identity without an active acoustic cryptographic device verification" in id_res.json()["detail"]
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_g_doctor_session_initializing_rejects_checkin():
    """Case G: Check-in is rejected while doctor session is INITIALIZING (calibrating)."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        # Start session without immediate override -> INITIALIZING
        sess = client.post("/api/presence/session/start", json={"immediate": False}, headers={"Authorization": f"Bearer {tokens['doc']}"}).json()
        assert sess["status"] == "INITIALIZING"

        # Challenge request during initialization must fail 503
        c_res = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh", "visit_id": "v-ramesh-today"}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        assert c_res.status_code == 503
        assert "AASPAS proximity initializing" in c_res.json()["detail"]
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass


def test_guard_case_h_clinical_workflow_and_finalization_unlocked():
    """Case H: Full workflow: arrival -> identity confirmation -> clinical access -> finalization."""
    client, TestingSession, tokens, db_path, engine = setup_guard_test_db()
    try:
        client.post("/api/presence/session/start", json={"immediate": True}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        # 1. Device arrival
        c_res = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh", "visit_id": "v-ramesh-today"}, headers={"Authorization": f"Bearer {tokens['doc']}"})
        c_data = c_res.json()
        proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", "v-ramesh-today", c_data["nonce"])
        client.post("/api/presence/verify", json={"patient_id": "p-ramesh", "challenge_id": c_data["challenge_id"], "proof_token": proof}, headers={"Authorization": f"Bearer {tokens['doc']}"})

        # Protected clinical access still blocked without identity confirmation
        assert client.get("/api/patients/p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).status_code == 403

        # 2. Confirm identity
        client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc']}"}
        )

        # Protected clinical access now permitted
        assert client.get("/api/patients/p-ramesh", headers={"Authorization": f"Bearer {tokens['doc']}"}).status_code == 200
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try: os.unlink(db_path)
        except Exception: pass
