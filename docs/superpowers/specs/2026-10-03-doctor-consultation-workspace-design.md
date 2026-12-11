# Doctor Consultation Workspace Design

Date: 2026-10-03  
Status: Draft for user review  
Product: Sehat Saathi

## Goal

Make the active OPD consultation easier to complete under time pressure by presenting one clear task at a time while keeping the patient's most important context visible. Preserve the existing consultation, recording-consent, doctor-review, prescription, finalization, and AASPAS Pay safety boundaries.

## User intent and design direction

The doctor screen should feel like a focused clinical workspace rather than a long page of unrelated cards. Use the second reference image as the layout direction: compact patient/visit header, persistent patient context, a central step-based work area, and a prescription preview when useful. Borrow the first reference image's common-case templates and quick medicine search. Do not reproduce its dense all-at-once form or decorative bottom feature strip.

## Current repository behavior

- The active encounter renders as one long page in `frontend/assets/js/consultation.js` with patient header, clinical snapshot, consent/recording/transcript, OCR, AI draft, structured notes, clinical summary, assessment, medicines, investigations, advice, review, and finalization.
- The page already keeps source/provenance and verification labels for patient reports, existing records, and doctor-authored content.
- Recording remains behind explicit patient consent and a doctor action. Transcript excerpts can be copied into editable note fields; the doctor reviews and saves them.
- The backend requires a saved doctor-reviewed summary and at least one clinical assessment before finalization. Finalized consultations/prescriptions render a separate locked view.
- AASPAS Pay is mounted only for a finalized encounter/prescription and remains an explicit, separate doctor action.
- `frontend/assets/css/phase7.css` and `frontend/assets/css/product.css` own most of the current consultation styling.

## Proposed workflow

Use a compact visit header with patient name, age/gender, UHID, OPD token, consultation state, and recording-consent state. Replace the long scrolling sequence with these ordered steps:

1. **History** — today's concern, relevant conditions, allergies, current/reported medicines, recent reports and vitals; provide a clear link to full Sehat Sankalan history.
2. **Consultation** — a primary **Fill from demo conversation** action, an explicitly labeled synthetic sample transcript, editable encounter notes, and the existing live recording controls under a secondary **Record a real consultation** disclosure. The demo action is available only for the seeded `p-ramesh` encounter. It does not access the microphone, upload audio, call speech recognition, or claim that a real conversation was recorded. It fills the sample encounter's relevant editable fields across the remaining steps in one click and labels the result **Demo sample · review before use**. Keep the manual note path available.
3. **Assessment & Plan** — doctor-reviewed clinical summary, provenance points, doctor observations/rationale, and doctor-authored assessment. Show missing required items inline and link directly to them.
4. **Prescription** — quick templates, medicine search, editable medication orders, and a patient-facing prescription preview.
5. **Investigations & Follow-up** — investigations, advice, follow-up interval/mode, and patient instructions.
6. **Review & Finalize** — concise review of required summary, assessment, consent state, and authored orders; explicit doctor attestation before finalization.

The active step is the primary work area. On wide screens, a compact patient-context rail remains visible with allergy and medication warnings at the top; less critical longitudinal history can expand on demand. During Prescription and Review steps, show a compact patient-facing prescription preview built from the current encounter draft and clearly marked **Draft · not finalized**. On narrower screens, the context rail collapses behind a labeled patient-context button and the prescription preview becomes collapsible. Do not squeeze three columns onto tablet/mobile widths.

During an active consultation, show one sticky footer with **Save draft** and one state-aware primary action: **Continue** or **Review & finalize**. Step navigation must preserve in-progress DOM/module state and must not silently finalize or mark an item verified. Save draft persists structured notes and prescription fields through existing draft APIs; it must not treat an unconfirmed clinical-summary draft as a confirmed doctor review. The doctor continues to use the explicit **Save Doctor Review** action for that required attestation. After finalization, keep the existing locked page and its separate AASPAS Pay action. Keep an explicit step indicator with plain-language labels; avoid exposing raw enum values such as `CONSENT_GRANTED` or `RX_DRAFT` as prominent badges.

Common OPD templates may prefill editable draft fields and medicine search may speed entry. Template selection must not silently add a diagnosis, prescribe a drug, or mark a source verified. Any transcript- or AI-derived text remains a draft with source context and requires doctor review. Existing consent, medication reconciliation, clinical summary, assessment, and attestation gates remain authoritative.

The demo path uses a fixed synthetic consultation fixture aligned with the seeded `p-ramesh` sample chart to reliably demonstrate how one conversation can populate multiple parts of the workspace without arranging a live patient-doctor conversation or depending on microphone/provider availability. It may prefill editable note, summary, assessment, medication, investigation, advice, and follow-up drafts from that fixture. This is a scripted demo preview, not an AI-generated clinical recommendation. Prescription and investigation candidates remain editable and unfinalized; the demo action does not invoke APIs that create clinical orders. Every populated value stays visibly marked as demo content and editable; nothing is silently confirmed, signed, or finalized. If existing draft content is present, ask before replacing it. The fixture transcript is not submitted as an actual recorded transcript or audio audit event.

## Information hierarchy

- **Always visible:** patient identity/visit reference, allergy warning, current medication review state, today's concern, and current step/progress.
- **Visible when relevant:** consent and recording status during the consultation step; required summary/assessment status during review; prescription preview while prescribing/reviewing.
- **Expandable:** full past timeline, older reports, detailed provenance, and less relevant history.
- Preserve patient-reported, existing-record, unresolved, AI-draft, and doctor-authored distinctions. Missing information stays “Not recorded” or is omitted; it must not be converted into a negative finding.

## Data flow and implementation boundaries

- Keep the existing consultation route, backend records, API calls, prescription module, AI-draft module, transcript module, and payment handoff.
- Reorganize the active-consultation rendering and event wiring in `consultation.js`; add focused responsive workspace styles in `phase7.css` or `product.css` following existing conventions.
- Keep each step backed by the current consultation/prescription draft state. Rerendering or changing steps must not clear entered text, recording state, transcript, OCR result, or prescription draft.
- The patient-context rail must use the selected patient's loaded records and must not introduce hard-coded sample findings.
- Keep the completed/finalized official document view separate and read-only.
- Do not change backend finalization rules or AASPAS Pay state transitions as part of this UI work.

## Out of scope

- Changes to live transcription, autonomous diagnosis, AI prescription selection, or AI approval. The fixed synthetic demo fixture may prefill a demo draft only, with explicit user action and visible demo labeling.
- New backend clinical schemas, new payment behavior, real UPI settlement, or changing AASPAS acoustic check-in.
- Removing medical history or provenance to make the page appear simpler.
- Claims of hospital/regulator approval; the UI may describe the workflow as doctor-reviewed only where a real doctor review occurred.

## Acceptance criteria

1. A doctor can move through the six steps with a clear current-step indicator and without the current long all-sections-at-once page.
2. Allergy, medication, today's concern, identity, and visit context stay quickly accessible; older detail remains available on demand.
3. Quick templates and prescription search accelerate entry but only prefill editable drafts.
4. The prescription preview reflects the current doctor-authored draft and never appears finalized before attestation.
5. One **Fill from demo conversation** action loads a clearly labeled synthetic sample and populates relevant editable note/order drafts across the workflow, with an overwrite confirmation when drafts are non-empty.
6. Demo fill never requests microphone access, calls STT, or persists the sample as a real recording/transcript audit event.
7. Demo-filled data remains editable and unconfirmed; explicit doctor review and attestation gates still apply.
8. The separate real-recording flow remains consent-gated and functionally distinct from demo fill.
9. Existing note, transcript, OCR, and prescription draft contents survive step changes and rerenders.
10. Source labels and unresolved medication warnings remain visible and are not weakened.
11. Save draft preserves supported structured-note and prescription fields without confirming a clinical summary; finalization still requires the existing doctor summary, clinical assessment, and explicit attestation.
12. A finalized encounter remains read-only, and AASPAS Pay remains available only after its current finalization conditions are met.
13. Desktop, tablet, and mobile layouts remain usable without compressed three-column content; keyboard and screen-reader labels identify the step navigation and sticky actions.

## Review risks

- The current consultation renderer and event handlers are large and stateful. Step navigation must reuse current state and binding behavior rather than duplicate backend writes.
- Some workflow sections have required-field rules that are only apparent at finalization. The redesigned steps need field-specific guidance so simplification does not hide a blocked requirement.
- A persistent context rail can take too much width. It must collapse at the documented responsive breakpoint.
- This repository has no Git metadata, so the spec and subsequent changes cannot be committed until version control is configured.
