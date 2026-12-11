"""
test_finalization_lifecycle.py — End-to-End Consultation Finalization Lifecycle Test
==================================================================================
Verifies:
1. Finalization safety gates: attempting to finalize prescription or consultation
   WITHOUT a saved doctor-reviewed clinical summary strictly returns HTTP 409.
2. Saving doctor-reviewed clinical summary (POST /consultations/{id}/clinical-summary)
   authentically persists to backend SQLite.
3. Once doctor-reviewed summary is persisted, finalization succeeds with HTTP 200,
   affixing doctor attestation, sealing prescription (FINALIZED), and completing
   consultation (COMPLETED).
4. Immutability guarantee: sealed encounter and prescription cannot be re-finalized
   or mutated (HTTP 409).
"""
import sys
import os
sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("backend"))
os.environ["SEHAT_SAATHI_TESTING"] = "1"

from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.database import get_db
from backend.app.models import Consultation, Prescription, Visit
from backend.app.routers import compute_presence_proof


def test_consultation_finalization_lifecycle():
    client = TestClient(app)

    # 1. Sign in as Doctor
    doc_res = client.post("/api/auth/login", json={
        "email": "doctor@sehatsaathi.demo",
        "password": "SehatSaathi2026!"
    })
    assert doc_res.status_code == 200, doc_res.text
    doc_token = doc_res.json()["access_token"]
    doc_headers = {"Authorization": f"Bearer {doc_token}"}

    # 2. Establish verified arrival through the same persisted, replay-safe
    # AASPAS path used by the application.
    assert client.post("/api/presence/session/start", headers=doc_headers, json={"immediate": True}).status_code == 200
    challenge = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", challenge["visit_id"], challenge["nonce"])
    assert client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": challenge["challenge_id"], "patient_id": "p-ramesh", "proof_token": proof,
        "identity_confirmation": {"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"}
    }).status_code == 200

    from sqlalchemy import select

    # Clean up any leftover in-progress consultation from previous runs
    with next(get_db()) as db:
        existing = db.scalars(select(Consultation).where(Consultation.patient_id == "p-ramesh", Consultation.status == "IN_PROGRESS")).all()
        for ec in existing:
            ec.status = "COMPLETED"
        db.commit()

    # 3. Start a clean new Consultation
    start_res = client.post("/api/patients/p-ramesh/consultations", headers=doc_headers)
    assert start_res.status_code == 200, start_res.text
    consult = start_res.json()
    consult_id = consult["id"]
    assert consult["status"] == "IN_PROGRESS"

    # 4. Resolve Consent
    consent_res = client.post(f"/api/consultations/{consult_id}/consent", json={"consent": "CONSENT_DECLINED"}, headers=doc_headers)
    assert consent_res.status_code == 200, consent_res.text

    # 5. Create and populate Prescription draft with clinical assessment
    rx_init_res = client.post(f"/api/consultations/{consult_id}/prescription", headers=doc_headers)
    assert rx_init_res.status_code == 200, rx_init_res.text
    rx_obj = rx_init_res.json()
    rx_id = rx_obj["id"]

    draft_update_res = client.put(f"/api/prescriptions/{rx_id}/draft", json={
        "clinical_assessment": [{"id": "a-1", "title": "Type 2 Diabetes Mellitus with post-prandial symptoms", "notes": "Under evaluation"}],
        "investigations": [{"id": "inv-1", "name": "HbA1c", "notes": "Fasting blood sugar panel"}],
        "doctor_instructions": "Monitor post-prandial blood glucose. Stop unverified OTC supplements."
    }, headers=doc_headers)
    assert draft_update_res.status_code == 200, draft_update_res.text

    # -----------------------------------------------------------------------
    # TEST A: Negative Safety Gate Enforcement
    # Finalize attempts BEFORE saving clinical summary must fail with HTTP 409
    # -----------------------------------------------------------------------
    # Try prescription finalize without summary
    rx_fail_res = client.post(f"/api/prescriptions/{rx_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert rx_fail_res.status_code == 409, f"Expected 409, got {rx_fail_res.status_code}: {rx_fail_res.text}"
    assert "Save a doctor-reviewed clinical summary before finalization" in rx_fail_res.json()["detail"]

    # Try continuous consultation finalize without summary
    c_fail_res = client.post(f"/api/consultations/{consult_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert c_fail_res.status_code == 409, f"Expected 409, got {c_fail_res.status_code}: {c_fail_res.text}"
    assert "Save a doctor-reviewed clinical summary before finalization" in c_fail_res.json()["detail"]

    # -----------------------------------------------------------------------
    # TEST B: Save Doctor-Reviewed Clinical Summary to Backend SQLite
    # -----------------------------------------------------------------------
    summary_payload = {
        "summary": "Doctor-reviewed clinical narrative for Deepesh Chauhan. Evaluated post-prandial dizziness in setting of Type 2 DM and OTC herbal supplement use. Physical findings unremarkable.",
        "history_points": [
            {"text": "Chief Concern: Post-prandial dizziness for 3 days", "provenance": "PATIENT_REPORTED", "sourceId": "src-sehat-sankalan"},
            {"text": "EHR Baseline: Type 2 Diabetes Mellitus, Essential Hypertension", "provenance": "EXISTING_RECORD", "sourceId": "src-ehr-baseline"},
            {"text": "Unverified Supplement: OTC Guggulu initiated 2 weeks ago", "provenance": "PATIENT_REPORTED", "sourceId": "src-sehat-sankalan"}
        ],
        "doctor_observations": "Advised stopping unverified OTC supplement. Prescribed ongoing antidiabetic therapy with follow-up HbA1c."
    }

    summary_res = client.post(f"/api/consultations/{consult_id}/clinical-summary", json=summary_payload, headers=doc_headers)
    assert summary_res.status_code == 200, summary_res.text
    updated_consult = summary_res.json()
    assert updated_consult["confirmedClinicalSummary"] is not None
    assert updated_consult["confirmedClinicalSummary"]["status"] == "CONFIRMED"
    assert updated_consult["confirmedClinicalSummary"]["summary"] == summary_payload["summary"]

    # Verify directly via GET /consultations/{id}/clinical-summary
    get_summary_res = client.get(f"/api/consultations/{consult_id}/clinical-summary", headers=doc_headers)
    assert get_summary_res.status_code == 200, get_summary_res.text
    assert get_summary_res.json()["status"] == "CONFIRMED"

    # -----------------------------------------------------------------------
    # TEST B2: Clinical Assessment Mandatory Safety Gate
    # Attempting to finalize when summary is confirmed BUT assessment is empty must fail with 409
    # -----------------------------------------------------------------------
    client.put(f"/api/prescriptions/{rx_id}/draft", json={
        "clinical_assessment": [],
        "investigations": [],
        "doctor_instructions": ""
    }, headers=doc_headers)

    no_assess_res = client.post(f"/api/prescriptions/{rx_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert no_assess_res.status_code == 409, f"Expected 409, got {no_assess_res.status_code}: {no_assess_res.text}"
    assert "Enter the doctor clinical assessment before finalization" in no_assess_res.json()["detail"]

    # Now populate mandatory clinical assessment while leaving optional medicines/tests empty
    client.put(f"/api/prescriptions/{rx_id}/draft", json={
        "clinical_assessment": [{"id": "a-1", "title": "Type 2 Diabetes Mellitus with post-prandial symptoms", "notes": "Under evaluation"}],
        "investigations": [],
        "doctor_instructions": ""
    }, headers=doc_headers)

    # -----------------------------------------------------------------------
    # TEST C: Finalize Prescription & Complete Encounter With Persisted Summary
    # -----------------------------------------------------------------------
    finalize_rx_res = client.post(f"/api/prescriptions/{rx_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert finalize_rx_res.status_code == 200, finalize_rx_res.text
    rx_final = finalize_rx_res.json()
    assert rx_final["status"] == "FINALIZED"
    get_rx_res = client.get(f"/api/prescriptions/{rx_id}", headers=doc_headers)
    assert get_rx_res.status_code == 200
    assert get_rx_res.json()["finalized_at"] is not None

    complete_res = client.post(f"/api/consultations/{consult_id}/complete", headers=doc_headers)
    assert complete_res.status_code == 200, complete_res.text
    consult_final = complete_res.json()
    assert consult_final["status"] == "COMPLETED"

    # -----------------------------------------------------------------------
    # TEST D: Post-Finalization Immutability Enforcement
    # -----------------------------------------------------------------------
    re_finalize_rx = client.post(f"/api/prescriptions/{rx_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert re_finalize_rx.status_code == 409, "Re-finalizing locked prescription must return 409"

    re_complete_consult = client.post(f"/api/consultations/{consult_id}/complete", headers=doc_headers)
    assert re_complete_consult.status_code == 409, "Re-completing locked consultation must return 409"

    # -----------------------------------------------------------------------
    # TEST E: Continuous Finalize Flow on Fresh Consultation
    # -----------------------------------------------------------------------
    # Start second consultation to verify atomic continuous finalize endpoint
    start_res2 = client.post("/api/patients/p-ramesh/consultations", headers=doc_headers)
    assert start_res2.status_code == 200
    c2_id = start_res2.json()["id"]

    client.post(f"/api/consultations/{c2_id}/consent", json={"consent": "CONSENT_GRANTED"}, headers=doc_headers)
    c2_rx = client.post(f"/api/consultations/{c2_id}/prescription", headers=doc_headers).json()
    client.put(f"/api/prescriptions/{c2_rx['id']}/draft", json={
        "clinical_assessment": [{"id": "a-1", "title": "Hypertension review"}],
        "investigations": [],
        "doctor_instructions": "Salt restriction and daily home BP record."
    }, headers=doc_headers)

    # Save summary
    client.post(f"/api/consultations/{c2_id}/clinical-summary", json={
        "summary": "Follow-up consultation for hypertension control.",
        "history_points": [],
        "doctor_observations": "BP controlled. Continue Telmisartan 40mg."
    }, headers=doc_headers)

    # Atomic continuous finalize
    continuous_res = client.post(f"/api/consultations/{c2_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert continuous_res.status_code == 200, continuous_res.text
    c2_sealed = continuous_res.json()
    assert c2_sealed["status"] == "COMPLETED"

    print("\n[FINALIZATION LIFECYCLE TEST] PASS: Pre-summary 409 gate enforced, SQLite summary persistence verified, and finalization sealed successfully.")


def test_consultation_finalization_identity_assurance_gate():
    """
    Verifies Task 7:
    1. AASPAS device presence verified (HMAC valid), but independent patient physical identity is UNCONFIRMED.
    2. Consultation draft is prepared (assessment documented, summary confirmed, consent recorded).
    3. Finalization attempts strictly FAIL with HTTP 403:
       'Independent patient identity assurance required before opening protected clinical records.'
    4. Independent physical identity confirmation is performed via /api/presence/identity/confirm (IN_PERSON_UHID_MATCH).
    5. Finalization now strictly SUCCEEDS with HTTP 200, sealing prescription (FINALIZED) and completing consultation (COMPLETED).
    """
    client = TestClient(app)

    # 1. Sign in as Doctor
    doc_res = client.post("/api/auth/login", json={
        "email": "doctor@sehatsaathi.demo",
        "password": "SehatSaathi2026!"
    })
    assert doc_res.status_code == 200, doc_res.text
    doc_token = doc_res.json()["access_token"]
    doc_headers = {"Authorization": f"Bearer {doc_token}"}

    # Reset any previous presence state
    client.post("/api/presence/reset", headers=doc_headers)

    # Clean up any leftover in-progress consultations
    from sqlalchemy import select
    with next(get_db()) as db:
        existing = db.scalars(select(Consultation).where(Consultation.patient_id == "p-ramesh", Consultation.status == "IN_PROGRESS")).all()
        for ec in existing:
            ec.status = "COMPLETED"
        db.commit()

    # 2. Establish AASPAS acoustic device arrival WITHOUT identity confirmation
    assert client.post("/api/presence/session/start", headers=doc_headers, json={"immediate": True}).status_code == 200
    chal = client.post("/api/presence/challenge", headers=doc_headers, json={"patient_id": "p-ramesh"}).json()
    proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", chal["visit_id"], chal["nonce"])
    verify_res = client.post("/api/presence/verify", headers=doc_headers, json={
        "challenge_id": chal["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": proof
        # Notice: identity_confirmation is NOT provided here -> remains UNCONFIRMED
    })
    assert verify_res.status_code == 200, verify_res.text
    assert verify_res.json()["identity_status"] == "UNCONFIRMED"

    # Verify presence status reports UNCONFIRMED identity
    st_res = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers)
    assert st_res.status_code == 200
    st_data = st_res.json()
    assert st_data["present"] is True
    assert st_data["stage"] == "VERIFIED"
    assert st_data["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_UNCONFIRMED"
    assert st_data["trust_state"] == "CRYPTOGRAPHIC_PROOF_VALID"

    # 3. An in-progress consultation draft exists for p-ramesh with assessment and summary
    consult_id = "consult-gate-test"
    rx_id = "rx-gate-test"
    with next(get_db()) as db:
        c_obj = Consultation(
            id=consult_id,
            patient_id="p-ramesh",
            doctor_id="d-divya",
            status="IN_PROGRESS",
            consent="CONSENT_GRANTED",
            confirmed_clinical_summary={"summary": "Doctor-reviewed narrative for identity gate test", "status": "CONFIRMED"}
        )
        db.merge(c_obj)
        rx_obj = Prescription(
            id=rx_id,
            consultation_id=consult_id,
            patient_id="p-ramesh",
            doctor_id="d-divya",
            status="DRAFT",
            clinical_assessment=[{"id": "a-gate-1", "title": "Type 2 Diabetes review"}]
        )
        db.merge(rx_obj)
        db.commit()

    # -------------------------------------------------------------------
    # TEST: Unconfirmed Identity BLOCKS Finalization with HTTP 403
    # -------------------------------------------------------------------
    finalize_blocked = client.post(f"/api/consultations/{consult_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert finalize_blocked.status_code == 403, f"Expected 403, got {finalize_blocked.status_code}: {finalize_blocked.text}"
    assert "Independent patient identity assurance required" in finalize_blocked.json()["detail"]

    rx_blocked = client.post(f"/api/prescriptions/{rx_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert rx_blocked.status_code == 403, f"Expected 403, got {rx_blocked.status_code}: {rx_blocked.text}"
    assert "Independent patient identity assurance required" in rx_blocked.json()["detail"]

    # -------------------------------------------------------------------
    # TEST: Legitimate In-Person Identity Confirmation via UHID
    # -------------------------------------------------------------------
    confirm_res = client.post("/api/presence/identity/confirm", json={
        "patient_id": "p-ramesh",
        "method": "IN_PERSON_UHID_MATCH",
        "document_type": "UHID",
        "document_number": "10482"
    }, headers=doc_headers)
    assert confirm_res.status_code == 200, confirm_res.text
    assert confirm_res.json()["identity_status"] == "CONFIRMED"

    # Status now reports CONFIRMED
    st_confirmed = client.get("/api/presence/status?patient_id=p-ramesh", headers=doc_headers).json()
    assert st_confirmed["trust_state"] == "PATIENT_IDENTITY_CONFIRMED"
    assert st_confirmed["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_CONFIRMED"

    # -------------------------------------------------------------------
    # TEST: Legitimate Finalization SUCCEEDS with HTTP 200
    # -------------------------------------------------------------------
    finalize_success = client.post(f"/api/consultations/{consult_id}/finalize", json={"attested": True}, headers=doc_headers)
    assert finalize_success.status_code == 200, finalize_success.text
    consult_sealed = finalize_success.json()
    assert consult_sealed["status"] == "COMPLETED"

    rx_final = client.get(f"/api/prescriptions/{rx_id}", headers=doc_headers).json()
    assert rx_final["status"] == "FINALIZED"

    print("\n[IDENTITY GATE FINALIZATION TEST] PASS: Unconfirmed identity strictly blocks finalization (403), and legitimate in-person UHID confirmation permits finalization (200).")


if __name__ == "__main__":
    test_consultation_finalization_lifecycle()
    test_consultation_finalization_identity_assurance_gate()
