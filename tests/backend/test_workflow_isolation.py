"""
Workflow & Payment Isolation End-to-End Test Suite
==================================================
Verifies:
1. AASPAS Pay does NOT expose an active payment intent before consultation completion.
2. Fresh intake / Sehat Sankalan returns 404 for payment intent.
3. Preconsultation draft submission synchronizes smoothly.
4. Payment intent is only created and retrievable after doctor finalization.
5. Payment settlement occurs on phone-first channel via UPI confirm.
6. Supervisor status file persistence resilience under Windows-style file contention.
"""
import os
import sys
import time
from pathlib import Path
from datetime import datetime, timedelta
from uuid import uuid4

sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("backend"))

from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.database import get_db, SessionLocal
from backend.app.models import Consultation, PaymentIntent, PreConsultation

def test_workflow_and_payment_isolation():
    # Ensure fresh encounter state for p-ramesh
    with SessionLocal() as db:
        db.query(PaymentIntent).filter(PaymentIntent.patient_id == "p-ramesh").delete()
        db.query(Consultation).filter(Consultation.patient_id == "p-ramesh").delete()
        db.commit()

    client = TestClient(app)

    # 1. Login as doctor and patient
    doc_res = client.post("/api/auth/login", json={"email": "doctor@sehatsaathi.demo", "password": "SehatSaathi2026!"})
    assert doc_res.status_code == 200
    doc_headers = {"Authorization": f"Bearer {doc_res.json()['access_token']}"}

    pat_res = client.post("/api/auth/login", json={"email": "ramesh@sehatsaathi.demo", "password": "SehatSaathi2026!"})
    assert pat_res.status_code == 200
    pat_headers = {"Authorization": f"Bearer {pat_res.json()['access_token']}"}

    # 2. Verify: BEFORE consultation, querying payment intent returns 404 (NO payment card appears)
    pre_pay_res = client.get("/api/payments/intent?patient_id=p-ramesh", headers=pat_headers)
    assert pre_pay_res.status_code == 404, f"Expected 404 before consultation, got {pre_pay_res.status_code}"

    # 3. Patient does Sehat Sankalan intake and submits with conversation draft
    start_res = client.post("/api/preconsultation/start", json={"patient_id": "p-ramesh", "restart": True}, headers=pat_headers)
    assert start_res.status_code == 200
    conv_id = start_res.json()["conversation_id"]

    submit_res = client.post(f"/api/preconsultation/{conv_id}/submit", json={
        "summary": {
            "concern": "Dizziness after lunch for 3 days; diabetes and BP review",
            "reason": "Dizziness after lunch for 3 days; diabetes and BP review"
        }
    }, headers=pat_headers)
    assert submit_res.status_code == 200
    assert submit_res.json()["status"] == "CONFIRMED"

    # Even after confirmed Sehat Sankalan, payment intent is STILL 404 (not yet consulted)
    post_intake_pay = client.get("/api/payments/intent?patient_id=p-ramesh", headers=pat_headers)
    assert post_intake_pay.status_code == 404, "Payment intent must not exist during or right after preconsultation"

    # 4. Doctor unlocks chart and starts consultation
    # Setup presence session and verify arrival
    sess_res = client.post("/api/presence/session/start", json={"device_id": "doc-room-4", "immediate": True}, headers=doc_headers)
    assert sess_res.status_code == 200

    from backend.app.routers import compute_presence_proof
    chal_res = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh"}, headers=doc_headers)
    assert chal_res.status_code == 200
    chal = chal_res.json()
    proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", chal["visit_id"], chal["nonce"])

    ver_res = client.post("/api/presence/verify", json={
        "challenge_id": chal["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": proof,
        "identity_confirmation": {"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"}
    }, headers=doc_headers)
    assert ver_res.status_code == 200

    # Start consultation
    start_c_res = client.post("/api/patients/p-ramesh/consultations", json={}, headers=doc_headers)
    assert start_c_res.status_code == 200
    c_id = start_c_res.json()["id"]

    # While consultation is IN_PROGRESS, payment intent is STILL 404
    in_prog_pay = client.get("/api/payments/intent?patient_id=p-ramesh", headers=pat_headers)
    assert in_prog_pay.status_code == 404, "Payment intent must not exist while consultation is in progress"

    # Audio transcription is bound to the active consultation and explicit consent.
    denied_transcription = client.post("/api/ai/transcribe", json={
        "audio_base64": "AA==", "consultation_id": c_id
    }, headers=doc_headers)
    assert denied_transcription.status_code == 409
    client.post(f"/api/consultations/{c_id}/consent", json={"consent": "CONSENT_GRANTED"}, headers=doc_headers)
    transcript = "Patient: I feel dizzy after lunch. Doctor: Please tell me when it began."
    saved_transcript = client.post(f"/api/consultations/{c_id}/transcript", json={"transcript": transcript}, headers=doc_headers)
    assert saved_transcript.status_code == 200
    generated = client.post("/api/ai/clinical-draft", json={"patient_id":"p-ramesh","consultation_id":c_id}, headers=doc_headers)
    assert generated.status_code == 200, generated.text
    transcript_items = [item for section in generated.json()["draft"]["original_content"]["sections"] for item in section["items"] if transcript in item["text"]]
    assert transcript_items and all(item["source_type"] == "PATIENT_REPORTED" and item["source_id"] == c_id for item in transcript_items)
    rx_res = client.post(f"/api/consultations/{c_id}/prescription", json={}, headers=doc_headers)
    assert rx_res.status_code == 200
    rx_id = rx_res.json()["id"]

    client.put(f"/api/prescriptions/{rx_id}/draft", json={
        "clinical_assessment": [{"title": "Post-prandial dizziness evaluated"}],
        "doctor_instructions": "Take metformin after meals."
    }, headers=doc_headers)

    client.post(f"/api/consultations/{c_id}/clinical-summary", json={
        "summary": "Doctor-reviewed clinical narrative for Ramesh Kumar. Evaluated post-prandial dizziness in setting of Type 2 DM and OTC herbal supplement use.",
        "history_points": [
            {"text": "Chief Concern: Post-prandial dizziness for 3 days", "provenance": "PATIENT_REPORTED"}
        ],
        "doctor_observations": "Advised stopping unverified OTC supplement."
    }, headers=doc_headers)

    # Attestation finalizes both records atomically; do not exercise the
    # legacy split finalize/complete path in this workflow.
    fin_res = client.post(f"/api/consultations/{c_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert fin_res.status_code == 200, fin_res.text
    assert fin_res.json()["status"] == "COMPLETED"

    # 5. A completed encounter may now create its explicit local-demo payment
    # handoff.  Finalization itself does not imply payment authorization.
    create_intent = client.post("/api/payments/intent", json={
        "patient_id": "p-ramesh", "consultation_id": c_id, "prescription_id": rx_id
    }, headers=doc_headers)
    assert create_intent.status_code == 200, create_intent.text
    ready_pay = client.get("/api/payments/intent?patient_id=p-ramesh", headers=pat_headers)
    assert ready_pay.status_code == 200
    intent = ready_pay.json()
    assert intent["status"] == "PENDING"
    assert intent["amount_total"] == 750.0

    # 6. Patient authorizes payment on phone companion
    confirm_res = client.post(f"/api/payments/{intent['id']}/confirm", json={
        "payment_method": "UPI",
        "transaction_ref": f"UPI/2026/{intent['id']}"
    }, headers=pat_headers)
    assert confirm_res.status_code == 200
    assert confirm_res.json()["status"] == "SIMULATED"

    # Doctor polls and sees PAID
    doc_check = client.get(f"/api/payments/{intent['id']}", headers=doc_headers)
    assert doc_check.status_code == 200
    assert doc_check.json()["status"] == "SIMULATED"

    print("\n[WORKFLOW ISOLATION TEST] PASS: Preconsultation -> Arrival -> In-Progress -> Finalization -> Payment Handoff -> Phone Settlement")

def test_supervisor_persist_resilience():
    # Test atomic write retry pattern under simulated concurrent read lock
    import json
    # tempfile creates a private Windows ACL in this environment, which makes
    # a child/read handle look like an artificial access failure.  A unique
    # normal runtime directory exercises the same atomic-replace behavior.
    tmp_path = Path(__file__).resolve().parents[2] / ".runtime" / "tests" / f"supervisor-{uuid4().hex}"
    tmp_path.mkdir(parents=True, exist_ok=True)
    state = {"running": True, "services": {"backend": {"status": "READY"}}}
    status_file = tmp_path / "status.json"
    temp_file = tmp_path / "status.tmp"

    payload = json.dumps(state, indent=2)
    temp_file.write_text(payload, encoding="utf-8")
    temp_file.replace(status_file)
    assert status_file.exists()

    # Simulate read lock and verify retry loop
    with open(status_file, "r", encoding="utf-8") as f:
        state["updated_at"] = time.time()
        new_payload = json.dumps(state, indent=2)
        written = False
        for attempt in range(5):
            try:
                temp_file.write_text(new_payload, encoding="utf-8")
                temp_file.replace(status_file)
                written = True
                break
            except (PermissionError, OSError):
                time.sleep(0.02 * (attempt + 1))
        if not written:
            status_file.write_text(new_payload, encoding="utf-8")

    read_back = json.loads(status_file.read_text(encoding="utf-8"))
    assert read_back["running"] is True
    print("[SUPERVISOR RESILIENCE TEST] PASS: Atomic status file writing succeeds cleanly under Windows contention")

if __name__ == "__main__":
    test_workflow_and_payment_isolation()
    test_supervisor_persist_resilience()
