# SEHAT SUTRA — delivery and acceptance record

Reviewed against the supplied developer handoff and pasted two-device setup. The user's latest request overrides automatic beacon startup: all normal launchers are silent. Actual speaker output requires explicit `-EnableBeacon`, after stopping the silent stack.

## Implemented

| Area | Delivered behavior |
|---|---|
| Professional UI | Shared light blue/white design, readable doctor workspace, responsive patient home/intake/timeline, reduced motion and print layout |
| Identity | Central Deepesh Chauhan / age 20 / UHID 10482 / GM-18 presentation; canonical p-ramesh and existing SQLite retained |
| Meri Sehat | Metrics derive from backend medicine, report and completed-visit records; unknown values are not fabricated |
| Sehat Sankalan | Adaptive questions, inline Other, contradiction clarification, persisted drafts, explicit server confirmation, failed-confirmation retry, clean new draft |
| Chart access | Assigned doctor only; identity hidden until verification; chart APIs enforce arrival; an authenticated active encounter remains accessible during network loss |
| AASPAS | Existing FFT/SNR real detector retained; proximity starts a fresh HMAC challenge; expired/replayed proofs rejected; nonce consumption atomic; doctor-bound verification |
| Listener | Network work off audio callback, patient binding, renewal while physically detected, process lock and bounded network retries |
| Clinical Story | Confirmed complaint, relevant recorded conditions/reports/medicines, source timestamps, explicit uncertainty and full history links |
| Consultation | Consent persists; transcript endpoints require active consented encounter; declined recording still permits manual notes; doctor fields start blank |
| Transcript notes | Local grouping of exact transcript excerpts into note sections, source consultation reference and review-required labels; no inferred findings or automatic clinical orders |
| AI review | Original draft and doctor-reviewed text remain separate; reject/edit/review supported; provider configuration stays on backend |
| Finalization | Required summary, assessment and explicit doctor attestation; consultation + prescription seal in one transaction; completed records immutable |
| Timeline | Patient sees completed doctor-approved records; draft prescriptions and in-progress consultations stay unpublished |
| Laptop setup | START_DEMO.bat / start_demo.ps1 manage services together; readiness page, hidden background processes, stop/restart, port conflict errors, logs and DB backup |
| Phone package | Seven-file listener-only archive, single private configuration, Termux:Boot supervisor, wake lock, duplicate guard, log rotation and retry |
| Public server | Same-origin API forwarding; allowlisted frontend assets; private environment, database, backups and Python sources blocked |

Original source archive and SQLite backup are under `.runtime/backups/`. Tests use fresh databases and do not mutate canonical records. Obsolete migration scripts and hardcoded developer tests were removed after a source backup; maintained tests live under tests/.

## Verified software behavior

- Security/workflow and synthetic signal processing: **48/48**.
- Adaptive preconsultation: **25/25**.
- Browser end-to-end: **33/33**, completion flag true and no browser errors; includes mobile visibility, tappable intake actions, central display identity, doctor gate, persisted transcript adoption, attestation, print visibility and final patient timeline. Evidence: `artifacts/reports/browser-results.json`.
- OCR/voice workflow: transcript persistence, structured notes, manual orders, consent and immutability pass; local provider returns honest unavailable responses for OCR/STT.
- Gemini configuration/parsing/diagnostics: offline mocked responses pass; no live provider call asserted.
- CORS/auth checks pass.
- Phone Bash scripts pass syntax checks; phone bundle normalizes Unix line endings and excludes laptop credentials.
- Python modules compile; UI JavaScript parses; desktop/mobile screenshots inspected.

Machine-readable backend results: `artifacts/reports/test-results.json`. Browser results/screenshots: `artifacts/reports/browser-results.json` and PNG files. Software presence tests use signed synthetic fixtures; they do not establish physical proximity.

## Remaining real-device acceptance

These cannot be certified without the user's actual Android phone and audio hardware:

1. Real microphone input exposed to the existing sounddevice/PortAudio listener.
2. Foreground detection of the physical 19.2 kHz signal and independent backend verification.
3. Termux:Boot startup after reboot, with Termux closed.
4. Locked-screen listening and recovery from Wi-Fi changes/device battery restrictions.
5. Acoustic range and speaker/microphone frequency response.

Silent mode leaves arrival pending by design. Real physical testing was not performed during the silent continuation. Follow phone/README.md when ready.

Optional live cloud OCR/STT requires configured provider credentials; browser microphone use on a phone LAN HTTP page may require a trusted HTTPS setup. Typed answers/manual doctor notes remain available.

Automatic approval review rejected a proposed extension that would add consultation transcripts/structured notes to Gemini's AI draft context because it creates an external clinical-data transfer. That extension was not applied. Local transcript excerpt grouping is implemented; permission for the proposed cloud-context expansion is pending.

## Demo and production boundary

This workspace uses synthetic demo accounts and a file-based synthetic HMAC credential. It does not provide Android Keystore credential protection, production enrollment, calibrated proximity/distance assurance, HTTPS transport deployment or ABDM integration. Do not equate ultrasound detection or a speaker stream with identity proof. The architecture's trigger/authentication/workflow separation is preserved, while production deployment requires those separate engineering tasks.

Run instructions: `QUICK_START.md`. Phone setup: `phone/README.md`. No public deployment was performed.
