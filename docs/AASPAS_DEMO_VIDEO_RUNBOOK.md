# Sehat Saathi — 85-second prototype video

## Recording layout

- Record laptop in 16:9 at 1080p.
- Record phone vertically at 1080 × 1920 with Android screen recording.
- In the final edit, keep the laptop full screen for clinical work. Use a right-side phone panel only for the acoustic detection and AASPAS Pay moments.
- Do not use a synthetic Termux run. The phone footage must show its live microphone detection output.

## Shot list

| Time | Laptop footage | Phone footage | On-screen line / narration |
| --- | --- | --- | --- |
| 0–6s | Sehat Saathi doctor overview | — | **Every OPD visit starts with context, not paperwork.** |
| 6–12s | AASPAS calibration radar | — | **AASPAS prepares the room in five seconds.** |
| 12–24s | Dashboard waits, then opens check-in | Termux shows `BEACON DETECTED`, peak frequency, SNR, and frames | **The phone microphone detects the room signal. Wi-Fi only carries the signed verification.** |
| 24–31s | Verified arrival plus Acoustic Evidence card | Keep the final Termux verification line visible | **19.2 kHz · live SNR · consecutive confirmation frames.** |
| 31–43s | Sehat Sankalan / patient clinical context | — | **The doctor receives an organized, reviewable patient story.** |
| 43–57s | Consultation workspace: notes, AI draft assistance, prescription editor | — | **The doctor edits and attests. Sehat Saathi does not make clinical decisions.** |
| 57–67s | Finalized prescription and payment request | Phone notification / AASPAS Pay bill | **After consultation, the bill reaches the patient directly.** |
| 67–77s | Doctor screen waits for payment state | Phone reviews and explicitly approves the demo payment | **The patient stays in control of payment approval.** |
| 77–85s | Final receipt / overview | — | **Sehat Saathi: faster OPD flow, safer context, room-level presence.** |

## Phone footage to capture

1. Start the updated Termux listener with `python patient_listener.py --no-diag`.
2. Start Android screen recording.
3. Bring the phone close to the laptop speaker.
4. Keep these real lines on screen for at least five seconds:
   - `BEACON DETECTED`
   - `peak=... Hz`
   - `SNR=... dB`
   - `ACOUSTIC EVIDENCE`
   - `CHECK-IN VERIFIED`
5. Keep recording while the AASPAS Pay notification opens the bill, then review and approve it.
6. Stop the screen recording. Do not trim the raw recording.

## Laptop footage to capture

1. Open the doctor overview and start screen recording.
2. Show the five-second AASPAS calibration animation.
3. Keep the verified dashboard visible after the phone check-in; the **Acoustic Evidence · Phone Microphone** panel must be readable.
4. Open the patient clinical story, consultation workspace, prescription preview, finalized record, and AASPAS Pay request in that order.
5. Stop recording after the receipt/approved state appears.

## Judge-safe wording

Say:

> “AASPAS uses phone-microphone acoustic proximity to trigger check-in. Wi-Fi transports only the signed HMAC verification message after the sound is measured.”

Do not say that the prototype works without every network connection. The present prototype uses the local network for challenge and payment handoff.

