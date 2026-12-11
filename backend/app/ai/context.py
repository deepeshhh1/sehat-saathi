from sqlalchemy import select
from sqlalchemy.orm import Session
from ..models import Consultation, MedicationAssertion, MedicationReconciliation, Patient, PreConsultation, Report, Vital, Visit

def _records(db, model, patient_id): return [x.payload | {"id":x.id} for x in db.scalars(select(model).where(model.patient_id==patient_id)).all()]
def build_clinical_context(db: Session, patient_id: str, consultation_id: str):
    patient=db.get(Patient,patient_id); consultation=db.get(Consultation,consultation_id)
    pre=db.scalar(select(PreConsultation).where(PreConsultation.patient_id==patient_id, PreConsultation.status=="CONFIRMED"))
    history=[{"text":f"{x.get('date','Undated')}: {x.get('reason','Visit record')}","source_type":"EXISTING_RECORD","source_id":x["id"]} for x in _records(db,Visit,patient_id)[-3:]]
    transcript=(consultation.recording_transcript or {}).get("transcript","").strip()
    if transcript:
        history.append({"text":f"Consultation transcript (verbatim; speaker attribution not established): {transcript}","source_type":"PATIENT_REPORTED","source_id":consultation.id})
    return {
        "version":"clinical-context-v1",
        "patient":{"id":patient.id,"name":patient.name,"dob":patient.dob,"gender":patient.gender,"chronic_conditions":patient.chronic_conditions,"source_type":"EXISTING_RECORD"},
        "today_concern":{"text":(pre.payload.get("reason") if pre else "No confirmed concern recorded"),"source_type":"PATIENT_REPORTED" if pre else "EXISTING_RECORD","source_id":pre.id if pre else None},
        "history":history,
        "vitals":[{"text":f"{x.get('type')}: {x.get('value')} {x.get('unit','')} ({x.get('date')})","source_type":"PATIENT_REPORTED" if x.get("status")=="PATIENT_REPORTED" else "EXISTING_RECORD","source_id":x["id"]} for x in _records(db,Vital,patient_id)[-3:]],
        "reports":[{"text":f"{x.get('reportType','Report')} · {x.get('facility','Source unavailable')} ({x.get('date')})","source_type":"EXISTING_RECORD","source_id":x["id"]} for x in _records(db,Report,patient_id)[-3:]],
        "medications":[{"text":x.get("originalWording","Unknown medicine"),"source_type":"PATIENT_REPORTED" if x.get("sourceType")=="PATIENT_REPORTED" else "EXISTING_RECORD","source_id":x["id"],"status":x.get("status")} for x in _records(db,MedicationAssertion,patient_id)],
        "reconciliation":[{"text":f"{x.get('displayName')}: {x.get('state')}","source_type":"UNRESOLVED" if x.get("state")=="UNRESOLVED_IDENTITY" else "DERIVED_RECONCILIATION","source_id":x["id"],"state":x.get("state"),"review_required":x.get("reviewRequired",False)} for x in _records(db,MedicationReconciliation,patient_id)],
        "doctor_notes":{"text":consultation.doctor_notes or "No doctor notes recorded.","source_type":"DOCTOR_AUTHORED","source_id":consultation.id},
    }
