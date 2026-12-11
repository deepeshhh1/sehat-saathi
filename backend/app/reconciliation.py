"""Deterministic, source-preserving medication reconciliation.

This module deliberately contains no model calls or clinical safety inference.
It converts persisted assertions (and explicitly confirmed intake additions) into
review flags using the product's fixed precedence order.
"""
from __future__ import annotations

import hashlib
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import MedicationAssertion, MedicationReconciliation, PreConsultation


PRECEDENCE = (
    "UNRESOLVED_IDENTITY", "ACTIVE_STATUS_CONFLICT", "NEEDS_VERIFICATION",
    "DOSE_CONFLICT", "FREQUENCY_CONFLICT", "PATIENT_REPORTED_STOPPED",
    "PATIENT_REPORTED_NEW", "HISTORICAL_NOT_CURRENT", "MATCHES_RECORD",
)


def _text(value: Any) -> str:
    return str(value or "").strip()


def _norm(value: Any) -> str:
    return " ".join(_text(value).lower().split())


def _frequency(value: Any) -> str:
    value = _norm(value)
    if any(part in value for part in ("after breakfast and dinner", "twice daily", "two times")):
        return "twice-daily"
    if any(part in value for part in ("every morning", "once daily", "once a day")):
        return "daily-morning"
    return "unknown" if not value or value == "unknown" else value


def _assertion(record_id: str, patient_id: str, payload: dict, *, intake: bool = False) -> dict:
    source_type = _text(payload.get("sourceType") or "PATIENT_REPORTED")
    context = "PRESCRIBED" if source_type == "PRESCRIPTION" else "PATIENT_REPORTED"
    return {
        "id": record_id,
        "patientId": patient_id,
        "originalWording": _text(payload.get("originalWording")),
        "canonicalName": payload.get("canonicalName") or None,
        "sourceType": source_type,
        "sourceReference": payload.get("sourceId") or record_id,
        "sourceDate": payload.get("assertedAt") or payload.get("createdAt") or None,
        "assertionDate": payload.get("assertedAt") or payload.get("createdAt") or None,
        "dose": _text(payload.get("dose") or "UNKNOWN"),
        "frequency": _text(payload.get("frequency") or "UNKNOWN"),
        "duration": _text(payload.get("duration") or "UNKNOWN"),
        "status": _text(payload.get("status") or "NEEDS_VERIFICATION"),
        "context": context,
        "recognitionConfidence": payload.get("recognitionConfidence") if isinstance(payload.get("recognitionConfidence"), (int, float)) else 0,
        # Missing extraction verification is not silently promoted to clinical evidence.
        "verificationStatus": _text(payload.get("verificationStatus") or "UNKNOWN"),
        "evidenceStrength": payload.get("evidenceStrength") or "SOURCE_LINKED",
        "fromConfirmedIntake": intake,
    }


def _confirmed_intake_assertions(db: Session, patient_id: str) -> list[dict]:
    intake = db.scalar(select(PreConsultation).where(PreConsultation.patient_id == patient_id))
    if not intake or intake.status != "CONFIRMED":
        return []
    summary = intake.payload.get("summary") or {}
    additions = summary.get("addedMedicines") or []
    return [_assertion(f"confirmed-{item.get('id', index)}", patient_id, {
        **item,
        "assertedAt": intake.confirmed_at.isoformat() if intake.confirmed_at else None,
        "sourceType": "CONFIRMED_PRECONSULTATION",
    }, intake=True) for index, item in enumerate(additions)]


def _classify(items: list[dict]) -> tuple[str, str, bool, list[str]]:
    established = [item for item in items if item["canonicalName"]]
    flags: list[str] = []
    signatures = {(item["context"], _norm(item["dose"]), _frequency(item["frequency"]), item["status"]) for item in established}
    if len(established) > 1 and len(signatures) < len(established):
        flags.append("DUPLICATE_ASSERTION")
    # Identity is always decided before dose, schedule, or evidence comparison.
    if not established:
        return "UNRESOLVED_IDENTITY", "The reported product name has not been established. Original wording is preserved and no identity or evidence lookup is attached.", True, flags

    prescribed = [item for item in established if item["context"] == "PRESCRIBED"]
    reported = [item for item in established if item["context"] == "PATIENT_REPORTED"]
    active_prescription = [item for item in prescribed if item["status"] == "CURRENT"]
    reported_stopped = [item for item in reported if item["status"] == "STOPPED"]
    current = [item for item in established if item["status"] == "CURRENT"]
    record_reported = [item for item in reported if not item["fromConfirmedIntake"]]
    intake_reported = [item for item in reported if item["fromConfirmedIntake"]]
    prescription = active_prescription[-1] if active_prescription else (prescribed[-1] if prescribed else None)
    reported_current = [item for item in reported if item["status"] == "CURRENT"]
    patient_report = reported_current[-1] if reported_current else (reported[-1] if reported else None)
    dose_conflict = bool(prescription and patient_report and _norm(prescription["dose"]) != _norm(patient_report["dose"]))
    frequency_conflict = bool(prescription and patient_report and _frequency(prescription["frequency"]) != _frequency(patient_report["frequency"]))
    if dose_conflict:
        flags.append("DOSE_CONFLICT")
    if frequency_conflict:
        flags.append("FREQUENCY_CONFLICT")

    if active_prescription and reported_stopped:
        flags.append("ACTIVE_STATUS_CONFLICT")
        return "ACTIVE_STATUS_CONFLICT", "An active prescription and a patient-reported stopped status disagree. No source is treated as clinically authoritative; doctor verification is required.", True, flags
    if any(item["verificationStatus"] == "NEEDS_VERIFICATION" for item in established) and not (prescription and patient_report):
        flags.append("NEEDS_VERIFICATION")
        return "NEEDS_VERIFICATION", "The established medicine assertion requires human verification before it can be relied upon.", True, flags
    if dose_conflict:
        return "DOSE_CONFLICT", "Established identity matches, but the reported dose differs from the recorded dose.", True, flags
    if frequency_conflict:
        return "FREQUENCY_CONFLICT", "Established identity matches, but the reported schedule differs from the recorded schedule.", True, flags
    if reported_stopped and prescribed:
        return "PATIENT_REPORTED_STOPPED", "A dated record exists and a later patient-reported assertion says that the medicine was stopped.", True, flags
    if intake_reported and not prescribed and not record_reported:
        return "PATIENT_REPORTED_NEW", "An identified medicine was reported by the patient without a matching prescription record.", True, flags
    if not current and all(item["status"] in ("HISTORICAL", "STOPPED") for item in established):
        return "HISTORICAL_NOT_CURRENT", "Only historical or stopped assertions are available and they are not treated as current.", False, flags
    return "MATCHES_RECORD", "Persisted source assertions align without a deterministic reconciliation conflict.", False, flags


def derive(db: Session, patient_id: str) -> list[dict]:
    stored = [_assertion(record.id, patient_id, record.payload) for record in db.scalars(select(MedicationAssertion).where(MedicationAssertion.patient_id == patient_id)).all()]
    assertions = stored + _confirmed_intake_assertions(db, patient_id)
    groups: dict[str, list[dict]] = {}
    for item in assertions:
        key = f"known:{_norm(item['canonicalName'])}" if item["canonicalName"] else f"unknown:{item['id']}"
        groups.setdefault(key, []).append(item)
    derived: list[dict] = []
    for key, items in groups.items():
        state, reason, review_required, flags = _classify(items)
        latest = sorted(items, key=lambda item: str(item["assertionDate"] or ""), reverse=True)[0]
        digest = hashlib.sha1(key.encode()).hexdigest()[:12]
        derived.append({
            "id": f"rec-{patient_id}-{digest}", "patientId": patient_id,
            "medicationKey": key, "displayName": latest["canonicalName"] or latest["originalWording"],
            "normalizedIdentity": latest["canonicalName"], "originalWording": [item["originalWording"] for item in items],
            "state": state, "conflictFlags": flags, "reason": reason, "explanation": reason,
            "reviewRequired": review_required, "latestStatus": latest["status"], "assertions": items,
            "assertionIds": [item["id"] for item in items],
            "recognitionConfidence": latest["recognitionConfidence"], "evidenceStrength": latest["evidenceStrength"],
            "generatedAt": datetime.utcnow().isoformat(), "engineVersion": "deterministic-v1",
        })
    return derived


def regenerate(db: Session, patient_id: str) -> list[dict]:
    existing = {record.id: record for record in db.scalars(select(MedicationReconciliation).where(MedicationReconciliation.patient_id == patient_id)).all()}
    derived = derive(db, patient_id)
    active_ids = {item["id"] for item in derived}
    for item in derived:
        previous = existing.get(item["id"])
        # Review acknowledgement is workflow metadata, never an alteration of sources or state.
        if previous and previous.payload.get("review"):
            item["review"] = previous.payload["review"]
        if previous:
            previous.payload = item
        else:
            db.add(MedicationReconciliation(id=item["id"], patient_id=patient_id, payload=item))
    for record_id, record in existing.items():
        if record_id not in active_ids:
            db.delete(record)
    db.flush()
    return derived


def records(db: Session, patient_id: str) -> list[dict]:
    return [record.payload for record in db.scalars(select(MedicationReconciliation).where(MedicationReconciliation.patient_id == patient_id)).all()]


def acknowledge(db: Session, patient_id: str, reconciliation_id: str, user_id: str) -> dict:
    record = db.get(MedicationReconciliation, reconciliation_id)
    if not record or record.patient_id != patient_id:
        raise KeyError(reconciliation_id)
    payload = dict(record.payload)
    payload["review"] = {"action": "DOCTOR_REVIEW_ACKNOWLEDGED", "acknowledgedAt": datetime.utcnow().isoformat(), "acknowledgedBy": user_id}
    record.payload = payload
    db.flush()
    return payload
