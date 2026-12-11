"""Focused checks for the deterministic Golden Demo Patient content."""
import os
import sys

sys.path.insert(0, os.path.abspath("."))

from fastapi.testclient import TestClient
from types import SimpleNamespace

from backend.app.ai.question_planner import plan_next_question
from backend.app.auth import issue
from backend.app.database import SessionLocal
from backend.app.golden_demo import GOLDEN_CONCERN, golden_summary, golden_turns
from backend.app.main import app
from backend.app.models import MedicationAssertion, Patient, Report


def test_golden_demo_payload_and_relevance():
    assert len(golden_turns()) >= 40
    assert golden_summary()["reason"] == GOLDEN_CONCERN
    assert golden_summary()["addedMedicines"][0]["canonicalName"] is None

    next_question, _, status = plan_next_question(
        {"id": "p-ramesh", "name": "Deepesh Chauhan", "chronic_conditions": ["Chronic Kidney Disease Stage 3a"]},
        [{"role": "user", "question_id": "chief_concern", "text": GOLDEN_CONCERN}],
    )
    assert status == "IN_PROGRESS"
    assert next_question["question_id"] == "swelling_side"


def test_golden_demo_endpoint_persists_reviewable_payload():
    client = TestClient(app)
    token = issue(SimpleNamespace(id="u-ramesh", role="PATIENT", patient_id="p-ramesh"))
    response = client.post("/api/preconsultation/demo", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["status"] == "READY_FOR_REVIEW"
    assert len(payload["turns"]) >= 40
    assert payload["summary_so_far"]["reason"] == GOLDEN_CONCERN


def test_seeded_golden_patient_has_key_records():
    db = SessionLocal()
    try:
        patient = db.get(Patient, "p-ramesh")
        assert patient and patient.name == "Deepesh Chauhan"
        assert any("Kidney" in condition for condition in patient.chronic_conditions)
        assert db.query(Report).filter(Report.patient_id == "p-ramesh").count() >= 6
        guggulu = db.get(MedicationAssertion, "ma-ramesh-guggulu")
        assert guggulu and guggulu.payload["status"] == "NEEDS_VERIFICATION"
    finally:
        db.close()
