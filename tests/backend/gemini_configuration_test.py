from pathlib import Path
import os
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.app.ai.providers import GenerationInvalid, ProviderUnavailable, provider_from_env, validate_draft
from backend.app.config import get_settings
from backend.app.ai.schemas import ClinicalDraftOutput, DraftItem, DraftSection

os.environ["AI_PROVIDER"]="gemini"
original_key=os.environ.get("GEMINI_API_KEY")
os.environ["GEMINI_API_KEY"]=""
get_settings.cache_clear()
try:
    provider_from_env()
    raise AssertionError("Gemini must not initialize without a key")
except ProviderUnavailable:
    print("missing Gemini key is safe")
finally:
    os.environ["AI_PROVIDER"]="local"
    if original_key is None: os.environ.pop("GEMINI_API_KEY", None)
    else: os.environ["GEMINI_API_KEY"]=original_key
    get_settings.cache_clear()

context={"today_concern":{"source_id":"pre","source_type":"PATIENT_REPORTED"},"doctor_notes":{"source_id":"consult","text":"note"},"history":[],"vitals":[],"reports":[],"medications":[],"reconciliation":[{"state":"UNRESOLVED_IDENTITY","source_id":"gug","review_required":True}]}
titles=["Chief Concern","Relevant History","Current / Reported Medications","Recent Reports","Recent Vitals","Patient-Reported Changes","Reconciliation Items Requiring Review","Information Gaps / Follow-up Questions"]
sections=[DraftSection(title=t,items=[DraftItem(text="Not documented",source_type="EXISTING_RECORD")]) for t in titles]
sections[6]=DraftSection(title=titles[6],items=[DraftItem(text="Identity unresolved; doctor verification required.",source_type="UNRESOLVED",source_id="gug")])
valid=ClinicalDraftOutput(patient_id="p",consultation_id="consult",generated_at="2026-01-01T00:00:00Z",provider="test",model="test",prompt_version="v1",sections=sections)
assert validate_draft(valid,context)
sections[0]=DraftSection(title=titles[0],items=[DraftItem(text="Start taking a medicine",source_type="PATIENT_REPORTED",source_id="pre")])
unsafe=ClinicalDraftOutput(patient_id="p",consultation_id="consult",generated_at="2026-01-01T00:00:00Z",provider="test",model="test",prompt_version="v1",sections=sections)
try:
    validate_draft(unsafe,context)
    raise AssertionError("unsafe wording must fail")
except GenerationInvalid:
    print("deterministic safety validator rejects prohibited wording")
