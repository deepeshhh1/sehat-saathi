"""Clinical and cryptographic regression tests. Never opens any audio stream.

Use tools/test_all.py for an isolated database; no real-world acoustic claims.
"""
from pathlib import Path
import os
import sys
from datetime import datetime, timedelta
os.environ["SEHAT_SAATHI_TESTING"] = "1"
os.environ["AI_PROVIDER"] = "local"
os.environ["GEMINI_API_KEY"] = ""
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.database import SessionLocal
from backend.app.models import PresenceChallenge, PreConsultation
from backend.app.routers import compute_presence_proof
from backend.app.ai.question_planner import assemble_summary
import numpy as np
from aaspas.patient_listener import UltrasonicDetector, DetectionState

client = TestClient(app)
passed = []

def check(label, value):
    assert value, label
    passed.append(label)
    print("PASS " + label)

def login(email):
    r = client.post("/api/auth/login", json={"email":email,"password":"SehatSaathi2026!"})
    assert r.status_code == 200, r.text
    return {"Authorization":"Bearer " + r.json()["access_token"]}

doctor = login("doctor@sehatsaathi.demo")
patient = login("ramesh@sehatsaathi.demo")
client.post("/api/presence/reset", headers=doctor)
client.post("/api/presence/session/reset", headers=doctor)
check("Unauthenticated chart denied", client.get("/api/patients/p-ramesh").status_code == 401)
check("Patient cross-profile access denied", client.get("/api/patients/p-sunita", headers=patient).status_code == 403)
check("Patient cannot get doctor queue", client.get("/api/doctor/queue", headers=patient).status_code == 403)
check("Doctor chart blocked before arrival", client.get("/api/patients/p-ramesh", headers=doctor).status_code == 403)
check("Doctor cannot start consultation before arrival", client.post("/api/patients/p-ramesh/consultations", headers=doctor).status_code == 403)
queue = client.get("/api/doctor/queue", headers=doctor).json()
check("Unverified queue contains no identity or concern", all(x["patientName"] is None and "reason" not in x for x in queue))
check("Presence status hides unverified name", client.get("/api/presence/status?patient_id=p-ramesh", headers=doctor).json()["patient_name"] is None)
check("Patient cannot issue challenge", client.post("/api/presence/challenge", headers=patient, json={"patient_id":"p-ramesh"}).status_code == 403)
check("Test session starts before challenge", client.post("/api/presence/session/start", headers=doctor, json={"immediate":True}).status_code == 200)
challenge = client.post("/api/presence/challenge", headers=doctor, json={"patient_id":"p-ramesh"}).json()
check("Challenge has a 256-bit fresh nonce", len(challenge["nonce"]) == 64)
payload = {"challenge_id":challenge["challenge_id"],"patient_id":"p-ramesh","proof_token":"0" * 12}
check("Invalid HMAC denied", client.post("/api/presence/verify", headers=doctor, json=payload).status_code == 403)
payload["proof_token"] = compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", challenge["visit_id"], challenge["nonce"])
check("Valid HMAC accepted", client.post("/api/presence/verify", headers=doctor, json=payload).json()["status"] == "VERIFIED")
check("Consumed challenge replay denied", client.post("/api/presence/verify", headers=doctor, json=payload).status_code == 409)
check("Device proof alone leaves chart locked (403)", client.get("/api/patients/p-ramesh", headers=doctor).status_code == 403)
check("Identity confirmation succeeds", client.post("/api/presence/identity/confirm", headers=doctor, json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"}).status_code == 200)
check("Verified arrival + confirmed identity opens authorized chart", client.get("/api/patients/p-ramesh", headers=doctor).status_code == 200)
expired = client.post("/api/presence/challenge", headers=doctor, json={"patient_id":"p-ramesh"}).json()
with SessionLocal() as db:
    row = db.get(PresenceChallenge, expired["challenge_id"])
    row.expires_at = datetime.utcnow() - timedelta(seconds=1)
    db.commit()
payload2 = {"challenge_id":expired["challenge_id"],"patient_id":"p-ramesh","proof_token":compute_presence_proof("sec-ramesh-presence-2026", "p-ramesh", expired["visit_id"], expired["nonce"])}
check("Expired challenge rejected", client.post("/api/presence/verify", headers=doctor, json=payload2).status_code == 410)
check("Another doctor's session denied", client.get("/api/presence/session/status?doctor_id=d-other", headers=doctor).status_code == 403)

# Draft intake is not sent to the doctor until explicit confirmation.
check("Confirmed intake refuses an implicit restart", client.post("/api/preconsultation/start", headers=patient, json={"patient_id":"p-ramesh"}).status_code == 409)
start = client.post("/api/preconsultation/start", headers=patient, json={"patient_id":"p-ramesh","restart":True}).json()
current = client.get("/api/patients/p-ramesh/preconsultation", headers=patient).json()
check("New draft clears previous confirmed summary", not current["payload"].get("summary") and not current["payload"].get("reason") and not current["payload"].get("confirmedSummary"))
check("Empty intake cannot be confirmed", client.post("/api/preconsultation/"+start["conversation_id"]+"/submit",headers=patient,json={"summary":{}}).status_code == 422)
check("Draft save cannot bypass explicit confirmation", client.put("/api/patients/p-ramesh/preconsultation", headers=patient, json={"status":"CONFIRMED","payload":{"reason":"unreviewed"}}).status_code == 422)
check("Replaced conversation cannot change current intake", client.post("/api/preconsultation/stale-id/message", headers=patient, json={"question_id":"chief_concern","answer":"Old answer"}).status_code == 409)
check("Unconfirmed intake not exposed to doctor", client.get("/api/patients/p-ramesh/preconsultation", headers=doctor).json() is None)
client.post("/api/preconsultation/" + start["conversation_id"] + "/submit", headers=patient,
            json={"summary":{"reason":"Lunch ke baad chakkar, 3 days","symptoms":{"onset":"3 days"}}})
check("Patient-confirmed concern persists", client.get("/api/patients/p-ramesh/preconsultation", headers=doctor).json()["payload"]["reason"].startswith("Lunch"))
check("Confirmed intake cannot be silently edited", client.post("/api/preconsultation/" + start["conversation_id"] + "/message", headers=patient, json={"question_id":"chief_concern","answer":"Changed answer"}).status_code == 409)
context = client.get("/api/patients/p-ramesh/clinical-context", headers=doctor).json()
condition_text = " ".join(str(item).lower() for item in context["conditions"])
check("Complaint retains diabetes and hypertension in relevant context", "diabetes" in condition_text and "hypertension" in condition_text)
cid = client.post("/api/patients/p-ramesh/consultations", headers=doctor).json()["id"]
rx = client.post(f"/api/consultations/{cid}/prescription", headers=doctor).json()
check("Clinical orders start blank", not rx["clinical_assessment"] and not rx["investigations"] and not rx["doctor_instructions"] and not rx["items"])
check("Draft consultation hidden from patient", client.get(f"/api/consultations/{cid}", headers=patient).status_code == 404)
check("Draft prescription hidden from patient", client.get(f"/api/prescriptions/{rx['id']}", headers=patient).status_code == 404)
check("Transcript cannot save before consent", client.post(f"/api/consultations/{cid}/transcript", headers=doctor, json={"transcript":"not consented"}).status_code == 409)
client.post(f"/api/consultations/{cid}/consent", headers=doctor, json={"consent":"CONSENT_DECLINED"})
check("Declined recording does not block note taking", client.post(f"/api/consultations/{cid}/notes", headers=doctor, json={"notes":"Doctor's examination recorded."}).status_code == 200)
check("Declined recording blocks transcription", client.post("/api/ai/transcribe", headers=doctor, json={"consultation_id":cid,"audio_base64":"dGVzdA=="}).status_code == 409)
check("Finalization requires reviewed summary", client.post(f"/api/consultations/{cid}/finalize", headers=doctor, json={"attested":True}).status_code == 409)
client.post(f"/api/consultations/{cid}/clinical-summary", headers=doctor, json={"summary":"Doctor-reviewed story of today's concern."})
check("Unfinished clinical history absent from patient timeline", not any(v["id"] == f"v-{cid}" for v in client.get("/api/patients/p-ramesh/visits", headers=patient).json()))
client.put(f"/api/prescriptions/{rx['id']}/draft", headers=doctor, json={"clinical_assessment":[{"title":"Doctor-authored evaluation"}],"investigations":[],"doctor_instructions":"Follow up as discussed."})
check("Explicit attestation required", client.post(f"/api/consultations/{cid}/finalize", headers=doctor, json={"attested":False}).status_code == 422)
ai = client.post("/api/ai/clinical-draft", headers=doctor, json={"patient_id":"p-ramesh","consultation_id":cid})
check("Local AI produces review-only draft", ai.status_code == 200 and ai.json()["draft"]["status"] == "GENERATED")
check("AI draft cannot be read by patient", client.get(f"/api/consultations/{cid}/ai-draft", headers=patient).status_code == 403)
check("Atomic finalization seals encounter", client.post(f"/api/consultations/{cid}/finalize", headers=doctor, json={"attested":True}).json()["status"] == "COMPLETED")
check("Finalized prescription available to patient", client.get(f"/api/prescriptions/{rx['id']}", headers=patient).json()["status"] == "FINALIZED")
check("Finalized encounter enters Sehat Timeline", any(v["id"] == f"v-{cid}" and v["status"] == "COMPLETED" for v in client.get("/api/patients/p-ramesh/visits", headers=patient).json()))
check("Completed summary is immutable", client.post(f"/api/consultations/{cid}/clinical-summary", headers=doctor, json={"summary":"overwrite"}).status_code == 409)
check("Completed notes are immutable", client.post(f"/api/consultations/{cid}/notes", headers=doctor, json={"notes":"overwrite"}).status_code == 409)
check("Final prescription is immutable", client.put(f"/api/prescriptions/{rx['id']}/draft", headers=doctor, json={"doctor_instructions":"overwrite"}).status_code == 409)
events = client.get(f"/api/consultations/{cid}/audit", headers=doctor).json()
check("Doctor attestation is audited", any(x["type"] == "DOCTOR_ATTESTED" for x in events))
check("Local OCR fails honestly without multimodal provider", client.post("/api/ai/ocr", headers=patient, json={"image_base64":"dGVzdA==","patient_id":"p-ramesh"}).status_code == 503)
check("Missing consultation returns 404", client.post("/api/consultations/missing/notes", headers=doctor, json={"notes":"test"}).status_code == 404)

# Pure signal processing: synthetic PCM only, never sounddevice streams.
detector = UltrasonicDetector(19200, 150, 8192, 48000, 12, 3, 1e-5, 5, 8)
silence = np.zeros(8192, dtype=np.float32)
for _ in range(12): detector.feed(silence)
check("Silence does not trigger proximity", detector.state == DetectionState.ABSENT)
tone = (0.1 * np.sin(2 * np.pi * 19200 * np.arange(8192) / 48000)).astype(np.float32)
for _ in range(10): detector.feed(tone)
check("19.2 kHz synthetic PCM triggers detector", detector.state == DetectionState.DETECTED)
for _ in range(15): detector.feed(silence)
check("Lost tone clears detection with hysteresis", detector.state == DetectionState.ABSENT)
other = (0.1 * np.sin(2 * np.pi * 1000 * np.arange(8192) / 48000)).astype(np.float32)
for _ in range(10): detector.feed(other)
check("Non-target frequency does not trigger", detector.state == DetectionState.ABSENT)
summary = assemble_summary({"allergies":[],"chronic_conditions":[]}, [{"role":"user","text":"Headache today","question_id":"chief_concern"}])
check("Unanswered clinical details stay unknown", summary["symptoms"]["associated"] == "Not recorded" and summary["symptoms"]["mealRelation"] == "Not recorded")
print(f"\n{len(passed)}/{len(passed)} security, clinical workflow, and signal-processing checks passed.")
