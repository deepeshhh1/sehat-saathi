# AASPAS Clinic Pay Design

## Goal

Make AASPAS Pay a visible part of Sehat Saathi's verified clinic visit: after a doctor finalizes the encounter and its itemized charges, the patient can receive and review a visit-bound payment request on the phone without scanning a QR code.

## What AASPAS Pay Is

AASPAS Pay is a clinic-bill handoff and authorization experience, not a replacement payment rail. Sehat Saathi binds the bill to the patient and finalized encounter; a payment provider or clearly labelled hackathon simulation handles authorization.

## User Flow

1. The patient completes AASPAS arrival verification for the clinic visit.
2. The doctor completes consultation and finalizes the prescription and encounter.
3. The doctor reviews and confirms consultation, medicine, and other charges. No unreviewed default amount is presented as a payable bill.
4. Sehat Saathi creates one expiring payment request tied to the patient, consultation, finalized prescription, amount, and unique intent ID.
5. The patient phone page receives and displays the request without QR scanning. It shows clinic, visit reference, itemized charges, total, expiry, and payment mode.
6. The patient explicitly accepts or rejects. The doctor view reflects the resulting state and the patient receives a receipt.

## Delivery and Offline Demo Modes

- In the clinic-network demo, the phone and laptop may communicate over the same local Wi-Fi even when that network has no internet access. The backend remains the source of request and receipt state. This is a network-local simulation, not an offline UPI transfer.
- When there is no local network connection, an optional preloaded demo balance may be used only as a labelled simulation. It may produce a local receipt marked `SIMULATED · PENDING SYNC`; it must never be displayed as a bank-settled payment.
- The current AASPAS beacon is a 19.2 kHz presence signal. The existing implementation does not encode or transmit bill data acoustically. For the prototype, AASPAS arrival verification associates the patient and encounter; the request is delivered over the local app/backend connection. Any future acoustic payment transport is a separate protocol change and must not be implied by current UI copy.
- Production offline real-money payments are out of scope. They require an authorized payment provider/offline instrument, explicit customer opt-in, applicable limits, reconciliation, and settlement handling.

## Safety and Privacy Rules

- Never transmit UPI PINs, bank credentials, or clinical narrative in the beacon payload.
- Keep only the minimum visit reference and itemized bill needed for patient review on the payment screen.
- Do not auto-debit. Patient confirmation is required in every demo mode.
- A payment intent is bound to one patient and one finalized encounter/prescription; duplicate confirmation is idempotent.
- Expired, rejected, and pending-sync states must be visible and must not look like a settled bank payment.
- Payment must not determine access to urgent or necessary clinical care.

## Hackathon Demo Boundaries

- Real UPI settlement is not implemented unless a configured authorized PSP confirms a real transaction.
- The existing patient phone screen may demonstrate an app notification while open and connected to clinic Wi-Fi; browser background microphone listening is not promised.
- The offline demo balance and any resulting local receipt are synthetic demo data and are labelled on both laptop and phone.
- The novelty claim is visit-bound bill matching after verified clinic arrival, not invention of sound-based payment.

## Current Repository Baseline

- `frontend/assets/js/aaspas-pay.js` contains doctor billing, phone bill review, polling, and simulated confirmation UI.
- `frontend/phone.html` polls the backend for the active patient's request.
- `backend/app/routers.py` creates payment intents and currently marks a request paid on a simulated patient confirmation.
- `aaspas/ultrasonic_beacon.py` emits a continuous single-frequency tone; it does not carry payment payloads.
- The runtime web server forwards `/api` to the laptop backend, allowing phone and laptop on the same Wi-Fi to communicate without WAN access.

## Success Criteria

- The consultation-to-payment journey stays inside Sehat Saathi and makes the verified patient/encounter binding visible.
- The patient phone receives a bill request after doctor-confirmed charges without scanning a QR code.
- The local-network demo works when internet/WAN access is unavailable but laptop and phone remain on the same Wi-Fi.
- A no-network demo can show only a labelled local simulated-balance transaction and pending-sync receipt.
- No UI state claims actual UPI/bank settlement unless a real provider confirms it.
