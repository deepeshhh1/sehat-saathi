import sys
import os
sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("backend"))

from datetime import datetime
from types import SimpleNamespace
from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.auth import issue
from backend.app.database import SessionLocal
from backend.app.models import Patient, PreConsultation
from backend.app.ai.question_planner import plan_initial_question, plan_next_question, assemble_summary

def run_tests():
    print("=" * 60)
    print("RUNNING ADAPTIVE PRE-CONSULTATION VERIFICATION SUITE")
    print("=" * 60)

    client = TestClient(app)
    user_ramesh = SimpleNamespace(id="u-ramesh", name="Ramesh Kumar", role="PATIENT", patient_id="p-ramesh")
    token_ramesh = issue(user_ramesh)
    headers_ramesh = {"Authorization": f"Bearer {token_ramesh}"}

    # ---------------------------------------------------------
    # TEST 1: Patient starts pre-consultation
    # ---------------------------------------------------------
    print("\n[TEST 1] Patient starts pre-consultation...")
    res = client.post("/api/preconsultation/start", json={"patient_id": "p-ramesh", "restart": True}, headers=headers_ramesh)
    assert res.status_code == 200, f"Start failed: {res.text}"
    start_data = res.json()
    conv_id = start_data["conversation_id"]
    assert conv_id.startswith("conv-p-ramesh-")
    assert start_data["status"] == "IN_PROGRESS"
    assert "current_question" in start_data
    init_q = start_data["current_question"]
    print(f" -> PASS: Conversation {conv_id} started with Q: '{init_q['question_id']}'")

    # ---------------------------------------------------------
    # TEST 2 & 3: AI asks one question & MCQ options render
    # ---------------------------------------------------------
    print("\n[TEST 2 & 3] Verify single question and MCQ options...")
    assert init_q["response_type"] == "choice"
    assert len(init_q["options"]) >= 3
    assert any("Other" in opt for opt in init_q["options"])
    print(f" -> PASS: Question has {len(init_q['options'])} options including 'Other'")

    # ---------------------------------------------------------
    # TEST 4 & 5: CRITICAL REGRESSION TEST (Dizziness vs Pain)
    # "Lunch ke baad chakkar aa rahe hain, 3 din se."
    # ---------------------------------------------------------
    print("\n[TEST 4 & 5] Critical Regression Test: Dizziness complaint...")
    res_msg1 = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": init_q["question_id"],
            "answer": "Lunch ke baad chakkar aa rahe hain, 3 din se.",
            "option_selected": "Lunch ke baad chakkar aa rahe hain, 3 din se",
            "source": "choice"
        },
        headers=headers_ramesh
    )
    assert res_msg1.status_code == 200, f"Msg 1 failed: {res_msg1.text}"
    msg1_data = res_msg1.json()
    q2 = msg1_data["next_question"]
    assert q2 is not None, "Expected next question"

    # ASSERT 1: Next question is relevant to dizziness context
    assert "chakkar" in q2["question_text"].lower() or "lunch" in q2["question_text"].lower(), f"Unexpected question: {q2['question_text']}"
    # ASSERT 2: The next question is NOT a pain question
    assert "pain" not in q2["question_text"].lower() and "dard" not in q2["question_text"].lower(), f"Pain question asked for dizziness: {q2['question_text']}"
    # ASSERT 3: System does NOT ask rate your pain 0-10
    assert "0–10" not in q2["question_text"] and "0-10" not in q2["question_text"]
    # ASSERT 4: Redundant onset question skipped because '3 din' was in complaint
    assert q2["question_id"] != "dizziness_duration" and q2["question_id"] != "pain_duration"
    print(f" -> PASS: Next question is '{q2['question_id']}': '{q2['question_text']}' (No pain question, no redundant duration question)")

    # ---------------------------------------------------------
    # TEST 6: Symptom pattern answer
    # ---------------------------------------------------------
    print("\n[TEST 6] Answering dizziness pattern...")
    res_msg2 = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": q2["question_id"],
            "answer": "Sirf lunch ke baad",
            "option_selected": "Sirf lunch ke baad",
            "source": "choice"
        },
        headers=headers_ramesh
    )
    assert res_msg2.status_code == 200
    q3 = res_msg2.json()["next_question"]
    assert q3["question_id"] == "dizziness_associated"
    print(f" -> PASS: Next question '{q3['question_id']}': '{q3['question_text']}'")

    # ---------------------------------------------------------
    # TEST 7 & 8: Other / free-text answer expands
    # ---------------------------------------------------------
    print("\n[TEST 7 & 8] Answering with custom text via 'Other'...")
    # First: verify that sending the trigger "Other / Write your answer" as an answer is strictly rejected with HTTP 422
    res_trigger = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": q3["question_id"],
            "answer": "Other / Write your answer",
            "option_selected": "Other / Write your answer",
            "source": "choice"
        },
        headers=headers_ramesh
    )
    assert res_trigger.status_code == 422, f"Expected 422 but got {res_trigger.status_code}"
    print(" -> PASS: Backend strictly rejects 'Other / Write your answer' trigger as clinical answer (HTTP 422).")

    # Second: sending the patient's actual written text succeeds
    res_msg3 = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": q3["question_id"],
            "answer": "Kamzori aur thoda pasina lagta hai",
            "option_selected": "Other",
            "source": "text"
        },
        headers=headers_ramesh
    )
    assert res_msg3.status_code == 200
    q_freq = res_msg3.json()["next_question"]
    assert q_freq["question_id"] == "dizziness_frequency"
    print(f" -> PASS: Free text processed. Next is frequency check: '{q_freq['question_text']}'")

    # Answer frequency
    res_freq = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": q_freq["question_id"],
            "answer": "Har din hui hai",
            "option_selected": "Har din hui hai",
            "source": "choice"
        },
        headers=headers_ramesh
    )
    assert res_freq.status_code == 200
    q4 = res_freq.json()["next_question"]
    # Should ask chronic medication check connecting diabetes & hypertension history
    assert q4["question_id"] == "chronic_med_check"
    print(f" -> PASS: Next is contextual history check: '{q4['question_text']}'")

    # ---------------------------------------------------------
    # TEST 9: Voice input source tracking
    # ---------------------------------------------------------
    print("\n[TEST 9] Answering chronic meds via voice source...")
    res_msg4 = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": q4["question_id"],
            "answer": "Haan, regular dawaiyan le raha hoon",
            "source": "voice"
        },
        headers=headers_ramesh
    )
    assert res_msg4.status_code == 200
    q5 = res_msg4.json()["next_question"]
    assert q5["question_id"] == "new_medications"
    print(f" -> PASS: Voice turn recorded. Next question asks about new products: '{q5['question_text']}'")

    # ---------------------------------------------------------
    # TEST 10 & 11: OCR / Document upload
    # ---------------------------------------------------------
    print("\n[TEST 10 & 11] Attaching OCR document...")
    doc_payload = {
        "title": "Lab Report: Fasting & PP Glucose",
        "sourceType": "LAB_REPORT",
        "date": "2026-09-28",
        "clinicalSummary": "Fasting blood sugar 142 mg/dL; postprandial 218 mg/dL",
        "ocrExtracted": True
    }
    res_doc = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": "document_upload",
            "answer": "Attached document: Lab Report: Fasting & PP Glucose",
            "source": "ocr_upload",
            "document_data": doc_payload
        },
        headers=headers_ramesh
    )
    assert res_doc.status_code == 200
    print(" -> PASS: OCR document attached with verification metadata")

    # ---------------------------------------------------------
    # TEST 12: Guggulu safety & Unresolved Identity
    # ---------------------------------------------------------
    print("\n[TEST 12] Patient reports Guggulu herbal supplement...")
    res_msg5 = client.post(
        f"/api/preconsultation/{conv_id}/message",
        json={
            "question_id": q5["question_id"],
            "answer": "Guggulu tablet li thi local shop se",
            "option_selected": "Guggulu tablet li thi",
            "source": "choice"
        },
        headers=headers_ramesh
    )
    assert res_msg5.status_code == 200
    data5 = res_msg5.json()
    assert data5["status"] == "READY_FOR_REVIEW", f"Expected READY_FOR_REVIEW, got {data5['status']}"
    summary = data5["summary_so_far"]
    assert summary is not None

    # Verify Guggulu is unmapped and flagged NEEDS_VERIFICATION
    added_meds = summary.get("addedMedicines", [])
    assert len(added_meds) > 0, "Guggulu was not captured in addedMedicines"
    guggulu = added_meds[0]
    assert guggulu["canonicalName"] is None, f"Guggulu must not be auto-mapped! Got: {guggulu['canonicalName']}"
    assert guggulu["verificationStatus"] == "NEEDS_VERIFICATION"
    assert guggulu["sourceType"] == "PATIENT_REPORTED"
    print(f" -> PASS: Guggulu preserved as original wording with canonicalName=None and NEEDS_VERIFICATION")

    # ---------------------------------------------------------
    # TEST 13 & 14: Contradiction Handling test
    # ---------------------------------------------------------
    print("\n[TEST 13 & 14] Testing Contradiction Handling (3 days vs 2 weeks)...")
    res_contra = plan_next_question(
        patient={"id": "p-ramesh", "name": "Ramesh Kumar", "chronic_conditions": ["Type 2 Diabetes"]},
        turns=[
            {"role": "user", "question_id": "chief_concern", "text": "Lunch ke baad chakkar aa rahe hain, 3 din se."},
            {"role": "user", "question_id": "dizziness_pattern", "text": "Pichhle 2 hafte se pareshani chal rahi hai."}
        ]
    )
    contra_q = res_contra[0]
    assert contra_q["question_id"] == "contradiction_timeline", f"Expected contradiction_timeline, got {contra_q['question_id']}"
    assert "3" in contra_q["question_text"] and "2" in contra_q["question_text"]
    print(f" -> PASS: Contradiction question triggered: '{contra_q['question_text']}'")

    # ---------------------------------------------------------
    # TEST 15: Pain path test
    # ---------------------------------------------------------
    print("\n[TEST 15] Testing Pain complaint path...")
    res_pain = plan_next_question(
        patient={"id": "p-ramesh", "name": "Ramesh Kumar", "chronic_conditions": []},
        turns=[
            {"role": "user", "question_id": "chief_concern", "text": "Mere pet mein tez dard ho raha hai."}
        ]
    )
    pain_q = res_pain[0]
    assert pain_q["question_id"] == "pain_location", f"Expected pain_location, got {pain_q['question_id']}"
    assert "dard" in pain_q["question_text"].lower()
    print(f" -> PASS: Pain complaint triggers pain location: '{pain_q['question_text']}'")

    # ---------------------------------------------------------
    # TEST 15A: Prefilled mode remains an MCQ flow and asks only
    # confirmation questions derived from longitudinal records.
    # ---------------------------------------------------------
    print("\n[TEST 15A] Testing pre-filled longitudinal confirmation flow...")
    prefilled_context = {
        "conditions": ["Type 2 diabetes mellitus"],
        "medications": [
            {"originalWording": "Metformin 500 mg", "status": "CURRENT"},
            {"originalWording": "Rosuvastatin 10 mg", "status": "STOPPED"},
        ],
        "reports": [], "vitals": [], "visits": [],
    }
    initial_prefilled = plan_initial_question(
        {"id": "p-ramesh", "name": "Ramesh Kumar", "chronic_conditions": ["Type 2 diabetes mellitus"]},
        context=prefilled_context,
        mode="PREFILLED",
    )
    assert initial_prefilled["response_type"] == "choice"
    assert any("Other" in option for option in initial_prefilled["options"])
    prefilled_turns = [{"role": "user", "question_id": "chief_concern", "text": "Follow-up / existing condition"}]
    historical_q, _, _ = plan_next_question(
        {"id": "p-ramesh", "name": "Ramesh Kumar", "chronic_conditions": ["Type 2 diabetes mellitus"]},
        prefilled_turns,
        context=prefilled_context,
    )
    assert historical_q["question_id"] == "historical_medication_check"
    assert "Rosuvastatin 10 mg" in historical_q["question_text"]
    assert historical_q.get("suggested_option") == "No"
    assert "Yes" in historical_q["options"] and "No" in historical_q["options"]
    prefilled_turns.append({"role": "user", "question_id": "historical_medication_check", "text": "No"})
    current_q, _, _ = plan_next_question(
        {"id": "p-ramesh", "name": "Ramesh Kumar", "chronic_conditions": ["Type 2 diabetes mellitus"]},
        prefilled_turns,
        context=prefilled_context,
    )
    assert current_q["question_id"] == "current_medication_check"
    assert "Metformin 500 mg" in current_q["question_text"]
    print(" -> PASS: Prefilled mode preserves MCQs and never converts stopped medicine history into current use.")

    # ---------------------------------------------------------
    # TEST 16: Persistence test (GET /api/preconsultation/active)
    # ---------------------------------------------------------
    print("\n[TEST 16] Conversation persistence across reloads...")
    res_active = client.get("/api/preconsultation/active", headers=headers_ramesh)
    assert res_active.status_code == 200
    active_data = res_active.json()
    assert active_data["conversation_id"] == conv_id
    assert len(active_data["turns"]) >= 6
    print(f" -> PASS: Active conversation persisted with {len(active_data['turns'])} turns")

    # ---------------------------------------------------------
    # TEST 17, 18, 19: Patient Review and Confirmation
    # ---------------------------------------------------------
    print("\n[TEST 17, 18, 19] Patient reviews and submits pre-consultation...")
    res_submit = client.post(
        f"/api/preconsultation/{conv_id}/submit",
        json={"summary": summary},
        headers=headers_ramesh
    )
    assert res_submit.status_code == 200, f"Submit failed: {res_submit.text}"
    submit_data = res_submit.json()
    assert submit_data["status"] == "CONFIRMED"
    assert submit_data["confirmedAt"] is not None
    print(f" -> PASS: Pre-consultation confirmed at {submit_data['confirmedAt']}")

    # ---------------------------------------------------------
    # TEST 20: Doctor receives structured information & reconciliation
    # ---------------------------------------------------------
    print("\n[TEST 20] Verifying database and doctor reconciliation...")
    db = SessionLocal()
    try:
        pre = db.query(PreConsultation).filter(PreConsultation.patient_id == "p-ramesh").first()
        assert pre is not None
        assert pre.status == "CONFIRMED"
        payload = pre.payload or {}
        assert "Lunch ke baad chakkar" in payload.get("reason", "")

        # Check reconciliation records
        user_doctor = SimpleNamespace(id="u-doctor", name="Dr. Divya Sharma", role="DOCTOR", doctor_id="d-divya")
        token_doc = issue(user_doctor)
        headers_doc = {"Authorization": f"Bearer {token_doc}"}
        # Clinical chart access now requires authenticated arrival.
        from backend.app.routers import compute_presence_proof
        session = client.post("/api/presence/session/start", headers=headers_doc, json={"immediate": True})
        assert session.status_code == 200 and session.json()["status"] == "ACTIVE"
        challenge = client.post("/api/presence/challenge", headers=headers_doc, json={"patient_id":"p-ramesh"}).json()
        proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", challenge["visit_id"], challenge["nonce"])
        verification = client.post("/api/presence/verify", headers=headers_doc, json={"patient_id":"p-ramesh", "challenge_id":challenge["challenge_id"], "proof_token":proof, "identity_confirmation":{"patient_id":"p-ramesh","method":"IN_PERSON_UHID_MATCH","document_type":"UHID","document_number":"10482"}})
        assert verification.status_code == 200
        res_recon = client.get("/api/patients/p-ramesh/reconciliation", headers=headers_doc)
        assert res_recon.status_code == 200
        recons = res_recon.json()
        guggulu_recon = next((r for r in recons if "guggulu" in r.get("displayName", "").lower()), None)
        assert guggulu_recon is not None, "Guggulu not found in reconciliation!"
        assert guggulu_recon["state"] == "UNRESOLVED_IDENTITY", f"Expected UNRESOLVED_IDENTITY, got {guggulu_recon['state']}"
        assert guggulu_recon["reviewRequired"] is True
        print(f" -> PASS: Doctor reconciliation reflects Guggulu as UNRESOLVED_IDENTITY with reviewRequired=True")
    finally:
        db.close()

    # ---------------------------------------------------------
    # TEST 21 & 22: Safety assertions (No AI diagnosis or auto-prescribing)
    # ---------------------------------------------------------
    print("\n[TEST 21 & 22] Safety verification: no diagnoses or prescriptions created by intake...")
    assert "diagnosis" not in summary, "Intake summary must never contain a diagnosis!"
    assert "prescription" not in summary, "Intake summary must never contain a prescription!"
    print(" -> PASS: No diagnosis or prescription produced by pre-consultation engine")

    # ---------------------------------------------------------
    # TEST 23: Scrub internal terms from patient UI
    # ---------------------------------------------------------
    print("\n[TEST 23] Checking for leaked demo/synthetic terms in patient views...")
    with open("frontend/assets/js/preconsultation.js", "r", encoding="utf-8") as f:
        pre_content = f.read().lower()
    for forbidden in ["synthetic appointment", "demo directory", "fake patient", "hackathon mode"]:
        assert forbidden not in pre_content, f"Forbidden internal phrase found in preconsultation.js: {forbidden}"
    print(" -> PASS: Clean patient-facing terminology in preconsultation.js")

    # ---------------------------------------------------------
    # TEST 24: Role separation remains intact
    # ---------------------------------------------------------
    print("\n[TEST 24] Role boundary enforcement...")
    # Doctor cannot call patient preconsultation start with doctor token
    user_doctor = SimpleNamespace(id="u-doctor", name="Dr. Divya Sharma", role="DOCTOR", doctor_id="d-divya")
    token_doc = issue(user_doctor)
    res_forbidden = client.post("/api/preconsultation/start", json={"patient_id": "p-ramesh"}, headers={"Authorization": f"Bearer {token_doc}"})
    assert res_forbidden.status_code == 403, f"Doctor should not be authorized for patient intake, got {res_forbidden.status_code}"
    print(" -> PASS: Doctor token forbidden from patient intake endpoints (HTTP 403)")

    # ---------------------------------------------------------
    # TEST 25: Assert 'Other / Write your answer' is NEVER stored as a clinical answer
    # ---------------------------------------------------------
    print("\n[TEST 25] Verifying 'Other / Write your answer' is NEVER stored as clinical answer...")
    db = SessionLocal()
    try:
        final_intake = db.query(PreConsultation).filter(PreConsultation.patient_id == "p-ramesh").first()
        assert final_intake is not None
        payload = final_intake.payload or {}
        # Check all turns
        for t in payload.get("turns", []):
            if t.get("role") in ("user", "patient"):
                assert t.get("text") != "Other / Write your answer", f"Found trigger stored as user turn: {t}"
        # Check summary
        final_summary = payload.get("summary", {})
        assert final_summary.get("reason") != "Other / Write your answer"
        assert final_summary.get("concern") != "Other / Write your answer"
        print(" -> PASS: 'Other / Write your answer' NEVER appears as a stored patient clinical answer.")
    finally:
        db.close()

    print("\n" + "=" * 60)
    print("ALL 25 ADAPTIVE PRE-CONSULTATION VERIFICATION TESTS PASSED!")
    print("=" * 60)

if __name__ == "__main__":
    run_tests()
