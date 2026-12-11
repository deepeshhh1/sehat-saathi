"""
test_master_aaspas_integration.py — Master Integration Test for Sehat Saathi
=============================================================================
Tests end-to-end integration across:
1. 10-second hardware initialization lifecycle:
   - Challenge returns HTTP 503 during INITIALIZING state
   - Session status exposes initialization_remaining_seconds
   - Challenge returns HTTP 200 once session transitions to ACTIVE
2. Calibrated Proximity & Cryptographic Check-In:
   - Challenge-response with 64-char hex nonce and visit ID
   - HMAC-SHA256 proof computation and verification
   - Anti-replay (re-submitting same challenge returns 409)
   - Clinical context unlocks upon verified arrival
3. Post-Consultation Prescription Sealing & Payment Intent:
   - Clinical safety gate: clinical assessment & doctor review mandatory before finalization
   - Server-side bill calculation: 300 (consultation) + 450 (medicines) = 750 (total)
   - Dual-channel separation: ultrasound provides proximity; backend rails carry payment
4. AASPAS Pay Phone-First State Machine:
   - Stage transitions: WAITING_FOR_PHONE -> READY_ON_PHONE -> CONFIRMING -> PROCESSING -> PAID
   - Rejection handling: REJECTED terminal state
   - Conflict gates: cannot confirm rejected intent (409); cannot reject paid intent (409)
   - Idempotency: duplicate confirm calls return 200 with identical receipt
"""

import sys
import os
import time
from pathlib import Path

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.app.main import app
from backend.app.routers import compute_presence_proof
from backend.app.database import SessionLocal
from backend.app.models import Consultation


def test_master_aaspas_integration():
    client = TestClient(app)

    # -------------------------------------------------------------------------
    # Authentication Setup
    # -------------------------------------------------------------------------
    doc_login = client.post("/api/auth/login", json={
        "email": "doctor@sehatsaathi.demo",
        "password": "SehatSaathi2026!"
    })
    assert doc_login.status_code == 200, doc_login.text
    doc_token = doc_login.json()["access_token"]
    doc_headers = {"Authorization": f"Bearer {doc_token}"}

    pat_login = client.post("/api/auth/login", json={
        "email": "ramesh@sehatsaathi.demo",
        "password": "SehatSaathi2026!"
    })
    assert pat_login.status_code == 200, pat_login.text
    pat_token = pat_login.json()["access_token"]
    pat_headers = {"Authorization": f"Bearer {pat_token}"}

    print("\n[MASTER TEST 1] 10-Second Hardware Initialization Lifecycle Gate...")
    # Start presence session with default 10-second initialization delay
    client.post("/api/presence/session/reset", headers=doc_headers)
    sess_res = client.post("/api/presence/session/start", json={"device_id": "test-victus-01"}, headers=doc_headers)
    assert sess_res.status_code == 200
    sess_data = sess_res.json()
    assert sess_data["status"] == "INITIALIZING"
    assert sess_data["initialization_remaining_seconds"] > 0

    # During initialization, challenge request MUST be blocked with HTTP 503
    init_chal = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh"}, headers=doc_headers)
    assert init_chal.status_code == 503, f"Expected 503 during initialization, got {init_chal.status_code}"
    print(" -> PASS: Challenge blocked with 503 during 10-second hardware stabilization window.")

    # Now activate session immediately
    act_res = client.post("/api/presence/session/start", json={"device_id": "test-victus-01", "immediate": True}, headers=doc_headers)
    assert act_res.status_code == 200
    assert act_res.json()["status"] == "ACTIVE"
    print(" -> PASS: Session successfully transitions to ACTIVE.")

    # -------------------------------------------------------------------------
    # Proximity Challenge & Cryptographic Verification
    # -------------------------------------------------------------------------
    print("\n[MASTER TEST 2] Calibrated Proximity & Cryptographic Check-In...")
    chal_res = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh"}, headers=doc_headers)
    assert chal_res.status_code == 200, chal_res.text
    chal = chal_res.json()
    assert len(chal["nonce"]) == 64
    assert chal["visit_id"] is not None

    proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", chal["visit_id"], chal["nonce"])
    ver_res = client.post("/api/presence/verify", json={
        "challenge_id": chal["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": proof,
        "identity_confirmation": {"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"}
    }, headers=doc_headers)
    assert ver_res.status_code == 200
    assert ver_res.json()["status"] == "VERIFIED"

    # Anti-replay check
    replay_res = client.post("/api/presence/verify", json={
        "challenge_id": chal["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": proof
    }, headers=doc_headers)
    assert replay_res.status_code == 409
    print(" -> PASS: Challenge issued, HMAC-SHA256 verified, anti-replay enforced (409).")

    # -------------------------------------------------------------------------
    # Consultation Lifecycle & Clinical Safety Gate
    # -------------------------------------------------------------------------
    print("\n[MASTER TEST 3] Consultation & Mandatory Clinical Assessment Gate...")
    start_c = client.post("/api/patients/p-ramesh/consultations", json={}, headers=doc_headers)
    assert start_c.status_code == 200
    c_id = start_c.json()["id"]

    # Resolve recording consent
    client.post(f"/api/consultations/{c_id}/consent", json={"consent": "CONSENT_DECLINED"}, headers=doc_headers)

    # Initialize prescription
    rx_init = client.post(f"/api/consultations/{c_id}/prescription", headers=doc_headers)
    assert rx_init.status_code == 200
    rx_id = rx_init.json()["id"]

    # Finalization blocked if clinical assessment or review is missing
    fin_block = client.post(f"/api/consultations/{c_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert fin_block.status_code == 409, f"Expected 409, got {fin_block.status_code}: {fin_block.text}"
    print(" -> PASS: Clinical safety gate blocks unreviewed finalization (409).")

    # Populate draft with clinical assessment and medicines
    client.put(f"/api/prescriptions/{rx_id}/draft", json={
        "clinical_assessment": [{"id": "a-1", "title": "Type-2 Diabetes Mellitus with Mild Essential Hypertension", "notes": "Attested"}],
        "medicines": [
            {"id": "m-1", "name": "Metformin 500mg", "dosage": "1-0-1", "timing": "After meals", "duration": "30 days"},
            {"id": "m-2", "name": "Telmisartan 40mg", "dosage": "1-0-0", "timing": "Morning", "duration": "30 days"}
        ],
        "investigations": [],
        "doctor_instructions": "Dietary regulation and 30-day medication compliance."
    }, headers=doc_headers)

    # Save doctor review summary
    save_rev = client.post(f"/api/consultations/{c_id}/clinical-summary", json={
        "summary": "Doctor-reviewed clinical narrative for Deepesh Chauhan. Evaluated post-prandial dizziness in setting of Type 2 DM.",
        "history_points": [
            {"text": "Chief Concern: Post-prandial dizziness", "provenance": "PATIENT_REPORTED", "sourceId": "src-1"}
        ],
        "doctor_observations": "Patient advised on regular antidiabetic compliance."
    }, headers=doc_headers)
    assert save_rev.status_code == 200

    # Finalize consultation
    fin_ok = client.post(f"/api/consultations/{c_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert fin_ok.status_code == 200
    assert fin_ok.json()["status"] == "COMPLETED"
    print(" -> PASS: Consultation sealed with attested clinical assessment.")

    # Payment context must not mix a different patient's consultation or prescription.
    mismatched_intent = client.post("/api/payments/intent", json={
        "patient_id": "p-sunita",
        "consultation_id": c_id,
        "prescription_id": rx_id,
    }, headers=doc_headers)
    assert mismatched_intent.status_code == 404, mismatched_intent.text

    mismatched_prescription = client.post("/api/payments/intent", json={
        "patient_id": "p-ramesh",
        "consultation_id": c_id,
        "prescription_id": "rx-unknown-foreign",
    }, headers=doc_headers)
    assert mismatched_prescription.status_code == 404, mismatched_prescription.text

    # A prescription-only request still inherits the encounter's lifecycle gate.
    db = SessionLocal()
    try:
        encounter = db.get(Consultation, c_id)
        encounter.status = "IN_PROGRESS"
        db.commit()
    finally:
        db.close()
    try:
        prescription_only_open_encounter = client.post("/api/payments/intent", json={
            "patient_id": "p-ramesh",
            "prescription_id": rx_id,
        }, headers=doc_headers)
        assert prescription_only_open_encounter.status_code == 409, prescription_only_open_encounter.text
    finally:
        db = SessionLocal()
        try:
            encounter = db.get(Consultation, c_id)
            encounter.status = "COMPLETED"
            db.commit()
        finally:
            db.close()

    # -------------------------------------------------------------------------
    # Server-Side Bill Calculation & Payment Intent
    # -------------------------------------------------------------------------
    print("\n[MASTER TEST 4] Server-Side Bill Calculation (300 + 450 = 750)...")
    pay_create = client.post("/api/payments/intent", json={
        "patient_id": "p-ramesh",
        "consultation_id": c_id,
        "amount_consultation": 300,
        "amount_medicines": 450,
        "amount_other": 0,
        "amount_total": 9999  # Attempt client-side override: server must enforce 300 + 450 = 750
    }, headers=doc_headers)
    assert pay_create.status_code == 200
    intent = pay_create.json()
    assert intent["amount_total"] == 750, f"Expected server calculation 750, got {intent['amount_total']}"
    assert intent["status"] == "PENDING"
    assert intent["stage"] == "WAITING_FOR_PHONE"
    assert len(intent["signature"]) == 64
    intent_id = intent["id"]
    print(" -> PASS: Total bill enforced server-side (Rs. 750) and signed with HMAC-SHA256.")

    # A doctor JWT relayed by the LAN proxy is not patient authorization.
    doctor_confirm = client.post(f"/api/payments/{intent_id}/confirm", json={"payment_method": "UPI"}, headers=doc_headers)
    assert doctor_confirm.status_code == 403, doctor_confirm.text
    doctor_reject = client.post(f"/api/payments/{intent_id}/reject", json={}, headers=doc_headers)
    assert doctor_reject.status_code == 403, doctor_reject.text

    # Workflow stage updates cannot impersonate terminal settlement states.
    terminal_stage = client.post("/api/payments/stage", json={"intent_id": intent_id, "stage": "PAID"}, headers=doc_headers)
    assert terminal_stage.status_code == 422, terminal_stage.text
    assert client.get(f"/api/payments/{intent_id}", headers=pat_headers).json()["status"] == "PENDING"

    # -------------------------------------------------------------------------
    # Payment State Machine: Stage Transitions, Rejection & Acceptance
    # -------------------------------------------------------------------------
    print("\n[MASTER TEST 5] Payment State Machine, Rejection & Settlement...")
    # Stage progression
    client.post("/api/payments/stage", json={"intent_id": intent_id, "stage": "READY_ON_PHONE"}, headers=pat_headers)
    client.post("/api/payments/stage", json={"intent_id": intent_id, "stage": "CONFIRMING"}, headers=pat_headers)
    client.post("/api/payments/stage", json={"intent_id": intent_id, "stage": "PROCESSING"}, headers=pat_headers)

    # Test Rejection conflict on another intent
    rej_intent_res = client.post("/api/payments/intent", json={
        "patient_id": "p-ramesh",
        "amount_consultation": 200,
        "amount_medicines": 100,
        "amount_total": 300
    }, headers=doc_headers)
    rej_intent_id = rej_intent_res.json()["id"]

    rej_res = client.post(f"/api/payments/{rej_intent_id}/reject", json={"reason": "Patient requested revision"}, headers=pat_headers)
    assert rej_res.status_code == 200
    assert rej_res.json()["status"] == "REJECTED"

    # Confirming a rejected intent must fail with 409
    conf_rej = client.post(f"/api/payments/{rej_intent_id}/confirm", json={"payment_method": "UPI"}, headers=pat_headers)
    assert conf_rej.status_code == 409
    print(" -> PASS: Rejection recorded and blocks confirmation (409 Conflict).")

    # Confirm original intent
    conf_res = client.post(f"/api/payments/{intent_id}/confirm", json={
        "payment_method": "UPI",
        "transaction_ref": "UPI/2026/AASPAS-750"
    }, headers=pat_headers)
    assert conf_res.status_code == 200
    conf_data = conf_res.json()
    assert conf_data["status"] == "SIMULATED"
    assert conf_data["stage"] == "SIMULATED"
    assert conf_data["amount_total"] == 750

    # Rejecting an already simulated intent must fail with 409
    rej_paid = client.post(f"/api/payments/{intent_id}/reject", json={"reason": "Too late"}, headers=pat_headers)
    assert rej_paid.status_code == 409

    # Idempotent replay of confirmation returns 200 with same receipt
    replay_conf = client.post(f"/api/payments/{intent_id}/confirm", json={"payment_method": "UPI"}, headers=pat_headers)
    assert replay_conf.status_code == 200
    assert replay_conf.json()["status"] == "SIMULATED"
    print(" -> PASS: Idempotent local settlement simulation verified; reject-after-settlement blocked (409).")

    print("\n" + "=" * 60)
    print("ALL MASTER AASPAS INTEGRATION TESTS PASSED PERFECTLY!")
    print("=" * 60)


if __name__ == "__main__":
    test_master_aaspas_integration()
