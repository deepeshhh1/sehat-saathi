"""Synthetic Golden Demo Patient content for the local hackathon demonstration.

This module deliberately contains no clinical inference.  It supplies a
deterministic, reviewable patient-reported intake that is persisted through
the same ``PreConsultation`` model used by the ordinary questionnaire.
"""

from datetime import datetime


GOLDEN_CONCERN = (
    "Pichhle 5 din se thakan aur pairon mein halka swelling hai, aur aaj "
    "subah se kabhi-kabhi chakkar bhi aa rahe hain."
)


GOLDEN_QA = (
    ("chief_concern", "Aaj aap doctor se kis baat ke liye milna chahte hain?", GOLDEN_CONCERN),
    ("duration", "Yeh takleef kab se hai?", "5 din se."),
    ("swelling_side", "Pairon ki sujan dono pairon mein hai ya sirf ek pair mein?", "Dono pairon mein halka swelling hai."),
    ("swelling_timing", "Sujan din ke kis waqt zyada mehsoos hoti hai?", "Shaam tak thoda zyada lagta hai."),
    ("dizziness_onset", "Chakkar kab se ho rahe hain?", "Aaj subah se kabhi-kabhi."),
    ("dizziness_pattern", "Kya chakkar khade hone par zyada hote hain?", "Zyada tar khade hote waqt mehsoos hota hai."),
    ("chest_discomfort", "Kya chest discomfort hua hai?", "Nahi."),
    ("fainting", "Kya behoshi hui hai?", "Nahi."),
    ("breathlessness", "Kya saans phoolna hua hai?", "Thoda sa kabhi-kabhi, lekin severe nahi."),
    ("diabetes_history", "Kya aapko diabetes hai?", "Haan, mujhe diabetes hai."),
    ("hypertension_history", "Kya aapko high blood pressure hai?", "Haan."),
    ("kidney_history", "Kya kidney se related purani problem ya tests ka history hai?", "Haan, doctor ne kidney function monitor karne ko kaha tha."),
    ("current_medicines", "Abhi aap kaun si medicines le rahe hain?", "Metformin 500 mg do baar aur Amlodipine 5 mg roz."),
    ("medication_change", "Daily medicines mein koi recent change hua hai?", "Nahi."),
    ("allergy_history", "Koi known allergy hai?", "Koi known allergy nahi."),
    ("otc_herbal", "Kya aap koi herbal ya over-the-counter medicine le rahe hain?", "Haan, Guggulu tablet li thi."),
    ("guggulu_identity", "Kya exact brand ya strength pata hai?", "Nahi, exact naam ya strength pata nahi."),
    ("recent_tests", "Kya recently blood ya urine tests hue hain?", "Haan, June mein blood aur urine tests hue the."),
    ("hba1c", "Kya recent HbA1c yaad hai?", "7.4%."),
    ("creatinine", "Kya recent creatinine yaad hai?", "1.7 mg/dL."),
    ("urine_acr", "Kya recent urine albumin result yaad hai?", "162 mg/g bataya gaya tha."),
    ("additional_note", "Doctor ko aur kuch batana hai?", "Thakan pehle se thodi zyada lag rahi hai."),
)


def golden_turns() -> list[dict]:
    """Return a new 44-turn patient/assistant transcript, never shared mutable data."""
    created = datetime.utcnow().isoformat()
    turns: list[dict] = []
    for index, (question_id, question, answer) in enumerate(GOLDEN_QA):
        turns.append({
            "id": f"golden-a-{index}", "role": "assistant", "question_id": question_id,
            "text": question, "options": [], "timestamp": created,
        })
        turns.append({
            "id": f"golden-u-{index}", "role": "user", "question_id": question_id,
            "text": answer, "selected_option": None, "source": "PREFILLED_DEMO", "timestamp": created,
        })
    return turns


def golden_summary() -> dict:
    """Patient-provided summary only; it contains no diagnosis or treatment decision."""
    return {
        "reason": GOLDEN_CONCERN,
        "concern": GOLDEN_CONCERN,
        "symptoms": ["Fatigue", "Mild bilateral leg swelling", "Intermittent dizziness"],
        "timing": "Fatigue and swelling for 5 days; intermittent dizziness since this morning, often on standing.",
        "patient_reported_context": [
            "Reports diabetes and hypertension.",
            "Reports being asked to monitor kidney function.",
            "Reports Metformin 500 mg twice daily and Amlodipine 5 mg once daily.",
            "Reports occasional mild breathlessness; denies chest discomfort and fainting.",
        ],
        "addedMedicines": [{
            "originalWording": "Guggulu tablet; exact brand and strength unknown",
            "canonicalName": None,
            "status": "NEEDS_VERIFICATION",
            "verificationStatus": "NEEDS_VERIFICATION",
            "sourceType": "PATIENT_REPORTED",
        }],
        "recent_reports": ["Renal Function Panel (14 Jun 2026)", "Diabetes Panel (14 Jun 2026)", "Urine Albumin Report (14 Jun 2026)"],
        "allergies": ["No known allergies reported by patient"],
        "patient_notes": "Fatigue feels slightly worse than usual.",
        "synthetic_demo": True,
        "safety_note": "Synthetic demonstration intake. It is patient-provided context for doctor review and is not a diagnosis or prescription.",
    }
