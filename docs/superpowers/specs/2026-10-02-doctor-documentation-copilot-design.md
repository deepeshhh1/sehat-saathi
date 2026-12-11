# Doctor Documentation Copilot Design

Date: 2026-10-02  
Status: Draft for user review  
Product: Sehat Saathi

## Goal

Help a doctor understand the patient's relevant medical history quickly and reduce repeated typing during a consultation. With explicit recording consent, the consultation audio is transcribed and used to prepare an editable, source-aware draft in the existing consultation workspace. The doctor remains responsible for reviewing, editing, saving, making clinical assessments, prescribing, and attesting the encounter.

## Current behavior and verified problems

- The consultation page already shows a clinical snapshot with the patient's concern, conditions, medication reconciliation, reports, and vitals.
- Recording is started and stopped manually. Transcription happens after recording and an explicit button press; it is not real-time.
- Transcript adoption groups excerpts into four note fields. It does not populate the separate doctor-reviewed summary or clinical assessment.
- The doctor-reviewed summary is submitted separately. The screenshot's alert is the backend's 422 response when that summary is blank. Assessment is a separate required gate.
- The consultation snapshot duplicates patient-specific values as hard-coded text in both `consultation.js` and `app.js`. Some values match seeded demo data, but the duplication can show incorrect facts for another patient or imply information that is absent from that patient's record.
- The frontend transcription call currently omits `consultation_id`; backend recording consent validation only runs when a consultation ID is provided. The endpoint must enforce the active consultation and consent itself.
- The current backend clinical-context draft organizes existing chart information. It does not include the saved consultation transcript, so it cannot draft a note from the conversation.

## User experience

### 1. Pre-visit brief

Keep the existing clinical snapshot as the primary source of context and name the compact experience **Visit Memory**. It connects what the patient reported today, the relevant information already on record, and what remains unverified. Present a concise, glanceable brief for today's concern, relevant conditions, active medications, allergies, recent reports, and recent vitals. Every item keeps an explicit source/status label such as patient-reported, existing record, doctor-verified, or unresolved. High-priority review items and missing information should be easy to spot. Full history remains available without dominating the encounter workspace. AASPAS arrival means presence was verified; it does not make the patient's statements or chart content medically verified.

All patient-specific snapshot values must be derived from the selected patient's loaded record. Do not use another patient's or a demo patient's value as a fallback. If an item is absent, show "Not recorded" or omit that item; do not present it as a negative finding.

### 2. Consent-bound capture

The doctor records only after the existing explicit consent decision. The interface clearly shows consent, recording state, elapsed time, and stop control. The transcription request must be tied to the current doctor-owned consultation; the backend verifies doctor authorization, active consultation, and granted consent on every transcription request. A declined or pending consent state cannot be bypassed through the API.

### 3. Prepare a consultation note

After transcription succeeds, offer one primary action: **Prepare consultation note**. It creates an editable draft for the existing fields (chief concern, history/conversation, physical findings, additional observations, and doctor-reviewed summary) from the transcript and permitted chart context. It preserves whether each fact came from the patient conversation, an existing chart item, or another source. Missing information remains explicitly not documented; the draft must not turn an absence into a negative finding.

Draft preparation is best-effort. If the configured transcription or drafting provider is unavailable, retain the transcript, show a clear retry/manual-note path, and do not fabricate completed fields. The local deterministic provider must be labeled as a demo/mock provider and cannot be presented as semantic speech understanding.

### 4. Doctor review and save

Show prepared content as a draft requiring review. The doctor can edit each field and accept the note into the current consultation. Drafting does not create a diagnosis, clinical assessment, prescription, final summary attestation, or completed encounter automatically. Assessment, prescription, and finalization remain doctor-authored actions behind the existing safety gates.

Save feedback appears inline near the relevant field. If the clinical summary is blank, explain that specific requirement and focus the summary field. If the clinical assessment is missing, explain that separate requirement and navigate to its field. Avoid a generic browser alert for expected validation.

## Data and safety boundaries

- Patient and doctor identity remain bound to the active consultation on the server.
- Every transcript-derived draft is labeled as a draft and carries source references to the consultation/transcript and any chart records used.
- Patient-reported speech is not silently converted into a verified measurement, allergy, diagnosis, medication order, or negative finding.
- Existing medication reconciliation behavior and unresolved-identity handling remain intact.
- Audio transcription and note drafting require consent and an authorized doctor session. Requests without valid consultation context fail closed.
- Draft generation or provider failure never blocks manual notes and never marks a note as saved or reviewed.
- No raw audio is represented as persistently stored unless the existing product actually stores it; the interface must accurately disclose current retention behavior.

## Implementation direction

Extend the existing consultation flow rather than adding a separate scribe subsystem. Bind transcription to the consultation, include the saved transcript as source-aware input to the existing backend-only clinical drafting boundary, and adapt its output into editable consultation-note drafts. Reuse existing provider configuration and deterministic safety validation where possible. If the current provider/schema cannot safely produce the required note fields, preserve the manual path and report that limitation instead of adding an unvalidated parser.

## Out of scope

- Continuous/live transcription or speaker diarization.
- Automatic diagnosis, risk scoring, clinical decisions, medication selection, or prescription authoring.
- Automatic note signing, encounter finalization, or patient-facing release.
- Replacing the existing EHR/history or medication-reconciliation model.
- Claims that a medical regulator, hospital, or doctor association has approved or certified the product. Use truthful wording such as “doctor-reviewed workflow” only for an actual doctor review action.

## Acceptance criteria

1. The doctor can scan the selected patient's relevant history and source/status labels before and during the consultation; missing data is not filled from hard-coded patient examples.
2. Transcription cannot run without the authenticated doctor, active consultation ID, and granted recording consent; this is enforced server-side.
3. A successful transcription can prepare editable drafts for the existing encounter-note fields and summary, with source attribution and missing information left unknown.
4. Provider failure preserves the transcript/manual documentation path and never fabricates or auto-saves a note.
5. The doctor must review and save the draft. Clinical assessment, prescription, and finalization remain gated and doctor-authored.
6. Blank summary and missing assessment feedback is inline, field-specific, and actionable.
7. Existing patient-isolation, consent, medication-reconciliation, clinical-safety, and finalization tests continue to pass; new tests cover missing/incorrect consultation ID, absent consent, unauthorized doctor/patient, provider failure, draft provenance, and the manual fallback.

## Known constraints and risks

- Speech recognition and model quality depend on provider configuration, language support, and audio quality. A draft is assistance, not an authoritative clinical record.
- The current tests use synthetic transcripts and local providers; they do not establish transcription accuracy in real consultations.
- The app must disclose where audio/transcript processing occurs and retention behavior before recording is used outside a controlled demo.
- The project currently has no Git repository, so this design cannot be committed until version control is configured.
