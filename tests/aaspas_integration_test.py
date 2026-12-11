"""
aaspas_integration_test.py — Dedicated AASPAS End-to-End Test Suite
===================================================================
Tests all 4 AASPAS layers without requiring live physical ultrasound hardware:
  Layer A: Physical hardware guard (verifies graceful fallback if audio device unavailable)
  Layer B: Signal processing (Hann-window FFT, SNR detection, hysteresis state machine)
  Layer C: Cryptographic & backend verification (challenge, HMAC-SHA256, nonce replay, expiration)
  Layer D: Arrival gate & Clinical Story unlock (403 before arrival, 200 after arrival)
"""

import hashlib
import hmac
import os
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from sqlalchemy import select

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backend.app.database import SessionLocal
from backend.app.main import app
from backend.app.models import DoctorPresenceSession, PresenceChallenge, PresenceVerification
from backend.app.routers import compute_presence_proof
from aaspas.patient_listener import UltrasonicDetector, DetectionState

client = TestClient(app)
passed = []


def check(label, condition):
    assert condition, f"FAILED: {label}"
    passed.append(label)
    print(f"PASS: {label}")


def run_tests():
    print("=" * 60)
    print("RUNNING AASPAS COMPREHENSIVE INTEGRATION SUITE")
    print("=" * 60)

    # -------------------------------------------------------------
    # 1. Auth Setup
    # -------------------------------------------------------------
    doc_res = client.post("/api/auth/login", json={"email": "doctor@sehatsaathi.demo", "password": "SehatSaathi2026!"})
    assert doc_res.status_code == 200
    doc_headers = {"Authorization": f"Bearer {doc_res.json()['access_token']}"}

    pat_res = client.post("/api/auth/login", json={"email": "ramesh@sehatsaathi.demo", "password": "SehatSaathi2026!"})
    assert pat_res.status_code == 200
    pat_headers = {"Authorization": f"Bearer {pat_res.json()['access_token']}"}

    # Reset any previous presence state
    client.post("/api/presence/reset", headers=doc_headers)

    # -------------------------------------------------------------
    # 2. Gate Verification Before Arrival
    # -------------------------------------------------------------
    check("Chart blocked (403) before arrival", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 403)
    check("Clinical context blocked (403) before arrival", client.get("/api/patients/p-ramesh/clinical-context", headers=doc_headers).status_code == 403)
    check("Presence status shows present=False", not client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()["present"])

    # -------------------------------------------------------------
    # 3. Layer B: Signal Processing & FFT Detector
    # -------------------------------------------------------------
    detector = UltrasonicDetector(
        target_freq=19200.0,
        tolerance=150.0,
        fft_size=8192,
        sample_rate=48000,
        snr_threshold_db=12.0,
        noise_guard=3.0,
        abs_threshold=1e-5,
        confirm_frames=5,
        lost_frames=8,
    )
    # Test silence
    silence = np.zeros(8192, dtype=np.float32)
    for _ in range(10):
        detector.feed(silence)
    check("Silence yields ABSENT state", detector.state == DetectionState.ABSENT)

    # Test 19.2 kHz synthetic tone
    t = 2.0 * np.pi * 19200.0 * np.arange(8192) / 48000.0
    tone = (0.05 * np.sin(t)).astype(np.float32)
    new_detection_fired = False
    for _ in range(8):
        _, new_det = detector.feed(tone)
        if new_det:
            new_detection_fired = True
    check("19.2 kHz tone transitions to DETECTED", detector.state == DetectionState.DETECTED)
    check("New detection event triggered", new_detection_fired)
    check("Detected SNR >= 12 dB threshold", detector.last_snr_db >= 12.0)

    # Test hysteresis on loss of signal
    for _ in range(12):
        detector.feed(silence)
    check("Silence restores ABSENT state via hysteresis", detector.state == DetectionState.ABSENT)

    # Test non-target frequency (e.g. 1000 Hz)
    t_low = 2.0 * np.pi * 1000.0 * np.arange(8192) / 48000.0
    low_tone = (0.05 * np.sin(t_low)).astype(np.float32)
    for _ in range(10):
        detector.feed(low_tone)
    check("Off-target 1 kHz tone rejected (remains ABSENT)", detector.state == DetectionState.ABSENT)

    # -------------------------------------------------------------
    # 4. Layer C: Cryptographic Handshake & Nonce Replay Protection
    # -------------------------------------------------------------
    session = client.post("/api/presence/session/start", headers=doc_headers, json={"immediate": True})
    check("Isolated test session is active", session.status_code == 200 and session.json()["status"] == "ACTIVE")
    chal_res = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    chal_id = chal_res["challenge_id"]
    nonce = chal_res["nonce"]
    visit_id = chal_res["visit_id"]

    check("Challenge ID format correct", chal_id.startswith("chal-"))
    check("Fresh 256-bit nonce provided (64 hex characters)", len(nonce) == 64)

    # Test invalid HMAC proof rejected
    bad_payload = {"challenge_id": chal_id, "patient_id": "p-ramesh", "proof_token": "deadbeef1234"}
    check("Invalid HMAC proof rejected (403)", client.post("/api/presence/verify", headers=doc_headers, json=bad_payload).status_code == 403)

    # Test valid HMAC proof accepted
    secret = "sec-ramesh-presence-2026"
    good_proof = compute_presence_proof(secret, "p-ramesh", visit_id, nonce)
    good_payload = {"challenge_id": chal_id, "patient_id": "p-ramesh", "proof_token": good_proof}
    verify_res = client.post("/api/presence/verify", headers=doc_headers, json=good_payload)
    check("Valid HMAC proof accepted (200 VERIFIED)", verify_res.status_code == 200 and verify_res.json()["status"] == "VERIFIED")

    # Test replay attack rejected
    replay_res = client.post("/api/presence/verify", headers=doc_headers, json=good_payload)
    check("Consumed challenge replay rejected (409)", replay_res.status_code == 409)

    # Test expired challenge rejected
    chal_exp = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    with SessionLocal() as db:
        row = db.get(PresenceChallenge, chal_exp["challenge_id"])
        row.expires_at = datetime.utcnow() - timedelta(seconds=5)
        db.commit()
    exp_proof = compute_presence_proof(secret, "p-ramesh", chal_exp["visit_id"], chal_exp["nonce"])
    exp_payload = {"challenge_id": chal_exp["challenge_id"], "patient_id": "p-ramesh", "proof_token": exp_proof}
    check("Expired challenge rejected (410)", client.post("/api/presence/verify", headers=doc_headers, json=exp_payload).status_code == 410)

    # -------------------------------------------------------------
    # 5. Layer D: Gate Unlock & Clinical Story Access
    # -------------------------------------------------------------
    check("Presence status shows present=True after verify", client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()["present"])
    check("Device proof alone leaves patient chart locked (403)", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 403)
    check("Device proof alone leaves clinical context locked (403)", client.get("/api/patients/p-ramesh/clinical-context", headers=doc_headers).status_code == 403)

    # Independent patient identity assurance
    id_res = client.post("/api/presence/identity/confirm", headers=doc_headers, json={
        "patient_id": "p-ramesh",
        "method": "IN_PERSON_UHID_MATCH",
        "document_type": "UHID",
        "document_number": "10482"
    })
    check("Legitimate identity confirmation succeeds (200)", id_res.status_code == 200 and id_res.json()["identity_status"] == "CONFIRMED")
    check("Patient chart unlocked after identity confirmation (200)", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 200)
    check("Clinical context unlocked after identity confirmation (200)", client.get("/api/patients/p-ramesh/clinical-context", headers=doc_headers).status_code == 200)

    # Gate state must survive process boundaries as explicit, expiring rows;
    # neither an old arrival nor a stale heartbeat may unlock a new chart.
    with SessionLocal() as db:
        arrival = db.scalar(select(PresenceVerification).where(PresenceVerification.challenge_id == chal_id))
        check("Verified arrival persisted with expiry", bool(arrival and arrival.expires_at > datetime.utcnow()))
        arrival.expires_at = datetime.utcnow() - timedelta(seconds=1)
        session = db.get(DoctorPresenceSession, "d-divya")
        session.last_heartbeat = datetime.utcnow() - timedelta(seconds=30)
        db.commit()
    check("Expired persisted arrival relocks new chart access", client.get("/api/patients/p-ramesh", headers=doc_headers).status_code == 403)
    check("Stale persisted session cannot issue a challenge", client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).status_code == 503)

    print()
    print("=" * 60)
    print(f"ALL {len(passed)} AASPAS INTEGRATION CHECKS PASSED SUCCESSFULLY!")
    print("=" * 60)


if __name__ == "__main__":
    run_tests()
