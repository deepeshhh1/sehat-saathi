# Doctor Consultation Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the long active-consultation page with a guided, responsive doctor workspace that keeps critical patient context close and preserves existing clinical safety gates.

**Architecture:** Reorganize the existing vanilla-JavaScript consultation renderer into six step panels backed by the current consultation/prescription state. Keep the finalized document view and payment flow unchanged; use the existing APIs for explicit draft saving, clinical review, and finalization.

**Tech Stack:** HTML templates rendered by `frontend/assets/js/consultation.js`, existing prescription/consultation modules, CSS in `frontend/assets/css/phase7.css`, static script/style versioning in `frontend/index.html`.

**Spec:** `docs/superpowers/specs/2026-10-03-doctor-consultation-workspace-design.md`

## Global Constraints

- Preserve the existing consent, provenance, medication reconciliation, assessment, summary-review, finalization, and payment gates.
- Clinical context is selected-patient data only; missing facts remain “Not recorded” or omitted.
- Templates and AI/transcript content prefill editable drafts only; no automatic diagnosis, prescription, verification, or attestation.
- The synthetic demo-fill action uses a fixed fixture for `p-ramesh`; it does not use a microphone, STT provider, or write a fake audio/transcript audit event.
- Keep the actual recording flow behind its existing explicit patient-consent gate and separate from the synthetic demo action.
- Keep the finalized consultation view read-only and leave AASPAS Pay's post-finalization behavior unchanged.
- Do not add dependencies or change backend schemas/endpoints for this UI redesign.
- Do not add or run tests unless the user asks to test or verify the implementation.
- The repository has no Git metadata; do not include commit commands.

## Review Focus

- A selected step change or app rerender must not discard typed notes, transcript/OCR state, or prescription draft state.
- Hidden steps must not make current validation handlers focus invisible assessment or summary fields.
- Draft saving must not mark the doctor-reviewed summary as confirmed.
- Allergy, medication, unresolved-identity, and patient-reported distinctions must remain visible and truthful.
- Tablet/mobile widths must not compress patient context, active work, and preview into unusable columns.
- Demo fill must be unavailable for another patient and must ask before replacing non-empty drafts.

---

### Task 1: Create the guided consultation step structure

**Files:**
- Create: `frontend/assets/js/demo-consultation.js`
- Modify: `frontend/assets/js/consultation.js`
- Modify: `frontend/index.html`

**Interfaces:**
- Add a fixed `CONSULTATION_STEPS` descriptor list with keys and labels: `history`, `consultation`, `assessment`, `prescription`, `followup`, `review`.
- Track the active key in `activeStepByPatient[patientId]`, defaulting to `history` for a new active encounter.
- Keep existing section IDs and `data-*` selectors used by current actions and submodules.
- Add `renderDraftPrescriptionPreview(patient, pInfo, rxRecord)` in `consultation.js`; it renders committed prescription items in a read-only panel labeled **Draft · not finalized**.
- Export `window.SehatSaathiDemoConsultationSample` from the new fixture script with a synthetic transcript and editable draft data for `patientId: "p-ramesh"`. Keep the fixture aligned with the already-seeded demo chart facts and load it before `consultation.js`.

- [ ] Wrap the existing clinical snapshot as the History panel; consent/recording, OCR, AI draft, and structured conversation notes as Consultation; doctor summary and assessment as Assessment & Plan; medication editor as Prescription; investigations and advice/follow-up as Investigations & Follow-up; and existing review/finalization controls as Review & Finalize.
- [ ] Render a semantic step navigation with plain-language labels and `aria-current="step"`; expose only the selected panel while retaining all panel nodes in the DOM.
- [ ] Add a selected-patient context rail from the existing loaded patient, reconciliation, vitals, report, and medication records. Keep allergy and medication warnings first, with older detail expandable.
- [ ] Show the draft prescription preview only during Prescription and Review steps; refresh it from current `rxRecord` data whenever the app rerenders.
- [ ] Keep patient-context data dynamic, while the fixed synthetic clinical sample and its action are gated to `p-ramesh` and visibly labeled as demo content.
- [ ] Keep the finalized/locked rendering path separate and unchanged.

### Task 2: Preserve state and make navigation actions safe

**Files:**
- Modify: `frontend/assets/js/consultation.js`
- Modify: `frontend/assets/js/prescription.js`

**Interfaces:**
- Add `setActiveConsultationStep(patientId, stepKey, root)` to update the stored step and the current panel/navigation state without replacing the form DOM.
- Add `saveConsultationDraft(patient)` to persist structured encounter notes through `Consultation().notes(...)` and prescription draft fields through `Prescription().saveDraft(...)`.
- Add `applyDemoConsultationSample(patient, rerender) -> boolean` to load the fixture into current editable draft state without calling microphone, transcription, transcript-save, or prescription-add endpoints; return false if the patient is not `p-ramesh` or the user cancels replacement.
- Synchronize the in-progress medicine form values with `Prescription().getDraft(patientId).pendingMed` on input and restore those values after a rerender.

- [ ] Wire step navigation using delegated click handling; changing steps must not call the whole-app rerender or clear unsaved in-memory form values.
- [ ] Replace the scattered primary navigation controls with a sticky footer containing explicit **Save draft** and state-aware **Continue / Review & finalize** actions, reusing existing save/finalize API flows. Keep the finalized page and its separate AASPAS Pay section as-is.
- [ ] Ensure Save draft writes supported structured notes and prescription data, but never invokes the clinical-summary confirmation endpoint.
- [ ] Preserve partially entered medicine form values in the prescription module draft so a rerender does not lose them.
- [ ] Add **Fill from demo conversation** for `p-ramesh`; show a synthetic/demo banner, populate the transcript and applicable note/summary/assessment/medication-form/investigation/advice/follow-up drafts from the fixture, and require overwrite confirmation when existing draft values are present.
- [ ] Keep demo-filled content editable and unsaved by default; do not call microphone/STT, create real medication orders, attest, finalize, mark sources verified, or create a real recording/transcript audit event.
- [ ] Put the existing **Record a real consultation** controls behind a secondary disclosure; keep their explicit consent gate and current live-recording behavior unchanged.
- [ ] Update finalization and doctor-review validation handlers so a missing assessment or summary first activates the owning step, then focuses the relevant field and displays the existing inline explanation.
- [ ] Keep consent denial, recording start/stop, transcription, OCR, template, medicine, and AASPAS payment event behavior bound exactly once after the DOM changes.

### Task 3: Apply responsive clinical workspace styling

**Files:**
- Modify: `frontend/assets/css/phase7.css`
- Modify: `frontend/index.html`

- [ ] Style the compact visit header, stepper, persistent context rail, active work panel, expandable details, and sticky action footer using existing design tokens.
- [ ] At wide desktop sizes, show patient context beside the central work panel and show the prescription preview only where it helps review; at tablet/mobile sizes, collapse the context and preview behind labeled controls.
- [ ] Keep focused, visible keyboard states and readable text/status labels; do not rely on color alone for allergy, unresolved medication, or required-step status.
- [ ] Bump only the relevant static asset query versions in `index.html` so browsers load the updated consultation CSS/JS.

### Task 4: Implementation review

**Files:**
- Review: `frontend/assets/js/consultation.js`
- Review: `frontend/assets/css/phase7.css`
- Review: `frontend/index.html`

- [ ] Inspect the final diff against every acceptance criterion in the spec and the five Review Focus cases above.
- [ ] Report any unverified runtime behavior clearly. Automated tests and browser testing remain deferred unless the user asks for verification.

## Execution Notes

- Keep the change within the existing consultation renderer; avoid extracting a new framework or rewriting prescription APIs.
- The active renderer is large and stateful, so implementation should be performed serially by one engineer to preserve existing event ownership and data flow.
- Do not claim medical-professional approval or real payment settlement.
