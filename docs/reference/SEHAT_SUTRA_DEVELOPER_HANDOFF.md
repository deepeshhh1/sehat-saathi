# SEHAT SUTRA — COMPLETE PRODUCT & ENGINEERING HANDOFF
### Connecting the Complete Health Story

> **Purpose of this document:** This is the single handoff specification for rebuilding / hardening the SEHAT SUTRA project from the existing Antigravity prototype. Treat this document as the product contract. Preserve the existing working backend contracts where possible, but implement the complete end-to-end experience described here.

---

## 0. NON-NEGOTIABLE PRODUCT IDENTITY

### Product
**SEHAT SUTRA**

### Primary tagline
**Connecting the Complete Health Story**

### Core technology
**AASPAS**

Expanded as:
**Scanless Proximity & Secure Interaction**

### Healthcare feature
**AASPAS Check-In**

Feature descriptor:
**Scanless Patient Arrival**

### Health-intake feature
**SEHAT SANKALAN**

Preferred supporting line:
**Doctor se milne se pehle, aapki sehat ki zaroori baat ek jagah.**

### Longitudinal record concept
**SEHAT TIMELINE**

---

# 1. PRODUCT IDEA — THE COMPLETE STORY

SEHAT SUTRA is not just a questionnaire app, patient portal, or doctor dashboard.

The product connects the complete healthcare journey:

```text
PERSON / PATIENT
      ↓
CURRENT CONCERN
      ↓
SEHAT SANKALAN
      ↓
RELEVANT HISTORY + MEDICINES + REPORTS
      ↓
DOCTOR-READY CLINICAL STORY
      ↓
AASPAS PHYSICAL ARRIVAL VERIFICATION
      ↓
DOCTOR REVIEW
      ↓
DOCTOR-APPROVED CONSULTATION
      ↓
FINALIZED CLINICAL RECORD
      ↓
SEHAT TIMELINE
```

The key product philosophy is:

> The system should connect today's concern with the relevant parts of the person's existing health story before the doctor starts the consultation.

The current prototype already documents an authentic healthcare visual system, AASPAS acoustic arrival, HMAC-based presence verification, multi-turn pre-consultation, OCR/voice workflow, and doctor consultation routing. The visual redesign report states that these backend contracts remain operational and regression-tested. 

---

# 2. IMPORTANT TERMINOLOGY

## Use these visible names

| Purpose | Visible name |
|---|---|
| Product | SEHAT SUTRA |
| Patient/person home | Meri Sehat |
| Adaptive pre-consultation | Sehat Sankalan |
| Arrival technology | AASPAS |
| Arrival module | AASPAS Check-In |
| Longitudinal record | Sehat Timeline |
| Doctor portal | Doctor Command Center |
| Main clinical aggregation | Clinical Story |

## Avoid these as primary UI labels

- Patient Dashboard
- Patient Profile
- Patient Records
- Pre-Consultation (as the branded feature name)
- AI Questionnaire
- Care Member

Prefer human terms such as:

- Meri Sehat
- Sehat Profile
- Health Profile
- Health Timeline
- Today's Visit
- Deepesh Chauhan / person's name

---

# 3. DEMO IDENTITY / INTERNAL IDENTITY

### Visible demo identity
- **Deepesh Chauhan**
- **Age 20**
- **Token GM-18**
- UHID: **10482** in the current demo presentation

### Internal canonical identifier
- **p-ramesh** remains the canonical internal/backend identifier in the current prototype.

### Rule
Do **not** scatter hardcoded visible identity strings through frontend code.
Use a centralized presentation mapping.
Do **not** rename database IDs, foreign keys, cryptographic seeds, or internal visit identifiers only for branding.

The current report explicitly documents the visible Deepesh presentation mapping while keeping the canonical internal identifier `p-ramesh`. 

---

# 4. UX / VISUAL DESIGN SYSTEM

The product must look like a real, polished healthcare product — not an AI-generated SaaS concept, not a cyberpunk dashboard, and not a pitch deck.

## Global design language

- calm
- premium
- trustworthy
- modern
- human
- practical
- clinically credible
- restrained

## Visual rules

### Background
Warm off-white / very light grey.

### Surfaces
Mostly white with subtle borders.

### Primary healthcare blue
`#0D6AAF`

### Calm green
`#16A34A`

### Soft amber
`#FFFBEB`

### Border
Around `#E2E8F0`

### Active sidebar indicator
Around `#EFF6FF`

### Radius
- buttons: ~8–10px
- cards: ~12–16px
- maximum generally 18px

### Shadows
Very subtle. Do not use floating/glowing/neon effects.

### Typography
One primary font family, readable, clinical, no tiny 9–11px microcopy everywhere.

### Grid
- consistent 8px spacing rhythm
- 12-column desktop grid where useful
- shared horizontal alignment
- consistent max content width around 1440px

### Card rule
Do not put every section inside a card.
Use cards only for distinct actions, data groups, states, or collections.

The finalized prototype report documents the same design direction: light shell, restrained radii/shadows, healthcare blue/green/amber, structured content zones, and a unified Patient/Doctor design language.

---

# 5. LOGIN / ENTRY

Route:
`#/login`

## Desktop structure
Two columns roughly 48/52.

### Left
- SEHAT SUTRA
- Connecting the Complete Health Story
- One short explanatory paragraph
- subtle narrative line:

```text
Today's Concern → Sehat Sankalan → Clinical Story
```

No giant 5-step circles.
No giant marketing hero.
No decorative blobs.

### Right
White authentication card.

Heading:
**Welcome to Sehat Sutra**

Subheading:
**Choose how you want to continue.**

Two main roles:

### My Health
Manage your health information.

### Doctor Command Center
Review consultations and clinical stories.

Optional:
**Assisted Access** for caregiver/staff/health-worker access.

---

# 6. MERI SEHAT — PERSON/PATIENT PORTAL

Route currently represented by the patient dashboard.

## Header
- SEHAT SUTRA
- Meri Sehat
- Deepesh Chauhan
- settings/logout

## Navigation
Compact/light:

- Home
- My Health
- Visits
- Reports
- Medicines
- Profile

No heavy dark sidebar.

## Main page priority

1. What should I do today?
2. Today's visit
3. Health summary
4. Medicines
5. Reports
6. Timeline

## Primary action

### SEHAT SANKALAN
**Prepare for today's visit**

Supporting copy:
"Doctor se milne se pehle apni sehat ki zaroori baat ek jagah taiyaar karein."

CTA:
**Start Sehat Sankalan →**

Secondary:
**Continue where you left off**

## Today's Visit
Example demo:

- General Medicine
- Dr. Divya Mehta
- 10:30 AM
- Token GM-18
- Waiting for AASPAS Check-In

## Health at a Glance
Only show real data.
Example demo values include:

- Active medication records
- HbA1c 7.4% recent observation
- Prior visit count

Do not create decorative/fake metrics.

## Current information
- medicines
- recent reports
- verification state
- recent visits

---

# 7. SEHAT SANKALAN — CORE PRE-CONSULTATION EXPERIENCE

This is one of the most important parts of the product.

It must NOT feel like a fixed medical questionnaire.

## Core rule

> Ask one useful question at a time, based on what the person has already told the system and what is clinically relevant to the current concern.

### Do NOT do this

```text
Question 1 of 17
Question 2 of 17
Question 3 of 17
...
```

### Do this instead

```text
Current concern
      ↓
Understand what happened
      ↓
Ask the next relevant question
      ↓
Use previous answer to choose the next branch
      ↓
Connect relevant history
      ↓
Review / confirm
```

## Complaint-driven adaptive flow

Example:

Person says:

> "Lunch ke baad chakkar aa rahe hain, 3 din se."

The system should recognize the broad context and then ask relevant follow-ups such as timing, frequency, associated symptoms, context, and relevant medical history as appropriate.

Do not blindly ask unrelated generic questions.

### Another example

If the complaint is abdominal pain, questions can branch into:

- location
- onset
- character
- timing
- severity
- associated symptoms

But pain-scale questions should not appear merely because the application always asks them.

---

# 8. SEHAT SANKALAN INPUT MODES

Support:

### Text
Normal typed answer.

### Quick options / MCQ
Use when the question naturally has a small set of choices.

### Other
Must open an inline free-text input.

Important:

> "Other / Write your answer" itself must never become a stored patient answer or fake chat bubble.

### Voice
Voice input should:

1. capture speech
2. produce transcript
3. show transcript preview
4. allow user confirmation
5. only then save the answer as the person's response

### OCR / Scan
Allow reports, prescriptions, medicine strips, laboratory documents, referrals, etc.

OCR outputs must retain source/provenance and uncertainty.

Do not auto-convert an uncertain OCR result into a definitive medication identity.

---

# 9. SAFETY / CLINICAL BOUNDARIES OF SEHAT SANKALAN

Sehat Sankalan is a clinical intake / summarization system.

It must NOT:

- diagnose independently
- prescribe independently
- generate final medication orders
- silently convert uncertain information into facts

The AI can organize and summarize information, but the doctor remains the clinical decision maker.

### Example: Guggulu

If the person reports an unclear/unverified OTC herbal product such as Guggulu:

- preserve the original patient wording
- keep canonical identity unresolved when uncertain
- mark it **Needs Verification**
- show it as a clinician review item
- never automatically turn it into a prescription

The current prototype already documents this behavior and its automated testing.

---

# 10. CONTRADICTIONS / UNCERTAINTY

The intake should detect contradictions when they matter.

Example:

Earlier:
"3 days"

Later:
"2 weeks"

The system should ask for clarification rather than silently choosing one value.

Also support:

- Not sure
- Prefer not to say

where appropriate.

---

# 11. REVIEW BEFORE DOCTOR

At the end, provide a structured review state.

Suggested visible title:
**AAPKI SEHAT TAIYAAR HAI**

Show:

- current concern
- current symptom summary
- relevant timeline
- relevant medical history
- current medicines
- allergies
- reports / extracted records
- unresolved / verification items

Require explicit confirmation:

**Confirm for Doctor**

Only after confirmation should the final structured pre-consultation data be committed as the doctor-facing intake.

---

# 12. THE IMPORTANT PART — RELEVANT MEDICAL HISTORY

This is a core product requirement.

The doctor should NOT receive the person's entire medical history as an undifferentiated dump.

Instead:

> The current concern from Sehat Sankalan should determine which previous medical information is surfaced as relevant context.

## Example

Current concern:

> "Lunch ke baad chakkar aa rahe hain, 3 din se."

Then the Doctor Clinical Story should prioritize relevant information such as:

- diabetes history
- hypertension history
- relevant medication history
- related prior encounters
- recent vitals/labs where available
- relevant reports
- medication/supplement issues needing review

Less relevant historical information should remain accessible in the longitudinal record but should not visually compete with the current clinical story.

## Required context sections

### Why are they here today?
The current complaint in the person's own wording.

### Relevant history
Only context that helps interpret the current complaint.

### Active medicines
Current medications relevant to the consultation.

### Reports
Source-linked relevant reports.

### Safety / review items
Unverified or ambiguous information requiring clinician attention.

### Longitudinal history
The full timeline remains available, but the current consultation view prioritizes relevant context.

---

# 13. DOCTOR COMMAND CENTER

Route:
`#/doctor/overview`

Desktop-first.

Header:

**SEHAT SUTRA | Doctor Command Center**

Attending doctor identity.

---

# 14. AASPAS CHECK-IN — COMPLETE WORKING

AASPAS = **Scanless Proximity & Secure Interaction**

Healthcare implementation:
**AASPAS Check-In**

## Critical trust model

```text
ULTRASONIC SIGNAL
= proximity trigger

HMAC-SHA256 CHALLENGE-RESPONSE
= identity verification

VERIFIED ARRIVAL
= authenticated workflow state
```

The ultrasonic signal itself is NOT identity proof.

## Current physical signal

Approximately **19.2 kHz ultrasonic beacon**.

The person/device enters the designated room-level proximity zone.

### Flow

```text
Doctor room / terminal
      ↓
19.2 kHz ultrasonic beacon
      ↓
Nearby phone detects signal
      ↓
AASPAS interaction starts automatically
      ↓
Backend issues fresh challenge/nonce
      ↓
Phone generates HMAC-SHA256 response
      ↓
Backend verifies response
      ↓
Arrival = VERIFIED
      ↓
Doctor dashboard updates
      ↓
Open Clinical Story
```

### Important

Proximity triggers the interaction.
Cryptography proves the authorized identity.

That distinction is fundamental to the architecture.

## Before arrival

Show:

- AASPAS Check-In
- refined medical radar
- 3 concentric rings
- rotating beam
- subtle sweep
- no countdown numbers
- no fake detection from animation

Status:
**Scanning for arriving patients**

Useful technical metadata can show:

- 19.2 kHz Ultrasonic Beacon
- HMAC-SHA256 Token
- Room-Level Proximity

## After verified arrival

Only after the backend verification succeeds:

```text
PATIENT DETECTED · ARRIVAL VERIFIED

Deepesh Chauhan
Age 20
Token GM-18

✓ Sehat Sankalan Intake Complete

[ Open Clinical Story → ]
```

Do not reveal identity before verification.

The backend presence state must be the source of truth.

---

# 15. CLINICAL STORY — THE BRIDGE BETWEEN AASPAS AND CONSULTATION

Route currently represented as:
`#/doctor/patients/p-ramesh/clinical-story`

This is the most important doctor-facing screen before consultation.

## Header

- Deepesh Chauhan
- Age 20
- UHID 10482
- Token GM-18
- Verified Arrival
- **Start Consultation →**

## 60 / 40 layout

### LEFT ~60% — Patient's Story Today

#### Why are they here today?

Example:

> "Lunch ke baad chakkar aa rahe hain, 3 din se."

Then structured interpretation:

- onset
- timing
- relevant associated symptoms
- context from Sehat Sankalan

#### Today's OPD Journey

Example:

```text
09:45  OPD registration / token
10:12  Sehat Sankalan completed
10:28  Room arrival verified via AASPAS
```

#### Recent care encounters
Chronological timeline.

### RIGHT ~40% — Relevant Clinical Context

- relevant chronic conditions
- triage vitals
- active medications
- relevant recent labs
- source-linked reports
- verification / safety items

Example demo context:

- Type 2 Diabetes
- Hypertension
- BP 148/92 mmHg
- Pulse 76 bpm
- HbA1c 7.4%
- Metformin 500 mg BD
- Amlodipine 5 mg OD
- Guggulu — Needs Verification

These values are demo data / prototype fixture values and must not be treated as generic or invented for real users.

---

# 16. CLINICAL STORY BEHAVIOR

The Clinical Story should answer the doctor's immediate question:

> **Why is this person here today, what relevant history matters, what is already known, and what needs review?**

It should NOT overwhelm the doctor with the person's entire record.

The full longitudinal history is available separately.

The current complaint determines the emphasis of the relevant context.

---

# 17. START CONSULTATION — DOCTOR-APPROVED WORKFLOW

This is the next major stage after AASPAS and Clinical Story.

Clicking:
**Start Consultation →**

must open the canonical doctor consultation route, not the patient dashboard.

Current canonical route:

`#/doctor/consultations/p-ramesh`

Strict Doctor role guard remains required.

---

# 18. CONSULTATION WORKSPACE — REQUIRED STRUCTURE

The consultation must feel like a real doctor workspace, not an AI chatbot.

Suggested layout:

### LEFT — compact stage navigation
A clear progression through the consultation.

### CENTER — main clinical workspace
Most screen width.

### RIGHT — persistent health context
Compact relevant history / vitals / meds / reports.

---

# 19. CONSULTATION STAGES

The intended continuous doctor consultation workflow is:

1. **Pre-consultation Brief**
2. **Clinical Story**
3. **Consent Gate**
4. **Conversation & Audio Recording**
5. **STT Transcript**
6. **Structured Doctor Notes**
7. **AI Clinical Draft**
8. **Doctor Review & Edit**
9. **Save Clinical History**
10. **Clinical Assessment**
11. **Prescribed Medications**
12. **Investigations & Lab Orders**
13. **Doctor Instructions**
14. **Final Review & Attestation**
15. **Finalize & Patient Timeline**

---

# 20. CONSULTATION CLINICAL AUTHORITY

This section is CRITICAL.

### AI may assist with:

- organization
- summarization
- transcript cleanup
- extracting structured facts from the conversation
- drafting clinical notes
- drafting a clinical summary

### Doctor controls:

- assessment
- diagnosis/clinical interpretation
- medication decisions
- investigations
- instructions
- final clinical record
- final attestation
- final prescription

### Hard rule

> AI-generated clinical content is ALWAYS a draft until reviewed/approved by the doctor.

No AI output should silently become:

- a final diagnosis
- final medication order
- final investigation order
- final doctor instruction

---

# 21. CONSENT GATE

Before recording:

Show a clear consent step:

**Patient Consents to Voice Recording**

or

**Continue Without Recording**

Persist the consent decision.

Possible states already used by the current prototype:

- `CONSENT_GRANTED`
- `RECORDING_DECLINED`

No recording/transcript should start before the required consent path is resolved.

---

# 22. DOCTOR CONVERSATION / AUDIO

When recording is consented:

- record consultation audio
- provide visible recording state
- generate transcript
- allow doctor to inspect it

If recording is declined:

- continue consultation without recording
- allow structured doctor notes directly

The workflow should never block the patient from receiving care because audio was declined.

---

# 23. STT TRANSCRIPT → STRUCTURED NOTES

The transcript should feed structured doctor notes.

Important:

Do not simply display a giant raw transcript and call that the consultation.

Convert it into clinically useful note sections while keeping source traceability.

Suggested structure:

- Chief concern
- History of present concern
- Relevant past history
- Medicines
- Allergies
- Examination / vitals
- Assessment
- Plan

These are structured working sections; the exact clinical schema can follow the existing backend model.

---

# 24. AI CLINICAL DRAFT

AI can draft a concise structured summary from:

- Sehat Sankalan intake
- relevant longitudinal context
- verified records
- consultation transcript
- doctor-entered notes

But the draft must clearly remain:

**DRAFT — DOCTOR REVIEW REQUIRED**

The doctor must be able to:

- edit
- reject
- correct
- add information
- remove information
- approve

before anything becomes final.

---

# 25. CLINICAL ASSESSMENT / PRESCRIPTION / INVESTIGATIONS

These must be doctor-controlled.

## Clinical Assessment
Doctor enters or confirms clinical assessment.

## Prescribed Medications
Doctor explicitly adds/edits medications.

AI may assist but cannot silently prescribe.

## Investigations & Lab Orders
Doctor controls orders.

## Doctor Instructions
Doctor controls final instructions.

---

# 26. FINAL REVIEW & ATTESTATION

Before finalization, show a clear final review screen.

Doctor sees:

- patient identity
- current concern
- relevant history
- consultation findings
- assessment
- medicines
- investigations
- instructions

Doctor explicitly attests/approves.

Only after attestation:

**Finalize Consultation**

---

# 27. FINALIZATION / PATIENT TIMELINE

Finalization should:

1. seal the final doctor-authored consultation
2. persist it to the longitudinal record
3. make the appropriate finalized content available in Sehat Timeline
4. preserve provenance and timestamps

### Important

A draft prescription / unapproved AI output must NOT appear as a finalized patient record.

Only finalized doctor-approved information belongs in the finalized patient timeline.

---

# 28. SEHAT TIMELINE

The timeline should become the person's longitudinal health story.

Possible events:

- visits
- consultations
- finalized assessments
- finalized medications
- investigations
- reports
- significant clinical events

It must be chronological and source-linked where possible.

The current product direction already describes a longitudinal story and timeline as part of the system.

---

# 29. DOCTOR INFORMATION PRIORITIZATION

The doctor experience should use this order of importance:

```text
TODAY'S REASON
      ↓
RELEVANT HISTORY
      ↓
CURRENT MEDICINES / ALLERGIES
      ↓
RELEVANT REPORTS / VITALS
      ↓
REVIEW / SAFETY ITEMS
      ↓
FULL LONGITUDINAL HISTORY
```

Do not force the doctor to read the entire history before seeing why the person came today.

---

# 30. SECURITY / ACCESS RULES

### Roles

Patient/person role:
- may access own health information
- may provide Sehat Sankalan input
- may review/confirm own intake

Doctor role:
- accesses doctor workspace
- sees clinical story only through the authorized doctor workflow
- controls final consultation decisions

Assisted access:
- caregiver/staff/health worker workflow where implemented

### AASPAS gating

The product should retain strict physical arrival gating where the architecture requires it.

The current prototype documents that clinical chart, pre-consultation notes, and medical history should not be exposed in the doctor workflow until the ultrasonic/HMAC arrival is verified.

### Never

- leak patient clinical data across roles
- allow doctor route to fall back into patient dashboard
- expose identity before verified arrival if the current security contract requires gating
- fake arrival because radar animation completed

---

# 31. AASPAS ZERO-TOUCH DEMO TARGET

Final demo goal:

```text
Laptop:
ONE COMMAND

.\\start_demo.ps1
```

Then:

- FastAPI starts
- frontend starts
- AASPAS proxy starts
- AASPAS session starts
- ultrasonic beacon becomes active
- phone listener auto-starts through Termux:Boot
- phone may remain locked/screen-off
- physical approach triggers AASPAS
- HMAC verification happens
- doctor sees verified arrival
- Clinical Story opens
- consultation starts

The user should not need to type commands into the phone during the actual demo.

---

# 32. CURRENT DEVELOPMENT / DEMO ARCHITECTURE

Known current components from the prototype:

- FastAPI backend
- SQLite
- static HTML/CSS/JS frontend
- `proxy_server.py`
- `ultrasonic_beacon.py`
- `patient_listener.py`
- AASPAS presence/session lifecycle
- browser regression scripts
- adaptive Sehat Sankalan logic
- OCR / voice workflow

Do not create a second parallel architecture when an existing implementation already works.

---

# 33. TESTING / ACCEPTANCE BASELINE

The current prototype report records the following results:

- Adaptive pre-consultation backend: **25 / 25 PASS**
- OCR / voice workflow suite: **ALL PASS**
- Browser pre-consultation E2E: **ALL PASS**
- Doctor consultation routing: **8 / 8 PASS**

The current report also documents the final visual screens and the doctor consultation route.

When rebuilding, re-run equivalent automated tests and report exact results.

Do NOT claim automated tests prove physical ultrasonic propagation.

Physical AASPAS verification must be tested separately on the real phone/hardware.

---

# 34. PREFERRED DEMO SCRIPT

## Part A — Person side

1. Login as My Health.
2. Open Meri Sehat.
3. See Today's Visit.
4. Start Sehat Sankalan.
5. Enter current concern.
6. Answer relevant adaptive questions.
7. Optionally use voice / OCR.
8. Review structured information.
9. Resolve or acknowledge any verification items.
10. Confirm for Doctor.

## Part B — Doctor side

1. Login as Doctor.
2. Open Doctor Command Center.
3. AASPAS radar scans.
4. Person physically arrives.
5. Phone detects 19.2 kHz beacon.
6. Cryptographic challenge-response executes.
7. Doctor sees `ARRIVAL VERIFIED`.
8. Doctor opens Clinical Story.
9. Doctor sees current complaint + relevant history + medicines + reports + review items.
10. Doctor starts consultation.
11. Consent gate.
12. Consultation / optional recording.
13. Transcript / structured notes.
14. AI draft appears as draft only.
15. Doctor reviews/edits.
16. Doctor completes assessment.
17. Doctor approves medication/investigations/instructions.
18. Final review + attestation.
19. Finalize consultation.
20. Finalized information enters Sehat Timeline.

---

# 35. WHAT THE NEW DEVELOPER MUST NOT DO

Do NOT:

- redesign the product into a generic AI SaaS dashboard
- replace AASPAS with a simulated button
- treat ultrasonic signal as identity proof
- make Sehat Sankalan a fixed questionnaire
- show all medical history equally
- let AI prescribe independently
- let draft clinical content leak into finalized records
- break Doctor vs Patient role separation
- rename internal canonical IDs just for visible branding
- reintroduce neon/cyberpunk radar
- add excessive pills/cards/gradients
- invent health numbers when real data is unavailable
- hide uncertainty from the doctor

---

# 36. IMPLEMENTATION PRIORITY

Build / stabilize in this order:

### P0 — Core correctness
1. Authentication and role security
2. Database / canonical entities
3. AASPAS physical arrival verification
4. Sehat Sankalan persistence
5. Doctor Clinical Story
6. Doctor consultation workflow

### P1 — Clinical intelligence
7. Relevant-history prioritization
8. Medication reconciliation
9. OCR provenance
10. Voice / transcript workflow
11. Doctor-review / approval model

### P2 — Product polish
12. Sehat Timeline
13. responsive behavior
14. accessibility
15. one-command demo launcher
16. zero-touch phone startup

### P3 — Final QA
17. browser E2E
18. security regression
19. physical AASPAS test
20. visual QA at desktop/mobile sizes

---

# 37. FINAL DEFINITION OF DONE

The project is complete when a new developer can demonstrate this exact story without explaining missing pieces:

```text
SEHAT SUTRA
Connecting the Complete Health Story

PERSON
↓
Meri Sehat
↓
Sehat Sankalan
↓
Current concern + adaptive questions
↓
Relevant medical context
↓
Confirm for Doctor
↓
AASPAS Check-In
↓
Physical arrival detected
↓
Cryptographic identity verified
↓
Arrival Verified
↓
Clinical Story
↓
Relevant history + meds + reports + safety items
↓
Start Consultation
↓
Consent
↓
Conversation / Recording (optional according to consent)
↓
Transcript
↓
Structured Doctor Notes
↓
AI Draft — DOCTOR REVIEW REQUIRED
↓
Doctor Assessment
↓
Doctor-approved Medications / Investigations / Instructions
↓
Final Review & Attestation
↓
Finalize Consultation
↓
Sehat Timeline
```

### Final product test

A judge should be able to understand in one continuous journey:

> **The person's current problem is captured before the doctor, the system connects that problem to the relevant parts of their existing health history, AASPAS verifies their physical arrival without a manual check-in action, and the doctor then receives a structured clinical story before making the final clinical decisions.**

That is the complete SEHAT SUTRA experience.

---

# 38. SOURCE / CURRENT PROTOTYPE NOTE

This handoff consolidates the current SEHAT SUTRA prototype direction documented in the supplied Product Delivery & Design System Report, plus the agreed end-to-end product behavior for the rebuild. The supplied report records the final visual system, AASPAS Check-In behavior, Clinical Story structure, current regression test results, and architectural safeguards.

When a requirement is marked as a **target behavior** above, the new developer should implement it even if the current prototype only partially demonstrates it.

---

# 39. RUNNING THE PROJECT — LAPTOP + PHONE / TERMUX

This section is mandatory for the new developer. The rebuild is not complete unless the developer can explain and reproduce the complete runtime setup.

## 39.1 LAPTOP — NORMAL / FALLBACK MANUAL START

The preferred demo path is the one-command launcher described below, but the developer must also understand the individual services.

### Backend
From the project root:

```powershell
cd D:\Deepesh11\backend
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Backend readiness:

```text
http://127.0.0.1:8000/api/health
```

### Frontend
From the project root:

```powershell
cd D:\Deepesh11
python -m http.server 5500 --bind 0.0.0.0
```

Frontend:

```text
http://127.0.0.1:5500
```

### AASPAS Proxy
From the project root:

```powershell
python proxy_server.py
```

Proxy readiness:

```text
http://127.0.0.1:9876/health
```

### Browser

```text
http://127.0.0.1:5500/#/login
```

The developer must prefer `start_demo.ps1` for the actual hackathon demo once the launcher is validated. Manual commands are only a fallback/debug path.

---

# 40. TERMUX — ONE-TIME PHONE SETUP

The AASPAS phone side uses the existing `patient_listener.py`. Do not create a second listener implementation.

The goal is:

```text
PHONE REBOOT
   ↓
Termux:Boot starts the configured boot script
   ↓
AASPAS listener starts in background
   ↓
Phone can remain locked / screen off
   ↓
No Termux command is required during the real demo
```

## 40.1 Install / verify Termux

Use a current supported Termux installation source. Keep the main Termux app and its add-ons from the same distribution source.

The Termux project states that Termux:Boot is a separate add-on, and its official instructions use it to run scripts from `~/.termux/boot/` at device startup. The add-on should be opened once after installation so boot execution is enabled. citeturn416038search0

## 40.2 Install Termux:Boot

Install the **Termux:Boot** add-on from the same distribution source as the main Termux installation.

Then:

1. Open **Termux:Boot once manually** after installation.
2. Do not assume that merely installing the add-on is sufficient.
3. After the one-time setup, the actual demo should not require opening Termux.

Official Termux:Boot documentation specifies that boot scripts belong in:

```text
~/.termux/boot/
```

and that scripts in that directory are executed at boot. It also recommends acquiring a wake lock early when long-running work should survive device sleep. citeturn416038search0

## 40.3 Initial Termux commands

Run these once during setup:

```bash
pkg update
pkg upgrade
pkg install python
mkdir -p ~/.termux/boot
chmod 700 ~/.termux/boot
```

If the existing phone listener requires additional packages, install **the dependencies already used by the working `patient_listener.py` setup**. Do not replace the current audio stack with an untested alternative.

If the project is copied into a different phone directory, update the boot script accordingly. Recommended example project directory:

```text
~/sehat_sutra
```

The exact directory is configurable and is not part of the identity/security model.

## 40.4 Verify the existing listener manually once

During one-time setup only, run the existing listener manually and confirm it works before automating boot startup:

```bash
cd ~/sehat_sutra
python patient_listener.py
```

Use the actual project path if different.

Confirm the existing listener can detect the AASPAS ultrasonic beacon and complete its existing network/authentication flow while the laptop proxy is available.

Stop the listener after this one-time verification. The final demo should use automatic startup.

---

# 41. TERMUX ENVIRONMENT CONFIGURATION

Do not scatter the laptop IP through multiple scripts.

Centralize the phone-side configuration.

Recommended variables:

```bash
AASPAS_HOST=192.168.1.40
AASPAS_PROXY_HOST=192.168.1.40
AASPAS_PROXY_PORT=9876
```

These are **development defaults only**. The laptop IP can change on another network.

The final implementation should read these values from one configuration location rather than hardcoding them throughout the listener and boot scripts.

---

# 42. TERMUX:BOOT AUTO-START SCRIPT

Required path:

```text
~/.termux/boot/start_aaspas_listener.sh
```

Required behavior:

1. acquire a Termux wake lock
2. wait for network availability
3. wait until the configured laptop/proxy is reachable
4. prevent duplicate `patient_listener.py` instances
5. start the existing listener
6. keep the listener alive if it exits unexpectedly
7. use bounded retry/backoff
8. recover after temporary Wi-Fi loss
9. write useful logs
10. never require a manual Termux command during the final demo

The official Termux:Boot documentation supports using `termux-wake-lock` at the start of a boot script. citeturn416038search0turn416038search6

### Reference structure

The exact implementation should be produced by the developer after inspecting the real listener and project path. Conceptually it should follow this structure:

```bash
#!/data/data/com.termux/files/usr/bin/bash

termux-wake-lock

PROJECT_DIR="$HOME/sehat_sutra"
AASPAS_PROXY_HOST="${AASPAS_PROXY_HOST:-192.168.1.40}"
AASPAS_PROXY_PORT="${AASPAS_PROXY_PORT:-9876}"

LOG_FILE="$HOME/aaspas_listener.log"

# 1. Wait for network.
# 2. Wait for http://$AASPAS_PROXY_HOST:$AASPAS_PROXY_PORT/health
# 3. If listener is not already running, start patient_listener.py.
# 4. If listener exits, wait with bounded backoff and restart it.
# 5. Keep logging startup/retry/failure state.
```

Do not blindly copy this reference as a finished implementation. The developer must adapt it to the existing `patient_listener.py` interface and currently working dependency setup.

---

# 43. ANDROID / REALME BACKGROUND-EXECUTION REQUIREMENTS

The phone must be configured so Android is allowed to keep the Termux process alive during the demo.

One-time checks should include:

- microphone permission for Termux / the listener
- Termux:Boot enabled
- battery optimization settings reviewed for Termux / Termux:Boot as appropriate for the device
- the phone and laptop are on the same Wi-Fi network
- screen-off / locked operation has been physically tested

Do not claim background reliability solely from a successful foreground run.

It must be tested after an actual reboot with Termux not manually opened.

---

# 44. FINAL ZERO-TOUCH AASPAS RUN

This is the exact intended hackathon runtime.

## One-time preparation (before hackathon)

### Laptop

- project dependencies installed
- `.env` configured
- canonical database present
- `start_demo.ps1` validated
- AASPAS physical hardware tested

### Phone

- Termux installed
- Termux:Boot installed
- Termux:Boot opened once
- listener dependencies installed
- microphone permission granted
- AASPAS project/listener present on phone
- `AASPAS_PROXY_HOST` configured
- `~/.termux/boot/start_aaspas_listener.sh` installed and executable
- phone battery/background restrictions reviewed
- reboot test completed successfully

## Actual demo day

### Phone

1. Reboot phone if a clean-start acceptance test is required.
2. Do **NOT** manually open Termux.
3. Keep phone locked / screen off.
4. Keep phone on the same Wi-Fi as the laptop.
5. Put phone in pocket or otherwise leave it untouched.

### Laptop

Run exactly one command:

```powershell
.\start_demo.ps1
```

Expected startup:

```text
[OK] Database
[OK] Backend
[OK] Frontend
[OK] AASPAS Proxy
[OK] AASPAS Session
[OK] Ultrasonic Beacon
[OK] Presence Verification

PHONE
[WAIT] Waiting for AASPAS phone...
```

Once the phone becomes reachable and the physical beacon is detected, the final state should transition to verified. The launcher must not print a false `[OK]` for physical phone verification before the actual backend state changes.

---

# 45. PHYSICAL AASPAS ACCEPTANCE TEST

Automated browser tests are not enough to validate the acoustic hardware path.

Run this separate real-world test:

```text
1. Reboot phone.
2. Do not manually open Termux.
3. Connect laptop + phone to same Wi-Fi.
4. Run only .\start_demo.ps1 on laptop.
5. Keep phone screen locked/off.
6. Wait for the AASPAS listener to start automatically.
7. Physically enter the room/proximity zone.
8. Verify the phone detects the 19.2 kHz beacon.
9. Verify the challenge-response occurs.
10. Verify HMAC verification succeeds.
11. Verify backend presence state becomes VERIFIED.
12. Verify Doctor Command Center shows Deepesh Chauhan / Age 20 / Token GM-18 / Arrival Verified.
13. Open Clinical Story.
14. Confirm that no phone interaction was required.
```

Record the result as:

- **PASS — physically verified**
- **PARTIAL — software path passed, physical step failed**
- **FAIL — end-to-end flow failed**

Never report a physical hardware test as passed merely because the automation or radar animation passed.

---

# 46. DEBUG / FALLBACK PROCEDURE

If the one-command launcher does not start correctly, the developer may use the manual laptop commands in Section 39 to isolate the failing service.

For the phone:

1. confirm Wi-Fi reachability to the laptop
2. confirm `http://<AASPAS_PROXY_HOST>:9876/health` is reachable from the phone
3. confirm the listener can run manually once
4. inspect the boot log
5. confirm `~/.termux/boot/start_aaspas_listener.sh` is executable
6. reboot and repeat the no-Termux-open test

Do not replace real AASPAS verification with a simulated success merely to get the demo moving.

---

# 47. RUNTIME ACCEPTANCE CRITERIA

The handoff is not complete until all of these can be answered:

- Can a new developer start the laptop stack with one command?
- Can the developer identify the backend, frontend, proxy, session, and beacon readiness states?
- Can the phone start `patient_listener.py` automatically after reboot?
- Can the phone operate with the screen off?
- Can the phone recover from temporary Wi-Fi loss?
- Can the system prevent duplicate listener instances?
- Can the AASPAS proxy be configured without editing multiple files?
- Can the real ultrasonic path be physically demonstrated?
- Does HMAC verification remain independent of proximity detection?
- Does verified arrival unlock the doctor workflow?
- Does the doctor receive the current concern plus relevant history before consultation?
- Does final clinical authority remain with the doctor?

All answers should be demonstrable rather than assumed.

---

# 48. ZIP HANDOFF — HOW THE NEW DEVELOPER SHOULD RUN THE SUPPLIED PROJECT

The developer will receive an existing SEHAT SUTRA project as a ZIP produced from the working Antigravity project.

The ZIP is the starting source tree to inspect. Do NOT assume that the ZIP is already a clean production build or that every file inside it belongs on the phone.

## 48.1 FIRST STEP — EXTRACT AND INSPECT THE ZIP

On the development laptop:

1. Extract the ZIP into a normal writable project directory.
2. Open the extracted project root.
3. Identify the actual project root by locating the existing frontend/backend files.
4. Confirm these important paths/files if present:

```text
backend/
backend/app/
backend/sehat_saathi.db
patient_listener.py
proxy_server.py
ultrasonic_beacon.py
index.html
app.js
phase7.css
preconsultation.js
styles.css
```

The exact file list may differ between ZIP versions. Do not invent replacement files.

## 48.2 PROJECT INVENTORY BEFORE CHANGING ANYTHING

Before making implementation changes, the developer must:

- inspect the ZIP's directory tree
- identify the backend entry point
- identify the frontend entry point
- identify the existing AASPAS proxy
- identify the existing ultrasonic beacon implementation
- identify `patient_listener.py`
- identify existing environment/configuration files
- identify Python dependency files if present (`requirements.txt`, etc.)
- identify browser/backend test files
- identify any existing launch scripts
- identify the canonical SQLite database

Then produce a brief inventory:

```text
LAPTOP COMPONENTS
- Backend: <actual path>
- Frontend: <actual path>
- AASPAS Proxy: <actual path>
- Beacon: <actual path>
- Database: <actual path>

PHONE COMPONENTS
- Listener entry point: <actual path>
- Local modules required by listener: <actual list>
- Python dependencies required by listener: <actual list>
- Boot script: <path>
```

Do not begin a large refactor until this inventory is complete.

## 48.3 DO NOT COPY THE WHOLE LAPTOP RUNTIME BLINDLY TO THE PHONE

The phone only needs the files required to run the AASPAS listener and its dependencies.

The phone does NOT need to run:

- FastAPI
- the static frontend server
- the doctor dashboard
- the AASPAS proxy server
- the SQLite-backed doctor application
- browser automation
- the Windows PowerShell launchers

The phone-side runtime is centered on:

```text
patient_listener.py
        +
any local Python modules it imports
        +
Python/audio/network dependencies required by that listener
        +
Termux:Boot startup script
```

The developer must determine the exact local imports by inspecting the actual supplied `patient_listener.py` rather than guessing.

## 48.4 WHERE TO KEEP THE ZIP ON THE PHONE

The supplied ZIP may be downloaded using the phone's normal browser/download system.

After running:

```bash
termux-setup-storage
```

Termux exposes the Android shared Downloads location through:

```text
~/storage/downloads
```

The ZIP may therefore initially appear at:

```text
~/storage/downloads/<PROJECT_ZIP_NAME>.zip
```

`termux-setup-storage` is the standard Termux mechanism for creating the shared-storage links under `~/storage`. citeturn204605search2turn204605search3

### IMPORTANT

Do **not** use `~/storage/downloads` as the long-term execution directory for the listener.

Termux documentation recommends keeping executable/project files under the Termux private home directory rather than shared-storage paths because shared storage has filesystem/security limitations. citeturn204605search12

Use a private project directory such as:

```text
~/sehat_sutra
```

## 48.5 PHONE — MOVE THE SUPPLIED PROJECT FROM DOWNLOADS TO TERMUX HOME

One-time setup example:

```bash
termux-setup-storage

mkdir -p ~/sehat_sutra

cp ~/storage/downloads/<PROJECT_ZIP_NAME>.zip ~/

cd ~
unzip -q <PROJECT_ZIP_NAME>.zip -d ~/sehat_sutra
```

If the ZIP contains an extra top-level folder, inspect it first:

```bash
cd ~/sehat_sutra
ls
```

Then place the actual phone-side project files in the final runtime directory.

If `unzip` is not installed, install the package once:

```bash
pkg install unzip
```

The exact ZIP filename is intentionally not hardcoded in this document; the developer must use the filename actually supplied by the project owner.

## 48.6 WHICH FILE MUST ACTUALLY RUN ON THE PHONE?

The primary phone execution target is:

```text
patient_listener.py
```

The developer must run it manually once during setup from the extracted Termux-private project directory:

```bash
cd ~/sehat_sutra
python patient_listener.py
```

If `patient_listener.py` imports local project files, those imported files must remain available at their expected relative paths.

Do NOT copy only `patient_listener.py` while accidentally omitting required local modules.

The correct rule is:

> **Copy the complete phone-side dependency set required by the existing listener, not an arbitrary subset of the ZIP.**

## 48.7 PHONE-SIDE FILES THAT MUST NOT BE USED AS THE RUNTIME ENTRY POINT

Do not try to start these on the phone:

```text
start_demo.ps1
START_DEMO.bat
stop_demo.ps1
restart_demo.ps1
proxy_server.py
backend/app/main.py
index.html
```

Those belong to the laptop / application runtime.

The phone's responsibility is the AASPAS listener only.

## 48.8 PHONE CONFIGURATION

The phone-side listener must have one clear configuration source for:

```text
AASPAS_HOST
AASPAS_PROXY_HOST
AASPAS_PROXY_PORT
```

Current development proxy default:

```text
192.168.1.40:9876
```

This is only a development example. The developer must make the actual laptop host configurable and must not hardcode the IP in multiple files.

## 48.9 ONE-TIME PHONE COMMAND SEQUENCE

After the project has been extracted into `~/sehat_sutra`, the developer should perform setup in this general order:

```bash
pkg update
pkg upgrade
pkg install python unzip
termux-setup-storage

cd ~/sehat_sutra

# Install only the Python packages actually required by patient_listener.py.
# Use the supplied requirements file if the phone listener has one,
# otherwise inspect the listener imports and install the required packages.

python patient_listener.py
```

The final command is only for the **one-time manual verification**. Once the listener is confirmed working, Termux:Boot should launch it automatically.

Do not require this manual command during the actual hackathon demo.

## 48.10 TERMUX:BOOT FILE

The one-time boot file should live at:

```text
~/.termux/boot/start_aaspas_listener.sh
```

Termux:Boot officially executes scripts placed under `~/.termux/boot/` at device startup, and its documentation recommends using `termux-wake-lock` when the device should be prevented from sleeping. citeturn204605search0

The boot script should start the existing listener from the private project directory, for example:

```text
cd ~/sehat_sutra
python patient_listener.py
```

The real implementation must additionally handle network readiness, duplicate-process prevention, proxy readiness, crash recovery, bounded retry/backoff, and logging as described in Sections 42–47.

## 48.11 FINAL PHONE FILE LAYOUT

After one-time setup, the intended layout is:

```text
Termux private home
│
├── sehat_sutra/
│   ├── patient_listener.py
│   ├── <other local modules actually required by listener>
│   └── <phone-side config/dependency files>
│
├── .termux/
│   └── boot/
│       └── start_aaspas_listener.sh
│
└── aaspas_listener.log
```

The original ZIP can remain in Android Downloads as an archive, but the executable runtime should use the Termux-private project directory.

## 48.12 ZIP-TO-RUNTIME ACCEPTANCE TEST

The developer must prove that a fresh copy of the supplied ZIP can be turned into a working runtime without undocumented assumptions:

```text
ZIP received
   ↓
Extract
   ↓
Inspect project structure
   ↓
Identify backend/frontend/AASPAS/listener components
   ↓
Laptop services start
   ↓
Phone-side listener dependency set identified
   ↓
Copy/extract phone-side runtime to ~/sehat_sutra
   ↓
Manual listener verification once
   ↓
Termux:Boot configuration
   ↓
Phone reboot
   ↓
Termux NOT manually opened
   ↓
Listener starts automatically
   ↓
AASPAS detects physical proximity
   ↓
HMAC verification
   ↓
Doctor dashboard arrival verification
```

The developer must document any ZIP-specific paths or dependency exceptions discovered during this test.

---

# 49. HANDOFF RULE — DO NOT MAKE THE NEW DEVELOPER GUESS

The project handoff is successful only when a new developer can answer, from this document and the supplied ZIP:

1. Where does the laptop backend start?
2. Where does the frontend start?
3. Where does the AASPAS proxy start?
4. Where does the ultrasonic beacon start?
5. Which exact file is the phone listener entry point?
6. Which other local files does the phone listener import?
7. Where is the ZIP initially stored on Android?
8. Where should the phone runtime actually live?
9. What script runs at boot?
10. What one laptop command starts the final demo?
11. What exactly is automatic after phone reboot?
12. Which steps are one-time setup and which steps are required on demo day?

If any answer depends on guesswork, inspect the supplied ZIP/project and update the handoff with the discovered path rather than inventing one.
