from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field, StringConstraints, model_validator
from typing import Annotated

class LoginRequest(BaseModel): email: str; password: str
class TokenResponse(BaseModel): access_token: str; token_type: str = "bearer"; user: dict
class NotesRequest(BaseModel):
    notes: str = Field(default="", max_length=10000)
    structured_notes: dict = Field(default_factory=dict)

class ClinicalSummaryConfirmRequest(BaseModel):
    summary: str = Field(default="", max_length=20000)
    history_points: list = Field(default_factory=list)
    doctor_observations: str = Field(default="", max_length=10000)

class ConsentRequest(BaseModel): consent: str
class PreconsultationRequest(BaseModel):
    payload: dict = Field(default_factory=dict)
    status: str = "DRAFT"

class PreconsultationStartRequest(BaseModel):
    patient_id: str | None = None
    mode: str = "FRESH"
    restart: bool = False

class PreconsultationMessageRequest(BaseModel):
    answer: str
    question_id: str
    option_selected: str | None = None
    source: str = "PATIENT_INPUT"
    document_data: dict | None = None

class PreconsultationSubmitRequest(BaseModel):
    summary: dict | None = None
class PrescriptionItemRequest(BaseModel):
    medicine: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    strength: str = ""
    dose: str = ""
    frequency: str = ""
    route: str = "Oral"
    duration: str = ""
    instructions: str = ""
    quantity: str = ""

class PrescriptionDraftRequest(BaseModel):
    clinical_assessment: list = Field(default_factory=list)
    investigations: list = Field(default_factory=list)
    doctor_instructions: str = Field(default="", max_length=20000)

class ClinicalDraftRequest(BaseModel): patient_id: str; consultation_id: str
class DraftReviewRequest(BaseModel): reviewed_content: str = Field(max_length=20000)

class AttestationRequest(BaseModel):
    attested: bool = False

class OCRRequest(BaseModel):
    image_base64: str
    mime_type: str = "image/jpeg"
    document_type: str = "OTHER"
    patient_id: str | None = None

class OCRResponse(BaseModel):
    raw_text: str = ""
    document_type: str = "OTHER"
    document_date: str | None = None
    patient_name: str | None = None
    doctor_or_facility: str | None = None
    extracted_values: list = Field(default_factory=list)
    extracted_medications: list = Field(default_factory=list)
    clinical_summary: str = ""
    confidence: str = "MEDIUM"
    provider: str = "gemini"

class TranscriptionRequest(BaseModel):
    audio_base64: str
    mime_type: str = "audio/webm"
    language: str = "auto"
    consultation_id: str

class TranscriptionResponse(BaseModel):
    transcript: str = ""
    language: str = "auto"
    speakers_detected: list = Field(default_factory=list)
    clinical_points: list = Field(default_factory=list)
    confidence: str = "MEDIUM"
    provider: str = "gemini"

class ConsultationTranscriptRequest(BaseModel):
    transcript: str = Field(default="", max_length=50000)
    audio_duration_seconds: float = 0.0
    language: str = "auto"

class PresenceChallengeRequest(BaseModel):
    patient_id: str
    visit_id: str | None = None

class PresenceChallengeResponse(BaseModel):
    challenge_id: str
    nonce: str
    patient_id: str
    visit_id: str | None = None
    expires_in_seconds: int

class AcousticEvidence(BaseModel):
    """Measurement captured by the phone microphone before check-in."""
    observed_frequency_hz: float = Field(ge=18_000, le=22_000)
    snr_db: float = Field(ge=-80, le=120)
    signal_rms: float = Field(ge=0, le=1)
    noise_rms: float = Field(ge=0, le=1)
    confirmation_frames: int = Field(ge=1, le=20)
    captured_at: str = Field(min_length=1, max_length=40)
    source: str = Field(default="PHONE_MICROPHONE", max_length=40)

class IdentityConfirmRequest(BaseModel):
    patient_id: str
    method: str = Field(description="Verification method: IN_PERSON_UHID_MATCH, IN_PERSON_GOVERNMENT_ID, or PATIENT_CREDENTIAL_AUTHENTICATION")
    document_type: str | None = None
    document_number: str | None = None
    notes: str | None = None

class IdentityConfirmResponse(BaseModel):
    status: str
    patient_id: str
    identity_status: str
    method: str
    verified_at: str
    message: str

class PresenceVerifyRequest(BaseModel):
    challenge_id: str
    patient_id: str
    proof_token: str
    acoustic_evidence: AcousticEvidence | None = None
    identity_confirmation: IdentityConfirmRequest | None = None

class PresenceVerifyResponse(BaseModel):
    status: str
    patient_id: str
    patient_name: str
    identity_status: str = "UNCONFIRMED"
    message: str
    demo: bool = False


class DemoCheckinRequest(BaseModel):
    patient_id: str


class PresenceSessionStartRequest(BaseModel):
    device_id: str | None = None
    immediate: bool = False


class PresenceSessionResponse(BaseModel):
    doctor_id: str
    status: str
    demo_mode: bool = False
    started_at: str | None = None
    last_heartbeat: str | None = None
    expires_in_seconds: int = 0
    initialization_remaining_seconds: float = 0.0
    device_id: str | None = None
    message: str = ""


class PaymentIntentCreateRequest(BaseModel):
    consultation_id: str | None = None
    prescription_id: str | None = None
    patient_id: str = "p-ramesh"
    amount_consultation: int = Field(default=300, ge=0, strict=True)
    amount_medicines: int = Field(default=450, ge=0, strict=True)
    amount_other: int = Field(default=0, ge=0, strict=True)
    other_description: str | None = None
    amount_total: int = Field(default=750, ge=0, strict=True)


class PaymentStageUpdateRequest(BaseModel):
    intent_id: str
    stage: str


class PaymentConfirmRequest(BaseModel):
    payment_method: str = "UPI"
    transaction_ref: str | None = None
    upi_vpa: str | None = None
    offline_demo: bool = False


class PaymentIntentResponse(BaseModel):
    id: str
    consultation_id: str | None = None
    prescription_id: str | None = None
    patient_id: str
    doctor_id: str
    doctor_name: str = "Dr. Divya Mehta"
    clinic_name: str = "Kangra District Hospital"
    amount_consultation: int
    amount_medicines: int
    amount_other: int = 0
    other_description: str | None = None
    amount_total: int
    currency: str = "INR"
    status: str
    stage: str = "CREATED"
    signature: str | None = None
    expires_at: str | None = None
    expires_in_seconds: int = 900
    upi_uri: str | None = None
    transaction_ref: str | None = None
    payment_method: str = "UPI"
    paid_at: str | None = None
    patient_name: str | None = None
    patient_uhid: str | None = None
    patient_token: str | None = None
    clinical_assessment: str | None = None
    doctor_instructions: str | None = None
    consultation_label: str = "General Medicine Consultation"
    medicines: list[dict] = []
    created_at: str


class HealthObservationCreateRequest(BaseModel):
    metric_type: Literal["HEART_RATE", "ACTIVITY", "BLOOD_PRESSURE", "BLOOD_GLUCOSE"]
    value: dict = Field(default_factory=dict)
    unit: str = Field(min_length=1, max_length=24)
    timestamp: datetime
    source_type: Literal["WEARABLE", "PHONE", "MEDICAL_DEVICE", "MANUAL"]
    source_device: str | None = Field(default=None, max_length=120)
    acquisition_method: str | None = Field(default=None, max_length=120)
    status: Literal["SYNCED", "ESTIMATED", "PATIENT_ENTERED", "RECORDED"]
    patient_confirmed: bool = False
    metadata: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_measurement(self):
        if self.metric_type == "BLOOD_PRESSURE":
            if self.source_type == "PHONE":
                raise ValueError("A phone cannot be recorded as a blood-pressure source.")
            if not all(isinstance(self.value.get(key), (int, float)) and self.value[key] > 0 for key in ("systolic", "diastolic")):
                raise ValueError("Blood pressure requires positive systolic and diastolic values.")
        elif self.metric_type == "BLOOD_GLUCOSE":
            if self.source_type == "PHONE":
                raise ValueError("A phone cannot be recorded as a blood-glucose source.")
            if not isinstance(self.value.get("value"), (int, float)) or self.value["value"] <= 0:
                raise ValueError("Blood glucose requires a positive value.")
        elif not isinstance(self.value.get("value"), (int, float)) or self.value["value"] < 0:
            raise ValueError("This metric requires a non-negative numeric value.")
        return self


class HealthPulseConsentRequest(BaseModel):
    encounter_id: str = Field(min_length=1, max_length=120)
    shared: bool
