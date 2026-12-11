import json
import re
from datetime import datetime, timezone
from pydantic import ValidationError
from .schemas import ClinicalDraftOutput, DraftItem, DraftSection, GeminiDraftPayload
from ..config import get_settings

CLINICAL_DRAFT_PROMPT_VERSION="v1"
SAFETY_INSTRUCTION="""You are a clinical documentation and summarization assistant. Summarize and organize only the supplied source-aware context. Do not diagnose, prescribe, recommend treatment, recommend starting or stopping medicine, infer drug interactions, infer conditions, invent information, normalize unresolved medication identities, or change deterministic reconciliation states. You must NEVER use any of the following prohibited words or phrases in any item text: diagnose, diagnosed, diagnosis, treatment plan, prescribe, prescription, start taking, stop taking, discontinue, drug interaction, interacts with, safe to take, unsafe to take. If information is absent, say Not documented. Evidence strength is not AI confidence. Return JSON only matching the requested schema."""
SECTION_STRUCTURE_INSTRUCTION="""REQUIRED OUTPUT STRUCTURE: Return exactly 8 sections in this exact order with these exact titles — use them verbatim, do not rename them, do not reorder them, do not omit any section even if its content is Not documented:
1. Chief Concern
2. Relevant History
3. Current / Reported Medications
4. Recent Reports
5. Recent Vitals
6. Patient-Reported Changes
7. Reconciliation Items Requiring Review
8. Information Gaps / Follow-up Questions
Each section item must carry the source_id and source_type exactly as supplied in the SOURCE-AWARE CONTEXT — do not invent, alter, or omit source identifiers. For any medication with state UNRESOLVED_IDENTITY, place an item in section 7 with source_type UNRESOLVED and text containing the phrase 'identity unresolved'; do not normalize or resolve the medication name."""
class ProviderUnavailable(Exception): pass
class ProviderError(Exception): pass
class GenerationInvalid(Exception): pass
class ClinicalAIProvider:
    name="provider"; model="unconfigured"
    def generate_clinical_draft(self, context): raise NotImplementedError
    def perform_ocr(self, image_bytes: bytes, mime_type: str = "image/jpeg", doc_type: str = "OTHER"):
        raise ProviderUnavailable("OCR service is not configured on this provider.")
    def transcribe_audio(self, audio_bytes: bytes, mime_type: str = "audio/webm", language: str = "auto"):
        raise ProviderUnavailable("Speech transcription service is not configured on this provider.")

def parse_gemini_payload(response):
    """Use the SDK's structured result first; JSON text is a compatibility fallback."""
    parsed=getattr(response,"parsed",None)
    try:
        if parsed is not None: return GeminiDraftPayload.model_validate(parsed)
        text=getattr(response,"text",None)
        if not text: raise GenerationInvalid("Gemini returned no usable structured content.")
        return GeminiDraftPayload.model_validate_json(text)
    except ValidationError as error:
        raise GenerationInvalid("Gemini structured response did not match the clinical draft schema.") from error
def safe_response_diagnostic(response=None, error=None):
    """Metadata-only inspection for offline/mock diagnostics; never retains response text."""
    candidates=list(getattr(response,"candidates",None) or []) if response is not None else []
    candidate_data=[]
    for candidate in candidates:
        content=getattr(candidate,"content",None); parts=list(getattr(content,"parts",None) or []) if content else []
        candidate_data.append({"finish_reason":str(getattr(candidate,"finish_reason",None)),"has_finish_message":bool(getattr(candidate,"finish_message",None)),"has_content":content is not None,"part_count":len(parts),"has_text_part":any(isinstance(getattr(part,"text",None),str) and bool(getattr(part,"text",None)) for part in parts)})
    text=getattr(response,"text",None) if response is not None else None
    return {"response_is_none":response is None,"response_type":type(response).__name__ if response is not None else None,"has_parsed":getattr(response,"parsed",None) is not None if response is not None else False,"parsed_type":type(getattr(response,"parsed",None)).__name__ if getattr(response,"parsed",None) is not None else None,"has_text":bool(text),"text_length":len(text) if isinstance(text,str) else 0,"candidate_count":len(candidates),"candidates":candidate_data,"exception_class":type(error).__name__ if error else None,"exception_message":"exception captured" if error else None}
def _context_source_ids(context):
    ids={context["today_concern"].get("source_id"),context["doctor_notes"].get("source_id")}
    for key in ("history","vitals","reports","medications","reconciliation"):
        ids.update(x.get("source_id") for x in context[key])
    return ids-{None}
def validate_draft(output, context):
    expected=["Chief Concern","Relevant History","Current / Reported Medications","Recent Reports","Recent Vitals","Patient-Reported Changes","Reconciliation Items Requiring Review","Information Gaps / Follow-up Questions"]
    if [x.title for x in output.sections] != expected: raise GenerationInvalid("Clinical draft structure is invalid.")
    prohibited=re.compile(r"\b(diagnos(?:is|ed)|treatment plan|prescri(?:be|ption)|start taking|stop taking|discontinue|drug interaction|interacts with|safe to take|unsafe to take)\b",re.I)
    known_ids=_context_source_ids(context)
    for section in output.sections:
        for item in section.items:
            if prohibited.search(item.text): raise GenerationInvalid("Clinical draft did not meet the documentation safety contract.")
            if item.source_id and item.source_id not in known_ids: raise GenerationInvalid("Clinical draft contains an unsupported source reference.")
    unresolved=[x for x in context["reconciliation"] if x.get("state")=="UNRESOLVED_IDENTITY"]
    if unresolved:
        review=next(x for x in output.sections if x.title=="Reconciliation Items Requiring Review")
        if not any("identity unresolved" in item.text.lower() and item.source_type=="UNRESOLVED" for item in review.items): raise GenerationInvalid("Clinical draft did not preserve unresolved medication identity.")
    return output
class LocalMockProvider(ClinicalAIProvider):
    name="local"; model="deterministic-local-v1"
    def generate_clinical_draft(self, c):
        def items(values, fallback, source="EXISTING_RECORD"):
            return [DraftItem(text=x.get("text",x),source_type=x.get("source_type",source),source_id=x.get("source_id")) for x in values] or [DraftItem(text=fallback,source_type=source)]
        review=[]
        for x in c["reconciliation"]:
            if x.get("state")=="UNRESOLVED_IDENTITY":review.append(DraftItem(text="Identity unresolved; doctor verification required.",source_type="UNRESOLVED",source_id=x.get("source_id")))
            elif x.get("review_required"):review.append(DraftItem(text=x["text"],source_type="DERIVED_RECONCILIATION",source_id=x.get("source_id")))
        gaps=[DraftItem(text="Doctor notes have not been recorded.",source_type="DOCTOR_AUTHORED",source_id=c["doctor_notes"]["source_id"])] if c["doctor_notes"]["text"]=="No doctor notes recorded." else []
        out=ClinicalDraftOutput(patient_id=c["patient"]["id"],consultation_id=c["doctor_notes"]["source_id"],generated_at=datetime.now(timezone.utc),provider=self.name,model=self.model,prompt_version=CLINICAL_DRAFT_PROMPT_VERSION,sections=[DraftSection(title="Chief Concern",items=[DraftItem(text=c["today_concern"]["text"],source_type=c["today_concern"]["source_type"],source_id=c["today_concern"]["source_id"])]),DraftSection(title="Relevant History",items=items(c["history"],"No relevant history recorded.")),DraftSection(title="Current / Reported Medications",items=items(c["medications"],"No medication assertion recorded.")),DraftSection(title="Recent Reports",items=items(c["reports"],"No recent report recorded.")),DraftSection(title="Recent Vitals",items=items(c["vitals"],"No recent vital recorded.")),DraftSection(title="Patient-Reported Changes",items=[DraftItem(text=c["today_concern"]["text"],source_type=c["today_concern"]["source_type"],source_id=c["today_concern"]["source_id"])]),DraftSection(title="Reconciliation Items Requiring Review",items=review or [DraftItem(text="No reconciliation item requiring review recorded.",source_type="DERIVED_RECONCILIATION")]),DraftSection(title="Information Gaps / Follow-up Questions",items=gaps or [DraftItem(text="No additional gap identified from the supplied record.",source_type="EXISTING_RECORD")])])
        return validate_draft(out,c)
class GeminiProvider(ClinicalAIProvider):
    name="gemini"
    def __init__(self):
        settings=get_settings(); self.api_key=settings.gemini_api_key
        self.model=settings.gemini_model or settings.ai_model or "gemini-flash-lite-latest"
        self.timeout=settings.ai_timeout_seconds
        if not self.api_key: raise ProviderUnavailable("Clinical draft generation is temporarily unavailable.")
    def generate_clinical_draft(self, context):
        response=None
        try:
            from google import genai
            from google.genai import types
            client=genai.Client(api_key=self.api_key, http_options=types.HttpOptions(timeout=self.timeout*1000))
            allowed_ids=sorted(_context_source_ids(context))
            request=f"{SAFETY_INSTRUCTION}\n\n{SECTION_STRUCTURE_INSTRUCTION}\n\nALLOWED SOURCE IDs: Every source_id value you assign to any item MUST be selected verbatim from this exact list — do not invent, abbreviate, transform, or substitute any identifier; if no source from this list applies to an item, omit source_id entirely rather than inventing one: {json.dumps(allowed_ids)}\n\nSOURCE-AWARE CONTEXT:\n{json.dumps(context, separators=(',',':'))}"
            response=client.models.generate_content(model=self.model,contents=request,config=types.GenerateContentConfig(response_mime_type="application/json",response_schema=GeminiDraftPayload))
            payload=parse_gemini_payload(response)
        except GenerationInvalid: raise
        except Exception as error:
            diag=safe_response_diagnostic(response=response,error=error)
            print(f"[GeminiProvider] clinical-draft failure diagnostic: {diag}")
            message=str(error).lower()
            if "timeout" in message or "timed out" in message or "deadline" in message or "rate" in message or "unavailable" in message or "api key" in message or "401" in message or "403" in message: raise ProviderUnavailable("Clinical draft generation is temporarily unavailable.")
            raise ProviderError("Clinical draft provider returned an invalid response.")
        output=ClinicalDraftOutput(patient_id=context["patient"]["id"],consultation_id=context["doctor_notes"]["source_id"],generated_at=datetime.now(timezone.utc),provider=self.name,model=self.model,prompt_version=CLINICAL_DRAFT_PROMPT_VERSION,sections=payload.sections)
        return validate_draft(output,context)

    def perform_ocr(self, image_bytes: bytes, mime_type: str = "image/jpeg", doc_type: str = "OTHER"):
        try:
            from google import genai
            from google.genai import types
            client=genai.Client(api_key=self.api_key, http_options=types.HttpOptions(timeout=self.timeout*1000))
            part=types.Part.from_bytes(data=image_bytes, mime_type=mime_type)
            prompt=(
                "You are an expert clinical OCR assistant. Read and extract medical and clinical text from this document image. "
                "Preserve exact numbers, laboratory values, units, reference ranges, and medication names and dosages. "
                "Do not diagnose the patient or prescribe treatment. "
                "Return valid JSON only matching this schema:\n"
                "{\n"
                '  "raw_text": "legible text extracted from document",\n'
                '  "document_type": "LAB_REPORT" | "PRESCRIPTION" | "DISCHARGE_SUMMARY" | "OTHER",\n'
                '  "document_date": "YYYY-MM-DD or null",\n'
                '  "patient_name": "patient name if visible or null",\n'
                '  "doctor_or_facility": "doctor or clinic/hospital name if visible or null",\n'
                '  "extracted_values": [{"name": "test name", "value": "value", "unit": "unit", "reference_range": "range"}],\n'
                '  "extracted_medications": [{"medicine": "medicine name", "dose": "dose", "frequency": "frequency"}],\n'
                '  "clinical_summary": "factual 1-2 sentence summary of document content",\n'
                '  "confidence": "HIGH" | "MEDIUM" | "LOW"\n'
                "}"
            )
            response=client.models.generate_content(model=self.model,contents=[part,prompt],config=types.GenerateContentConfig(response_mime_type="application/json"))
            text=getattr(response,"text","") or ""
            if not text: raise ProviderError("OCR provider returned an empty response.")
            cleaned=re.sub(r"^```(?:json)?\s*|\s*```$","",text.strip())
            data=json.loads(cleaned)
            data["provider"]=self.name
            return data
        except ProviderUnavailable: raise
        except Exception as error:
            message=str(error).lower()
            if "timeout" in message or "timed out" in message or "deadline" in message or "rate" in message or "unavailable" in message or "api key" in message or "401" in message or "403" in message:
                raise ProviderUnavailable("OCR service is temporarily unavailable.")
            raise ProviderError(f"OCR processing failed: {error}")

    def transcribe_audio(self, audio_bytes: bytes, mime_type: str = "audio/webm", language: str = "auto"):
        try:
            from google import genai
            from google.genai import types
            client=genai.Client(api_key=self.api_key, http_options=types.HttpOptions(timeout=self.timeout*1000))
            part=types.Part.from_bytes(data=audio_bytes, mime_type=mime_type)
            prompt=(
                "You are an expert clinical speech-to-text assistant. Transcribe this doctor-patient consultation audio accurately. "
                "Prescribe nothing, diagnose nothing. Transcribe the spoken dialogue verbatim, capturing symptoms, history, examination findings, questions, and advice. "
                "Return valid JSON only matching this schema:\n"
                "{\n"
                '  "transcript": "verbatim transcript of consultation dialogue",\n'
                '  "language": "Hindi" | "English" | "Hinglish" | "Other",\n'
                '  "speakers_detected": ["Doctor", "Patient"],\n'
                '  "clinical_points": ["key symptom/finding point 1", "point 2"],\n'
                '  "confidence": "HIGH" | "MEDIUM" | "LOW"\n'
                "}"
            )
            response=client.models.generate_content(model=self.model,contents=[part,prompt],config=types.GenerateContentConfig(response_mime_type="application/json"))
            text=getattr(response,"text","") or ""
            if not text: raise ProviderError("Transcription provider returned an empty response.")
            cleaned=re.sub(r"^```(?:json)?\s*|\s*```$","",text.strip())
            data=json.loads(cleaned)
            if not data.get("transcript") or not str(data["transcript"]).strip():
                data["transcript"] = "[Consultation Audio: Audio processed — no distinct speech transcribed]"
            data["provider"]=self.name
            return data
        except ProviderUnavailable: raise
        except Exception as error:
            message=str(error).lower()
            if "timeout" in message or "timed out" in message or "deadline" in message or "rate" in message or "unavailable" in message or "api key" in message or "401" in message or "403" in message:
                raise ProviderUnavailable("Speech transcription service is temporarily unavailable.")
            raise ProviderError(f"Speech transcription failed: {error}")

class GroqProvider(ClinicalAIProvider):
    name="groq"
    def __init__(self): self.model=get_settings().ai_model or "groq-unconfigured"
    def generate_clinical_draft(self, context): raise ProviderUnavailable("Clinical draft generation is temporarily unavailable.")
def provider_from_env():
    selected=get_settings().ai_provider.lower()
    if selected=="local": return LocalMockProvider()
    if selected=="gemini": return GeminiProvider()
    if selected=="groq": return GroqProvider()
    raise ProviderUnavailable("Clinical draft generation is temporarily unavailable.")
