# AASPAS Clinic Pay Implementation Plan

> **For agentic workers:** Execute this plan task-by-task in the current checkout. Do not connect a real payment provider or claim bank settlement.

**Goal:** Make AASPAS Pay a verified-visit-linked, scan-free clinic bill handoff with a clearly simulated offline demo balance.

**Architecture:** Reuse the existing doctor bill editor, backend `PaymentIntent`, AASPAS arrival verification, and patient phone companion. The existing 19.2 kHz tone remains an arrival signal; bill details and patient authorization travel through the local clinic app/backend connection, not through sound. For WAN-down demos, phone and laptop share the clinic Wi-Fi. A completely disconnected phone can only demonstrate a preloaded/cached synthetic bill and local demo balance; it cannot receive a newly-created visit bill until an acoustic data protocol exists.

**Tech Stack:** Python 3, FastAPI, SQLAlchemy, existing Python AASPAS audio listener/proxy, browser JavaScript, localStorage for the explicitly simulated offline wallet.

**Spec:** `docs/superpowers/specs/2026-10-02-aaspas-clinic-pay-design.md`

## Global Constraints

- The laptop must never collect the patient's UPI PIN or bank credentials.
- The patient must explicitly accept or reject each request.
- The acoustic signal carries no payment or bill data in this implementation; it is used only for AASPAS arrival verification.
- Real UPI settlement is out of scope without an authorized payment provider.
- No-network wallet balance and receipt must be labelled simulated and pending sync.
- The ordinary no-WAN demo uses phone and laptop on the same clinic Wi-Fi; internet access is not required for the local API handoff.
- A fully disconnected demo may only use a previously cached/preloaded synthetic request; it cannot claim that the current encounter's request arrived over the existing beacon.

## Review Focus

- Replayed/expired payment intent must not authorize a second payment.
- A request for another patient or consultation must not render or sync on this phone.
- Doctor-edited bill totals must equal the sum of itemized charges before emission.
- Offline simulation must never display “bank payment received” or “UPI settled.”
- A missing local network after offline authorization must retain a pending-sync receipt without losing the patient's local demo balance update.

### Task 1: Confirm the bill against the finalized encounter

**Files:**
- Modify: `backend/app/routers.py`
- Modify: `backend/app/schemas.py`
- Modify: `frontend/assets/js/aaspas-pay.js`
- Modify: `frontend/assets/js/consultation.js`
- Inspect: `backend/app/models.py`

**Interfaces:**
- Existing `PaymentIntent` remains the authoritative encounter-bound bill record.
- Doctor confirms an itemized amount only after the linked consultation and prescription are finalized.
- Remove any automatic default-amount bill that can appear before the doctor reviews the charges.

- [x] Trace and remove the two finalize-path auto-creation blocks that currently create ₹750 intents without a confirmed itemized amount.
- [x] Keep the explicit doctor action to confirm charges and send the bill after encounter finalization; validate integer, non-negative components and exact total.
- [x] Bind the confirmed bill to the same patient, consultation, finalized prescription, and doctor; preserve expiry and duplicate-intent behavior.
- [x] Keep laptop copy clear that the patient decides whether to accept the doctor-confirmed bill.
- [x] Review the final code path to confirm no finalize action alone labels an unreviewed default bill as payable.

### Task 2: Deliver the confirmed bill over the local clinic network

**Files:**
- Modify: `frontend/assets/js/aaspas-pay.js`
- Modify: `frontend/phone.html`
- Inspect: `runtime/web_server.py`
- Modify if needed: `runtime/web_server.py`

**Interfaces:**
- Reuse the existing authenticated local `/api/payments` endpoints and phone polling.
- Phone and laptop use the same local clinic Wi-Fi; WAN access is not required.
- The 19.2 kHz AASPAS signal continues to verify arrival only; no payment payload is acoustically transmitted.

- [x] Ensure the phone page resolves `/api` to the laptop's local web server and receives the current patient's active, encounter-bound intent after the doctor confirms it.
- [x] Show an in-app incoming-request alert when a new intent appears; require the patient to review clinic, encounter, itemized total, and expiry.
- [x] Show a local-network-connected state and explain that internet access is not needed while the phone and laptop share Wi-Fi.
- [x] Do not imply the sound beacon transports the bill. Keep a future acoustic payload as a separate project.

### Task 3: Show the request and simulate a no-network authorization on phone

**Files:**
- Modify: `frontend/phone.html`
- Modify: `frontend/assets/js/aaspas-pay.js`
- Modify: `frontend/assets/css/product.css`
- Modify: `phone/start_aaspas_listener.sh`
- Modify: `phone/README.md`

**Interfaces:**
- The phone receives bill data only from the existing authenticated local API.
- Patient confirms/rejects on the phone; the phone never requests or stores a UPI PIN.
- Offline demo authorization uses a clearly named synthetic balance and creates a `SIMULATED · PENDING SYNC` receipt.

- [x] Add a foreground in-app incoming bill alert; native/background notification is not promised by the browser prototype.
- [x] Add an opt-in synthetic demo balance and visible “simulation only” treatment; deduct it locally only after explicit patient confirmation and sufficient balance.
- [x] Allow offline confirmation only for an intent already cached on the phone; store its receipt as `SIMULATED · PENDING SYNC` keyed by intent ID.
- [x] On reconnect, reconcile the demo receipt idempotently without converting it to real-money settlement; reject expired, mismatched, or replayed intents.
- [x] Keep normal local-Wi-Fi no-WAN handoff as the primary demo path. No microphone/listener changes are needed for payment delivery.

### Task 4: Integrate the core demo path and review claims

**Files:**
- Modify: `frontend/assets/js/consultation.js`
- Modify: `frontend/assets/js/app.js`
- Modify: `frontend/assets/js/aaspas-pay.js`
- Modify: `QUICK_START.md`

- [x] Make the verified-arrival → finalized consultation/prescription → doctor-confirmed bill → local-network phone alert → explicit patient choice → demo receipt path easy to follow in the UI.
- [x] Keep bill details out of the OPD presence challenge and medical records; only payment state and itemized audit metadata are recorded in the encounter audit.
- [x] Add a concise demo guide distinguishing no-WAN local Wi-Fi handoff from fully disconnected simulated balance mode.
- [x] Review payment copy so the prototype simulation is not presented as actual UPI/bank settlement or as RBI-approved.

## Execution Notes

- The workspace has no Git metadata, so inspect each edited file before saving and avoid broad scripted rewrites.
- Do not add dependencies without a demonstrated need.
- Do not run the project's automated test suite unless the user asks for testing/verification.
- Do not label the local-network handoff as an acoustic payment transfer. A sound-only dynamic bill request requires a separately designed and validated acoustic data protocol.
