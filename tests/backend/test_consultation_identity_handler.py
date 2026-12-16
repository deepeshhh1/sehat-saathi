"""Regression: identity-confirm handlers in consultation.js mount() must not
reference undefined variables (pInfo / b). Bug hit live 16 Dec 2026:
"Identity confirmation failed: pInfo is not defined" on
#/doctor/consultations/p-ramesh when clicking Confirm Patient Identity.
"""
import re
from pathlib import Path

JS = Path(__file__).resolve().parents[2] / "frontend" / "assets" / "js" / "consultation.js"


def _mount_body():
    src = JS.read_text(encoding="utf-8")
    start = src.index("function mount(patient, rerender)")
    return src[start:]


def test_mount_defines_pinfo_before_identity_handlers():
    body = _mount_body()
    define = body.index("const pInfo = getPatient(pId);")
    first_use = body.index("pInfo.uhid")
    assert define < first_use


def test_finalize_identity_confirm_has_no_undefined_button_var():
    body = _mount_body()
    # The two finalize-recovery calls must not pass the undefined `b`
    # (only the identity-button handler defines `const b = e.currentTarget`).
    calls = re.findall(r"confirmPatientIdentity\(patient\.id[^)]*\)", body)
    assert calls, "expected identity confirmation calls in mount()"
    for call in calls:
        assert not call.rstrip(")").rstrip().endswith(", b") or "data-consult-confirm-identity" in body[: body.index(call)], call
    # Exactly one call may pass `b`: the one inside the button handler.
    assert sum(1 for c in calls if c.rstrip(")").rstrip().endswith(", b")) == 1
