"""Health Pulse authorization, provenance, source, and sleep chronology checks."""
import os
import sys
import time

sys.path.insert(0, os.path.abspath("."))

from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.routers import compute_presence_proof


def _login(client, email):
    response = client.post("/api/auth/login", json={"email": email, "password": "SehatSaathi2026!"})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _arrive(client, headers):
    assert client.post("/api/presence/session/start", json={"device_id": "health-pulse-test", "immediate": True}, headers=headers).status_code == 200
    response = None
    for _ in range(12):
        response = client.post("/api/presence/challenge", json={"patient_id": "p-ramesh"}, headers=headers)
        if response.status_code == 200:
            break
        time.sleep(0.5)
    assert response and response.status_code == 200, response.text
    challenge = response.json()
    proof = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", challenge["visit_id"], challenge["nonce"])
    response = client.post("/api/presence/verify", json={
        "challenge_id": challenge["challenge_id"],
        "patient_id": "p-ramesh",
        "proof_token": proof,
        "identity_confirmation": {
            "patient_id": "p-ramesh",
            "method": "IN_PERSON_UHID_MATCH",
            "document_type": "UHID",
            "document_number": "10482"
        }
    }, headers=headers)
    assert response.status_code == 200, response.text


def test_health_pulse_patient_authorization_provenance_and_sleep():
    client = TestClient(app)
    patient = _login(client, "ramesh@sehatsaathi.demo")
    overview = client.get("/api/patients/p-ramesh/health-pulse?source_type=WEARABLE", headers=patient)
    assert overview.status_code == 200, overview.text
    payload = overview.json()
    assert payload["synthetic_demo"] is True
    heart_rate = next(x for x in payload["measurements"] if x["metric_type"] == "HEART_RATE")
    assert heart_rate["source_type"] == "WEARABLE"
    assert heart_rate["source_device"] == "Fitness Band"
    assert heart_rate["status"] == "SYNCED"
    assert client.get("/api/patients/p-sunita/health-pulse", headers=patient).status_code == 403

    phone = client.get("/api/patients/p-ramesh/health-pulse?source_type=PHONE", headers=patient).json()
    assert {x["metric_type"] for x in phone["measurements"]} == {"ACTIVITY", "BLOOD_PRESSURE", "BLOOD_GLUCOSE"}
    sleep = client.get("/api/patients/p-ramesh/health-pulse/sleep/sleep-ramesh-2026-10-07", headers=patient).json()
    assert [x["start_time"] for x in sleep["stages"]] == sorted(x["start_time"] for x in sleep["stages"])
    assert all(x["end_time"] > x["start_time"] for x in sleep["stages"])


def test_health_pulse_consent_doctor_boundary_and_validation():
    client = TestClient(app)
    patient, doctor = _login(client, "ramesh@sehatsaathi.demo"), _login(client, "doctor@sehatsaathi.demo")
    # Reset presence session to ensure clean isolation from any preceding test arrival
    client.post("/api/presence/reset", headers=doctor)
    client.post("/api/presence/session/reset", headers=doctor)
    # Explicitly ensure encounter consent is enabled so test is isolated from previous runs
    client.put("/api/patients/p-ramesh/health-pulse/consent", headers=patient, json={"encounter_id": "a-ramesh-today", "shared": True})
    assert client.get("/api/patients/p-ramesh/health-pulse/clinical-context", headers=doctor).status_code == 403
    _arrive(client, doctor)
    context = client.get("/api/patients/p-ramesh/health-pulse/clinical-context", headers=doctor)
    assert context.status_code == 200, context.text
    assert context.json()["clinical_note"].endswith("Requires clinical interpretation.")

    revoked = client.put("/api/patients/p-ramesh/health-pulse/consent", headers=patient, json={"encounter_id": "a-ramesh-today", "shared": False})
    assert revoked.status_code == 200
    assert client.get("/api/patients/p-ramesh/health-pulse/clinical-context", headers=doctor).status_code == 403
    assert client.get("/api/patients/p-ramesh/health-pulse/history?metric_type=HEART_RATE&days=7", headers=doctor).status_code == 403
    invalid = client.post("/api/patients/p-ramesh/health-pulse/observations", headers=patient, json={
        "metric_type": "BLOOD_PRESSURE", "value": {"systolic": 120, "diastolic": 80}, "unit": "mmHg",
        "timestamp": "2026-10-07T10:00:00", "source_type": "PHONE", "status": "ESTIMATED"
    })
    assert invalid.status_code == 422


if __name__ == "__main__":
    test_health_pulse_patient_authorization_provenance_and_sleep()
    test_health_pulse_consent_doctor_boundary_and_validation()
    print("[HEALTH PULSE] PASS: authorization, consent, provenance, source switching, chronology, and invalid-data safeguards")
