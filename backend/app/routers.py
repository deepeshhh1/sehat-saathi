import base64
import os
import re
from datetime import datetime, timedelta
import hashlib
import hmac
import json
import secrets
from uuid import uuid4
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from .auth import current_user, issue, require_roles, verify_and_update_password, verify_password
from .database import get_db
from .models import (
    AIDraft, Appointment, Consultation, ConsultationAuditEvent, Doctor, Hospital,
    MedicationAssertion, MedicationReconciliation, Patient, PaymentIntent, PreConsultation,
    Prescription, PrescriptionItem, PresenceChallenge, PresenceVerification, DoctorPresenceSession,
    Report, User, Visit, Vital, HealthObservation, SleepSession, SleepStage, HealthPulseConsent,
    PatientIdentityAssurance, PresenceStage
)
from .schemas import (
    AttestationRequest, ClinicalDraftRequest, ClinicalSummaryConfirmRequest, ConsentRequest,
    ConsultationTranscriptRequest, DraftReviewRequest, LoginRequest,
    NotesRequest, OCRRequest, OCRResponse, PaymentConfirmRequest, PaymentIntentCreateRequest,
    PaymentIntentResponse, PaymentStageUpdateRequest, PreconsultationRequest,
    PreconsultationStartRequest, PreconsultationMessageRequest, PreconsultationSubmitRequest,
    PrescriptionDraftRequest, PrescriptionItemRequest, PresenceChallengeRequest, DemoCheckinRequest,
    PresenceChallengeResponse, PresenceVerifyRequest, PresenceVerifyResponse,
    PresenceSessionStartRequest, PresenceSessionResponse,
    IdentityConfirmRequest, IdentityConfirmResponse,
    TranscriptionRequest, TranscriptionResponse, HealthObservationCreateRequest, HealthPulseConsentRequest
)
from .services import authorize_patient, user_dict
from sqlalchemy.orm.attributes import flag_modified
from .ai.context import build_clinical_context
from .ai.providers import GenerationInvalid, ProviderError, ProviderUnavailable, provider_from_env
from .ai.question_planner import plan_initial_question, plan_next_question, assemble_summary
from .golden_demo import GOLDEN_CONCERN, golden_summary, golden_turns
from .config import safe_config_status
from .reconciliation import acknowledge as acknowledge_reconciliation, records as reconciliation_records, regenerate as regenerate_reconciliation

router=APIRouter(prefix="/api")

@router.get("/runtime/status")
def hosted_runtime_status():
    return {"available": False}


# ---------------------------------------------------------------------------
# Presence progression is visual-only and intentionally short-lived.  The
# security-critical session, challenge and verified-arrival state live in the
# database below so a process restart never restores or invents arrival.
# ---------------------------------------------------------------------------
import threading as _threading
PRESENCE_TTL_SECONDS = 120
DEMO_PRESENCE_TTL_SECONDS = 600

def _demo_mode_enabled() -> bool:
    """Web-demo mode: enables the clearly-labelled simulated check-in path.

    Off by default. Set SEHAT_SAATHI_DEMO_MODE=true only for demo
    deployments where testers have no phone/beacon. The real AASPAS
    acoustic flow is unchanged; demo verifications are recorded with
    acoustic_evidence.source == "DEMO_SIMULATION" and surfaced as
    simulated in every status response.
    """
    return os.getenv("SEHAT_SAATHI_DEMO_MODE", "").strip().lower() in {"1", "true", "yes"}

def _presence_secret(patient) -> str:
    return (patient.presence_secret if patient else None) or os.getenv("PRESENCE_SECRET") or "sec-ramesh-presence-2026"

SESSION_HEARTBEAT_TIMEOUT_SECONDS: float = 15.0  # Session degrades if no heartbeat in 15s
SESSION_INITIALIZATION_SECONDS: float = 5.0    # Five-second calibration animation before beacon and proximity activate
_session_lock = _threading.RLock()

def _get_doctor_session(doctor_id: str, db: Session) -> dict:
    """Evaluate persisted terminal state against wall-clock timestamps."""
    s = db.get(DoctorPresenceSession, doctor_id)
    if not s:
        return {"doctor_id": doctor_id, "status": "OFF", "started_at": None,
                "last_heartbeat": None, "expires_in_seconds": 0,
                "initialization_remaining_seconds": 0.0, "device_id": None,
                "demo_mode": _demo_mode_enabled(),
                "message": "Presence session is OFF."}
    now = datetime.utcnow()
    init_remaining = max(0.0, (s.activation_at - now).total_seconds()) if s.activation_at else 0.0
    if s.status == "INITIALIZING" and init_remaining <= 0:
        s.status, s.message = "ACTIVE", "OPD Presence Session active."
    elapsed = (now - s.last_heartbeat).total_seconds() if s.last_heartbeat else SESSION_HEARTBEAT_TIMEOUT_SECONDS + 1
    if s.status == "ACTIVE" and elapsed > SESSION_HEARTBEAT_TIMEOUT_SECONDS:
        s.status, s.message = "DEGRADED", "Presence session degraded: heartbeat timeout."
    remaining = max(0, int(SESSION_HEARTBEAT_TIMEOUT_SECONDS - elapsed)) if s.status in {"ACTIVE", "INITIALIZING"} else 0
    return {"doctor_id": s.doctor_id, "status": s.status, "demo_mode": _demo_mode_enabled(),
            "started_at": s.started_at.isoformat() if s.started_at else None,
            "last_heartbeat": s.last_heartbeat.isoformat() if s.last_heartbeat else None,
            "expires_in_seconds": remaining,
            "initialization_remaining_seconds": round(init_remaining, 1) if s.status == "INITIALIZING" else 0.0,
            "device_id": s.device_id, "message": s.message}

def _presence_stage_write(db: Session, doctor_id: str, patient_id: str, stage: str, ttl: float = 15.0) -> None:
    db.merge(PresenceStage(doctor_id=doctor_id, patient_id=patient_id, stage=stage,
                           expires_at=datetime.utcnow() + timedelta(seconds=ttl)))
    db.commit()


def _presence_stage_read(db: Session, patient_id: str, doctor_id: str | None = None) -> str:
    query = select(PresenceStage).where(PresenceStage.patient_id == patient_id,
                                        PresenceStage.expires_at > datetime.utcnow())
    if doctor_id:
        query = query.where(PresenceStage.doctor_id == doctor_id)
    entry = db.scalar(query.order_by(PresenceStage.expires_at.desc()))
    return entry.stage if entry else "WAITING"

def _presence_read(patient_id: str, db: Session, doctor_id: str | None = None, require_active_session: bool = True) -> dict | None:
    """Return an unexpired persistent arrival authorization, never stale memory or disconnected session.

    require_active_session=False is the patient-facing read: a verified,
    unexpired arrival stays visible to the patient even after the doctor
    terminal's heartbeat stops (session restarts already expire stale
    verifications, so this cannot resurrect an old arrival).
    """
    query = select(PresenceVerification).where(
        PresenceVerification.patient_id == patient_id,
        PresenceVerification.status == "VERIFIED",
        PresenceVerification.expires_at > datetime.utcnow(),
    )
    if doctor_id:
        doc_session = _get_doctor_session(doctor_id, db)
        if doc_session["status"] != "ACTIVE":
            return None
        # Enforce that arrival was verified within the currently active doctor session
        session_obj = db.get(DoctorPresenceSession, doctor_id)
        if session_obj and session_obj.started_at:
            query = query.where(PresenceVerification.verified_at >= session_obj.started_at)
        query = query.where(PresenceVerification.doctor_id == doctor_id)

    entry = db.scalar(query.order_by(PresenceVerification.verified_at.desc()))
    if not entry:
        return None
    # If doctor_id wasn't passed initially, still verify against the entry's doctor session
    if require_active_session and not doctor_id and entry.doctor_id:
        doc_session = _get_doctor_session(entry.doctor_id, db)
        if doc_session["status"] != "ACTIVE":
            return None
        session_obj = db.get(DoctorPresenceSession, entry.doctor_id)
        if session_obj and session_obj.started_at and entry.verified_at < session_obj.started_at:
            return None

    patient = db.get(Patient, entry.patient_id)
    return {
        "patient_id": entry.patient_id,
        "patient_name": patient.name if patient else None,
        "visit_id": entry.visit_id,
        "doctor_id": entry.doctor_id,
        "verified_at": entry.verified_at.isoformat(),
        "expires_at": entry.expires_at,
        "acoustic_evidence": entry.acoustic_evidence,
        "identity_status": getattr(entry, "identity_status", "UNCONFIRMED") or "UNCONFIRMED",
        "identity_method": getattr(entry, "identity_method", None),
        "identity_confirmed_at": entry.identity_confirmed_at.isoformat() if getattr(entry, "identity_confirmed_at", None) else None,
        "identity_verifier": getattr(entry, "identity_verifier", None),
        "identity_reference": getattr(entry, "identity_reference", None),
    }

def records(db, model, patient_id): return [{"id":x.id,"patient_id":x.patient_id,**x.payload} for x in db.scalars(select(model).where(model.patient_id==patient_id)).all()]


HEALTH_METRICS = ("HEART_RATE", "ACTIVITY", "BLOOD_PRESSURE", "BLOOD_GLUCOSE")

def _iso(value): return value.isoformat() if value else None
def _observation_dict(row):
    return {"id": row.id, "patient_id": row.patient_id, "metric_type": row.metric_type,
            "value": row.value or {}, "unit": row.unit, "timestamp": _iso(row.observed_at),
            "source_type": row.source_type, "source_device": row.source_device,
            "acquisition_method": row.acquisition_method, "status": row.status,
            "sync_timestamp": _iso(row.sync_timestamp), "patient_confirmed": row.patient_confirmed,
            "metadata": row.metadata_json or {}, "synthetic_demo": row.synthetic_demo}
def _stage_dict(row):
    return {"id": row.id, "stage": row.stage, "start_time": _iso(row.start_time), "end_time": _iso(row.end_time),
            "source_type": row.source_type, "source_device": row.source_device, "synthetic_demo": row.synthetic_demo}
def _sleep_dict(db, row, include_stages=False):
    payload = {"id": row.id, "patient_id": row.patient_id, "start_time": _iso(row.start_time), "end_time": _iso(row.end_time),
               "source_type": row.source_type, "source_device": row.source_device, "acquisition_method": row.acquisition_method,
               "status": row.status, "sync_timestamp": _iso(row.sync_timestamp), "patient_confirmed": row.patient_confirmed,
               "metadata": row.metadata_json or {}, "synthetic_demo": row.synthetic_demo}
    if include_stages:
        payload["stages"] = [_stage_dict(x) for x in db.scalars(select(SleepStage).where(SleepStage.session_id == row.id).order_by(SleepStage.start_time)).all()]
    return payload
def _latest_observations(db, patient_id, source_type=None):
    query = select(HealthObservation).where(HealthObservation.patient_id == patient_id)
    rows = list(db.scalars(query.order_by(HealthObservation.observed_at.desc())).all())
    result = {}
    for row in rows:
        if row.metric_type in result:
            continue
        # Manual/medical readings remain visible across source tabs; their provenance is never relabelled.
        if source_type and row.source_type not in (source_type, "MEDICAL_DEVICE", "MANUAL"):
            continue
        result[row.metric_type] = _observation_dict(row)
    return result
def _latest_sleep(db, patient_id, source_type=None):
    query = select(SleepSession).where(SleepSession.patient_id == patient_id)
    rows = list(db.scalars(query.order_by(SleepSession.end_time.desc())).all())
    for row in rows:
        if not source_type or row.source_type == source_type:
            return _sleep_dict(db, row)
    return None
def _health_pulse_encounters(db, patient_id):
    appointment_ids = [x.id for x in db.scalars(select(Appointment).where(Appointment.patient_id == patient_id)).all()]
    consultation_ids = [x.id for x in db.scalars(select(Consultation).where(Consultation.patient_id == patient_id)).all()]
    return set(appointment_ids + consultation_ids)
def _require_health_pulse_sharing(db, patient_id):
    encounters = _health_pulse_encounters(db, patient_id)
    consent = db.scalar(select(HealthPulseConsent).where(HealthPulseConsent.patient_id == patient_id,
        HealthPulseConsent.encounter_id.in_(encounters), HealthPulseConsent.shared == True).order_by(HealthPulseConsent.decided_at.desc())) if encounters else None
    if not consent:
        raise HTTPException(status_code=403, detail="Health Pulse has not been shared with this consultation.")
    return consent

def preconsultation_context(db, patient_id):
    """Read the existing longitudinal record for patient-confirmable questions."""
    return {
        "conditions": db.get(Patient, patient_id).chronic_conditions or [],
        "medications": records(db, MedicationAssertion, patient_id),
        "reports": records(db, Report, patient_id),
        "vitals": records(db, Vital, patient_id),
        "visits": records(db, Visit, patient_id),
    }

def _require_record(db, model, record_id):
    record = db.get(model, record_id)
    if not record:
        raise HTTPException(status_code=404, detail="Record not found")
    return record

def _require_published(db, user, prescription):
    if user.role != "DOCTOR":
        c = db.get(Consultation, prescription.consultation_id)
        if prescription.status != "FINALIZED" or not c or c.status != "COMPLETED":
            raise HTTPException(status_code=404, detail="Finalized record not available")

def _validate_final_record(db, c):
    if c.status != "IN_PROGRESS":
        raise HTTPException(status_code=409, detail="Consultation is locked")
    if c.consent == "CONSENT_PENDING":
        raise HTTPException(status_code=409, detail="Resolve the recording consent decision first")
    if not c.confirmed_clinical_summary:
        raise HTTPException(status_code=409, detail="Save a doctor-reviewed clinical summary before finalization")
    rx = db.scalar(select(Prescription).where(Prescription.consultation_id == c.id))
    if not rx or not rx.clinical_assessment:
        raise HTTPException(status_code=409, detail="Enter the doctor clinical assessment before finalization")
def audit(db, consultation, event_type, payload=None):
    db.add(ConsultationAuditEvent(id=str(uuid4()),consultation_id=consultation.id,patient_id=consultation.patient_id,event_type=event_type,payload=payload or {}))

@router.post("/consultations/{consultation_id}/finalize")
def finalize_encounter(consultation_id: str, body: AttestationRequest, db: Session = Depends(get_db), user=Depends(require_roles("DOCTOR"))):
    c = _require_record(db, Consultation, consultation_id)
    authorize_patient(db, user, c.patient_id)
    _validate_final_record(db, c)
    if not body.attested:
        raise HTTPException(status_code=422, detail="Explicit doctor attestation required")
    rx = db.scalar(select(Prescription).where(Prescription.consultation_id == c.id))
    now = datetime.utcnow()
    rx.status = "FINALIZED"
    rx.finalized_at = rx.finalized_at or now
    c.status = "COMPLETED"
    c.completed_at = c.updated_at = now
    v = db.get(Visit, f"v-{c.id}")
    if v:
        v.payload = {**v.payload, "status": "COMPLETED", "finalizedAt": now.isoformat()}
    audit(db, c, "DOCTOR_ATTESTED", {"userId": user.id, "doctorId": user.doctor_id})
    audit(db, c, "PRESCRIPTION_FINALIZED", {"prescriptionId": rx.id})
    audit(db, c, "CONSULTATION_COMPLETED")

    db.commit()
    return consultation_dict(c)

@router.get("/patients/{patient_id}/clinical-context")
def relevant_context(patient_id: str, db: Session=Depends(get_db), user=Depends(require_roles("DOCTOR"))):
    authorize_patient(db, user, patient_id)
    from .relevance import prioritize
    p = db.get(Patient, patient_id)
    pre = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == patient_id, PreConsultation.status == "CONFIRMED"))
    concern = (pre.payload.get("reason") or pre.payload.get("concern") or "") if pre else ""
    conditions = prioritize(concern, p.chronic_conditions or [], lambda x: x)
    labs = prioritize(concern, records(db, Report, patient_id), lambda x: json.dumps(x))
    meds = prioritize(concern, records(db, MedicationAssertion, patient_id), lambda x: json.dumps(x))
    return {"concern": concern, "conditions": conditions, "reports": labs, "medications": meds,
            "explanation": "Keyword-based record prioritization for doctor review; no diagnosis inferred."}
def _parse_json_field(val, default):
    if val is None: return default
    if isinstance(val, (dict, list)): return val
    try: return json.loads(val)
    except Exception: return default

def consultation_dict(x):
    return {
        "id": x.id,
        "patient_id": x.patient_id,
        "doctor_id": x.doctor_id,
        "status": x.status,
        "consent": x.consent,
        "doctorNotes": getattr(x, "doctor_notes", "") or "",
        "structuredNotes": _parse_json_field(getattr(x, "structured_notes", None), {}),
        "confirmedClinicalSummary": _parse_json_field(getattr(x, "confirmed_clinical_summary", None), None),
        "recordingTranscript": _parse_json_field(getattr(x, "recording_transcript", None), None),
        "createdAt": x.created_at.isoformat(),
        "updatedAt": x.updated_at.isoformat(),
        "completedAt": x.completed_at.isoformat() if getattr(x, "completed_at", None) else None,
    }


def prescription_dict(db, x):
    return {
        "id": x.id,
        "patient_id": x.patient_id,
        "consultation_id": x.consultation_id,
        "doctor_id": x.doctor_id,
        "status": x.status,
        "created_at": x.created_at.isoformat(),
        "finalized_at": x.finalized_at.isoformat() if getattr(x, "finalized_at", None) else None,
        "clinical_assessment": _parse_json_field(getattr(x, "clinical_assessment", None), []),
        "investigations": _parse_json_field(getattr(x, "investigations", None), []),
        "doctor_instructions": getattr(x, "doctor_instructions", "") or "",
        "items": [
            {
                "id": i.id,
                "medicine": i.medicine,
                "strength": getattr(i, "strength", "") or "",
                "dose": i.dose,
                "frequency": i.frequency,
                "route": getattr(i, "route", "Oral") or "Oral",
                "duration": i.duration,
                "instructions": i.instructions,
                "quantity": getattr(i, "quantity", "") or ""
            } for i in db.scalars(select(PrescriptionItem).where(PrescriptionItem.prescription_id==x.id)).all()
        ]
    }
def draft_dict(x): return {"id":x.id,"patient_id":x.patient_id,"consultation_id":x.consultation_id,"provider":x.provider,"model":x.model,"prompt_version":x.prompt_version,"status":x.status,"original_content":json.loads(x.content),"reviewed_content":x.reviewed_content,"created_at":x.created_at.isoformat(),"updated_at":x.updated_at.isoformat(),"reviewed_at":x.reviewed_at.isoformat() if x.reviewed_at else None}

@router.get("/health")
def health(): return {"status":"ok","service":"sehat-saathi-api"}
@router.get("/ai/config-status")
def ai_config_status(user=Depends(current_user)):
    status = safe_config_status()
    return {k: status[k] for k in ("provider", "gemini_configured", "model")}
@router.post("/auth/login")
def login(body:LoginRequest, db:Session=Depends(get_db)):
    user=db.scalar(select(User).where(User.email==body.email.lower()))
    if not user: raise HTTPException(status_code=401,detail="Invalid email or password")
    verified, upgraded_hash = verify_and_update_password(body.password, user.password_hash)
    if not verified: raise HTTPException(status_code=401,detail="Invalid email or password")
    if upgraded_hash:
        user.password_hash = upgraded_hash
        db.commit()
    return {"access_token":issue(user),"token_type":"bearer","user":user_dict(user)}
@router.post("/auth/logout")
def logout(user=Depends(current_user)): return {"status":"ok"} # JWT is discarded client-side; server still validates expiry.
@router.get("/auth/me")
def me(user=Depends(current_user)): return user_dict(user)

@router.get("/patients/{patient_id}")
def patient(patient_id:str, db:Session=Depends(get_db), user=Depends(current_user)):
    authorize_patient(db,user,patient_id); p=db.get(Patient,patient_id); return {"id":p.id,"name":p.name,"dob":p.dob,"gender":p.gender,"uhid":p.uhid,"chronicConditions":p.chronic_conditions,"allergies":p.allergies}
@router.get("/patients/{patient_id}/visits")
def visits(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    authorize_patient(db,user,patient_id)
    items = records(db,Visit,patient_id)
    return items if user.role == "DOCTOR" else [v for v in items if v.get("status") != "IN_PROGRESS"]
@router.get("/patients/{patient_id}/reports")
def reports(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)): authorize_patient(db,user,patient_id);return records(db,Report,patient_id)
@router.get("/patients/{patient_id}/medications")
def medications(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)): authorize_patient(db,user,patient_id);return records(db,MedicationAssertion,patient_id)
@router.get("/patients/{patient_id}/vitals")
def vitals(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)): authorize_patient(db,user,patient_id);return records(db,Vital,patient_id)


@router.get("/patients/{patient_id}/health-pulse/sources")
def health_pulse_sources(patient_id: str, db: Session = Depends(get_db), user=Depends(current_user)):
    authorize_patient(db, user, patient_id, require_arrival=user.role == "DOCTOR")
    if user.role == "DOCTOR": _require_health_pulse_sharing(db, patient_id)
    observations = list(db.scalars(select(HealthObservation).where(HealthObservation.patient_id == patient_id)).all())
    sessions = list(db.scalars(select(SleepSession).where(SleepSession.patient_id == patient_id)).all())
    available = {x.source_type for x in observations} | {x.source_type for x in sessions}
    return {"sources": [
        {"source_type": "WEARABLE", "label": "Fitness Band", "available": "WEARABLE" in available,
         "metrics": sorted({x.metric_type for x in observations if x.source_type == "WEARABLE"} | ({"SLEEP"} if any(x.source_type == "WEARABLE" for x in sessions) else set()))},
        {"source_type": "PHONE", "label": "Phone", "available": "PHONE" in available,
         "metrics": sorted({x.metric_type for x in observations if x.source_type == "PHONE"} | ({"SLEEP"} if any(x.source_type == "PHONE" for x in sessions) else set()))}
    ]}


@router.get("/patients/{patient_id}/health-pulse")
def health_pulse_overview(patient_id: str, source_type: str | None = None, db: Session = Depends(get_db), user=Depends(current_user)):
    authorize_patient(db, user, patient_id, require_arrival=user.role == "DOCTOR")
    if user.role == "DOCTOR": _require_health_pulse_sharing(db, patient_id)
    if source_type and source_type not in ("WEARABLE", "PHONE"):
        raise HTTPException(status_code=422, detail="Unsupported Health Pulse source.")
    latest = _latest_observations(db, patient_id, source_type)
    sleep = _latest_sleep(db, patient_id, source_type)
    return {"patient_id": patient_id, "active_source": source_type, "measurements": [latest[x] for x in HEALTH_METRICS if x in latest],
            "sleep": sleep, "synthetic_demo": any(x["synthetic_demo"] for x in latest.values()) or bool(sleep and sleep["synthetic_demo"])}


@router.get("/patients/{patient_id}/health-pulse/history")
def health_pulse_history(patient_id: str, metric_type: str, days: int = 7, source_type: str | None = None, db: Session = Depends(get_db), user=Depends(current_user)):
    authorize_patient(db, user, patient_id, require_arrival=user.role == "DOCTOR")
    if user.role == "DOCTOR": _require_health_pulse_sharing(db, patient_id)
    if metric_type not in HEALTH_METRICS or days not in (1, 7, 30):
        raise HTTPException(status_code=422, detail="Use a supported metric and Today, 7 Days, or 30 Days range.")
    query = select(HealthObservation).where(HealthObservation.patient_id == patient_id, HealthObservation.metric_type == metric_type)
    if source_type:
        query = query.where(HealthObservation.source_type == source_type)
    rows = list(db.scalars(query.order_by(HealthObservation.observed_at.desc())).all())
    # Relative-to-latest keeps deterministic demo data stable without pretending it is live telemetry.
    if rows:
        anchor = rows[0].observed_at
        rows = [x for x in rows if x.observed_at >= anchor - timedelta(days=days)]
    return {"patient_id": patient_id, "metric_type": metric_type, "days": days, "source_type": source_type,
            "observations": [_observation_dict(x) for x in reversed(rows)]}


@router.get("/patients/{patient_id}/health-pulse/sleep/{session_id}")
def health_pulse_sleep_session(patient_id: str, session_id: str, db: Session = Depends(get_db), user=Depends(current_user)):
    authorize_patient(db, user, patient_id, require_arrival=user.role == "DOCTOR")
    if user.role == "DOCTOR": _require_health_pulse_sharing(db, patient_id)
    session = db.get(SleepSession, session_id)
    if not session or session.patient_id != patient_id:
        raise HTTPException(status_code=404, detail="Sleep session not found")
    return _sleep_dict(db, session, include_stages=True)


@router.post("/patients/{patient_id}/health-pulse/observations")
def add_health_observation(patient_id: str, body: HealthObservationCreateRequest, db: Session = Depends(get_db), user=Depends(require_roles("PATIENT", "CAREGIVER"))):
    authorize_patient(db, user, patient_id)
    row = HealthObservation(id=f"hp-{uuid4().hex}", patient_id=patient_id, metric_type=body.metric_type, value=body.value,
        unit=body.unit, observed_at=body.timestamp, source_type=body.source_type, source_device=body.source_device,
        acquisition_method=body.acquisition_method, status=body.status, sync_timestamp=datetime.utcnow() if body.status == "SYNCED" else None,
        patient_confirmed=body.patient_confirmed, metadata_json=body.metadata, synthetic_demo=False)
    db.add(row); db.commit()
    return _observation_dict(row)


@router.get("/patients/{patient_id}/health-pulse/consent")
def health_pulse_consent(patient_id: str, encounter_id: str, db: Session = Depends(get_db), user=Depends(current_user)):
    authorize_patient(db, user, patient_id, require_arrival=user.role == "DOCTOR")
    row = db.scalar(select(HealthPulseConsent).where(HealthPulseConsent.patient_id == patient_id, HealthPulseConsent.encounter_id == encounter_id))
    return {"patient_id": patient_id, "encounter_id": encounter_id, "shared": bool(row and row.shared), "decided_at": _iso(row.decided_at) if row else None}


@router.put("/patients/{patient_id}/health-pulse/consent")
def set_health_pulse_consent(patient_id: str, body: HealthPulseConsentRequest, db: Session = Depends(get_db), user=Depends(require_roles("PATIENT", "CAREGIVER"))):
    authorize_patient(db, user, patient_id)
    if body.encounter_id not in _health_pulse_encounters(db, patient_id):
        raise HTTPException(status_code=404, detail="Consultation or appointment not found")
    row = db.scalar(select(HealthPulseConsent).where(HealthPulseConsent.patient_id == patient_id, HealthPulseConsent.encounter_id == body.encounter_id))
    if not row:
        row = HealthPulseConsent(id=f"hpc-{uuid4().hex}", patient_id=patient_id, encounter_id=body.encounter_id, shared=body.shared, decided_by=user.id)
        db.add(row)
    else:
        row.shared = body.shared; row.decided_at = datetime.utcnow(); row.decided_by = user.id
    db.commit()
    return {"patient_id": patient_id, "encounter_id": body.encounter_id, "shared": row.shared, "decided_at": _iso(row.decided_at)}


@router.get("/patients/{patient_id}/health-pulse/clinical-context")
def health_pulse_clinical_context(patient_id: str, db: Session = Depends(get_db), user=Depends(require_roles("DOCTOR"))):
    authorize_patient(db, user, patient_id, require_arrival=True)
    consent = _require_health_pulse_sharing(db, patient_id)
    latest = _latest_observations(db, patient_id)
    sleep = _latest_sleep(db, patient_id)
    all_observation_sources = set(db.scalars(select(HealthObservation.source_type).where(HealthObservation.patient_id == patient_id)).all())
    all_sleep_sources = set(db.scalars(select(SleepSession.source_type).where(SleepSession.patient_id == patient_id)).all())
    source_labels = sorted(all_observation_sources | all_sleep_sources)
    return {"patient_id": patient_id, "consent": {"encounter_id": consent.encounter_id, "shared": True, "decided_at": _iso(consent.decided_at)},
            "measurements": [latest[x] for x in HEALTH_METRICS if x in latest], "sleep": sleep,
            "sources": source_labels, "clinical_note": "Observed context only. Requires clinical interpretation."}
@router.get("/patients/{patient_id}/appointments")
def appointments(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)): authorize_patient(db,user,patient_id);return records(db,Appointment,patient_id)
@router.get("/patients/{patient_id}/prescriptions")
def patient_prescriptions(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    authorize_patient(db,user,patient_id)
    rows = db.scalars(select(Prescription).where(Prescription.patient_id==patient_id)).all()
    if user.role != "DOCTOR":
        rows = [x for x in rows if x.status == "FINALIZED" and (c := db.get(Consultation, x.consultation_id)) and c.status == "COMPLETED"]
    return [prescription_dict(db,x) for x in rows]
@router.get("/reference/doctors")
def doctor_references(db:Session=Depends(get_db),user=Depends(current_user)):
    return [{"id":x.id,"name":x.name,"specialty":x.specialty,"hospital_id":x.hospital_id} for x in db.scalars(select(Doctor)).all()]
@router.get("/reference/hospitals")
def hospital_references(db:Session=Depends(get_db),user=Depends(current_user)):
    return [{"id":x.id,"name":x.name,"location":x.location} for x in db.scalars(select(Hospital)).all()]
@router.get("/patients/{patient_id}/reconciliation")
def reconciliation(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    authorize_patient(db,user,patient_id);return reconciliation_records(db,patient_id)
@router.get("/patients/{patient_id}/preconsultation")
def get_preconsultation(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    authorize_patient(db,user,patient_id)
    x=db.scalar(select(PreConsultation).where(PreConsultation.patient_id==patient_id))
    if not x or (user.role == "DOCTOR" and x.status != "CONFIRMED"):
        return None
    return {"id":x.id,"status":x.status,"payload":x.payload,"confirmedAt":x.confirmed_at.isoformat() if x.confirmed_at else None}
@router.post("/patients/{patient_id}/preconsultation")
@router.put("/patients/{patient_id}/preconsultation")
def save_preconsultation(patient_id:str,body:PreconsultationRequest,db:Session=Depends(get_db),user=Depends(require_roles("PATIENT","CAREGIVER"))):
    if body.status != "DRAFT": raise HTTPException(status_code=422,detail="Save as a draft, then explicitly confirm the reviewed intake")
    authorize_patient(db,user,patient_id);x=db.scalar(select(PreConsultation).where(PreConsultation.patient_id==patient_id))
    if not x:x=PreConsultation(id=f"pre-{patient_id}",patient_id=patient_id,payload=body.payload);db.add(x)
    else:x.payload=body.payload
    x.status="DRAFT";x.confirmed_at=None
    db.commit();return {"id":x.id,"status":x.status,"payload":x.payload,"confirmedAt":x.confirmed_at.isoformat() if x.confirmed_at else None}
@router.post("/patients/{patient_id}/preconsultation/confirm")
def confirm_preconsultation(patient_id:str,db:Session=Depends(get_db),user=Depends(require_roles("PATIENT","CAREGIVER"))):
    authorize_patient(db,user,patient_id);x=db.scalar(select(PreConsultation).where(PreConsultation.patient_id==patient_id));
    if not x: raise HTTPException(status_code=404,detail="No pre-consultation draft exists")
    if not str((x.payload or {}).get("reason") or (x.payload or {}).get("concern") or "").strip():
        raise HTTPException(status_code=422,detail="Record and review the current concern before confirmation")
    x.status="CONFIRMED";x.confirmed_at=datetime.utcnow();regenerate_reconciliation(db,patient_id);db.commit();return {"id":x.id,"status":x.status,"confirmedAt":x.confirmed_at.isoformat()}

# --- Adaptive Pre-Consultation Conversation Endpoints ---
@router.post("/preconsultation/start")
def start_preconsultation_conversation(body: PreconsultationStartRequest = None, db: Session = Depends(get_db), user = Depends(require_roles("PATIENT","CAREGIVER"))):
    pid = (body.patient_id if body and body.patient_id else None) or user.patient_id or "p-ramesh"
    authorize_patient(db, user, pid)
    p = db.get(Patient, pid)
    if not p: raise HTTPException(status_code=404, detail="Patient not found")

    conv_id = f"conv-{pid}-{uuid4().hex}"
    mode = "PREFILLED" if (body and body.mode == "PREFILLED") else "FRESH"
    context = preconsultation_context(db, pid) if mode == "PREFILLED" else {}
    init_q = plan_initial_question({"id": p.id, "name": p.name, "chronic_conditions": p.chronic_conditions, "allergies": p.allergies}, context=context, mode=mode)
    turns = [{
        "id": "t-0",
        "role": "assistant",
        "question_id": init_q["question_id"],
        "text": init_q["question_text"],
        "options": init_q.get("options", []),
        "timestamp": datetime.utcnow().isoformat()
    }]

    x = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == pid).with_for_update())
    if x and x.status == "CONFIRMED" and not (body and body.restart):
        raise HTTPException(status_code=409, detail="This intake is confirmed. Review it or explicitly start a new draft.")
    if not x:
        x = PreConsultation(
            id=f"pre-{pid}",
            patient_id=pid,
            status="DRAFT",
            payload={"conversation_id": conv_id, "turns": turns, "current_question": init_q, "summary": {}, "questionnaire_mode": mode}
        )
        db.add(x)
    else:
        x.payload = {"conversation_id":conv_id,"turns":turns,"current_question":init_q,"summary":{},"status":"IN_PROGRESS","questionnaire_mode":mode}
        x.status = "DRAFT"
        x.confirmed_at = None
        flag_modified(x, "payload")

    db.commit()
    return {
        "conversation_id": conv_id,
        "patient_id": pid,
        "status": "IN_PROGRESS",
        "questionnaire_mode": mode,
        "current_question": init_q,
        "turns": turns
    }


@router.post("/preconsultation/demo")
def load_golden_demo_preconsultation(
    db: Session = Depends(get_db), user = Depends(require_roles("PATIENT", "CAREGIVER"))
):
    """Persist the rich synthetic demo intake through the ordinary intake record.

    This is intentionally a local-demo convenience, not a clinical inference
    route. The patient can inspect the generated review and explicitly share
    it through the unchanged submit endpoint.
    """
    pid = user.patient_id or "p-ramesh"
    authorize_patient(db, user, pid)
    patient = db.get(Patient, pid)
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")

    conversation_id = f"golden-demo-{pid}-{uuid4().hex}"
    summary = golden_summary()
    payload = {
        "conversation_id": conversation_id,
        "turns": golden_turns(),
        "current_question": None,
        "summary": summary,
        "reason": GOLDEN_CONCERN,
        "status": "READY_FOR_REVIEW",
        "questionnaire_mode": "PREFILLED_DEMO",
        "synthetic_demo": True,
        "updatedAt": datetime.utcnow().isoformat(),
    }
    record = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == pid))
    if not record:
        record = PreConsultation(id=f"pre-{pid}", patient_id=pid, payload=payload, status="DRAFT")
        db.add(record)
    else:
        record.payload = payload
        record.status = "DRAFT"
        record.confirmed_at = None
        flag_modified(record, "payload")
    db.commit()
    return {
        "conversation_id": conversation_id,
        "patient_id": pid,
        "status": "READY_FOR_REVIEW",
        "questionnaire_mode": "PREFILLED_DEMO",
        "current_question": None,
        "turns": payload["turns"],
        "summary_so_far": summary,
        "synthetic_demo": True,
    }

def _is_other_trigger(text: str | None) -> bool:
    if not text:
        return False
    norm = " ".join(str(text).strip().lower().split())
    return (
        norm in (
            "other",
            "other / write your answer",
            "other/write your answer",
            "write your answer",
            "other...",
            "other / write answer",
            "write your answer...",
            "other / write your answer...",
        )
        or norm.startswith("other /")
        or norm.startswith("other/")
        or norm.startswith("write your answer")
    )

@router.post("/preconsultation/{conversation_id}/message")
def preconsultation_conversation_message(conversation_id: str, body: PreconsultationMessageRequest, db: Session = Depends(get_db), user = Depends(require_roles("PATIENT","CAREGIVER"))):
    pid = user.patient_id or "p-ramesh"
    authorize_patient(db, user, pid)
    x = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == pid))
    if not x: raise HTTPException(status_code=404, detail="Preconsultation not found")
    if (x.payload or {}).get("conversation_id") != conversation_id:
        raise HTTPException(status_code=409,detail="This conversation has been replaced. Reload your current draft.")
    if x.status == "CONFIRMED":
        raise HTTPException(status_code=409,detail="Start a new draft before changing a confirmed intake")
    p = db.get(Patient, pid)

    # BACKEND RULE: "Other / Write your answer" is an interaction trigger, NOT a clinical answer.
    if _is_other_trigger(body.answer):
        raise HTTPException(
            status_code=422,
            detail="'Other / Write your answer' is an interaction trigger and cannot be accepted as a clinical answer. Please provide the patient's actual written text."
        )

    payload = x.payload or {}
    turns = payload.get("turns", [])

    patient_turn = {
        "id": f"t-{len(turns)}",
        "role": "user",
        "question_id": body.question_id,
        "text": body.answer,
        "selected_option": body.option_selected,
        "source": body.source,
        "document_data": body.document_data,
        "timestamp": datetime.utcnow().isoformat()
    }
    turns.append(patient_turn)

    mode = payload.get("questionnaire_mode", "FRESH")
    next_q, summary, status = plan_next_question(
        patient={"id": p.id, "name": p.name, "chronic_conditions": p.chronic_conditions, "allergies": p.allergies},
        turns=turns,
        context=preconsultation_context(db, pid) if mode == "PREFILLED" else None
    )

    if next_q:
        turns.append({
            "id": f"t-{len(turns)}",
            "role": "assistant",
            "question_id": next_q["question_id"],
            "text": next_q["question_text"],
            "options": next_q.get("options", []),
            "timestamp": datetime.utcnow().isoformat()
        })
        payload["current_question"] = next_q
    else:
        payload["current_question"] = None

    payload["turns"] = turns
    payload["summary"] = summary
    payload["status"] = status
    x.payload = payload
    flag_modified(x, "payload")
    db.commit()

    return {
        "status": status,
        "conversation_id": conversation_id,
        "next_question": next_q,
        "summary_so_far": summary,
        "turns": turns
    }

@router.get("/preconsultation/active")
def get_active_preconsultation_conversation(db: Session = Depends(get_db), user = Depends(require_roles("PATIENT","CAREGIVER"))):
    pid = user.patient_id or "p-ramesh"
    authorize_patient(db, user, pid)
    x = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == pid))
    p = db.get(Patient, pid)
    if not x or not x.payload:
        init_q = plan_initial_question({"id": p.id, "name": p.name, "chronic_conditions": p.chronic_conditions, "allergies": p.allergies}) if p else {}
        return {"status": "NOT_STARTED", "current_question": init_q, "turns": []}

    payload = x.payload or {}
    return {
        "id": x.id,
        # A draft may have completed its questions and be ready for patient
        # review; preserve that conversational state across a browser reload.
        "status": x.status if x.status == "CONFIRMED" else payload.get("status", x.status),
        "conversation_id": payload.get("conversation_id"),
        "turns": payload.get("turns", []),
        "current_question": payload.get("current_question"),
        "summary": payload.get("summary") or (payload if x.status == "CONFIRMED" else {}),
        "questionnaire_mode": payload.get("questionnaire_mode"),
        "synthetic_demo": bool(payload.get("synthetic_demo")),
        "confirmedAt": x.confirmed_at.isoformat() if x.confirmed_at else None
    }

@router.post("/preconsultation/{conversation_id}/submit")
def submit_preconsultation_conversation(conversation_id: str, body: PreconsultationSubmitRequest = None, db: Session = Depends(get_db), user = Depends(require_roles("PATIENT","CAREGIVER"))):
    pid = user.patient_id or "p-ramesh"
    authorize_patient(db, user, pid)
    x = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == pid))
    if not x: raise HTTPException(status_code=404, detail="Preconsultation not found")

    payload = x.payload or {}
    if payload.get("conversation_id") != conversation_id:
        raise HTTPException(status_code=409, detail="This conversation has been replaced. Reload your current draft.")
    summary = (body.summary if body and body.summary else None) or payload.get("summary") or {}
    concern = str(summary.get("reason") or summary.get("concern") or "").strip()
    if not concern:
        raise HTTPException(status_code=422,detail="Record and review the current concern before confirmation")

    payload["summary"] = summary
    payload["reason"] = concern
    payload["confirmedSummary"] = summary
    payload["status"] = "CONFIRMED"
    payload["updatedAt"] = datetime.utcnow().isoformat()

    x.payload = payload
    x.status = "CONFIRMED"
    x.confirmed_at = datetime.utcnow()
    flag_modified(x, "payload")

    regenerate_reconciliation(db, pid)
    db.commit()

    return {
        "id": x.id,
        "status": x.status,
        "confirmedAt": x.confirmed_at.isoformat(),
        "summary": summary
    }

@router.post("/patients/{patient_id}/reconciliation/refresh")
def refresh_reconciliation(patient_id:str,db:Session=Depends(get_db),user=Depends(require_roles("PATIENT","CAREGIVER","DOCTOR"))):
    authorize_patient(db,user,patient_id)
    intake=db.scalar(select(PreConsultation).where(PreConsultation.patient_id==patient_id))
    if not intake or intake.status!="CONFIRMED": raise HTTPException(status_code=409,detail="A confirmed pre-consultation is required before reconciliation can be generated")
    result=regenerate_reconciliation(db,patient_id);db.commit();return result

@router.post("/patients/{patient_id}/reconciliation/{reconciliation_id}/acknowledge")
def acknowledge_reconciliation_item(patient_id:str,reconciliation_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    authorize_patient(db,user,patient_id)
    try: result=acknowledge_reconciliation(db,patient_id,reconciliation_id,user.id)
    except KeyError: raise HTTPException(status_code=404,detail="Reconciliation item not found")
    db.commit();return result

@router.get("/doctor/queue")
def queue(db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    # Demo registration names are synthetic. Physical mode keeps the existing
    # arrival gate and never includes clinical concerns in the queue response.
    result = []
    for a in db.scalars(select(Appointment)):
        if a.payload.get("doctorId") != user.doctor_id:
            continue
        arrival = _presence_read(a.patient_id, db, doctor_id=user.doctor_id)
        verified = bool(arrival and arrival["doctor_id"] == user.doctor_id)
        p = db.get(Patient, a.patient_id)
        result.append({"id": a.id, "patient_id": a.patient_id, "patientId": a.patient_id,
                       **{k: a.payload.get(k) for k in ("token", "time", "date", "department", "doctorId", "hospitalId")},
                       "arrivalVerified": verified,
                       "patientName": p.name if p and (verified or _demo_mode_enabled()) else None,
                       "uhid": p.uhid if p and (verified or _demo_mode_enabled()) else None})
    return result
@router.post("/patients/{patient_id}/consultations")
def start_consultation(patient_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    authorize_patient(db,user,patient_id)
    x=db.scalar(select(Consultation).where(Consultation.patient_id==patient_id,Consultation.status=="IN_PROGRESS"))
    if x:
        return consultation_dict(x)
    new_c=Consultation(id=f"consult-{patient_id}-{uuid4().hex[:8]}",patient_id=patient_id,doctor_id=user.doctor_id)
    db.add(new_c)
    try:
        audit(db,new_c,"CONSULTATION_STARTED")
        db.commit()
        return consultation_dict(new_c)
    except IntegrityError:
        db.rollback()
        existing=db.scalar(select(Consultation).where(Consultation.patient_id==patient_id,Consultation.status=="IN_PROGRESS"))
        if existing:
            return consultation_dict(existing)
        raise HTTPException(status_code=409,detail="Consultation creation conflict")

@router.get("/patients/{patient_id}/consultations")
def consultations(patient_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    authorize_patient(db,user,patient_id)
    rows = db.scalars(select(Consultation).where(Consultation.patient_id==patient_id)).all()
    return [consultation_dict(x) for x in rows if user.role == "DOCTOR" or x.status == "COMPLETED"]
@router.get("/consultations/{consultation_id}")
def get_consultation(consultation_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    x=db.get(Consultation,consultation_id)
    if not x:raise HTTPException(status_code=404,detail="Consultation not found")
    authorize_patient(db,user,x.patient_id)
    if user.role != "DOCTOR" and x.status != "COMPLETED":
        raise HTTPException(status_code=404, detail="Finalized consultation not available")
    return consultation_dict(x)
@router.post("/consultations/{consultation_id}/consent")
def consent(consultation_id:str,body:ConsentRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    x=_require_record(db,Consultation,consultation_id);authorize_patient(db,user,x.patient_id)
    if x.status!="IN_PROGRESS" or body.consent not in ("CONSENT_GRANTED","CONSENT_DECLINED"):raise HTTPException(status_code=409,detail="Consultation is locked or consent is invalid")
    x.consent=body.consent;x.updated_at=datetime.utcnow();audit(db,x,body.consent);db.commit();return consultation_dict(x)
@router.post("/consultations/{consultation_id}/notes")
def notes(consultation_id:str,body:NotesRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    x=_require_record(db,Consultation,consultation_id);authorize_patient(db,user,x.patient_id)
    if x.status!="IN_PROGRESS":raise HTTPException(status_code=409,detail="Consultation is complete; notes are locked")
    x.doctor_notes=body.notes or x.doctor_notes or ""
    if body.structured_notes:
        x.structured_notes=body.structured_notes
        if not body.notes:
            s = body.structured_notes
            parts = []
            if s.get("chief_concern"): parts.append(f"Chief Concern: {s['chief_concern']}")
            if s.get("history_notes"): parts.append(f"History / Conversation: {s['history_notes']}")
            if s.get("relevant_findings"): parts.append(f"Relevant Findings: {s['relevant_findings']}")
            if s.get("additional_observations"): parts.append(f"Additional Observations: {s['additional_observations']}")
            if parts: x.doctor_notes = "\n".join(parts)
    x.updated_at=datetime.utcnow()
    audit(db,x,"DOCTOR_NOTE_UPDATED",{"hasStructured":bool(body.structured_notes)})
    db.commit();return consultation_dict(x)

@router.post("/consultations/{consultation_id}/clinical-summary")
def confirm_clinical_summary(consultation_id:str,body:ClinicalSummaryConfirmRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    x=_require_record(db, Consultation, consultation_id);authorize_patient(db,user,x.patient_id)
    if x.status != "IN_PROGRESS":
        raise HTTPException(status_code=409, detail="Completed consultation is locked")
    if not body.summary.strip():
        raise HTTPException(status_code=422, detail="Enter a doctor-reviewed clinical summary")
    now_iso = datetime.utcnow().isoformat()
    summary_data = {
        "summary": body.summary,
        "history_points": body.history_points,
        "doctor_observations": body.doctor_observations,
        "confirmed_at": now_iso,
        "confirmed_by": user.id,
        "status": "CONFIRMED"
    }
    x.confirmed_clinical_summary = summary_data
    x.updated_at = datetime.utcnow()
    audit(db, x, "CLINICAL_SUMMARY_CONFIRMED", {"summary": body.summary[:200], "doctorId": x.doctor_id, "userId": user.id})

    # Record into Visit for longitudinal medical history
    visit_id = f"v-{x.id}"
    v = db.get(Visit, visit_id)
    v_payload = {
        "date": x.created_at.strftime("%Y-%m-%d"),
        "reason": body.summary[:80] or "Doctor Consultation",
        "hospitalId": "h-kangra",
        "doctorId": x.doctor_id or user.doctor_id,
        "status": "COMPLETED" if x.status == "COMPLETED" else "IN_PROGRESS",
        "consultationId": x.id,
        "clinicalSummaryAvailable": True,
        "confirmedClinicalSummary": summary_data,
        "sourceIds": []
    }
    if not v:
        db.add(Visit(id=visit_id, patient_id=x.patient_id, payload=v_payload))
    else:
        v.payload = {**v.payload, **v_payload}

    db.commit()
    return consultation_dict(x)

@router.get("/consultations/{consultation_id}/clinical-summary")
def get_clinical_summary(consultation_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    x=db.get(Consultation,consultation_id)
    if not x: raise HTTPException(status_code=404, detail="Consultation not found")
    authorize_patient(db,user,x.patient_id)
    if user.role != "DOCTOR" and x.status != "COMPLETED":
        raise HTTPException(status_code=404, detail="Finalized summary not available")
    return _parse_json_field(getattr(x, "confirmed_clinical_summary", None), None)

@router.post("/consultations/{consultation_id}/complete")
def complete(consultation_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    x=_require_record(db,Consultation,consultation_id);authorize_patient(db,user,x.patient_id)
    if x.status!="IN_PROGRESS":raise HTTPException(status_code=409,detail="Consultation is already complete")
    _validate_final_record(db, x)
    rx = db.scalar(select(Prescription).where(Prescription.consultation_id == x.id))
    if not rx or rx.status != "FINALIZED":
        raise HTTPException(status_code=409, detail="Finalize and attest the clinical orders first")
    x.status="COMPLETED"
    x.completed_at=datetime.utcnow()
    x.updated_at=datetime.utcnow()
    audit(db,x,"CONSULTATION_COMPLETED")

    # Update Visit status if exists
    visit_id = f"v-{x.id}"
    v = db.get(Visit, visit_id)
    if v and isinstance(v.payload, dict):
        v.payload = {**v.payload, "status": "COMPLETED"}

    db.commit();return consultation_dict(x)
@router.get("/consultations/{consultation_id}/audit")
def consult_audit(consultation_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    x=_require_record(db,Consultation,consultation_id);authorize_patient(db,user,x.patient_id);return [{"type":a.event_type,"at":a.created_at.isoformat(),"patientId":a.patient_id,"doctorId":x.doctor_id,"metadata":a.payload} for a in db.scalars(select(ConsultationAuditEvent).where(ConsultationAuditEvent.consultation_id==consultation_id)).all()]
def _medication_item_key(medicine, strength="", dose=""):
    # Mirrors the frontend's medicationIdentity/extractNormalizedStrength so
    # "Metformin 500 mg" and "Metformin" + strength "500mg" dedupe together.
    identity = re.sub(r"[^a-z0-9]+", "", re.sub(
        r"\b(tablet|tablets|tab|tabs|capsule|capsules|cap|caps)\b", " ",
        re.sub(r"\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b", " ", str(medicine or "").lower())))
    normalized_strength = ""
    for value in (strength, dose, medicine):
        match = re.search(r"\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b", str(value or ""), re.I)
        if match:
            normalized_strength = re.sub(r"\s+", "", match.group(0).lower())
            break
    return (identity, normalized_strength)

def _dedupe_prescription_items(db, prescription):
    # Self-heal drafts that accumulated duplicate medicine rows from
    # concurrent prefill paths; keep the earliest row per medicine+strength.
    if prescription.status != "DRAFT":
        return
    seen = set()
    removed = False
    for item in db.scalars(select(PrescriptionItem).where(PrescriptionItem.prescription_id == prescription.id)).all():
        key = _medication_item_key(item.medicine, getattr(item, "strength", ""), getattr(item, "dose", ""))
        if key[0] and key in seen:
            db.delete(item)
            removed = True
        else:
            seen.add(key)
    if removed:
        db.commit()

@router.post("/consultations/{consultation_id}/prescription")
def prescription(consultation_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    c=db.get(Consultation,consultation_id)
    if not c:raise HTTPException(status_code=404,detail="Consultation not found")
    authorize_patient(db,user,c.patient_id);x=db.scalar(select(Prescription).where(Prescription.consultation_id==consultation_id))
    if not x:
        try:
            x=Prescription(id=f"rx-{uuid4().hex[:10]}",consultation_id=c.id,patient_id=c.patient_id,doctor_id=user.doctor_id);db.add(x)
            audit(db,c,"PRESCRIPTION_CREATED",{"prescriptionId":x.id,"doctorId":user.doctor_id,"userId":user.id})
            db.commit()
        except IntegrityError:
            db.rollback()
            x=db.scalar(select(Prescription).where(Prescription.consultation_id==consultation_id))
    _dedupe_prescription_items(db, x)
    return prescription_dict(db,x)
@router.get("/consultations/{consultation_id}/prescription")
def get_consultation_prescription(consultation_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    c=db.get(Consultation,consultation_id)
    if not c:raise HTTPException(status_code=404,detail="Consultation not found")
    authorize_patient(db,user,c.patient_id)
    x=db.scalar(select(Prescription).where(Prescription.consultation_id==consultation_id))
    if not x:raise HTTPException(status_code=404,detail="Prescription not found")
    _require_published(db, user, x)
    return prescription_dict(db,x)
@router.get("/prescriptions/{prescription_id}")
def get_prescription(prescription_id:str,db:Session=Depends(get_db),user=Depends(current_user)):
    p=db.get(Prescription,prescription_id)
    if not p:raise HTTPException(status_code=404,detail="Prescription not found")
    authorize_patient(db,user,p.patient_id)
    _require_published(db, user, p)
    return prescription_dict(db,p)
@router.put("/prescriptions/{prescription_id}/draft")
def update_prescription_draft(prescription_id:str,body:PrescriptionDraftRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    p=db.get(Prescription,prescription_id)
    if not p:raise HTTPException(status_code=404,detail="Prescription not found")
    authorize_patient(db,user,p.patient_id)
    if p.status!="DRAFT":raise HTTPException(status_code=409,detail="Prescription is finalized")
    p.clinical_assessment=body.clinical_assessment
    p.investigations=body.investigations
    p.doctor_instructions=body.doctor_instructions
    db.commit()
    return prescription_dict(db,p)
@router.post("/prescriptions/{prescription_id}/items")
def prescription_item(prescription_id:str,body:PrescriptionItemRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    p=_require_record(db,Prescription,prescription_id);authorize_patient(db,user,p.patient_id)
    if p.status!="DRAFT":raise HTTPException(status_code=409,detail="Prescription is finalized")
    # Idempotent add: the same medicine+strength already on the draft is
    # returned instead of duplicated (concurrent prefill paths raced here).
    new_key = _medication_item_key(body.medicine, body.strength, body.dose)
    if new_key[0]:
        for existing in db.scalars(select(PrescriptionItem).where(PrescriptionItem.prescription_id==p.id)).all():
            if _medication_item_key(existing.medicine, getattr(existing, "strength", ""), getattr(existing, "dose", "")) == new_key:
                return {"id": existing.id, **{f: getattr(existing, f) for f in body.model_dump()}}
    x=PrescriptionItem(id=str(uuid4()),prescription_id=p.id,**body.model_dump());db.add(x)
    c=db.get(Consultation,p.consultation_id);audit(db,c,"PRESCRIPTION_ITEM_ADDED",{"prescriptionId":p.id,"prescriptionItemId":x.id,"doctorId":user.doctor_id,"userId":user.id})
    db.commit();return {"id":x.id,**body.model_dump()}
@router.put("/prescriptions/{prescription_id}/items/{item_id}")
def update_prescription_item(prescription_id:str,item_id:str,body:PrescriptionItemRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    p=_require_record(db,Prescription,prescription_id);authorize_patient(db,user,p.patient_id)
    if p.status!="DRAFT":raise HTTPException(status_code=409,detail="Prescription is finalized")
    item=db.get(PrescriptionItem,item_id)
    if not item or item.prescription_id!=p.id:raise HTTPException(status_code=404,detail="Prescription item not found")
    values=body.model_dump()
    for field,value in values.items():setattr(item,field,value)
    c=db.get(Consultation,p.consultation_id);audit(db,c,"PRESCRIPTION_ITEM_UPDATED",{"prescriptionId":p.id,"prescriptionItemId":item.id,"doctorId":user.doctor_id,"userId":user.id})
    db.commit();return {"id":item.id,**values}
@router.delete("/prescriptions/{prescription_id}/items/{item_id}")
def delete_prescription_item(prescription_id:str,item_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    p=db.get(Prescription,prescription_id)
    if not p:raise HTTPException(status_code=404,detail="Prescription not found")
    authorize_patient(db,user,p.patient_id)
    if p.status!="DRAFT":raise HTTPException(status_code=409,detail="Prescription is finalized")
    item=db.get(PrescriptionItem,item_id)
    if not item or item.prescription_id!=p.id:raise HTTPException(status_code=404,detail="Prescription item not found")
    db.delete(item)
    db.commit()
    return {"status":"ok","deleted_item_id":item_id}
@router.post("/prescriptions/{prescription_id}/finalize")
def finalize(prescription_id:str,body:AttestationRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    p=_require_record(db,Prescription,prescription_id);authorize_patient(db,user,p.patient_id)
    if p.status!="DRAFT":raise HTTPException(status_code=409,detail="Prescription is already finalized")
    c = _require_record(db, Consultation, p.consultation_id)
    _validate_final_record(db, c)
    if not body.attested:
        raise HTTPException(status_code=422, detail="Explicit doctor attestation required")
    audit(db,c,"DOCTOR_ATTESTED",{"userId":user.id,"doctorId":user.doctor_id})
    p.status="FINALIZED";p.finalized_at=datetime.utcnow();c=db.get(Consultation,p.consultation_id)
    audit(db,c,"PRESCRIPTION_FINALIZED",{"prescriptionId":p.id,"doctorId":user.doctor_id,"userId":user.id})

    db.commit();return {"id":p.id,"status":p.status}

@router.post("/ai/clinical-draft")
def generate_ai_draft(body:ClinicalDraftRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    consultation=db.get(Consultation,body.consultation_id)
    if not consultation or consultation.patient_id!=body.patient_id: raise HTTPException(status_code=404,detail="Consultation not found for this patient")
    authorize_patient(db,user,body.patient_id)
    if consultation.status != "IN_PROGRESS": raise HTTPException(status_code=409, detail="Completed consultation is locked")
    audit(db,consultation,"AI_DRAFT_GENERATION_REQUESTED")
    try:
        output=provider_from_env().generate_clinical_draft(build_clinical_context(db,body.patient_id,body.consultation_id))
    except GenerationInvalid as error:
        print(f"[GenerationInvalid] {type(error).__name__}: {str(error)}")
        audit(db,consultation,"AI_DRAFT_GENERATION_FAILED");db.commit();raise HTTPException(status_code=422,detail="Clinical draft generation did not meet validation requirements.")
    except ProviderError as error:
        audit(db,consultation,"AI_DRAFT_GENERATION_FAILED");db.commit();raise HTTPException(status_code=502,detail="Clinical draft provider returned an invalid response.")
    except ProviderUnavailable as error:
        audit(db,consultation,"AI_DRAFT_GENERATION_FAILED");db.commit();raise HTTPException(status_code=503,detail=str(error))
    draft=AIDraft(id=f"ai-{uuid4().hex}",patient_id=body.patient_id,consultation_id=body.consultation_id,content=output.model_dump_json(),provider=output.provider,model=output.model,prompt_version=output.prompt_version,status="GENERATED")
    db.add(draft);audit(db,consultation,"AI_DRAFT_GENERATED");db.commit();return {"draft":draft_dict(draft),"provider":output.provider,"model":output.model,"warnings":["AI-generated draft — requires doctor review"]}
@router.get("/consultations/{consultation_id}/ai-draft")
def get_ai_draft(consultation_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    consultation=db.get(Consultation,consultation_id)
    if not consultation: raise HTTPException(status_code=404,detail="Consultation not found")
    authorize_patient(db,user,consultation.patient_id);draft=db.scalar(select(AIDraft).where(AIDraft.consultation_id==consultation_id).order_by(AIDraft.created_at.desc()))
    return None if not draft else draft_dict(draft)
@router.patch("/ai-drafts/{draft_id}/review")
def review_ai_draft(draft_id:str,body:DraftReviewRequest,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    draft=db.get(AIDraft,draft_id)
    if not draft: raise HTTPException(status_code=404,detail="Draft not found")
    authorize_patient(db,user,draft.patient_id)
    consultation = db.get(Consultation, draft.consultation_id)
    if not consultation or consultation.status != "IN_PROGRESS": raise HTTPException(status_code=409, detail="Completed consultation is locked")
    if draft.status=="DISMISSED": raise HTTPException(status_code=409,detail="Dismissed draft cannot be reviewed")
    draft.reviewed_content=body.reviewed_content;draft.status="DOCTOR_REVIEWED";draft.reviewed_at=datetime.utcnow();draft.reviewed_by=user.id;draft.updated_at=datetime.utcnow();consultation=db.get(Consultation,draft.consultation_id);audit(db,consultation,"AI_DRAFT_REVIEWED");db.commit();return draft_dict(draft)
@router.post("/ai-drafts/{draft_id}/dismiss")
def dismiss_ai_draft(draft_id:str,db:Session=Depends(get_db),user=Depends(require_roles("DOCTOR"))):
    draft=db.get(AIDraft,draft_id)
    if not draft: raise HTTPException(status_code=404,detail="Draft not found")
    authorize_patient(db,user,draft.patient_id)
    consultation = db.get(Consultation, draft.consultation_id)
    if not consultation or consultation.status != "IN_PROGRESS": raise HTTPException(status_code=409, detail="Completed consultation is locked")
    draft.status="DISMISSED";draft.updated_at=datetime.utcnow();audit(db,consultation,"AI_DRAFT_DISMISSED");db.commit();return draft_dict(draft)

@router.post("/ai/ocr")
def perform_ocr_endpoint(body: OCRRequest, db: Session = Depends(get_db), user = Depends(current_user)):
    if body.patient_id:
        authorize_patient(db, user, body.patient_id)
    try:
        raw_b64 = body.image_base64
        if "," in raw_b64:
            raw_b64 = raw_b64.split(",", 1)[1]
        image_bytes = base64.b64decode(raw_b64)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid base64 image data: {e}")

    try:
        provider = provider_from_env()
        result = provider.perform_ocr(image_bytes, mime_type=body.mime_type, doc_type=body.document_type)
        return result
    except ProviderUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error))
    except ProviderError as error:
        raise HTTPException(status_code=502, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"OCR execution error: {error}")

@router.post("/ai/transcribe")
def transcribe_audio_endpoint(body: TranscriptionRequest, db: Session = Depends(get_db), user = Depends(current_user)):
    if user.role != "DOCTOR":
        raise HTTPException(status_code=403, detail="Doctor access required for consultation audio")
    c = _require_record(db, Consultation, body.consultation_id)
    authorize_patient(db, user, c.patient_id)
    if c.status != "IN_PROGRESS" or c.consent != "CONSENT_GRANTED":
        raise HTTPException(status_code=409, detail="Recording requires active consultation and patient consent")
    try:
        raw_b64 = body.audio_base64
        if "," in raw_b64:
            raw_b64 = raw_b64.split(",", 1)[1]
        audio_bytes = base64.b64decode(raw_b64)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid base64 audio data: {e}")

    try:
        provider = provider_from_env()
        result = provider.transcribe_audio(audio_bytes, mime_type=body.mime_type, language=body.language)
        return result
    except ProviderUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error))
    except ProviderError as error:
        raise HTTPException(status_code=502, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Audio transcription error: {error}")

@router.post("/consultations/{consultation_id}/transcript")
def save_consultation_transcript(consultation_id: str, body: ConsultationTranscriptRequest, db: Session = Depends(get_db), user = Depends(require_roles("DOCTOR"))):
    c = db.get(Consultation, consultation_id)
    if not c: raise HTTPException(status_code=404, detail="Consultation not found")
    authorize_patient(db, user, c.patient_id)
    if c.status != "IN_PROGRESS": raise HTTPException(status_code=409, detail="Consultation is locked")
    if c.consent != "CONSENT_GRANTED":
        raise HTTPException(status_code=409, detail="Patient recording consent required")
    data = {
        "transcript": body.transcript,
        "audio_duration_seconds": body.audio_duration_seconds,
        "language": body.language,
        "recorded_at": datetime.utcnow().isoformat()
    }
    c.recording_transcript = data
    c.updated_at = datetime.utcnow()
    audit(db, c, "RECORDING_TRANSCRIPT_SAVED", {"length": len(body.transcript), "duration": body.audio_duration_seconds})
    db.commit()
    return consultation_dict(c)

def compute_presence_proof(secret: str, patient_id: str, visit_id: str | None, nonce: str) -> str:
    key = secret.encode("utf-8")
    msg = f"{patient_id}:{visit_id or ''}:{nonce}".encode("utf-8")
    return hmac.new(key, msg, hashlib.sha256).hexdigest()[:12]

@router.post("/presence/challenge", response_model=PresenceChallengeResponse)
def create_presence_challenge(
    body: PresenceChallengeRequest,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    doc_id = user.doctor_id or user.id
    doc_session = _get_doctor_session(doc_id, db)
    if doc_session["status"] == "INITIALIZING":
        raise HTTPException(status_code=503, detail=f"AASPAS proximity initializing ({doc_session['initialization_remaining_seconds']}s remaining). Proximity sensor standby.")
    if doc_session["status"] != "ACTIVE":
        raise HTTPException(status_code=503, detail="AASPAS check-in is unavailable until the doctor presence session is active.")
    authorize_patient(db, user, body.patient_id, require_arrival=False)

    patient = db.get(Patient, body.patient_id)
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    
    # Active visit binding (defaults to today's visit if not specified)
    visit_id = body.visit_id
    if not visit_id:
        today_visit = db.scalar(
            select(Visit).where(
                Visit.patient_id == body.patient_id,
                Visit.id.like("%today%")
            )
        )
        visit_id = today_visit.id if today_visit else ("v-ramesh-today" if body.patient_id == "p-ramesh" else f"v-{body.patient_id}-today")
    
    nonce = secrets.token_hex(32)
    challenge_id = f"chal-{uuid4().hex}"
    expires_at = datetime.utcnow() + timedelta(seconds=60)
    
    chal = PresenceChallenge(
        id=challenge_id,
        nonce=nonce,
        patient_id=body.patient_id,
        visit_id=visit_id,
        doctor_id=user.doctor_id or user.id,
        status="PENDING",
        expires_at=expires_at,
        created_at=datetime.utcnow()
    )
    db.add(chal)
    db.commit()
    
    return PresenceChallengeResponse(
        challenge_id=chal.id,
        nonce=chal.nonce,
        patient_id=chal.patient_id,
        visit_id=chal.visit_id,
        expires_in_seconds=60
    )

def _apply_identity_confirmation(db: Session, verif: PresenceVerification, patient: Patient, req: IdentityConfirmRequest, verifier_user: User):
    method = (req.method or "").strip()
    if method == "IN_PERSON_UHID_MATCH":
        if not req.document_number or req.document_number.strip().upper() != (patient.uhid or "").strip().upper():
            raise HTTPException(status_code=422, detail="Provided UHID does not match the registered patient UHID.")
        doc_type = req.document_type or "UHID"
        doc_num = patient.uhid
    elif method == "IN_PERSON_GOVERNMENT_ID":
        valid_types = {"AADHAAR", "PAN", "VOTER_ID", "DRIVING_LICENSE", "PASSPORT"}
        if not req.document_type or req.document_type.strip().upper() not in valid_types:
            raise HTTPException(status_code=422, detail=f"Invalid document type. Allowed types: {', '.join(sorted(valid_types))}")
        if not req.document_number or len(req.document_number.strip()) < 4:
            raise HTTPException(status_code=422, detail="Valid document number required for government ID verification.")
        doc_type = req.document_type.strip().upper()
        doc_num = req.document_number.strip()
    elif method == "PATIENT_CREDENTIAL_AUTHENTICATION":
        doc_type = "AUTH_CREDENTIAL"
        doc_num = patient.id
    else:
        raise HTTPException(status_code=422, detail=f"Unsupported verification method: {method}")

    now = datetime.utcnow()
    verif.identity_status = "CONFIRMED"
    verif.identity_method = method
    verif.identity_confirmed_at = now
    verif.identity_verifier = verifier_user.doctor_id or verifier_user.id
    verif.identity_reference = doc_num

    assurance = PatientIdentityAssurance(
        id=f"ident-{uuid4().hex}",
        patient_id=patient.id,
        doctor_id=verifier_user.doctor_id or verifier_user.id,
        visit_id=verif.visit_id,
        method=method,
        status="CONFIRMED",
        document_type=doc_type,
        document_number=doc_num,
        verified_by=verifier_user.id,
        verified_at=now,
    )
    db.add(assurance)


@router.post("/presence/identity/confirm", response_model=IdentityConfirmResponse)
def confirm_patient_identity(
    body: IdentityConfirmRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_roles("DOCTOR")),
):
    authorize_patient(db, user, body.patient_id, require_arrival=False)
    patient = db.get(Patient, body.patient_id)
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")

    doc_id = user.doctor_id or user.id
    session = _get_doctor_session(doc_id, db)
    if session["status"] != "ACTIVE":
        raise HTTPException(status_code=400, detail="Check in with an active doctor session before confirming identity.")
    verif = db.scalar(select(PresenceVerification).where(
        PresenceVerification.patient_id == body.patient_id,
        PresenceVerification.doctor_id == doc_id,
        PresenceVerification.verified_at >= db.get(DoctorPresenceSession, doc_id).started_at,
        PresenceVerification.status == "VERIFIED",
        PresenceVerification.expires_at > datetime.utcnow(),
    ).order_by(PresenceVerification.verified_at.desc()))

    if not verif:
        raise HTTPException(status_code=400, detail="Cannot confirm patient identity without an active acoustic cryptographic device verification.")

    _apply_identity_confirmation(db, verif, patient, body, user)
    db.commit()

    return IdentityConfirmResponse(
        status="CONFIRMED",
        patient_id=patient.id,
        identity_status="CONFIRMED",
        method=body.method,
        verified_at=verif.identity_confirmed_at.isoformat(),
        message=f"Patient physical identity confirmed via {body.method}."
    )


def _verify_presence_core(db: Session, user, patient_id: str, challenge_id: str,
                          proof_token: str, acoustic_evidence: dict | None,
                          identity_confirmation=None, demo: bool = False) -> PresenceVerifyResponse:
    """Shared HMAC verification core for the real and demo check-in paths."""
    authorize_patient(db, user, patient_id, require_arrival=False)
    body = PresenceVerifyRequest(challenge_id=challenge_id, patient_id=patient_id,
                                 proof_token=proof_token, identity_confirmation=identity_confirmation)
    chal = db.get(PresenceChallenge, body.challenge_id)
    if not chal:
        raise HTTPException(status_code=404, detail="Presence challenge not found")
    
    if chal.patient_id != body.patient_id:
        raise HTTPException(status_code=400, detail="Challenge patient mismatch")
    
    doc_id = user.doctor_id or user.id
    doc_session = _get_doctor_session(doc_id, db)
    if doc_session["status"] == "INITIALIZING":
        raise HTTPException(status_code=503, detail=f"AASPAS proximity initializing ({doc_session['initialization_remaining_seconds']}s remaining). Proximity sensor standby.")
    if doc_session["status"] != "ACTIVE":
        raise HTTPException(status_code=503, detail="AASPAS check-in is unavailable until the doctor presence session is active.")

    if chal.doctor_id != doc_id:
        raise HTTPException(status_code=403, detail="Challenge doctor context mismatch")
    if chal.status == "VERIFIED":
        raise HTTPException(status_code=409, detail="Presence challenge already consumed. Request a fresh challenge.")
    
    if datetime.utcnow() > chal.expires_at or chal.status == "EXPIRED":
        chal.status = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="Presence challenge expired. Request a new challenge.")
    
    patient = db.get(Patient, body.patient_id)
    secret = _presence_secret(patient)
    expected_proof = compute_presence_proof(secret, chal.patient_id, chal.visit_id, chal.nonce)
    
    if not hmac.compare_digest(body.proof_token.strip().lower(), expected_proof.lower()):
        _presence_stage_write(db, doc_id, body.patient_id, "CRYPTOGRAPHIC_PROOF_FAILED", ttl=30.0)
        raise HTTPException(status_code=403, detail="Invalid cryptographic presence proof")
    
    consumed = db.execute(update(PresenceChallenge).where(PresenceChallenge.id == chal.id, PresenceChallenge.status == "PENDING").values(status="VERIFIED", verified_at=datetime.utcnow()))
    if consumed.rowcount != 1:
        db.rollback()
        raise HTTPException(status_code=409, detail="Presence challenge already consumed")

    # Commit challenge consumption and arrival authorization together.
    # Durable, short-lived authorization.  It has an explicit wall-clock
    # expiry, so a restart cannot turn an old verification into a new arrival.
    arrival_entry = PresenceVerification(
        id=f"arrival-{uuid4().hex}", challenge_id=chal.id, patient_id=patient.id,
        doctor_id=user.doctor_id or user.id, visit_id=chal.visit_id,
        status="VERIFIED",
        identity_status="UNCONFIRMED",
        verified_at=datetime.utcnow(),
        expires_at=datetime.utcnow() + timedelta(seconds=DEMO_PRESENCE_TTL_SECONDS if demo else PRESENCE_TTL_SECONDS),
        acoustic_evidence=acoustic_evidence,
    )
    db.add(arrival_entry)

    if body.identity_confirmation:
        _apply_identity_confirmation(db, arrival_entry, patient, body.identity_confirmation, user)
    elif chal.visit_id:
        session_start = db.get(DoctorPresenceSession, doc_id).started_at
        prior_identity_window = (
            PresenceVerification.verified_at >= session_start
            if demo else PresenceVerification.expires_at > datetime.utcnow()
        )
        prior_verification = db.scalar(
            select(PresenceVerification).where(
                PresenceVerification.patient_id == patient.id,
                PresenceVerification.doctor_id == (user.doctor_id or user.id),
                PresenceVerification.visit_id == chal.visit_id,
                PresenceVerification.status == "VERIFIED",
                PresenceVerification.identity_status == "CONFIRMED",
                prior_identity_window,
            ).order_by(PresenceVerification.verified_at.desc())
        )
        if prior_verification:
            arrival_entry.identity_status = "CONFIRMED"
            arrival_entry.identity_method = prior_verification.identity_method
            arrival_entry.identity_confirmed_at = prior_verification.identity_confirmed_at
            arrival_entry.identity_verifier = prior_verification.identity_verifier
            arrival_entry.identity_reference = prior_verification.identity_reference

    db.commit()

    if demo:
        message = "Demo check-in complete (simulated). No phone, beacon or SMS was used."
    elif arrival_entry.identity_status == "CONFIRMED":
        message = "Patient presence and identity verified."
    else:
        message = "Authenticated patient presence detected."
    return PresenceVerifyResponse(
        status="VERIFIED",
        patient_id=patient.id,
        patient_name=patient.name,
        identity_status=arrival_entry.identity_status,
        message=message,
        demo=demo,
    )


@router.post("/presence/verify", response_model=PresenceVerifyResponse)
def verify_presence(
    body: PresenceVerifyRequest,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    return _verify_presence_core(
        db, user, body.patient_id, body.challenge_id, body.proof_token,
        body.acoustic_evidence.model_dump() if body.acoustic_evidence else None,
        identity_confirmation=body.identity_confirmation,
    )


@router.post("/presence/demo-checkin", response_model=PresenceVerifyResponse)
def demo_checkin(
    body: DemoCheckinRequest,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR", "PATIENT"))
):
    """Simulated AASPAS check-in for web testers (demo mode only).

    Runs the real challenge + HMAC verification server-side so the
    arrival gate, nonce single-use and TTL behave exactly as in the
    physical flow. The only simulated part is the phone/beacon step:
    no ultrasonic tone is detected and no SMS is sent. The stored
    verification is labelled DEMO_SIMULATION and every status
    response reports is_simulated=true, so the UI can never present
    this as a real acoustic arrival.
    """
    if not _demo_mode_enabled():
        raise HTTPException(status_code=403, detail="Demo check-in is disabled. Set SEHAT_SAATHI_DEMO_MODE=true on a demo deployment to enable it.")
    authorize_patient(db, user, body.patient_id, require_arrival=False)
    if user.role == "PATIENT":
        appointment = db.get(Appointment, f"a-{body.patient_id.removeprefix('p-')}-today")
        doctor_id = appointment.payload.get("doctorId") if appointment and appointment.patient_id == body.patient_id else None
        user = db.scalar(select(User).where(User.doctor_id == doctor_id, User.role == "DOCTOR", User.is_active.is_(True))) if doctor_id else None
        if not user:
            raise HTTPException(status_code=409, detail="No demo appointment is available for check-in.")
    doc_id = user.doctor_id or user.id
    patient = db.get(Patient, body.patient_id)
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    # Demo convenience: make sure the doctor presence session is active
    # (the real flow requires the clinic terminal session + heartbeat).
    session = _get_doctor_session(doc_id, db)
    if session["status"] != "ACTIVE":
        now = datetime.utcnow()
        db.merge(DoctorPresenceSession(
            doctor_id=doc_id, status="ACTIVE",
            started_at=(db.get(DoctorPresenceSession, doc_id).started_at if session["status"] == "DEGRADED" else now),
            last_heartbeat=now, activation_at=now, device_id="web-demo",
            message="OPD Presence Session active (web demo)."))
        db.commit()
    challenge = create_presence_challenge(
        PresenceChallengeRequest(patient_id=body.patient_id), db=db, user=user)
    proof = compute_presence_proof(_presence_secret(patient), challenge.patient_id,
                                   challenge.visit_id, challenge.nonce)
    evidence = {
        "source": "DEMO_SIMULATION",
        "simulated": True,
        "captured_at": datetime.utcnow().isoformat(),
        "note": "Simulated web check-in. No phone microphone, ultrasonic beacon or SMS was used.",
    }
    return _verify_presence_core(db, user, body.patient_id, challenge.challenge_id,
                                 proof, evidence, demo=True)


@router.post("/presence/stage")
def record_presence_stage(
    payload: dict,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    """Notify backend of presence progression (e.g., PROXIMITY_DETECTED, CHALLENGE_REQUESTED)."""
    patient_id = payload.get("patient_id", "p-ramesh")
    stage = payload.get("stage", "PROXIMITY_DETECTED")
    ttl = float(payload.get("ttl", 15.0))
    authorize_patient(db, user, patient_id, require_arrival=False)
    _presence_stage_write(db, user.doctor_id or user.id, patient_id, stage, ttl=min(60, max(1, ttl)))
    return {"status": "OK", "stage": stage, "patient_id": patient_id}


@router.get("/presence/status")
def presence_status(
    patient_id: str,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    """
    GET /api/presence/status?patient_id=<id>

    Returns the current physical presence state for a patient as seen by
    the backend.  The Doctor Overview polls this every second.

    Response (always 200):
      { "present": bool,
        "patient_id": str,
        "patient_name": str | null,
        "visit_id": str | null,
        "verified_at": ISO-8601 | null,
        "expires_in_seconds": int | null,
        "stage": str }
    """
    authorize_patient(db, user, patient_id, require_arrival=False)

    # Assess Visit Consent status from HealthPulseConsent and Consultation
    hp_consent = db.scalar(
        select(HealthPulseConsent)
        .where(HealthPulseConsent.patient_id == patient_id)
        .order_by(HealthPulseConsent.decided_at.desc())
    )
    active_consult = db.scalar(
        select(Consultation)
        .where(
            Consultation.patient_id == patient_id,
            Consultation.doctor_id == (user.doctor_id or user.id)
        )
        .order_by(Consultation.created_at.desc())
    )
    if hp_consent is not None and not hp_consent.shared:
        has_active_consent = False
    else:
        has_active_consent = bool(
            (hp_consent and hp_consent.shared) or
            (active_consult and active_consult.status == "IN_PROGRESS" and active_consult.consent == "CONSENT_GRANTED")
        )
    consent_state = "CONSENT_ACTIVE" if has_active_consent else "CONSENT_PENDING"
    consent_timestamp = (
        hp_consent.decided_at.isoformat() if (hp_consent and hp_consent.shared)
        else (active_consult.updated_at.isoformat() if (active_consult and active_consult.consent == "CONSENT_GRANTED") else None)
    )
    consent_detail = (
        "Encounter and telemetry data sharing permitted by patient"
        if has_active_consent
        else (
            "Patient revoked encounter data sharing"
            if (hp_consent and not hp_consent.shared)
            else "Patient consent pending for telemetry / consultation recording"
        )
    )

    doc_id = user.doctor_id or user.id
    doc_session = _get_doctor_session(doc_id, db)
    entry = _presence_read(patient_id, db, doctor_id=doc_id)
    if entry:
        is_simulated = bool((entry.get("acoustic_evidence") or {}).get("source") == "DEMO_SIMULATION")
        remaining = max(0.0, (entry["expires_at"] - datetime.utcnow()).total_seconds())
        is_ident_confirmed = (entry.get("identity_status") == "CONFIRMED")
        ident_state = "PATIENT_IDENTITY_CONFIRMED" if is_ident_confirmed else "PATIENT_IDENTITY_UNCONFIRMED"
        ident_detail = (
            f"Physical patient identity confirmed via {entry.get('identity_method') or 'in-person verification'}"
            if is_ident_confirmed
            else "Device possession proven via acoustic HMAC; physical carrier identity not independently verified in prototype"
        )
        trust_state = "PATIENT_IDENTITY_CONFIRMED" if is_ident_confirmed else "CRYPTOGRAPHIC_PROOF_VALID"
        dimensions = {
            "device_presence": {
                "state": "DEVICE_DETECTED",
                "label": "Device Presence",
                "timestamp": entry["verified_at"],
                "detail": ("Simulated check-in (demo mode) — no phone, beacon or SMS used"
                           if is_simulated else
                           "Ultrasonic acoustic arrival detected (19.2 kHz room beacon)"),
            },
            "crypto_verification": {
                "state": "CRYPTOGRAPHIC_PROOF_VALID",
                "label": "Cryptographic Proof",
                "timestamp": entry["verified_at"],
                "detail": (f"HMAC-SHA256 demo handshake verified server-side for visit {entry.get('visit_id') or 'today'} (simulation)"
                           if is_simulated else
                           f"HMAC-SHA256 signature verified with single-use nonce for visit {entry.get('visit_id') or 'today'}"),
            },
            "patient_identity": {
                "state": ident_state,
                "label": "Patient Identity Assurance",
                "timestamp": entry.get("identity_confirmed_at") or entry["verified_at"],
                "detail": ident_detail,
                "method": entry.get("identity_method"),
            },
            "visit_consent": {
                "state": consent_state,
                "label": "Visit Consent",
                "timestamp": consent_timestamp,
                "detail": consent_detail,
            },
        }
        return {
            "present":          True,
            "is_simulated":     is_simulated,
            "demo_mode":        _demo_mode_enabled(),
            "patient_id":       entry["patient_id"],
            "patient_name":     entry["patient_name"],
            "visit_id":         entry["visit_id"],
            "verified_at":      entry["verified_at"],
            "expires_at":       entry["expires_at"].isoformat() if entry.get("expires_at") else None,
            "expires_in_seconds": int(remaining),
            "identity_status":  entry.get("identity_status") or "UNCONFIRMED",
            "stage":            "VERIFIED",
            "acoustic_evidence": entry.get("acoustic_evidence"),
            "trust_state":      trust_state,
            "dimensions":       dimensions,
        }

    active_stage = _presence_stage_read(db, patient_id, doc_id)
    # Only report PRESENCE_EXPIRED if the doctor presence session is ACTIVE and the verification occurred within this session
    session_obj = db.get(DoctorPresenceSession, doc_id)
    expired_entry = None
    if doc_session["status"] == "ACTIVE" and session_obj and session_obj.started_at:
        expired_entry = db.scalar(
            select(PresenceVerification)
            .where(
                PresenceVerification.patient_id == patient_id,
                PresenceVerification.doctor_id == doc_id,
                PresenceVerification.status == "VERIFIED",
                PresenceVerification.verified_at >= session_obj.started_at,
                PresenceVerification.expires_at <= datetime.utcnow(),
            )
            .order_by(PresenceVerification.verified_at.desc())
        )

    if active_stage == "CRYPTOGRAPHIC_PROOF_FAILED":
        trust_state = "CRYPTOGRAPHIC_PROOF_FAILED"
        dimensions = {
            "device_presence": {
                "state": "DEVICE_DETECTED",
                "label": "Device Presence",
                "timestamp": datetime.utcnow().isoformat(),
                "detail": "Ultrasonic proximity tone detected prior to handshake",
            },
            "crypto_verification": {
                "state": "CRYPTOGRAPHIC_PROOF_FAILED",
                "label": "Cryptographic Proof",
                "timestamp": datetime.utcnow().isoformat(),
                "detail": "Invalid HMAC-SHA256 signature; proof token rejected (Fail-Closed)",
            },
            "patient_identity": {
                "state": "PATIENT_IDENTITY_PENDING",
                "label": "Patient Identity Assurance",
                "timestamp": None,
                "detail": "Handshake rejected; identity verification blocked",
            },
            "visit_consent": {
                "state": consent_state,
                "label": "Visit Consent",
                "timestamp": consent_timestamp,
                "detail": consent_detail,
            },
        }
    elif active_stage in {"PROXIMITY_DETECTED", "CHALLENGE_ISSUED", "CHALLENGE_REQUESTED", "HMAC_VERIFYING"}:
        trust_state = "DEVICE_DETECTED"
        dimensions = {
            "device_presence": {
                "state": "DEVICE_DETECTED",
                "label": "Device Presence",
                "timestamp": datetime.utcnow().isoformat(),
                "detail": "19.2 kHz acoustic arrival tone detected from device",
            },
            "crypto_verification": {
                "state": "CRYPTOGRAPHIC_PROOF_PENDING",
                "label": "Cryptographic Proof",
                "timestamp": datetime.utcnow().isoformat(),
                "detail": "Challenge issued; awaiting signed token from client",
            },
            "patient_identity": {
                "state": "PATIENT_IDENTITY_PENDING",
                "label": "Patient Identity Assurance",
                "timestamp": None,
                "detail": "Cryptographic verification in flight",
            },
            "visit_consent": {
                "state": consent_state,
                "label": "Visit Consent",
                "timestamp": consent_timestamp,
                "detail": consent_detail,
            },
        }
    elif expired_entry:
        trust_state = "PRESENCE_EXPIRED"
        dimensions = {
            "device_presence": {
                "state": "PRESENCE_EXPIRED",
                "label": "Device Presence",
                "timestamp": expired_entry.expires_at.isoformat(),
                "detail": "Check-in expired. Please check in again.",
            },
            "crypto_verification": {
                "state": "CRYPTOGRAPHIC_PROOF_PENDING",
                "label": "Cryptographic Proof",
                "timestamp": None,
                "detail": "Session lapsed; fresh challenge required",
            },
            "patient_identity": {
                "state": "PATIENT_IDENTITY_PENDING",
                "label": "Patient Identity Assurance",
                "timestamp": None,
                "detail": "Presence window expired; re-verification required",
            },
            "visit_consent": {
                "state": consent_state,
                "label": "Visit Consent",
                "timestamp": consent_timestamp,
                "detail": consent_detail,
            },
        }
    else:
        trust_state = "NO_DEVICE_DETECTED"
        dimensions = {
            "device_presence": {
                "state": "NO_DEVICE_DETECTED",
                "label": "Device Presence",
                "timestamp": None,
                "detail": "No acoustic arrival detected from patient device",
            },
            "crypto_verification": {
                "state": "CRYPTOGRAPHIC_PROOF_PENDING",
                "label": "Cryptographic Proof",
                "timestamp": None,
                "detail": "Awaiting device arrival to initiate challenge handshake",
            },
            "patient_identity": {
                "state": "PATIENT_IDENTITY_PENDING",
                "label": "Patient Identity Assurance",
                "timestamp": None,
                "detail": "Awaiting device check-in",
            },
            "visit_consent": {
                "state": consent_state,
                "label": "Visit Consent",
                "timestamp": consent_timestamp,
                "detail": consent_detail,
            },
        }

    return {
        "present":          False,
        "is_simulated":     False,
        "demo_mode":        _demo_mode_enabled(),
        "patient_id":       patient_id,
        "patient_name":     None,
        "visit_id":         None,
        "verified_at":      None,
        "expires_in_seconds": 0 if trust_state == "PRESENCE_EXPIRED" else None,
        "stage":            active_stage,
        "acoustic_evidence": None,
        "trust_state":      trust_state,
        "dimensions":       dimensions,
    }


@router.post("/presence/reset")
def presence_reset(db: Session = Depends(get_db), user = Depends(require_roles("DOCTOR"))):
    doc_id = user.doctor_id or user.id
    db.execute(delete(PresenceVerification).where(PresenceVerification.doctor_id == doc_id))
    db.execute(delete(PatientIdentityAssurance).where(PatientIdentityAssurance.doctor_id == doc_id))
    db.execute(delete(PresenceStage).where(PresenceStage.doctor_id == doc_id))
    db.commit()
    return {"status": "RESET", "message": "Presence store cleared."}


@router.get("/patients/{patient_id}/arrival")
def own_arrival(patient_id: str, db: Session=Depends(get_db), user=Depends(current_user)):
    authorize_patient(db, user, patient_id, require_arrival=False)
    entry = _presence_read(patient_id, db, require_active_session=False)
    # Patient-facing arrival state must stay consistent after the live
    # presence window closes (session stop / TTL): a check-in verified
    # today and a doctor identity confirmation for that visit remain the
    # patient's arrival state even when `present` (live window) is False.
    latest_verif = db.scalar(
        select(PresenceVerification)
        .where(PresenceVerification.patient_id == patient_id,
               PresenceVerification.status == "VERIFIED")
        .order_by(PresenceVerification.verified_at.desc())
    )
    today = datetime.utcnow().date()
    checked_in = bool(entry) or bool(
        latest_verif and latest_verif.verified_at and latest_verif.verified_at.date() == today
    )
    identity_status = entry["identity_status"] if entry else "UNCONFIRMED"
    identity_confirmed_at = entry["identity_confirmed_at"] if entry else None
    if identity_status != "CONFIRMED" and latest_verif:
        assurance = db.scalar(
            select(PatientIdentityAssurance)
            .where(PatientIdentityAssurance.patient_id == patient_id,
                   PatientIdentityAssurance.visit_id == latest_verif.visit_id,
                   PatientIdentityAssurance.status == "CONFIRMED")
            .order_by(PatientIdentityAssurance.verified_at.desc())
        )
        if assurance:
            identity_status = "CONFIRMED"
            identity_confirmed_at = assurance.verified_at.isoformat() if assurance.verified_at else None
            checked_in = True
    expires_at = entry["expires_at"] if entry else None
    active_stage = "VERIFIED" if checked_in else _presence_stage_read(db, patient_id)
    return {
        "present": bool(entry),
        "checked_in": checked_in,
        "demo_mode": _demo_mode_enabled(),
        "verified_at": entry["verified_at"] if entry else (latest_verif.verified_at.isoformat() if checked_in and latest_verif and latest_verif.verified_at else None),
        "identity_status": identity_status,
        "identity_confirmed_at": identity_confirmed_at,
        "expires_at": expires_at.isoformat() if expires_at else None,
        "expires_in_seconds": max(0, int((expires_at - datetime.utcnow()).total_seconds())) if expires_at else None,
        "stage": active_stage,
    }



# ---------------------------------------------------------------------------
# Doctor Presence Session (Phase 3: Automatic Beacon Lifecycle)
@router.post("/presence/session/start", response_model=PresenceSessionResponse)
def start_presence_session(
    body: PresenceSessionStartRequest | None = None,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    doc_id = user.doctor_id or user.id
    now = datetime.utcnow()
    # `immediate` exists solely for deterministic isolated tests.  It must
    # never let a deployed doctor bypass the physical-session calibration.
    immediate = bool(body and body.immediate and os.getenv("SEHAT_SAATHI_TESTING") == "1")
    with _session_lock:
        existing = db.get(DoctorPresenceSession, doc_id)
        # Route rendering and the presence toggle can both request startup.
        # Do not restart an in-progress calibration or interrupt an active
        # beacon: that would reset the countdown and stop the speaker stream.
        if existing and existing.status == "INITIALIZING" and immediate:
            existing.status, existing.last_heartbeat, existing.activation_at, existing.message = "ACTIVE", now, now, "OPD Presence Session active (isolated test override)."
            db.commit()
            return _get_doctor_session(doc_id, db)
        if existing and _get_doctor_session(doc_id, db)["status"] == "DEGRADED":
            existing.status, existing.activation_at = "ACTIVE", now
            existing.message = "OPD Presence Session restored."
        if existing and existing.status in {"INITIALIZING", "ACTIVE"}:
            existing.last_heartbeat = now
            if body and body.device_id:
                existing.device_id = body.device_id
        else:
            # Starting fresh presence session: invalidate any stale unexpired verifications from past sessions
            db.execute(
                update(PresenceVerification)
                .where(
                    PresenceVerification.doctor_id == doc_id,
                    PresenceVerification.expires_at > now,
                )
                .values(expires_at=now)
            )
            db.execute(delete(PresenceStage).where(PresenceStage.doctor_id == doc_id))

            db.merge(DoctorPresenceSession(
                doctor_id=doc_id, status="ACTIVE" if immediate else "INITIALIZING",
                started_at=now, last_heartbeat=now,
                activation_at=now if immediate else now + timedelta(seconds=SESSION_INITIALIZATION_SECONDS),
                device_id=body.device_id if body else None,
                message="OPD Presence Session active." if immediate else "Initializing proximity system... Clinical terminal ready."
            ))
        db.commit()
    return _get_doctor_session(doc_id, db)


@router.post("/presence/session/heartbeat", response_model=PresenceSessionResponse)
def heartbeat_presence_session(
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    doc_id = user.doctor_id or user.id
    now = datetime.utcnow()
    with _session_lock:
        s = db.get(DoctorPresenceSession, doc_id)
        if not s or s.status == "OFF":
            s = DoctorPresenceSession(doctor_id=doc_id, status="ACTIVE", started_at=now, last_heartbeat=now, activation_at=now, message="OPD Presence Session refreshed.")
            db.merge(s)
        else:
            s.last_heartbeat = now
            # A terminal can lose its browser heartbeat while the AASPAS
            # transmitter service is still running.  A subsequent trusted
            # heartbeat must restore the check-in gate instead of leaving it
            # permanently DEGRADED until somebody manually restarts it.
            if s.status == "DEGRADED":
                s.status, s.activation_at, s.message = "ACTIVE", now, "OPD Presence Session restored."
            elif s.status != "INITIALIZING": s.message = "Heartbeat acknowledged."
        # NOTE: the heartbeat must NOT extend a verification's expires_at.
        # The check-in expiry is a fixed deadline set at verification time
        # (DEMO_PRESENCE_TTL_SECONDS for demo check-ins) so the UI countdown
        # ticks down truthfully; re-check-in renews it explicitly.
        db.commit()
    return _get_doctor_session(doc_id, db)


@router.post("/presence/session/stop", response_model=PresenceSessionResponse)
def stop_presence_session(
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    doc_id = user.doctor_id or user.id
    with _session_lock:
        s = db.get(DoctorPresenceSession, doc_id)
        if s:
            s.status, s.message, s.activation_at = "OFF", "Presence session ended by doctor.", None
        else:
            db.add(DoctorPresenceSession(doctor_id=doc_id, status="OFF", message="Presence session is OFF."))
        now = datetime.utcnow()
        db.execute(
            update(PresenceVerification)
            .where(
                PresenceVerification.doctor_id == doc_id,
                PresenceVerification.expires_at > now,
            )
            .values(expires_at=now)
        )
        db.execute(delete(PresenceStage).where(PresenceStage.doctor_id == doc_id))
        db.commit()
    return _get_doctor_session(doc_id, db)


@router.post("/presence/session/reset")
def reset_presence_session(db: Session = Depends(get_db), user = Depends(require_roles("DOCTOR"))):
    doc_id = user.doctor_id or user.id
    db.execute(delete(DoctorPresenceSession).where(DoctorPresenceSession.doctor_id == doc_id))
    db.execute(delete(PresenceVerification).where(PresenceVerification.doctor_id == doc_id))
    db.execute(delete(PresenceStage).where(PresenceStage.doctor_id == doc_id))
    db.commit()
    return {"status": "RESET", "message": "Doctor presence session and stores reset."}


@router.get("/presence/session/status", response_model=PresenceSessionResponse)
def get_presence_session_status(
    doctor_id: str | None = None,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    if doctor_id and doctor_id != (user.doctor_id or user.id):
        raise HTTPException(status_code=403, detail="Cannot inspect another doctor's presence session")
    target_doc = user.doctor_id or user.id
    result = _get_doctor_session(target_doc, db)
    db.commit()
    return result


@router.get("/presence/diagnostics")
def presence_diagnostics(db: Session = Depends(get_db), user = Depends(require_roles("DOCTOR"))):
    """Safe validation trace for the prototype; deliberately excludes nonce, proof and secrets."""
    doc_id = user.doctor_id or user.id
    session = _get_doctor_session(doc_id, db)
    latest_challenge = db.scalar(select(PresenceChallenge).where(
        PresenceChallenge.doctor_id == doc_id
    ).order_by(PresenceChallenge.created_at.desc()))
    latest_arrival = db.scalar(select(PresenceVerification).where(
        PresenceVerification.doctor_id == doc_id
    ).order_by(PresenceVerification.verified_at.desc()))
    now = datetime.utcnow()
    challenge = None if not latest_challenge else {
        "status": "EXPIRED" if latest_challenge.expires_at <= now and latest_challenge.status == "PENDING" else latest_challenge.status,
        "created_at": latest_challenge.created_at.isoformat(),
        "expires_at": latest_challenge.expires_at.isoformat(),
    }
    arrival = None if not latest_arrival else {
        "status": "EXPIRED" if latest_arrival.expires_at <= now else latest_arrival.status,
        "verified_at": latest_arrival.verified_at.isoformat(),
        "expires_at": latest_arrival.expires_at.isoformat(),
        "detection_source": (latest_arrival.acoustic_evidence or {}).get("source", "NOT_RECORDED"),
        "measurement_captured": bool(latest_arrival.acoustic_evidence),
    }
    db.commit()
    return {
        "mode": "PROTOTYPE_VALIDATION_PENDING_PHYSICAL_DEVICE_TEST",
        "generated_at": now.isoformat(),
        "session": session,
        "challenge": challenge,
        "arrival_authorization": arrival,
        "failure_reason": session["message"] if session["status"] != "ACTIVE" else None,
        "security": {"proof_material_exposed": False, "replay_protection": "challenge status is single-use and persisted"},
    }


# ---------------------------------------------------------------------------
# AASPAS PAY — Outpatient Billing, Secure Handoff, and Prototype Simulation
# ---------------------------------------------------------------------------

def compute_payment_signature(secret: str, intent_id: str, patient_id: str, amount_total: int, created_at_iso: str) -> str:
    key = secret.encode("utf-8")
    msg = f"AASPAS_PAY:{intent_id}:{patient_id}:{amount_total}:{created_at_iso}".encode("utf-8")
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def _payment_dict(pi: PaymentIntent, db: Session | None = None) -> dict:
    now = datetime.utcnow()
    if pi.expires_at and now > pi.expires_at and pi.status == "PENDING":
        pi.status = "EXPIRED"
        pi.stage = "EXPIRED"
    exp_secs = max(0, int((pi.expires_at - now).total_seconds())) if pi.expires_at else 900

    patient_name = None
    patient_uhid = None
    patient_token = "GM-18"
    clinical_assessment = None
    doctor_instructions = None
    consultation_label = "General Medicine Consultation"
    medicines = []
    doctor_name = "Dr. Divya Mehta"
    clinic_name = "Kangra District Hospital"

    if db:
        pat = db.get(Patient, pi.patient_id)
        if pat:
            patient_name = pat.name
            patient_uhid = pat.uhid
            appt = db.scalar(select(Appointment).where(Appointment.patient_id == pi.patient_id).order_by(Appointment.id.desc()))
            if appt and isinstance(appt.payload, dict) and appt.payload.get("token"):
                patient_token = appt.payload["token"]

        consultation = db.get(Consultation, pi.consultation_id) if pi.consultation_id else None
        if consultation and consultation.completed_at:
            consultation_label = f"General Medicine Consultation · {consultation.completed_at.strftime('%d %b %Y')}"
        consultation_matches = bool(
            consultation
            and consultation.patient_id == pi.patient_id
            and consultation.doctor_id == pi.doctor_id
        )
        rx = None
        if pi.prescription_id:
            candidate = db.get(Prescription, pi.prescription_id)
            if candidate and candidate.patient_id == pi.patient_id and candidate.doctor_id == pi.doctor_id:
                if not pi.consultation_id or candidate.consultation_id == pi.consultation_id:
                    rx = candidate
        elif consultation_matches:
            candidate = db.scalar(select(Prescription).where(Prescription.consultation_id == consultation.id))
            if candidate and candidate.patient_id == pi.patient_id and candidate.doctor_id == pi.doctor_id:
                rx = candidate

        if rx:
            if isinstance(rx.clinical_assessment, list):
                titles = [a.get("title") for a in rx.clinical_assessment if isinstance(a, dict) and a.get("title")]
                clinical_assessment = "; ".join(titles) if titles else None
            elif isinstance(rx.clinical_assessment, str):
                clinical_assessment = rx.clinical_assessment

            doctor_instructions = rx.doctor_instructions

            items = db.scalars(select(PrescriptionItem).where(PrescriptionItem.prescription_id == rx.id)).all()
            for it in items:
                medicines.append({
                    "medicine": it.medicine,
                    "name": it.medicine,
                    "medicine_name": it.medicine,
                    "strength": it.strength,
                    "dose": it.dose,
                    "dosage": f"{it.dose} {it.frequency}".strip() or it.dose,
                    "frequency": it.frequency,
                    "route": it.route or "Oral",
                    "duration": it.duration,
                    "instructions": it.instructions
                })

        if pi.doctor_id:
            doc = db.get(Doctor, pi.doctor_id)
            if doc and doc.name:
                doctor_name = doc.name

    return {
        "id": pi.id,
        "consultation_id": pi.consultation_id,
        "prescription_id": pi.prescription_id,
        "patient_id": pi.patient_id,
        "patient_name": patient_name,
        "patient_uhid": patient_uhid,
        "patient_token": patient_token,
        "clinical_assessment": clinical_assessment,
        "doctor_instructions": doctor_instructions,
        "consultation_label": consultation_label,
        "medicines": medicines,
        "doctor_id": pi.doctor_id or "d-divya",
        "doctor_name": doctor_name,
        "clinic_name": clinic_name,
        "amount_consultation": pi.amount_consultation,
        "amount_medicines": pi.amount_medicines,
        "amount_other": pi.amount_other or 0,
        "other_description": pi.other_description,
        "amount_total": pi.amount_total,
        "currency": pi.currency or "INR",
        "status": pi.status,
        "stage": pi.stage or "CREATED",
        "signature": pi.signature,
        "expires_at": pi.expires_at.isoformat() if pi.expires_at else None,
        "expires_in_seconds": exp_secs,
        "upi_uri": pi.upi_uri,
        "transaction_ref": pi.transaction_ref,
        "payment_method": pi.payment_method or "UPI",
        "paid_at": pi.paid_at.isoformat() if pi.paid_at else None,
        "created_at": pi.created_at.isoformat() if pi.created_at else now.isoformat(),
    }


@router.post("/payments/intent", response_model=PaymentIntentResponse)
def create_or_get_payment_intent(
    body: PaymentIntentCreateRequest,
    db: Session = Depends(get_db),
    user = Depends(require_roles("DOCTOR"))
):
    """
    Creates or updates the authoritative Payment Intent for consultation/prescription handoff.
    """
    authorize_patient(db, user, body.patient_id, require_arrival=False)

    consultation = None
    prescription = None
    if body.consultation_id:
        consultation = db.get(Consultation, body.consultation_id)
        if (
            not consultation
            or consultation.patient_id != body.patient_id
            or consultation.doctor_id != user.doctor_id
        ):
            raise HTTPException(status_code=404, detail="Consultation not found for this patient and doctor")
    if body.prescription_id:
        prescription = db.get(Prescription, body.prescription_id)
        if (
            not prescription
            or prescription.patient_id != body.patient_id
            or prescription.doctor_id != user.doctor_id
        ):
            raise HTTPException(status_code=404, detail="Prescription not found for this patient and doctor")
        if consultation and prescription.consultation_id != consultation.id:
            raise HTTPException(status_code=404, detail="Prescription does not belong to this consultation")
        if not consultation:
            consultation = db.get(Consultation, prescription.consultation_id)
            if (
                not consultation
                or consultation.patient_id != body.patient_id
                or consultation.doctor_id != user.doctor_id
            ):
                raise HTTPException(status_code=404, detail="Consultation not found for this patient and doctor")

    if consultation:
        if consultation.status not in ("COMPLETED", "finalized"):
            raise HTTPException(status_code=409, detail="Close the doctor-reviewed encounter before creating its payment request")
        if not prescription:
            prescription = db.scalar(select(Prescription).where(Prescription.consultation_id == consultation.id))
        if (
            not prescription
            or prescription.patient_id != body.patient_id
            or prescription.doctor_id != user.doctor_id
            or prescription.consultation_id != consultation.id
            or prescription.status != "FINALIZED"
        ):
            raise HTTPException(status_code=409, detail="A finalized prescription linked to this encounter is required")

    bound_consultation_id = consultation.id if consultation else None
    bound_prescription_id = prescription.id if prescription else None

    q = select(PaymentIntent).where(PaymentIntent.patient_id == body.patient_id)
    if bound_consultation_id:
        q = q.where(PaymentIntent.consultation_id == bound_consultation_id)
        existing = db.scalars(q.order_by(PaymentIntent.created_at.desc())).first()
        if existing:
            if user.role == "DOCTOR":
                amt_c = body.amount_consultation if body.amount_consultation is not None else existing.amount_consultation
                amt_m = body.amount_medicines if body.amount_medicines is not None else existing.amount_medicines
                amt_o = body.amount_other if body.amount_other is not None else existing.amount_other
                existing.amount_consultation = amt_c
                existing.amount_medicines = amt_m
                existing.amount_other = amt_o
                existing.other_description = body.other_description or existing.other_description
                existing.amount_total = amt_c + amt_m + amt_o
                existing.status = "PENDING"
                existing.stage = "WAITING_FOR_PHONE"
                existing.paid_at = None
                existing.transaction_ref = None
                existing.expires_at = datetime.utcnow() + timedelta(minutes=15)
                existing.doctor_id = user.doctor_id
                existing.prescription_id = bound_prescription_id
                pat = db.get(Patient, body.patient_id)
                sec = (pat and pat.presence_secret) or "sec-ramesh-presence-2026"
                existing.signature = compute_payment_signature(sec, existing.id, body.patient_id, existing.amount_total, existing.created_at.isoformat())
                existing.upi_uri = None
                existing.payment_method = "DEMO"
                db.commit()
                db.refresh(existing)
            return _payment_dict(existing, db)
    elif bound_prescription_id:
        q = q.where(PaymentIntent.prescription_id == bound_prescription_id)
        existing = db.scalars(q.order_by(PaymentIntent.created_at.desc())).first()
        if existing:
            return _payment_dict(existing, db)

    intent_id = f"SS-2026-{secrets.token_hex(3).upper()}"
    amt_c = body.amount_consultation if body.amount_consultation is not None else 300
    amt_m = body.amount_medicines if body.amount_medicines is not None else 450
    amt_o = body.amount_other if body.amount_other is not None else 0
    amt_tot = amt_c + amt_m + amt_o
    doc_id = user.doctor_id
    created_now = datetime.utcnow()
    exp_time = created_now + timedelta(minutes=15)

    patient_rec = db.get(Patient, body.patient_id)
    sec = (patient_rec and patient_rec.presence_secret) or "sec-ramesh-presence-2026"
    sig = compute_payment_signature(sec, intent_id, body.patient_id, amt_tot, created_now.isoformat())

    pi = PaymentIntent(
        id=intent_id,
        consultation_id=bound_consultation_id,
        prescription_id=bound_prescription_id,
        patient_id=body.patient_id,
        doctor_id=doc_id,
        amount_consultation=amt_c,
        amount_medicines=amt_m,
        amount_other=amt_o,
        other_description=body.other_description,
        amount_total=amt_tot,
        currency="INR",
        status="PENDING",
        stage="WAITING_FOR_PHONE",
        signature=sig,
        expires_at=exp_time,
        upi_uri=None,
        payment_method="DEMO",
        created_at=created_now
    )
    db.add(pi)
    db.commit()
    db.refresh(pi)

    if consultation:
        audit(db, consultation, "PAYMENT_INTENT_CREATED", {
                "intentId": pi.id,
                "amount": pi.amount_total,
                "components": {"consultation": amt_c, "medicines": amt_m, "other": amt_o}
            })
        db.commit()

    return _payment_dict(pi, db)


@router.get("/payments/intent", response_model=PaymentIntentResponse)
def get_payment_intent(
    patient_id: str = "p-ramesh",
    consultation_id: str | None = None,
    db: Session = Depends(get_db),
    user = Depends(current_user)
):
    """
    Retrieves the latest payment intent for patient/consultation.
    """
    authorize_patient(db, user, patient_id, require_arrival=False)
    q = select(PaymentIntent).where(PaymentIntent.patient_id == patient_id)
    if consultation_id:
        q = q.where(PaymentIntent.consultation_id == consultation_id)
    else:
        in_prog = db.scalar(
            select(Consultation)
            .where(Consultation.patient_id == patient_id, Consultation.status == "IN_PROGRESS")
        )
        if in_prog:
            rx = db.scalar(select(Prescription).where(Prescription.consultation_id == in_prog.id, Prescription.status == "FINALIZED"))
            if rx:
                q = q.where(PaymentIntent.consultation_id == in_prog.id)
            else:
                raise HTTPException(status_code=404, detail="Consultation is currently in progress; payment request pending completion")
        else:
            latest_completed = db.scalars(
                select(Consultation)
                .where(Consultation.patient_id == patient_id, Consultation.status.in_(["COMPLETED", "finalized"]))
                .order_by(Consultation.completed_at.desc(), Consultation.created_at.desc())
            ).first()

            if latest_completed:
                q = q.where(PaymentIntent.consultation_id == latest_completed.id)
            else:
                two_hours_ago = datetime.utcnow() - timedelta(hours=2)
                q = q.where(PaymentIntent.created_at >= two_hours_ago)

    pi = db.scalars(q.order_by(PaymentIntent.created_at.desc())).first()
    if not pi:
        raise HTTPException(status_code=404, detail="No active payment intent found for this consultation")

    if pi.expires_at and datetime.utcnow() > pi.expires_at and pi.status == "PENDING":
        pi.status = "EXPIRED"
        pi.stage = "EXPIRED"
        db.commit()

    return _payment_dict(pi, db)


@router.post("/payments/stage")
def update_payment_stage(
    body: PaymentStageUpdateRequest,
    db: Session = Depends(get_db),
    user = Depends(require_roles("PATIENT", "DOCTOR"))
):
    """
    Updates the payment workflow progression stage (e.g. READY_ON_PHONE, CONFIRMING, PROCESSING).
    """
    pi = db.get(PaymentIntent, body.intent_id)
    if not pi:
        raise HTTPException(status_code=404, detail="Payment intent not found")
    authorize_patient(db, user, pi.patient_id, require_arrival=False)

    if body.stage not in {"WAITING_FOR_PHONE", "READY_ON_PHONE", "CONFIRMING", "PROCESSING"}:
        raise HTTPException(status_code=422, detail="Invalid nonterminal payment workflow stage")
    if pi.expires_at and datetime.utcnow() > pi.expires_at and pi.status == "PENDING":
        pi.status = "EXPIRED"
        pi.stage = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="Payment intent expired")
    if pi.status != "PENDING":
        raise HTTPException(status_code=409, detail="Payment intent is already terminal")
    pi.stage = body.stage
    db.commit()

    return {"status": "OK", "stage": pi.stage, "intent_id": pi.id}


@router.get("/payments/intents", response_model=list[PaymentIntentResponse])
def list_payment_intents(
    patient_id: str,
    status: str | None = None,
    db: Session = Depends(get_db),
    user = Depends(current_user),
):
    """List the signed-in patient's visit-bound payment requests and demo receipts."""
    authorize_patient(db, user, patient_id, require_arrival=False)
    query = select(PaymentIntent).where(PaymentIntent.patient_id == patient_id)
    if status == "PENDING":
        query = query.where(PaymentIntent.status == "PENDING")
    elif status in {"COMPLETED", "SIMULATED"}:
        query = query.where(PaymentIntent.status.in_(["SIMULATED", "PAID"]))
    elif status:
        query = query.where(PaymentIntent.status == status)
    rows = db.scalars(query.order_by(PaymentIntent.created_at.desc())).all()
    return [_payment_dict(row, db) for row in rows]


@router.get("/payments/{intent_id}", response_model=PaymentIntentResponse)
def get_payment_intent_by_id(
    intent_id: str,
    db: Session = Depends(get_db),
    user = Depends(current_user)
):
    pi = db.get(PaymentIntent, intent_id)
    if not pi:
        raise HTTPException(status_code=404, detail="Payment intent not found")
    authorize_patient(db, user, pi.patient_id, require_arrival=False)
    return _payment_dict(pi, db)


@router.post("/payments/{intent_id}/reject", response_model=PaymentIntentResponse)
def reject_payment(
    intent_id: str,
    db: Session = Depends(get_db),
    user = Depends(require_roles("PATIENT"))
):
    """
    Patient rejects payment on phone. Status updates to REJECTED.
    """
    pi = db.get(PaymentIntent, intent_id)
    if not pi:
        raise HTTPException(status_code=404, detail="Payment intent not found")
    authorize_patient(db, user, pi.patient_id, require_arrival=False)

    if pi.status in {"PAID", "SIMULATED"}:
        raise HTTPException(status_code=409, detail="This request is already complete; it cannot be rejected.")

    if (pi.expires_at and datetime.utcnow() > pi.expires_at) or pi.status == "EXPIRED":
        pi.status = "EXPIRED"
        pi.stage = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="Payment intent expired; cannot reject.")

    if pi.status == "REJECTED":
        return _payment_dict(pi, db)

    pi.status = "REJECTED"
    pi.stage = "REJECTED"

    if pi.consultation_id:
        c = db.get(Consultation, pi.consultation_id)
        if c:
            audit(db, c, "PAYMENT_REJECTED", {
                "intentId": pi.id,
                "amount": pi.amount_total
            })

    db.commit()
    db.refresh(pi)
    return _payment_dict(pi, db)


@router.post("/payments/{intent_id}/confirm", response_model=PaymentIntentResponse)
def confirm_payment(
    intent_id: str,
    body: PaymentConfirmRequest,
    db: Session = Depends(get_db),
    user = Depends(require_roles("PATIENT"))
):
    """
    Patient confirms a prototype authorization. This records a simulation only; it never settles funds.
    """
    pi = db.get(PaymentIntent, intent_id)
    if not pi:
        raise HTTPException(status_code=404, detail="Payment intent not found")
    authorize_patient(db, user, pi.patient_id, require_arrival=False)

    # State validation: reject after reject
    if pi.status == "REJECTED":
        raise HTTPException(status_code=409, detail="Payment request was rejected by patient; cannot confirm.")

    # Replay protection / Idempotency
    if pi.status in {"PAID", "SIMULATED"}:
        return _payment_dict(pi, db)

    # Expiry verification
    if (pi.expires_at and datetime.utcnow() > pi.expires_at) or pi.status == "EXPIRED":
        pi.status = "EXPIRED"
        pi.stage = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="Payment intent expired. Doctor must create a new request.")

    pi.status = "SIMULATED"
    pi.stage = "SIMULATED"
    pi.paid_at = datetime.utcnow()
    pi.payment_method = "OFFLINE_DEMO" if body.offline_demo else "DEMO"
    pi.transaction_ref = body.transaction_ref or f"DEMO/{'OFFLINE' if body.offline_demo else 'LOCAL'}/{secrets.token_hex(4).upper()}"

    if pi.consultation_id:
        c = db.get(Consultation, pi.consultation_id)
        if c:
            audit(db, c, "PAYMENT_SIMULATED", {
                "intentId": pi.id,
                "amount": pi.amount_total,
                "method": pi.payment_method,
                "ref": pi.transaction_ref
            })

    db.commit()
    db.refresh(pi)
    return _payment_dict(pi, db)
