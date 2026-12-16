"""Regression: typed clinical summary must survive rerenders/reloads and be
seen at finalize. Bug hit live 16 Dec 2026: doctor typed the summary, a hard
refresh wiped the in-memory-only draft, and finalize failed with
"Enter a doctor-reviewed clinical summary" while the card showed only
"AUTO-SAVED DRAFT".
"""
from pathlib import Path

JS = Path(__file__).resolve().parents[2] / "frontend" / "assets" / "js" / "consultation.js"


def _src():
    return JS.read_text(encoding="utf-8")


def test_summary_draft_is_persisted_and_restored():
    src = _src()
    # Persisted to sessionStorage keyed by patient + consultation...
    assert "ss-summary-draft-" in src
    assert "function persistSummaryDraft" in src
    assert "function readPersistedSummaryDraft" in src
    # ...restored during hydration when no confirmed summary exists...
    hydrate = src[src.index("function hydrateConsultation"):]
    hydrate = hydrate[: hydrate.index("function render(patient)")]
    assert "readPersistedSummaryDraft(pId, c.id)" in hydrate
    # ...and typing always creates+persist the draft (never dropped).
    assert 'summaryDrafts[pId] = summaryDrafts[pId] || { historyPoints: [], status: "DRAFT" };' in src
    assert "persistSummaryDraft(pId, c.id);" in src


def test_finalize_syncs_dom_before_reading_summary():
    src = _src()
    finalize = src[src.index("[data-modal-save-and-finalize]"):]
    # DOM is synced into the draft before the summary is read/validated,
    # and an empty summary is caught inline instead of via backend 422.
    assert finalize.index("syncSummaryDraftFromDom(pId, c.id);") < finalize.index(
        "await Consultation()?.confirmSummary"
    )
    assert "if (!summaryText.trim())" in finalize
    # Save-draft also captures the typed summary.
    save_draft = src[src.index("async function saveConsultationDraft"):]
    save_draft = save_draft[: save_draft.index("function setPrefillMode")]
    assert "syncSummaryDraftFromDom" in save_draft
