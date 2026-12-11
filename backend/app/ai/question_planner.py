"""
backend/app/ai/question_planner.py — Adaptive Pre-Consultation Question Planner
==============================================================================
Generates context-aware, complaint-driven pre-consultation questions.
Enforces clinical safety:
- NO diagnosis or prescribing
- ONE question at a time
- Strictly NO pain questions unless pain was mentioned
- Timeline memory (no duplicate 'when did this start?' if already given)
- Contradiction detection and clarification
- Preserves exact patient wording and unresolved medication identities (e.g. Guggulu)
- Dynamic stopping logic when sufficient clinical history is gathered
"""

import re
from typing import Any


def _normalize(text: str) -> str:
    return " ".join(str(text or "").lower().split())


def _extract_timeline(text: str) -> str | None:
    """Extracts duration/onset from natural text if present."""
    norm = _normalize(text)
    # Detect '3 din', '3 days', '3 dino se', 'teen din'
    m_days = re.search(r"(\d+|ek|do|teen|chaar|panch)\s*(?:din|day|dino|days)", norm)
    if m_days:
        return f"{m_days.group(1)} days"
    m_weeks = re.search(r"(\d+|ek|do)\s*(?:hafte|week|hafta|weeks)", norm)
    if m_weeks:
        return f"{m_weeks.group(1)} weeks"
    if "aaj" in norm or "today" in norm or "subah se" in norm:
        return "Today"
    if "kal se" in norm or "yesterday" in norm:
        return "1 day ago"
    return None


def _extract_trigger(text: str) -> str | None:
    """Extracts trigger context (e.g., after lunch/meals)."""
    norm = _normalize(text)
    if any(k in norm for k in ["lunch ke baad", "after lunch", "khana khane ke baad", "after meal", "after meals"]):
        return "After lunch / meals"
    if any(k in norm for k in ["khade hone par", "standing up", "uthne par"]):
        return "When standing up"
    if any(k in norm for k in ["subah", "morning", "uthne ke baad"]):
        return "Morning"
    if any(k in norm for k in ["activity", "chalne par", "walking", "kaam karte"]):
        return "During activity"
    return None


def _is_pain_related(text: str) -> bool:
    """Checks whether the complaint or context involves pain."""
    norm = _normalize(text)
    return any(k in norm for k in ["dard", "pain", "ache", "chubhan", "aenthan", "cramp", "dukhta", "headache", "chest pain"])


def _question(question_id: str, text: str, options: list[str], reason_context: str, suggested_option: str | None = None) -> dict:
    result = {
        "question_id": question_id,
        "topic": question_id,
        "question_text": text,
        "response_type": "choice",
        "options": options if any(_is_other_trigger(option) for option in options) else [*options, "Other / Write your answer"],
        "allow_other": True,
        "allow_voice": True,
        "reason_context": reason_context,
        "required": True,
    }
    if suggested_option:
        result["suggested_option"] = suggested_option
    return result


def plan_initial_question(patient: dict, context: dict | None = None, mode: str = "FRESH") -> dict:
    """First question opening the consultation intake."""
    name_part = str(patient.get("name", "ji")).split()[0]
    if mode == "PREFILLED":
        conditions = context.get("conditions", []) if context else []
        medications = context.get("medications", []) if context else []
        options = ["I have a new symptom", "Follow-up / existing condition", "Medication-related concern"]
        if not conditions:
            options.remove("Follow-up / existing condition")
        if not medications:
            options.remove("Medication-related concern")
        return _question(
            "chief_concern",
            f"Namaste {name_part} ji. Aaj aap doctor se kis baat ke liye milna chahte hain?",
            options,
            "Identifying today's concern without treating a prior record as a current answer",
        )
    return {
        "question_id": "chief_concern",
        "topic": "concern",
        "question_text": f"Namaste {name_part} ji. Aaj aap doctor ke paas kis takleef ya jaanch ke liye aaye hain?",
        "response_type": "choice",
        "options": [
            "Lunch ke baad chakkar aa rahe hain, 3 din se",
            "Routine diabetes aur blood pressure review",
            "Pet mein dard ho raha hai",
            "Khansi aur gale mein takleef",
            "Other / Write your answer"
        ],
        "allow_other": True,
        "allow_voice": True,
        "reason_context": "Initial chief complaint identification in patient's own words",
        "required": True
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


def _medication_name(record: dict) -> str:
    return str(record.get("originalWording") or record.get("canonicalName") or "this medicine").strip()


def _plan_prefilled_follow_up(patient: dict, turns: list[dict], user_turns: list[dict], answered_qids: set[str], context: dict) -> tuple[dict | None, dict, str]:
    """Ask only confirmation questions warranted by the longitudinal record."""
    medications = context.get("medications", [])
    conditions = context.get("conditions", [])
    stopped = [item for item in medications if str(item.get("status", "")).upper() in {"STOPPED", "DISCONTINUED"}]
    current = [item for item in medications if str(item.get("status", "")).upper() == "CURRENT"]
    unresolved = [item for item in medications if str(item.get("status", "")).upper() == "NEEDS_VERIFICATION"]

    if stopped and "historical_medication_check" not in answered_qids:
        name = _medication_name(stopped[0])
        return _question(
            "historical_medication_check",
            f"Your previous record lists {name} as stopped. Are you currently taking it?",
            ["Yes", "No", "Not sure"],
            "Confirming a historical medication status without assuming current use",
            "No",
        ), assemble_summary(patient, turns), "IN_PROGRESS"

    if current and "current_medication_check" not in answered_qids:
        names = ", ".join(dict.fromkeys(_medication_name(item) for item in current))
        return _question(
            "current_medication_check",
            f"Your previous record lists {names}. Are you currently taking these medicines?",
            ["Yes, as recorded", "Some doses are missed or changed", "No", "Not sure"],
            "Confirming recorded medicines rather than treating them as current facts",
        ), assemble_summary(patient, turns), "IN_PROGRESS"

    if unresolved and "unresolved_medication_check" not in answered_qids:
        wording = _medication_name(unresolved[0])
        return _question(
            "unresolved_medication_check",
            f"Your record mentions “{wording}”. Are you using this product now?",
            ["Yes", "No", "Not sure"],
            "Checking a product whose identity remains unverified",
        ), assemble_summary(patient, turns), "IN_PROGRESS"

    if conditions and "recorded_conditions_check" not in answered_qids:
        names = ", ".join(conditions)
        return _question(
            "recorded_conditions_check",
            f"Your health record lists {names}. Is this still relevant to today's visit?",
            ["Yes", "No", "Not sure"],
            "Patient confirmation of existing condition context",
        ), assemble_summary(patient, turns), "IN_PROGRESS"

    if "general_changes" not in answered_qids:
        return _question(
            "general_changes",
            "Since your previous visit, has anything changed that you want your doctor to know?",
            ["No new change", "Symptoms have changed", "A medicine has changed", "Not sure"],
            "Capturing current updates after reviewing prior health information",
        ), assemble_summary(patient, turns), "IN_PROGRESS"

    summary = assemble_summary(patient, turns)
    summary["questionnaireMode"] = "PREFILLED"
    summary["historicalContext"] = {
        "conditions": conditions,
        "medicationCount": len(medications),
        "reportCount": len(context.get("reports", [])),
        "vitalCount": len(context.get("vitals", [])),
    }
    return None, summary, "READY_FOR_REVIEW"


def plan_next_question(
    patient: dict,
    turns: list[dict],
    known_meds: list[dict] | None = None,
    known_reports: list[dict] | None = None,
    known_conditions: list[str] | None = None,
    context: dict | None = None,
) -> tuple[dict | None, dict, str]:
    """
    Evaluates conversation history and decides the next question or completion.
    Returns: (next_question_dict or None, current_summary_dict, status_string)
    status_string: 'IN_PROGRESS' | 'READY_FOR_REVIEW'
    """
    known_conditions = known_conditions or patient.get("chronic_conditions", [])
    known_meds = known_meds or []
    known_reports = known_reports or []

    # 1. Parse all patient answers (ignoring any interaction triggers)
    user_turns = [t for t in turns if t.get("role") in ("user", "patient") and not _is_other_trigger(t.get("text"))]
    if not user_turns:
        return plan_initial_question(patient), {}, "IN_PROGRESS"

    chief_concern = user_turns[0].get("text", "").strip()
    all_user_text = " ".join(t.get("text", "") for t in user_turns)
    all_norm = _normalize(all_user_text)

    # Context extraction
    duration = _extract_timeline(chief_concern)
    trigger = _extract_trigger(chief_concern)
    is_pain = _is_pain_related(chief_concern) or _is_pain_related(all_user_text)
    is_dizziness = any(k in all_norm for k in ["chakkar", "dizz", "lighthead", "giddiness", "chakar"])
    is_swelling = any(k in all_norm for k in ["swelling", "sujan", "soojan", "edema", "pairon mein"])
    has_diabetes_history = any("diabetes" in _normalize(c) for c in known_conditions)
    has_bp_history = any("hypertension" in _normalize(c) or "bp" in _normalize(c) for c in known_conditions)

    # Track answered question IDs
    answered_qids = {t.get("question_id") for t in user_turns if t.get("question_id")}

    if context is not None:
        return _plan_prefilled_follow_up(patient, turns, user_turns, answered_qids, context)

    # Look for later duration answers
    for t in user_turns[1:]:
        t_dur = _extract_timeline(t.get("text", ""))
        if t_dur:
            # Check for contradiction if initial duration was already given
            if duration and duration != t_dur and "contradiction_timeline" not in answered_qids:
                return {
                    "question_id": "contradiction_timeline",
                    "topic": "timeline_clarification",
                    "question_text": f"Aapne pehle {duration} bataya tha, aur ab {t_dur} kaha hai. Kaunsa duration sahi hai?",
                    "response_type": "choice",
                    "options": [
                        duration,
                        t_dur,
                        "Exact duration batana chahta/chahti hoon",
                        "Not sure"
                    ],
                    "allow_other": True,
                    "allow_voice": True,
                    "reason_context": "Resolving contradictory symptom duration statements"
                }, assemble_summary(patient, turns), "IN_PROGRESS"
            duration = t_dur

    # 2. Swelling context is collected before the dizziness branch when the
    # patient actually mentions it. This organizes the report; it does not
    # infer a renal, cardiac, vascular, or medicine-related diagnosis.
    if is_swelling and "swelling_side" not in answered_qids:
        return _question(
            "swelling_side", "Pairon ki sujan dono pairon mein hai ya sirf ek pair mein?",
            ["Dono pairon mein", "Sirf ek pair mein", "Not sure"],
            "Clarifying patient-reported swelling distribution without diagnostic inference",
        ), assemble_summary(patient, turns), "IN_PROGRESS"
    if is_swelling and "swelling_timing" not in answered_qids:
        return _question(
            "swelling_timing", "Sujan din ke kis waqt zyada mehsoos hoti hai?",
            ["Subah", "Shaam tak", "Din bhar same", "Not sure"],
            "Clarifying timing of patient-reported swelling",
        ), assemble_summary(patient, turns), "IN_PROGRESS"
    if is_swelling and "swelling_red_flags" not in answered_qids:
        return _question(
            "swelling_red_flags", "Sujan ke saath pain, redness, chest discomfort, ya severe saans ki dikkat hui?",
            ["Nahi", "Pain ya redness", "Chest discomfort", "Severe saans ki dikkat", "Not sure"],
            "Collecting associated symptoms for doctor review; no diagnosis is inferred",
        ), assemble_summary(patient, turns), "IN_PROGRESS"

    # 3. Check for Dizziness Path
    if is_dizziness:
        # Step A: Timeline if missing from chief concern
        if not duration and "dizziness_duration" not in answered_qids:
            return {
                "question_id": "dizziness_duration",
                "topic": "timeline",
                "question_text": "Ye chakkar kab se shuru hue hain?",
                "response_type": "choice",
                "options": [
                    "Aaj se",
                    "1–3 din se",
                    "4–7 din se",
                    "1 hafte se zyada",
                    "Not sure"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Establishing chronological onset for dizziness"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        # Step B: Trigger / Meal correlation
        if "dizziness_pattern" not in answered_qids:
            # If trigger already in concern (e.g. "Lunch ke baad chakkar"), ask refined question
            q_text = "Ye chakkar sirf lunch ke baad hote hain ya kisi aur waqt bhi?" if trigger else "Chakkar aane ka koi khaas waqt ya trigger mehsoos hua hai?"
            return {
                "question_id": "dizziness_pattern",
                "topic": "pattern",
                "question_text": q_text,
                "response_type": "choice",
                "options": [
                    "Sirf lunch ke baad",
                    "Subah uthne par",
                    "Khade hone par",
                    "Din bhar kabhi bhi",
                    "Kuch khaas waqt nahi",
                    "Other / Write your answer"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Assessing postprandial vs orthostatic vs constant pattern"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        # Step C: Associated symptoms (Autonomic / Hypoglycemic warning signs)
        if "dizziness_associated" not in answered_qids:
            return {
                "question_id": "dizziness_associated",
                "topic": "associated_symptoms",
                "question_text": "Chakkar aane par aur kya mehsoos hota hai?",
                "response_type": "multi",
                "options": [
                    "Kamzori aur thakan",
                    "Thoda pasina aana",
                    "Matli / Ulti jaisa lagna",
                    "Ghabrahat",
                    "Dhundhla dikhna",
                    "Kuch aur nahi",
                    "Other / Write your answer"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Screening for autonomic, hypoglycemic, or cardiovascular associated signs"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        # Step D: Recurrence / Daily Frequency
        if "dizziness_frequency" not in answered_qids:
            return {
                "question_id": "dizziness_frequency",
                "topic": "frequency",
                "question_text": "Ye problem in dinon mein har din hui hai ya kabhi-kabhi?",
                "response_type": "choice",
                "options": [
                    "Har din hui hai",
                    "Kabhi-kabhi hoti hai",
                    "Sirf ek ya do baar hui hai",
                    "Not sure"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Establishing episodic recurrence"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        # Step E: Known Chronic Conditions & Medications Context
        if (has_diabetes_history or has_bp_history) and "chronic_med_check" not in answered_qids:
            return {
                "question_id": "chronic_med_check",
                "topic": "chronic_medications",
                "question_text": "Aapke record mein diabetes aur high BP darj hai. Kya aap inki regular dawaiyan le rahe hain?",
                "response_type": "choice",
                "options": [
                    "Haan, regular dawaiyan le raha/rahi hoon",
                    "Kuch khuraken chhoot gayi hain",
                    "Dawai lene ka samay badal gaya hai",
                    "Other / Write your answer"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Connecting known chronic condition medication adherence to postprandial dizziness"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        # Step F: New / Herbal / OTC products (Guggulu context)
        if "new_medications" not in answered_qids:
            return {
                "question_id": "new_medications",
                "topic": "new_medications",
                "question_text": "Kya aapne pichhle kuch dino mein koi nayi dawai, gharelu nuskha ya ayurvedic/ayush product shuru kiya hai?",
                "response_type": "choice",
                "options": [
                    "Guggulu tablet li thi",
                    "Nahi, koi nayi dawai nahi li",
                    "Khaasi/Sardard ki OTC dawai",
                    "Other / Write your answer"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Screening for unrecorded herbals, supplements, or OTC drugs without inferring identity"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        # Step G: Document / Report verification (skip if document already attached)
        if "document_check" not in answered_qids and not any(t.get("document_data") for t in turns):
            return {
                "question_id": "document_check",
                "topic": "reports",
                "question_text": "Kya aapke paas haal hi ki koi blood sugar report ya dawai ka strip hai jise aap scan ya upload karna chahte hain?",
                "response_type": "choice",
                "options": [
                    "Nahi, koi naya document nahi hai",
                    "Scan / Upload report or strip",
                    "Not sure"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Offering document verification or OCR attachment for upcoming consultation"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

    # 4. Check for Pain Path
    elif is_pain:
        if "pain_location" not in answered_qids:
            return {
                "question_id": "pain_location",
                "topic": "location",
                "question_text": "Dard kis jagah zyada mehsoos hota hai?",
                "response_type": "choice",
                "options": [
                    "Upar ke hisse mein",
                    "Neeche ke hisse mein",
                    "Right side",
                    "Left side",
                    "Pure hisse mein faila hua",
                    "Exact jagah pata nahi",
                    "Other / Write your answer"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Anatomical localization of patient-reported pain"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        if not duration and "pain_duration" not in answered_qids:
            return {
                "question_id": "pain_duration",
                "topic": "timeline",
                "question_text": "Ye dard kab se ho raha hai?",
                "response_type": "choice",
                "options": [
                    "Aaj se shuru hua",
                    "1–3 din se",
                    "1 hafte se",
                    "Kayi hafton se",
                    "Not sure"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Chronology of pain onset"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        if "pain_nature" not in answered_qids:
            return {
                "question_id": "pain_nature",
                "topic": "nature",
                "question_text": "Dard lagataar bana rehta hai ya aata-jaata hai?",
                "response_type": "choice",
                "options": [
                    "Lagataar rehta hai",
                    "Ruk-ruk kar / aatan-jaata hai",
                    "Khane ke baad badhta hai",
                    "Halka-halka hamesha rehta hai",
                    "Other / Write your answer"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Pain periodicity and aggravating context"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

    # 5. General / Other complaint path
    else:
        if not duration and "general_duration" not in answered_qids:
            return {
                "question_id": "general_duration",
                "topic": "timeline",
                "question_text": "Ye takleef kab se shuru hui hai?",
                "response_type": "choice",
                "options": [
                    "Aaj se",
                    "1–3 din se",
                    "1 hafte se",
                    "Kayi hafton se",
                    "Not sure"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "General symptom chronology"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

        if "general_changes" not in answered_qids:
            return {
                "question_id": "general_changes",
                "topic": "changes",
                "question_text": "Pichhli visit ke baad se kya koi naya lakshan ya dawai mein badlaav hua hai?",
                "response_type": "choice",
                "options": [
                    "Nahi, koi naya badlaav nahi",
                    "Lakshan badal gaye hain",
                    "Dawai mein badlaav hua hai",
                    "Not sure"
                ],
                "allow_other": True,
                "allow_voice": True,
                "reason_context": "Screening for interval changes since previous encounter"
            }, assemble_summary(patient, turns), "IN_PROGRESS"

    # 6. Stopping condition reached: all pertinent dimensions addressed
    final_summary = assemble_summary(patient, turns)
    return None, final_summary, "READY_FOR_REVIEW"


def assemble_summary(patient: dict, turns: list[dict]) -> dict:
    """
    Assembles structured, provenance-preserving summary from conversation turns
    and existing patient baseline records.
    """
    user_turns = [t for t in turns if t.get("role") in ("user", "patient") and not _is_other_trigger(t.get("text"))]
    chief_concern = user_turns[0].get("text", "") if user_turns else "No concern recorded"

    # Gather answers by topic / qid
    answers_by_qid = {t.get("question_id"): t.get("text", "") for t in user_turns if t.get("question_id")}

    duration = _extract_timeline(chief_concern)
    for qid in ["contradiction_timeline", "dizziness_duration", "pain_duration", "general_duration"]:
        if qid in answers_by_qid:
            duration = answers_by_qid[qid]
            break

    pattern = answers_by_qid.get("dizziness_pattern") or answers_by_qid.get("pain_nature") or _extract_trigger(chief_concern) or "Not recorded"
    associated = answers_by_qid.get("dizziness_associated") or "Not recorded"

    # Detect added / unverified medications from conversation
    added_meds = []
    unresolved = []
    all_text = " ".join(t.get("text", "") for t in user_turns)

    if "guggulu" in all_text.lower():
        guggulu_entry = {
            "id": "local-med-guggulu",
            "originalWording": next((t.get("text", "") for t in reversed(user_turns) if "guggulu" in t.get("text", "").lower()), "Guggulu — patient reported"),
            "canonicalName": None,
            "category": "AYUSH_HERBAL",
            "dose": "UNKNOWN",
            "frequency": "UNKNOWN",
            "duration": "Reported this visit",
            "status": "NEEDS_VERIFICATION",
            "sourceType": "PATIENT_REPORTED",
            "extractionStatus": "PATIENT_REPORTED",
            "verificationStatus": "NEEDS_VERIFICATION",
            "recognitionConfidence": 0
        }
        added_meds.append(guggulu_entry)
        unresolved.append({
            "originalWording": guggulu_entry["originalWording"],
            "status": "NEEDS_VERIFICATION",
            "source": "PATIENT_REPORTED"
        })

    # Collect any document uploads attached to turns
    added_reports = []
    for t in user_turns:
        if t.get("document_data"):
            doc = t["document_data"]
            added_reports.append(doc)
            if doc.get("unresolved_med"):
                unresolved.append(doc["unresolved_med"])

    return {
        "reason": chief_concern,
        "concern": chief_concern,
        "symptoms": {
            "onset": duration or "Not entered",
            "frequency": [pattern] if pattern != "Not recorded" else [],
            "mealRelation": "Yes" if "lunch" in _normalize(chief_concern + " " + pattern) else "Not recorded",
            "previousEpisode": answers_by_qid.get("dizziness_frequency", "Not recorded"),
            "associated": associated
        },
        "changes": answers_by_qid.get("general_changes", "Not recorded"),
        "allergies": {
            "known": patient.get("allergies", []),
            "reported": "Not recorded"
        },
        "chronicConditions": patient.get("chronic_conditions", []),
        "addedMedicines": added_meds,
        "unresolved": unresolved,
        "reports": {
            "known": [],
            "added": added_reports
        },
        "conversation": turns
    }
