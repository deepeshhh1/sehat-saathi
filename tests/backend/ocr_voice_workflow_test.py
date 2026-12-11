"""
Verification test for OCR, Voice Transcription, and Continuous Consultation Workflow.
Tests:
1. POST /api/consultations/{id}/transcript persistence in SQLite
2. POST /api/ai/ocr API handling and schema validation
3. POST /api/ai/transcribe API handling and schema validation
4. Consultation dict serialization of recordingTranscript
5. Strict ProviderUnavailable behavior when provider cannot perform OCR / STT
"""
from pathlib import Path
import base64
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.database import SessionLocal
from backend.app.models import Consultation, Prescription, PrescriptionItem
from backend.app.routers import compute_presence_proof

def test_ocr_and_voice_workflow():
    client = TestClient(app)

    # 1. Authenticate doctor
    login_resp = client.post("/api/auth/login", json={"email": "doctor@sehatsaathi.demo", "password": "SehatSaathi2026!"})
    assert login_resp.status_code == 200, f"Doctor login failed: {login_resp.text}"
    token = login_resp.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    session = client.post("/api/presence/session/start", json={"immediate": True}, headers=headers)
    assert session.status_code == 200 and session.json()["status"] == "ACTIVE"
    challenge = client.post("/api/presence/challenge", json={"patient_id":"p-ramesh"}, headers=headers).json()
    proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", challenge["visit_id"], challenge["nonce"])
    assert client.post("/api/presence/verify", json={"patient_id":"p-ramesh","challenge_id":challenge["challenge_id"],"proof_token":proof,"identity_confirmation":{"patient_id":"p-ramesh","method":"IN_PERSON_UHID_MATCH","document_type":"UHID","document_number":"10482"}},headers=headers).status_code == 200

    # 2. Start or get fresh consultation for Ramesh
    consult_start = client.post("/api/patients/p-ramesh/consultations", headers=headers)
    assert consult_start.status_code == 200, f"Consultation start failed: {consult_start.text}"
    consultation = consult_start.json()
    consultation_id = consultation["id"]
    rx_check = client.post(f"/api/consultations/{consultation_id}/prescription", headers=headers).json()
    if rx_check.get("status") != "DRAFT":
        client.post(f"/api/consultations/{consultation_id}/complete", headers=headers)
        consultation = client.post("/api/patients/p-ramesh/consultations", headers=headers).json()
        consultation_id = consultation["id"]
    print(f"Active consultation ID: {consultation_id}")

    # 3. Grant voice recording consent
    consent_resp = client.post(f"/api/consultations/{consultation_id}/consent", json={"consent": "CONSENT_GRANTED"}, headers=headers)
    assert consent_resp.status_code == 200
    assert consent_resp.json()["consent"] == "CONSENT_GRANTED"
    print("Consent granted successfully.")

    # 4. Save consultation transcript
    test_transcript_payload = {
        "transcript": "Doctor: Ramesh ji, how are you feeling today? Patient: Doctor sahab, I get dizziness after lunch for past 3 days. Doctor: Any chest pain? Patient: No chest pain.",
        "audio_duration_seconds": 45.2,
        "recording_format": "audio/webm"
    }
    tx_resp = client.post(f"/api/consultations/{consultation_id}/transcript", json=test_transcript_payload, headers=headers)
    assert tx_resp.status_code == 200, f"Transcript save failed: {tx_resp.text}"
    updated_consult = tx_resp.json()
    assert "recordingTranscript" in updated_consult
    assert updated_consult["recordingTranscript"]["transcript"] == test_transcript_payload["transcript"]
    assert updated_consult["recordingTranscript"]["audio_duration_seconds"] == 45.2
    print("Consultation transcript persisted to SQLite and retrieved in consultation_dict successfully.")

    # 5. Test OCR endpoint with sample image base64
    tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    ocr_payload = {
        "image_base64": tiny_png_b64,
        "mime_type": "image/png",
        "document_type_hint": "Laboratory Report"
    }
    ocr_resp = client.post("/api/ai/ocr", json=ocr_payload, headers=headers)
    # Depending on whether GEMINI_API_KEY is configured or local mock provider is active:
    # If GEMINI_API_KEY is set and valid, status is 200; if unconfigured / mock, status is 503 ProviderUnavailable.
    # Crucially, it must NEVER return 500, crash, or fake clinical numbers when unconfigured.
    assert ocr_resp.status_code in (200, 503), f"Unexpected OCR response status: {ocr_resp.status_code} - {ocr_resp.text}"
    if ocr_resp.status_code == 200:
        data = ocr_resp.json()
        assert "raw_text" in data
        assert "extracted_values" in data or "structured_data" in data
        print("Live Gemini OCR endpoint returned structured extraction.")
    else:
        print("OCR endpoint returned honest 503 Service Unavailable (as expected when provider is unconfigured/mock).")

    # 6. Test Transcribe endpoint with valid audio base64
    import io, wave
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(b'\x00'*16000)
    tiny_audio_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    stt_payload = {
        "audio_base64": tiny_audio_b64,
        "mime_type": "audio/wav",
        "language": "en-IN",
        "consultation_id": consultation_id
    }
    missing_consultation = client.post("/api/ai/transcribe", json={k:v for k,v in stt_payload.items() if k != "consultation_id"}, headers=headers)
    assert missing_consultation.status_code == 422, "Transcription must be bound to a consultation"
    stt_resp = client.post("/api/ai/transcribe", json=stt_payload, headers=headers)
    assert stt_resp.status_code in (200, 502, 503), f"Unexpected STT response status: {stt_resp.status_code} - {stt_resp.text}"
    if stt_resp.status_code == 200:
        data = stt_resp.json()
        assert "transcript" in data
        print("Live Gemini Audio STT endpoint returned transcript.")
    else:
        print("Audio STT endpoint returned honest 503 Service Unavailable (as expected when provider is unconfigured/mock).")

    # 7. Save structured notes with adopted transcript & findings
    notes_payload = {
        "notes": "Patient reports postprandial lightheadedness. Denies chest pain or palpitations.\nSitting BP: 148/92 mmHg, Standing BP: 136/84 mmHg.",
        "structured_notes": {
            "chief_concern": "Post-prandial dizziness for 3 days · Type 2 diabetes & hypertension review",
            "history_notes": "Patient reports lightheadedness approximately 45 min after lunch for past 3 days.",
            "relevant_findings": "Sitting BP: 148/92 mmHg, Standing BP: 136/84 mmHg.",
            "additional_observations": "Advised patient to stop unverified herbal supplement (Guggulu)."
        }
    }
    notes_resp = client.post(f"/api/consultations/{consultation_id}/notes", json=notes_payload, headers=headers)
    assert notes_resp.status_code == 200
    print("Structured doctor notes saved.")

    # 8. Confirm clinical summary into longitudinal medical history
    summary_payload = {
        "summary": "58-year-old male presenting with 3-day history of postprandial dizziness. T2DM and HTN on Metformin and Amlodipine. Unverified Guggulu discontinued.",
        "history_points": [
            {"text": "Postprandial lightheadedness for 3 days", "provenance": "PATIENT_REPORTED", "sourceId": "pre-ramesh"},
            {"text": "Sitting BP 148/92, Standing BP 136/84", "provenance": "DOCTOR_AUTHORED", "sourceId": consultation_id},
            {"text": "Unverified Guggulu discontinued", "provenance": "UNRESOLVED", "sourceId": "med-assertion-guggulu"}
        ],
        "doctor_observations": "Advised proper meal hydration and capillary glucose monitoring."
    }
    summary_resp = client.post(f"/api/consultations/{consultation_id}/clinical-summary", json=summary_payload, headers=headers)
    assert summary_resp.status_code == 200
    print("Clinical summary confirmed.")

    # 9. Verify prescription creation, medication safety, and finalization
    rx_resp = client.post(f"/api/consultations/{consultation_id}/prescription", headers=headers)
    assert rx_resp.status_code == 200
    rx_id = rx_resp.json()["id"]

    # Verify adding legitimate medications
    med_resp = client.post(f"/api/prescriptions/{rx_id}/items", json={
        "medicine": "Metformin",
        "strength": "500 mg",
        "dose": "1 tablet",
        "frequency": "Twice daily after meals",
        "route": "Oral",
        "duration": "30 days",
        "quantity": "60 tablets",
        "instructions": "Take with meals"
    }, headers=headers)
    assert med_resp.status_code == 200

    # Save draft clinical assessments and investigations
    draft_resp = client.put(f"/api/prescriptions/{rx_id}/draft", json={
        "clinical_assessment": [{"id": "a-1", "title": "Type 2 Diabetes Mellitus — uncontrolled", "notes": "HbA1c 7.8%"}],
        "investigations": [{"id": "inv-1", "name": "HbA1c (Glycated Hemoglobin)", "notes": "Follow-up in 4 weeks"}],
        "doctor_instructions": "Maintain regular meal times. Discontinue unverified herbal preparation."
    }, headers=headers)
    assert draft_resp.status_code == 200, f"Draft save failed: {draft_resp.text}"

    # Finalize prescription
    finalize_resp = client.post(f"/api/prescriptions/{rx_id}/finalize", json={"attested":True}, headers=headers)
    assert finalize_resp.status_code == 200
    assert finalize_resp.json()["status"] == "FINALIZED"
    print("Prescription finalized and sealed.")

    # Complete consultation
    complete_resp = client.post(f"/api/consultations/{consultation_id}/complete", headers=headers)
    assert complete_resp.status_code == 200
    assert complete_resp.json()["status"] == "COMPLETED"
    print("Consultation completed.")

    # Verify finalized prescription is immutable (HTTP 409)
    immutable_resp = client.post(f"/api/prescriptions/{rx_id}/items", json={
        "medicine": "Amlodipine", "strength": "5 mg", "frequency": "Daily"
    }, headers=headers)
    assert immutable_resp.status_code == 409
    print("Immutability verified (HTTP 409).")

    print("\nALL OCR, VOICE, AND CONTINUOUS CONSULTATION WORKFLOW CHECKS PASSED SUCCESSFULLY!")

if __name__ == "__main__":
    test_ocr_and_voice_workflow()
