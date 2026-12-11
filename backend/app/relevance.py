"""Explainable complaint-based ordering, not diagnostic inference."""
import re

GROUPS = (
    (r"thakan|fatigue|swelling|sujan|pairon|edema|dizz|chakkar|lighthead", ("kidney", "renal", "ckd", "creatinine", "egfr", "urea", "albumin", "acr", "protein", "potassium", "sodium", "diabet", "glucose", "hba1c", "hypertens", "blood pressure", "metformin", "amlodipine", "hemoglobin", "anemia")),
    (r"dizz|chakkar|lighthead|faint|weak|kamzor|sweat", ("diabet", "glucose", "sugar", "hba1c", "hypertens", "blood pressure", "metformin", "glimepiride", "amlodipine")),
    (r"chest|breath|saans|palpitat", ("hypertens", "blood pressure", "pulse", "oxygen", "ecg", "heart", "asthma")),
    (r"abdom|stomach|pet|vomit|nausea|diarr", ("gastr", "liver", "renal", "kidney", "metformin", "abdom")),
    (r"headache|sir dard", ("hypertens", "blood pressure", "migraine", "vision")),
    (r"fever|bukhar|cough|khansi", ("temperature", "blood count", "cbc", "oxygen", "asthma", "cough")),
)


def prioritize(concern, records, text):
    keywords = tuple(k for pattern, keys in GROUPS if re.search(pattern, concern, re.I) for k in keys)
    ranked = []
    for record in records:
        value = text(record).lower()
        hits = [k for k in keywords if k in value]
        if hits:
            ranked.append((len(hits), record, "Related to today's concern: " + ", ".join(hits)))
    return [{"record": record, "reason": reason} for _, record, reason in sorted(ranked, key=lambda x: -x[0])]
