"""Offline-only response-shape tests. No network client is invoked."""
from pathlib import Path
import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.app.ai.providers import GenerationInvalid, GeminiProvider, LocalMockProvider, ProviderError, parse_gemini_payload, safe_response_diagnostic
from backend.app.config import get_settings

context={"patient":{"id":"p"},"today_concern":{"text":"Concern","source_type":"PATIENT_REPORTED","source_id":"pre"},"history":[],"vitals":[],"reports":[],"medications":[],"reconciliation":[{"state":"UNRESOLVED_IDENTITY","source_id":"gug","review_required":True}],"doctor_notes":{"text":"note","source_type":"DOCTOR_AUTHORED","source_id":"consult"}}
local=LocalMockProvider().generate_clinical_draft(context)
payload={"sections":[x.model_dump() for x in local.sections]}

# A: typed structured result.
typed=SimpleNamespace(parsed=payload,text=None,candidates=[])
assert len(parse_gemini_payload(typed).sections)==8
assert safe_response_diagnostic(typed)["has_parsed"]
# B: JSON fallback.
textual=SimpleNamespace(parsed=None,text=json.dumps(payload),candidates=[])
assert len(parse_gemini_payload(textual).sections)==8
assert safe_response_diagnostic(textual)["text_length"]>0
# C/D/E: no content and malformed content are invalid.
for response in (SimpleNamespace(parsed=None,text=None,candidates=[]),SimpleNamespace(parsed=None,text="{}",candidates=[])):
    try: parse_gemini_payload(response); raise AssertionError("invalid response accepted")
    except GenerationInvalid: pass
candidate=SimpleNamespace(finish_reason="SAFETY",finish_message="blocked",content=None)
diagnostic=safe_response_diagnostic(SimpleNamespace(parsed=None,text=None,candidates=[candidate]))
assert diagnostic["candidate_count"]==1 and not diagnostic["candidates"][0]["has_content"]
# F: provider exception maps to ProviderError without a real SDK call.
with patch.dict(os.environ, {"GEMINI_API_KEY":"offline-test-key"}), patch("google.genai.Client") as client:
    get_settings.cache_clear()
    client.return_value.models.generate_content.side_effect=RuntimeError("offline mock failure")
    try: GeminiProvider().generate_clinical_draft(context); raise AssertionError("provider exception accepted")
    except ProviderError: pass
print("offline Gemini response diagnostics A-G passed")
