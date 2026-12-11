from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from .models import Appointment, CaregiverRelationship, Consultation, Patient, User

def user_dict(user: User): return {"id":user.id,"email":user.email,"role":user.role,"display_name":user.display_name,"patient_id":user.patient_id,"doctor_id":user.doctor_id,"caregiver_id":user.caregiver_id}
def authorize_patient(db: Session, user: User, patient_id: str, require_arrival=True):
    if not db.get(Patient, patient_id): raise HTTPException(status_code=404, detail="Patient not found")
    if user.role == "PATIENT" and user.patient_id == patient_id: return
    if user.role == "DOCTOR" and user.doctor_id:
        assigned = any(a.payload.get("doctorId") == user.doctor_id for a in db.scalars(select(Appointment).where(Appointment.patient_id == patient_id)))
        if not assigned:
            raise HTTPException(status_code=403, detail="This patient is not assigned to your OPD.")
        if require_arrival:
            from .routers import _presence_read
            arrival = _presence_read(patient_id, db, doctor_id=user.doctor_id)
            # A consultation opened after authenticated arrival may continue during
            # temporary signal/network loss. New chart access remains gated.
            active = db.scalar(select(Consultation).where(Consultation.patient_id == patient_id, Consultation.doctor_id == user.doctor_id, Consultation.status == "IN_PROGRESS"))
            if not arrival and not active:
                raise HTTPException(status_code=403, detail="Verified AASPAS arrival required before opening the Clinical Story.")
            if arrival:
                if arrival["doctor_id"] != user.doctor_id and not active:
                    raise HTTPException(status_code=403, detail="Verified AASPAS arrival required before opening the Clinical Story.")
                if arrival.get("identity_status") != "CONFIRMED":
                    raise HTTPException(status_code=403, detail="Independent patient identity assurance required before opening protected clinical records.")
        return
    if user.role == "CAREGIVER" and db.scalar(select(CaregiverRelationship).where(CaregiverRelationship.caregiver_id==user.caregiver_id, CaregiverRelationship.patient_id==patient_id)): return
    raise HTTPException(status_code=403, detail="You do not have access to this patient.")
