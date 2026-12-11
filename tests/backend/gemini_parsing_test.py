"""Offline tests for the installed SDK structured-response extraction path."""
from pathlib import Path
import sys
from types import SimpleNamespace
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.app.ai.providers import GenerationInvalid, LocalMockProvider, parse_gemini_payload, validate_draft

context={"patient":{"id":"p"},"today_concern":{"text":"Concern","source_type":"PATIENT_REPORTED","source_id":"pre"},"history":[],"vitals":[],"reports":[],"medications":[],"reconciliation":[{"state":"UNRESOLVED_IDENTITY","source_id":"gug","review_required":True}],"doctor_notes":{"text":"note","source_type":"DOCTOR_AUTHORED","source_id":"consult"}}
local=LocalMockProvider().generate_clinical_draft(context)
fake=SimpleNamespace(parsed={"sections":[x.model_dump() for x in local.sections]},text=None)
payload=parse_gemini_payload(fake)
assert len(payload.sections)==8
validated=local.model_copy(update={"sections":payload.sections})
assert validate_draft(validated,context)
try:
    parse_gemini_payload(SimpleNamespace(parsed=None,text="not-json"))
    raise AssertionError("Malformed structured output should fail")
except GenerationInvalid:
    pass
print("mock Gemini parsed-response and invalid-response checks passed")
