# Doctor Documentation Copilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the doctor consultation workspace faster to use by showing only selected-patient record data in a distinctive “Visit Memory” and preparing a consented, source-linked, editable note draft from the consultation transcript without automating clinical decisions.

**Architecture:** Keep the existing FastAPI consultation and backend-only AI draft boundaries. Enforce consent and consultation ownership during transcription, add the saved transcript as a source-aware item to the existing clinical context, then let the doctor apply a generated draft to editable encounter fields. Keep the patient brief data-backed and the existing assessment, prescription, and finalization gates unchanged.

**Tech Stack:** FastAPI, SQLAlchemy, Pydantic, existing clinical AI providers and validators, plain JavaScript, existing Puppeteer browser workflow.

**Spec:** `docs/superpowers/specs/2026-10-02-doctor-documentation-copilot-design.md`

## Global Constraints

- Recording and transcription require explicit patient consent and the authenticated doctor who owns the active consultation.
- Every generated note remains an editable draft until a doctor reviews and saves it.
- Do not generate or auto-approve diagnoses, prescriptions, clinical decisions, or encounter finalization.
- Do not claim clinician, hospital, regulatory, or association approval unless the product has documented evidence for that exact claim.
- Preserve source/status categories and unresolved medication identity behavior.
- Missing information remains unknown; do not substitute another patient's or a demo patient's values.
- Provider or transcription failure preserves manual note entry and never fabricates successful output.
- Identify deterministic/local output as demo/mock behavior; do not imply semantic speech understanding in local mode.
- No Git repository currently exists in the workspace; do not claim commits were created.

## Review Focus

- Missing, malformed, or cross-patient consultation ID must fail before the transcription provider is called. Test in Task 2.
- Pending or declined consent and a doctor who does not own the consultation must be rejected. Test in Task 2.
- Empty transcript, missing sections, and unresolved medications must not become negative findings or inferred identities. Test in Task 3.
- Provider unavailable or invalid output must retain manual note entry and must not mark a draft reviewed or saved. Test in Tasks 3 and 4.
- A patient with sparse history must not see values belonging to the seeded demo patient. Test in Task 1.

---

### Task 1: Make the clinical snapshot patient-specific

**Files:**
- Modify: `frontend/assets/js/consultation.js` — render the encounter snapshot from the selected patient's loaded consultation and record data.
- Modify: `frontend/assets/js/app.js` — render the doctor clinical-story page from that same patient's records.
- Modify: `tests/browser_workflow.js` — verify seeded values remain visible for the matching patient and are absent for a sparse/different patient.

**Interfaces:**
- Consumes: existing `SehatSaathiData`, `SehatSaathiConsultation`, and per-patient visit/vital/report/medication data.
- Produces: a concise “Visit Memory” connecting today's patient-reported concern, verified arrival state, relevant selected-patient records, and unresolved items. Values and provenance derive from the selected patient; arrival never implies the story or records are clinically verified. Absent values render as “Not recorded” or are omitted.

- [ ] **Step 1: Write a failing browser check** named `Patient clinical snapshot uses selected patient's records` that checks a different/sparse patient's snapshot does not contain Ramesh-specific complaint, medication, vital, condition duration, or allergy claims.
- [ ] **Step 2: Run `npm run test:browser` and verify the new snapshot assertion fails against the hard-coded content.**
- [ ] **Step 3: Replace patient-specific literals in `consultation.js` and `app.js` with selected-patient record lookups.** Keep existing source/status badges tied to record provenance; show “Not recorded” rather than a negative finding when a source value is absent.
- [ ] **Step 4: Run `npm run test:browser` and verify the new assertion and all existing browser checks pass.**

### Task 2: Enforce consultation recording consent at the API boundary

**Files:**
- Modify: `backend/app/schemas.py` — require `consultation_id` on encounter transcription requests.
- Modify: `backend/app/routers.py` — require doctor role, verify consultation ownership, active status, and `CONSENT_GRANTED` before invoking the provider.
- Modify: `frontend/assets/js/consultation.js` — send the active consultation ID with the transcription request.
- Create: `tests/backend/test_consultation_scribe.py` — consent and authorization boundary tests.
- Modify: `tools/test_all.py` — include the new backend suite.

**Interfaces:**
- Consumes: `TranscriptionRequest` containing `consultation_id`, `audio_base64`, `mime_type`, and `language`.
- Produces: the existing transcription response only after the backend validates an in-progress consultation owned by the authenticated doctor with patient recording consent.

- [ ] **Step 1: Write failing tests** named `test_transcription_requires_consultation_id`, `test_transcription_requires_doctor_owned_active_consented_consultation`, `test_transcription_rejects_declined_or_pending_consent`, and `test_transcription_provider_not_called_for_rejected_request`. Assert errors occur before provider invocation.
- [ ] **Step 2: Add the suite to `tools/test_all.py`, seed its isolated SQLite database through the standard runner, and verify the new assertions fail against current behavior.**
- [ ] **Step 3: Make `consultation_id` required and validate role, consultation doctor/patient binding, `IN_PROGRESS`, and `CONSENT_GRANTED` before decoding/provider work. Pass the current consultation ID from the browser.**
- [ ] **Step 4: Run `tools/test_all.py`; verify the consent-bound transcription tests and existing consultation, recording, and clinical workflow suites pass.**

### Task 3: Add the transcript to source-aware clinical context

**Files:**
- Modify: `backend/app/ai/context.py` — include a persisted transcript item tied to the current consultation and marked `PATIENT_REPORTED`.
- Modify: `backend/app/ai/providers.py` — instruct providers to organize transcript content without converting missing information into negative findings or making clinical decisions; extend source-ID validation to the transcript source.
- Modify: `backend/app/routers.py` — ensure the draft-generation route uses the active consultation transcript and keeps the existing patient/doctor binding.
- Modify: `tests/backend/test_consultation_scribe.py` — context, provenance, unresolved-identity, and failure tests.

**Interfaces:**
- Consumes: `build_clinical_context(db, patient_id, consultation_id)` with consultation transcript data when present.
- Produces: the existing eight-section clinical draft with transcript-derived items retaining `PATIENT_REPORTED` provenance and the consultation source ID. Local deterministic output may quote/place transcript text but must not claim semantic extraction.

- [ ] **Step 1: Write failing tests** named `test_saved_transcript_is_included_as_patient_reported_source`, `test_absent_transcript_is_not_claimed_as_negative`, `test_unresolved_medication_identity_survives_transcript_draft`, and `test_provider_failure_returns_no_successful_draft`. Assert source IDs are from supplied context and no diagnosis/prescription decision is created.
- [ ] **Step 2: Run the focused backend suite and verify it fails because transcript is currently absent from the draft context.**
- [ ] **Step 3: Extend context and provider prompt/validation so transcript content remains attributed to the consultation, missing content remains unknown, and deterministic reconciliation is unchanged.**
- [ ] **Step 4: Run the focused backend suite and `tools/test_all.py`; verify source, safety, provider-failure, and existing clinical-draft tests pass.**

### Task 4: Prepare an editable encounter note and improve save feedback

**Files:**
- Modify: `frontend/assets/js/backend-ai.js` — return the generated draft to the consultation workflow without marking it reviewed.
- Modify: `frontend/assets/js/consultation.js` — add a “Prepare consultation note” action, map supported draft sections into editable note/summary fields with provenance, preserve retry/manual fallback, and replace the expected browser alert with inline validation.
- Modify: `frontend/assets/css/phase7.css` — style preparation state, source labels, and accessible inline errors using existing design tokens.
- Modify: `tests/browser_workflow.js` — test preparation, review, failure fallback, and validation behavior.

**Interfaces:**
- Consumes: the generated draft returned by the existing backend AI draft adapter, including `original_content.sections`, `provider`, and source-aware section items.
- Produces: local editable field drafts only. Applying generated content does not persist/confirm the summary, mark the backend draft reviewed, add an assessment, create a prescription, or finalize the encounter.

- [ ] **Step 1: Write failing browser checks** named `Consent-bound transcript prepares editable encounter fields`, `Prepared note preserves source labels and remains unsaved`, `Draft provider failure leaves manual notes available`, `Recording consent explains configured-provider processing and transcript retention`, `Blank summary shows inline actionable validation`, and `Missing assessment points to assessment field`. Include an assertion that no diagnosis or prescription is created by note preparation.
- [ ] **Step 2: Run `npm run test:browser` and verify these new checks fail because no prepare-note flow exists and summary validation currently uses a generic alert.**
- [ ] **Step 3: Add the prepare action after successful transcription. Map backend sections into editable current fields with source labels; show transcript excerpts only in the history field for deterministic/local output. Keep manual fallback available, explain configured-provider processing and transcript/raw-audio retention before recording, and render field-specific, accessible inline errors instead of `alert()`.**
- [ ] **Step 4: Run `npm run test:browser` and verify the new checks and all existing browser workflow checks pass.**

### Task 5: Final integration verification

**Files:**
- Modify if required by findings: `tests/backend/test_consultation_scribe.py`, `tests/browser_workflow.js`, and the owning implementation file only.

**Interfaces:**
- Consumes: all prior tasks' interfaces.
- Produces: verified consent-to-transcript-to-editable-note flow, with manual fallback and existing doctor review/finalization gates intact.

- [ ] **Step 1: Run `tools/test_all.py`; expected result is every listed Python suite passes.**
- [ ] **Step 2: Run `npm run test:browser`; expected result is all browser checks pass, including the new patient-specific snapshot and note-drafting checks.**
- [ ] **Step 3: Run `node --check frontend/assets/js/consultation.js` and `node --check frontend/assets/js/backend-ai.js`; expected result is exit code 0.**
- [ ] **Step 4: Start the silent demo with `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\start_demo.ps1 -NoBrowser`; verify backend, frontend, and proxy health, then stop using `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\stop_demo.ps1`. Do not enable the speaker beacon for this verification.**
- [ ] **Step 5: Review the changed scope and report provider/hardware limitations honestly. The current workspace has no Git metadata, so do not report a commit hash.**
