# Inspected source inventory

The supplied extracted project at `C:\Users\rahul\Desktop\Deepesh` is the application root. No Git repository or AGENTS.md was present. Original root source and SQLite were backed up under `.runtime/backups` before edits.

| Component | Actual entry point | Responsibility |
|---|---|---|
| Backend | `backend/app/main.py` (Uvicorn) | Auth, intake, notes, prescriptions, presence verification |
| Database | `backend/sehat_saathi.db` | Existing canonical SQLite; retain internal `p-ramesh` |
| Frontend | `frontend/index.html`, `frontend/assets/js/app.js` | Static browser application; refresh-safe hash routes |
| AASPAS proxy | `aaspas/proxy_server.py` | Doctor JWT stays on laptop; forwards challenge/response |
| Beacon | `aaspas/ultrasonic_beacon.py`, `beacon_controller` | Proxy owns the actual 19.2 kHz speaker stream |
| Phone | `aaspas/patient_listener.py` | FFT/SNR proximity detection, HMAC-SHA256 response |

The listener imports **no local application modules** in the supplied source. External dependencies are `numpy` and `sounddevice` (with a working PortAudio microphone backend); networking, HMAC, and configuration use Python's standard library. The revised listener also imports `aaspas/config.py` for its single phone configuration source. Both files belong in the phone bundle.

Initially missing: launch/stop/restart scripts, setup scripts, phone configuration, Termux boot supervisor, phone-only archive, accurate current run documentation. Existing tests also hardcoded the previous developer's output directory.

Existing features inspected: adaptive question planner with contradiction handling and inline Other, OCR/STT provider boundaries, backend intake confirmation, medication reconciliation, continuous consultation, manual clinical orders, doctor review, timeline. UI contained fabricated fixed counts, complaint text, examination findings, and default advice. Backend lacked consumed-nonce rejection, arrival enforcement on chart APIs, required attestation, and completed-record mutation checks on some routes. These are addressed in the implementation and regression suite.

Physical acceptance requires the actual Android phone, microphone/audio stack, speaker propagation, and a reboot/locked-screen test. Software tests cannot establish those results.
