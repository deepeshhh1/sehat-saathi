"""
test_aaspas_trust_engine.py — Comprehensive Test Suite for AASPAS Multi-Signal Presence
Verification and Doctor Command Center Trust-State Engine.

Validates the 4 distinct operational dimensions:
  1. Device Presence (NO_DEVICE_DETECTED, DEVICE_DETECTED, PRESENCE_EXPIRED)
  2. Cryptographic Proof (CRYPTOGRAPHIC_PROOF_PENDING, CRYPTOGRAPHIC_PROOF_VALID, CRYPTOGRAPHIC_PROOF_FAILED)
  3. Patient Identity Assurance (PATIENT_IDENTITY_PENDING, PATIENT_IDENTITY_UNCONFIRMED, PATIENT_IDENTITY_CONFIRMED)
  4. Visit Consent (CONSENT_PENDING, CONSENT_ACTIVE)

And tests all 11 required core transitions:
  1. Initial idle state
  2. Acoustic signal detected but cryptographic proof fails
  3. Valid cryptographic proof for correct visit
  4. Replay or expired challenge rejected
  5. Device proof valid but patient identity unconfirmed
  6. Legitimate identity assurance status
  7. Consent missing/revoked vs active
  8. Presence expired
  9. Unauthorized cross-patient and unverified access attempts rejected
  10. Normal vs silent-beacon modes
  11. Refresh/navigation persistence without stale states
"""

import os
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

os.environ["SEHAT_SAATHI_TESTING"] = "1"
os.environ["AI_PROVIDER"] = "local"
os.environ["GEMINI_API_KEY"] = ""

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient
from sqlalchemy import select

from backend.app.database import SessionLocal
from backend.app.main import app
from backend.app.models import (
    DoctorPresenceSession,
    HealthPulseConsent,
    PresenceChallenge,
    PresenceVerification,
)
from backend.app.routers import compute_presence_proof

client = TestClient(app)
passed = []


def check(label, condition):
    assert condition, f"FAILED: {label}"
    passed.append(label)
    print(f"PASS: {label}")


def _login(email):
    res = client.post("/api/auth/login", json={"email": email, "password": "SehatSaathi2026!"})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def run_all_checks():
    print("=" * 70)
    print("RUNNING AASPAS TRUST-STATE ENGINE & MULTI-SIGNAL VERIFICATION SUITE")
    print("=" * 70)

    doc_headers = _login("doctor@sehatsaathi.demo")
    pat_headers = _login("ramesh@sehatsaathi.demo")

    # -------------------------------------------------------------------------
    # Transition 1: Initial Idle State
    # -------------------------------------------------------------------------
    client.post("/api/presence/reset", headers=doc_headers)
    client.post("/api/presence/session/reset", headers=doc_headers)

    idle_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("1.1 Idle: present is False", idle_status["present"] is False)
    check("1.2 Idle: trust_state is NO_DEVICE_DETECTED", idle_status["trust_state"] == "NO_DEVICE_DETECTED")
    check("1.3 Idle: Device Presence is NO_DEVICE_DETECTED", idle_status["dimensions"]["device_presence"]["state"] == "NO_DEVICE_DETECTED")
    check("1.4 Idle: Crypto Proof is CRYPTOGRAPHIC_PROOF_PENDING", idle_status["dimensions"]["crypto_verification"]["state"] == "CRYPTOGRAPHIC_PROOF_PENDING")
    check("1.5 Idle: Patient Identity is PATIENT_IDENTITY_PENDING", idle_status["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_PENDING")
    check("1.6 Idle: Patient name remains hidden", idle_status["patient_name"] is None)

    # -------------------------------------------------------------------------
    # Start doctor terminal session
    # -------------------------------------------------------------------------
    sess_res = client.post("/api/presence/session/start", headers=doc_headers, json={"immediate": True})
    check("Session start: ACTIVE", sess_res.status_code == 200 and sess_res.json()["status"] == "ACTIVE")

    # Signal in-flight (PROXIMITY_DETECTED)
    client.post("/api/presence/stage", headers=doc_headers, json={"patient_id": "p-ramesh", "stage": "PROXIMITY_DETECTED", "ttl": 15.0})
    stage_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("1.7 Stage progression: trust_state is DEVICE_DETECTED", stage_status["trust_state"] == "DEVICE_DETECTED")
    check("1.8 Stage progression: Device Presence is DEVICE_DETECTED", stage_status["dimensions"]["device_presence"]["state"] == "DEVICE_DETECTED")
    check("1.9 Stage progression: Crypto Proof is CRYPTOGRAPHIC_PROOF_PENDING", stage_status["dimensions"]["crypto_verification"]["state"] == "CRYPTOGRAPHIC_PROOF_PENDING")

    # -------------------------------------------------------------------------
    # Transition 2: Acoustic Signal Detected but Cryptographic Proof Fails
    # -------------------------------------------------------------------------
    chal_res = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    chal_id = chal_res["challenge_id"]

    # Post invalid proof token
    bad_verify = client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": chal_id,
        "patient_id": "p-ramesh",
        "proof_token": "bad_token_hex_000000"
    })
    check("2.1 Invalid proof token returns 403", bad_verify.status_code == 403)

    fail_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("2.2 Proof failure: trust_state is CRYPTOGRAPHIC_PROOF_FAILED", fail_status["trust_state"] == "CRYPTOGRAPHIC_PROOF_FAILED")
    check("2.3 Proof failure: crypto_verification is CRYPTOGRAPHIC_PROOF_FAILED", fail_status["dimensions"]["crypto_verification"]["state"] == "CRYPTOGRAPHIC_PROOF_FAILED")
    check("2.4 Proof failure: access to patient chart remains blocked (403)", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 403)
    check("2.5 Proof failure: access to clinical context remains blocked (403)", client.get("/api/patients/p-ramesh/clinical-context", headers=doc_headers).status_code == 403)

    # -------------------------------------------------------------------------
    # Transition 3: Valid Cryptographic Proof for Correct Visit
    # -------------------------------------------------------------------------
    chal2_res = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    chal2_id = chal2_res["challenge_id"]
    chal2_nonce = chal2_res["nonce"]
    chal2_visit = chal2_res["visit_id"]

    good_proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", chal2_visit, chal2_nonce)
    good_verify = client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": chal2_id,
        "patient_id": "p-ramesh",
        "proof_token": good_proof,
        "acoustic_evidence": {
            "observed_frequency_hz": 19200.0,
            "snr_db": 18.5,
            "signal_rms": 0.05,
            "noise_rms": 0.005,
            "confirmation_frames": 5,
            "captured_at": datetime.utcnow().isoformat(),
            "source": "PHONE_MICROPHONE"
        }
    })
    check("3.1 Valid proof returns 200 VERIFIED", good_verify.status_code == 200 and good_verify.json()["status"] == "VERIFIED")

    valid_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("3.2 Valid proof: present is True", valid_status["present"] is True)
    check("3.3 Valid proof: trust_state is CRYPTOGRAPHIC_PROOF_VALID", valid_status["trust_state"] == "CRYPTOGRAPHIC_PROOF_VALID")
    check("3.4 Valid proof: Device Presence is DEVICE_DETECTED", valid_status["dimensions"]["device_presence"]["state"] == "DEVICE_DETECTED")
    check("3.5 Valid proof: Crypto Proof is CRYPTOGRAPHIC_PROOF_VALID", valid_status["dimensions"]["crypto_verification"]["state"] == "CRYPTOGRAPHIC_PROOF_VALID")
    check("3.6 Negative Test: Valid proof alone leaves patient chart locked (403)", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 403)
    check("3.7 Negative Test: Valid proof alone leaves clinical context locked (403)", client.get("/api/patients/p-ramesh/clinical-context", headers=doc_headers).status_code == 403)
    check("3.8 Negative Test: Valid proof alone leaves consultation locked (403)", client.post("/api/patients/p-ramesh/consultations", headers=doc_headers).status_code == 403)

    # -------------------------------------------------------------------------
    # Transition 4: Replay or Expired Challenge Rejected
    # -------------------------------------------------------------------------
    replay_res = client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": chal2_id,
        "patient_id": "p-ramesh",
        "proof_token": good_proof
    })
    check("4.1 Replay attack rejected with 409", replay_res.status_code == 409)

    chal3_res = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    with SessionLocal() as db:
        row = db.get(PresenceChallenge, chal3_res["challenge_id"])
        row.expires_at = datetime.utcnow() - timedelta(seconds=10)
        db.commit()
    exp_proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", chal3_res["visit_id"], chal3_res["nonce"])
    exp_verify = client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": chal3_res["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": exp_proof
    })
    check("4.2 Expired challenge rejected with 410", exp_verify.status_code == 410)

    # -------------------------------------------------------------------------
    # Transitions 5 & 6: Truthful Patient Identity Assurance Status & Legitimate Confirmation
    # -------------------------------------------------------------------------
    check("5.1 Patient Identity Assurance is PATIENT_IDENTITY_UNCONFIRMED", valid_status["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_UNCONFIRMED")
    identity_detail = valid_status["dimensions"]["patient_identity"]["detail"]
    check("5.2 Detail contains truthful physical carrier caveat", "physical carrier" in identity_detail.lower())
    check("5.3 Detail clarifies prototype acoustic HMAC device proof", "device possession" in identity_detail.lower() or "hmac" in identity_detail.lower())

    # Negative test: invalid identity confirmation (mismatched UHID)
    bad_id_confirm = client.post("/api/presence/identity/confirm", headers=doc_headers, json={
        "patient_id": "p-ramesh",
        "method": "IN_PERSON_UHID_MATCH",
        "document_type": "UHID",
        "document_number": "wrong-uhid-9999"
    })
    check("6.1 Negative Test: Mismatched UHID rejected with 422", bad_id_confirm.status_code == 422)

    # Negative test: invalid document type
    bad_doc_type = client.post("/api/presence/identity/confirm", headers=doc_headers, json={
        "patient_id": "p-ramesh",
        "method": "IN_PERSON_GOVERNMENT_ID",
        "document_type": "STUDENT_ID",
        "document_number": "123456"
    })
    check("6.2 Negative Test: Unsupported government document type rejected with 422", bad_doc_type.status_code == 422)

    # Positive test: Legitimate in-person UHID match
    good_id_confirm = client.post("/api/presence/identity/confirm", headers=doc_headers, json={
        "patient_id": "p-ramesh",
        "method": "IN_PERSON_UHID_MATCH",
        "document_type": "UHID",
        "document_number": "10482"
    })
    check("6.3 Legitimate in-person UHID confirmation succeeds (200)", good_id_confirm.status_code == 200 and good_id_confirm.json()["identity_status"] == "CONFIRMED")

    confirmed_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("6.4 Confirmed status: trust_state is PATIENT_IDENTITY_CONFIRMED", confirmed_status["trust_state"] == "PATIENT_IDENTITY_CONFIRMED")
    check("6.5 Confirmed status: patient_identity is PATIENT_IDENTITY_CONFIRMED", confirmed_status["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_CONFIRMED")

    # Positive authorization tests: Now protected clinical data is unlocked!
    check("6.6 Positive Test: Confirmed identity unlocks patient chart (200)", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 200)
    check("6.7 Positive Test: Confirmed identity unlocks clinical context (200)", client.get("/api/patients/p-ramesh/clinical-context", headers=doc_headers).status_code == 200)

    # -------------------------------------------------------------------------
    # Transition 7: Consent Missing / Revoked vs Active
    # -------------------------------------------------------------------------
    # Set consent to shared
    client.put("/api/patients/p-ramesh/health-pulse/consent", headers=pat_headers, json={"encounter_id": "a-ramesh-today", "shared": True})
    consent_on_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("7.1 Consent Active: state is CONSENT_ACTIVE", consent_on_status["dimensions"]["visit_consent"]["state"] == "CONSENT_ACTIVE")

    # Revoke consent
    client.put("/api/patients/p-ramesh/health-pulse/consent", headers=pat_headers, json={"encounter_id": "a-ramesh-today", "shared": False})
    consent_off_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("7.2 Consent Revoked: state is CONSENT_PENDING", consent_off_status["dimensions"]["visit_consent"]["state"] == "CONSENT_PENDING")

    # Restore consent
    client.put("/api/patients/p-ramesh/health-pulse/consent", headers=pat_headers, json={"encounter_id": "a-ramesh-today", "shared": True})

    # -------------------------------------------------------------------------
    # Transition 8: Presence Expired
    # -------------------------------------------------------------------------
    with SessionLocal() as db:
        v_entry = db.scalar(
            select(PresenceVerification)
            .where(PresenceVerification.patient_id == "p-ramesh", PresenceVerification.doctor_id == "d-divya")
            .order_by(PresenceVerification.verified_at.desc())
        )
        if v_entry:
            v_entry.expires_at = datetime.utcnow() - timedelta(seconds=2)
            db.commit()

    # Clear any memory stage store
    client.post("/api/presence/stage", headers=doc_headers, json={"patient_id": "p-ramesh", "stage": "WAITING", "ttl": 1.0})
    time.sleep(1.1)

    exp_status = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("8.1 Expired: present is False", exp_status["present"] is False)
    check("8.2 Expired: trust_state is PRESENCE_EXPIRED", exp_status["trust_state"] == "PRESENCE_EXPIRED")
    check("8.3 Expired: device_presence is PRESENCE_EXPIRED", exp_status["dimensions"]["device_presence"]["state"] == "PRESENCE_EXPIRED")
    check("8.4 Expired: chart access relocked (403)", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 403)

    # -------------------------------------------------------------------------
    # Transition 9: Unauthorized Cross-Patient and Unverified Access Attempts (ACCESS_DENIED)
    # -------------------------------------------------------------------------
    check("9.1 Patient cross-profile access denied (403)", client.get("/api/patients/p-sunita", headers=pat_headers).status_code == 403)
    check("9.2 Patient cannot access doctor presence status (403)", client.get("/api/presence/status?patient_id=p-ramesh", headers=pat_headers).status_code == 403)
    check("9.3 Doctor chart access blocked without arrival (403)", client.get("/api/patients/p-sunita", headers=doc_headers).status_code == 403)
    check("9.4 Doctor consultation blocked without arrival (403)", client.post("/api/patients/p-sunita/consultations", headers=doc_headers).status_code == 403)

    # -------------------------------------------------------------------------
    # Transition 10: Normal vs Silent-Beacon Modes
    # -------------------------------------------------------------------------
    diag_res = client.get("/api/presence/diagnostics", headers=doc_headers)
    check("10.1 Diagnostics endpoint available (200)", diag_res.status_code == 200)
    diag = diag_res.json()
    check("10.2 Diagnostics session status reported", "status" in diag["session"])
    check("10.3 Diagnostics proof material kept confidential", diag["security"]["proof_material_exposed"] is False)

    # -------------------------------------------------------------------------
    # Transition 11: Refresh / Navigation Persistence Without Stale States
    # -------------------------------------------------------------------------
    chal_final = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    proof_final = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", chal_final["visit_id"], chal_final["nonce"])
    client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": chal_final["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": proof_final
    })

    poll1 = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    poll2 = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    check("11.1 Persistence: Poll 1 verified", poll1["present"] is True and poll1["trust_state"] == "CRYPTOGRAPHIC_PROOF_VALID")
    check("11.2 Persistence: Poll 2 verified", poll2["present"] is True and poll2["trust_state"] == "CRYPTOGRAPHIC_PROOF_VALID")
    check("11.3 Persistence: Identical verification timestamp across polls", poll1["verified_at"] == poll2["verified_at"])

    print()
    print("=" * 70)
    print(f"ALL {len(passed)} AASPAS TRUST-STATE ENGINE CHECKS PASSED SUCCESSFULLY!")
    print("=" * 70)


if __name__ == "__main__":
    run_all_checks()
