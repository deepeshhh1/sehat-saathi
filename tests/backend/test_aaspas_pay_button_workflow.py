import sys
import os
sys.path.insert(0, os.path.abspath("."))
sys.path.insert(0, os.path.abspath("backend"))

from fastapi.testclient import TestClient
from sqlalchemy import select
from backend.app.main import app
from backend.app.database import get_db
from backend.app.models import Prescription, Consultation, PaymentIntent

client = TestClient(app)

def test_aaspas_pay_button_workflow_and_reuse():
    # 1. Login as doctor
    doc_login = client.post("/api/auth/login", json={
        "email": "doctor@sehatsaathi.demo",
        "password": "SehatSaathi2026!"
    })
    assert doc_login.status_code == 200, doc_login.text
    doc_token = doc_login.json()["access_token"]
    doc_headers = {"Authorization": f"Bearer {doc_token}"}

    # Login as patient
    pat_login = client.post("/api/auth/login", json={
        "email": "ramesh@sehatsaathi.demo",
        "password": "SehatSaathi2026!"
    })
    assert pat_login.status_code == 200, pat_login.text
    pat_token = pat_login.json()["access_token"]
    pat_headers = {"Authorization": f"Bearer {pat_token}"}

    # 2. Get the finalized prescription and consultation for Ramesh
    patient_id = "p-ramesh"
    with next(get_db()) as db:
        rx = db.scalar(
            select(Prescription)
            .join(Consultation, Consultation.id == Prescription.consultation_id)
            .where(
                Prescription.patient_id == patient_id,
                Prescription.status == "FINALIZED",
                Consultation.status == "COMPLETED"
            )
            .order_by(Prescription.created_at.desc())
        )
        assert rx is not None, "A finalized prescription with completed consultation must exist"
        consultation_id = rx.consultation_id
        prescription_id = rx.id

    # Create / update intent with 300 total (as set on the lab-pharmacy page)
    res = client.post("/api/payments/intent", json={
        "patient_id": patient_id,
        "consultation_id": consultation_id,
        "prescription_id": prescription_id,
        "amount_consultation": 300,
        "amount_medicines": 0,
        "amount_other": 0,
        "amount_total": 300
    }, headers=doc_headers)
    assert res.status_code == 200, res.text
    intent = res.json()
    intent_id = intent["id"]
    assert intent["status"] == "PENDING"
    assert intent["amount_total"] == 300
    assert intent["amount_consultation"] == 300
    assert intent["amount_medicines"] == 0

    # 3. Doctor clicks "Pay with Sound Beacon UPI" -> sets stage to WAITING_FOR_PHONE
    stage_res = client.post("/api/payments/stage", json={
        "intent_id": intent_id,
        "stage": "WAITING_FOR_PHONE"
    }, headers=doc_headers)
    assert stage_res.status_code == 200, stage_res.text
    assert stage_res.json()["stage"] == "WAITING_FOR_PHONE"

    # 4. Patient authorizes payment on phone
    confirm_res = client.post(f"/api/payments/{intent_id}/confirm", json={
        "payment_method": "DEMO"
    }, headers=pat_headers)
    assert confirm_res.status_code == 200, confirm_res.text
    assert confirm_res.json()["status"] == "SIMULATED"
    assert confirm_res.json()["amount_total"] == 300

    # 5. Doctor creates adjusted request (e.g. added 50 INR test tariff)
    # Must NOT fail with 409 or create duplicate intent!
    res_adjusted = client.post("/api/payments/intent", json={
        "patient_id": patient_id,
        "consultation_id": consultation_id,
        "prescription_id": prescription_id,
        "amount_consultation": 300,
        "amount_medicines": 50,
        "amount_other": 0,
        "amount_total": 350
    }, headers=doc_headers)
    assert res_adjusted.status_code == 200, res_adjusted.text
    adjusted = res_adjusted.json()
    assert adjusted["id"] == intent_id, "Must reuse existing intent ID, avoiding duplicates"
    assert adjusted["status"] == "PENDING"
    assert adjusted["stage"] == "WAITING_FOR_PHONE"
    assert adjusted["amount_total"] == 350

    # 6. Patient declines payment
    reject_res = client.post(f"/api/payments/{intent_id}/reject", headers=pat_headers)
    assert reject_res.status_code == 200, reject_res.text
    assert reject_res.json()["status"] == "REJECTED"

    # 7. Doctor re-opens request: resets back to pending state with 300 INR
    res_final = client.post("/api/payments/intent", json={
        "patient_id": patient_id,
        "consultation_id": consultation_id,
        "prescription_id": prescription_id,
        "amount_consultation": 300,
        "amount_medicines": 0,
        "amount_other": 0,
        "amount_total": 300
    }, headers=doc_headers)
    assert res_final.status_code == 200, res_final.text
    assert res_final.json()["status"] == "PENDING"
    assert res_final.json()["amount_total"] == 300

    # Clean up test intent from database to keep demo pristine
    with next(get_db()) as db:
        pi = db.get(PaymentIntent, intent_id)
        if pi:
            db.delete(pi)
            db.commit()
