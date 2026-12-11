from datetime import datetime
from pydantic import BaseModel, Field

class DraftItem(BaseModel):
    text: str
    source_type: str
    source_id: str | None = None
class DraftSection(BaseModel):
    title: str
    items: list[DraftItem] = Field(default_factory=list)
class ClinicalDraftOutput(BaseModel):
    patient_id: str
    consultation_id: str
    generated_at: datetime
    provider: str
    model: str
    prompt_version: str
    sections: list[DraftSection]

class GeminiDraftPayload(BaseModel):
    """Provider-controlled portion only; authoritative IDs/metadata are added by backend."""
    sections: list[DraftSection]
