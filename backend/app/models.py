from datetime import datetime
from sqlalchemy import Boolean, DateTime, ForeignKey, JSON, String, Text, Index, text
from sqlalchemy.orm import Mapped, mapped_column
from .database import Base

class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    email: Mapped[str] = mapped_column(String, unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String)
    role: Mapped[str] = mapped_column(String, index=True)
    display_name: Mapped[str] = mapped_column(String)
    patient_id: Mapped[str | None] = mapped_column(String, nullable=True)
    doctor_id: Mapped[str | None] = mapped_column(String, nullable=True)
    caregiver_id: Mapped[str | None] = mapped_column(String, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

class Patient(Base):
    __tablename__ = "patients"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String)
    dob: Mapped[str] = mapped_column(String)
    gender: Mapped[str] = mapped_column(String)
    uhid: Mapped[str] = mapped_column(String, unique=True)
    chronic_conditions: Mapped[list] = mapped_column(JSON, default=list)
    allergies: Mapped[list] = mapped_column(JSON, default=list)
    presence_secret: Mapped[str | None] = mapped_column(String, nullable=True, default=None)

class PresenceChallenge(Base):
    __tablename__ = "presence_challenges"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    nonce: Mapped[str] = mapped_column(String, index=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    visit_id: Mapped[str | None] = mapped_column(String, nullable=True)
    doctor_id: Mapped[str] = mapped_column(String, index=True)
    status: Mapped[str] = mapped_column(String, default="PENDING")
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class PresenceVerification(Base):
    """A short-lived, doctor-bound arrival authorization created only after HMAC verification."""
    __tablename__ = "presence_verifications"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    challenge_id: Mapped[str] = mapped_column(String, ForeignKey("presence_challenges.id"), unique=True, index=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    doctor_id: Mapped[str] = mapped_column(String, index=True)
    visit_id: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="VERIFIED")
    identity_status: Mapped[str] = mapped_column(String, default="UNCONFIRMED")
    identity_method: Mapped[str | None] = mapped_column(String, nullable=True)
    identity_confirmed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    identity_verifier: Mapped[str | None] = mapped_column(String, nullable=True)
    identity_reference: Mapped[str | None] = mapped_column(String, nullable=True)
    verified_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    acoustic_evidence: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class PatientIdentityAssurance(Base):
    """Audit record of independent patient identity assurance."""
    __tablename__ = "patient_identity_assurances"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    doctor_id: Mapped[str] = mapped_column(String, index=True)
    visit_id: Mapped[str | None] = mapped_column(String, nullable=True)
    method: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(String, default="CONFIRMED")
    document_type: Mapped[str | None] = mapped_column(String, nullable=True)
    document_number: Mapped[str | None] = mapped_column(String, nullable=True)
    verified_by: Mapped[str] = mapped_column(String)
    verified_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class DoctorPresenceSession(Base):
    """Persisted AASPAS terminal session; heartbeat expiry is evaluated server-side."""
    __tablename__ = "doctor_presence_sessions"
    doctor_id: Mapped[str] = mapped_column(String, primary_key=True)
    status: Mapped[str] = mapped_column(String, default="OFF")
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_heartbeat: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    activation_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    device_id: Mapped[str | None] = mapped_column(String, nullable=True)
    message: Mapped[str] = mapped_column(String, default="Presence session is OFF.")

class Doctor(Base):
    __tablename__ = "doctors"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String)
    specialty: Mapped[str] = mapped_column(String)
    hospital_id: Mapped[str | None] = mapped_column(String, nullable=True)

class CaregiverRelationship(Base):
    __tablename__ = "caregiver_relationships"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    caregiver_id: Mapped[str] = mapped_column(String, index=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    relationship: Mapped[str] = mapped_column(String)

class Hospital(Base):
    __tablename__ = "hospitals"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str] = mapped_column(String)
    location: Mapped[str] = mapped_column(String)

class PatientRecord(Base):
    __abstract__ = True
    id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    payload: Mapped[dict] = mapped_column(JSON, default=dict)

class Appointment(PatientRecord): __tablename__ = "appointments"
class Visit(PatientRecord): __tablename__ = "visits"
class Report(PatientRecord): __tablename__ = "reports"
class Vital(PatientRecord): __tablename__ = "vitals"
class MedicationAssertion(PatientRecord): __tablename__ = "medication_assertions"
class PreConsultation(PatientRecord):
    __tablename__ = "preconsultations"
    status: Mapped[str] = mapped_column(String, default="DRAFT")
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
class MedicationReconciliation(PatientRecord): __tablename__ = "medication_reconciliations"


class HealthObservation(Base):
    """A source-preserving everyday-health measurement; not a clinical interpretation."""
    __tablename__ = "health_observations"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    metric_type: Mapped[str] = mapped_column(String, index=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)
    unit: Mapped[str] = mapped_column(String, default="")
    observed_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    source_type: Mapped[str] = mapped_column(String, index=True)
    source_device: Mapped[str | None] = mapped_column(String, nullable=True)
    acquisition_method: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="RECORDED")
    sync_timestamp: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    patient_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    metadata_json: Mapped[dict] = mapped_column("metadata", JSON, default=dict)
    synthetic_demo: Mapped[bool] = mapped_column(Boolean, default=False)


class SleepSession(Base):
    __tablename__ = "sleep_sessions"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    start_time: Mapped[datetime] = mapped_column(DateTime, index=True)
    end_time: Mapped[datetime] = mapped_column(DateTime, index=True)
    source_type: Mapped[str] = mapped_column(String, index=True)
    source_device: Mapped[str | None] = mapped_column(String, nullable=True)
    acquisition_method: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="RECORDED")
    sync_timestamp: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    patient_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    metadata_json: Mapped[dict] = mapped_column("metadata", JSON, default=dict)
    synthetic_demo: Mapped[bool] = mapped_column(Boolean, default=False)


class SleepStage(Base):
    __tablename__ = "sleep_stages"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    session_id: Mapped[str] = mapped_column(String, ForeignKey("sleep_sessions.id"), index=True)
    stage: Mapped[str] = mapped_column(String)
    start_time: Mapped[datetime] = mapped_column(DateTime, index=True)
    end_time: Mapped[datetime] = mapped_column(DateTime, index=True)
    source_type: Mapped[str] = mapped_column(String)
    source_device: Mapped[str | None] = mapped_column(String, nullable=True)
    synthetic_demo: Mapped[bool] = mapped_column(Boolean, default=False)


class HealthPulseConsent(Base):
    """An explicit, revocable patient decision to surface Health Pulse for an encounter."""
    __tablename__ = "health_pulse_consents"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    encounter_id: Mapped[str] = mapped_column(String, index=True)
    shared: Mapped[bool] = mapped_column(Boolean, default=False)
    decided_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    decided_by: Mapped[str] = mapped_column(String)
    __table_args__ = (Index("idx_health_pulse_consent_encounter", "patient_id", "encounter_id", unique=True),)

class Consultation(Base):
    __tablename__ = "consultations"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    doctor_id: Mapped[str] = mapped_column(String, index=True)
    status: Mapped[str] = mapped_column(String, default="IN_PROGRESS")
    consent: Mapped[str] = mapped_column(String, default="CONSENT_PENDING")
    doctor_notes: Mapped[str] = mapped_column(Text, default="")
    structured_notes: Mapped[dict] = mapped_column(JSON, default=dict)
    confirmed_clinical_summary: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    recording_transcript: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index(
            "idx_active_consultation_per_patient",
            "patient_id",
            unique=True,
            sqlite_where=text("status = 'IN_PROGRESS'"),
        ),
    )

class ConsultationAuditEvent(Base):
    __tablename__ = "consultation_audit_events"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    consultation_id: Mapped[str] = mapped_column(String, ForeignKey("consultations.id"), index=True)
    patient_id: Mapped[str] = mapped_column(String)
    event_type: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    payload: Mapped[dict] = mapped_column(JSON, default=dict)

class Prescription(Base):
    __tablename__ = "prescriptions"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    consultation_id: Mapped[str] = mapped_column(String, ForeignKey("consultations.id"), unique=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    doctor_id: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(String, default="DRAFT")
    clinical_assessment: Mapped[list] = mapped_column(JSON, default=list)
    investigations: Mapped[list] = mapped_column(JSON, default=list)
    doctor_instructions: Mapped[str] = mapped_column(Text, default="")
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

class PrescriptionItem(Base):
    __tablename__ = "prescription_items"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    prescription_id: Mapped[str] = mapped_column(String, ForeignKey("prescriptions.id"), index=True)
    medicine: Mapped[str] = mapped_column(String)
    strength: Mapped[str] = mapped_column(String, default="")
    dose: Mapped[str] = mapped_column(String, default="")
    frequency: Mapped[str] = mapped_column(String, default="")
    route: Mapped[str] = mapped_column(String, default="Oral")
    duration: Mapped[str] = mapped_column(String, default="")
    instructions: Mapped[str] = mapped_column(String, default="")
    quantity: Mapped[str] = mapped_column(String, default="")

class AIDraft(Base):
    __tablename__ = "ai_drafts"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    consultation_id: Mapped[str] = mapped_column(String, index=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    content: Mapped[str] = mapped_column(Text)
    provider: Mapped[str] = mapped_column(String, default="local")
    model: Mapped[str] = mapped_column(String, default="deterministic-local-v1")
    prompt_version: Mapped[str] = mapped_column(String, default="v1")
    status: Mapped[str] = mapped_column(String, default="GENERATED")
    reviewed_content: Mapped[str | None] = mapped_column(Text, nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    reviewed_by: Mapped[str | None] = mapped_column(String, nullable=True)
    review_status: Mapped[str] = mapped_column(String, default="DRAFT") # Legacy compatibility.
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

class PaymentIntent(Base):
    __tablename__ = "payment_intents"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    consultation_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    prescription_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    patient_id: Mapped[str] = mapped_column(String, index=True)
    doctor_id: Mapped[str] = mapped_column(String, default="d-divya")
    amount_consultation: Mapped[int] = mapped_column(default=300)
    amount_medicines: Mapped[int] = mapped_column(default=450)
    amount_other: Mapped[int] = mapped_column(default=0)
    other_description: Mapped[str | None] = mapped_column(String, nullable=True)
    amount_total: Mapped[int] = mapped_column(default=750)
    currency: Mapped[str] = mapped_column(String, default="INR")
    status: Mapped[str] = mapped_column(String, default="PENDING", index=True)
    stage: Mapped[str] = mapped_column(String, default="CREATED")
    upi_uri: Mapped[str | None] = mapped_column(String, nullable=True)
    transaction_ref: Mapped[str | None] = mapped_column(String, nullable=True)
    payment_method: Mapped[str] = mapped_column(String, default="UPI")
    signature: Mapped[str | None] = mapped_column(String, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class PresenceStage(Base):
    __tablename__ = "presence_stages"
    doctor_id: Mapped[str] = mapped_column(String, primary_key=True)
    patient_id: Mapped[str] = mapped_column(String, primary_key=True)
    stage: Mapped[str] = mapped_column(String)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
