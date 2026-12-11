# AASPAS physical-device acceptance protocol

## Scope and truth boundary

This protocol validates the intended phone microphone, laptop speaker, local Wi-Fi, and listener setup. It is **not yet executed** by the software test suite. Software tests use synthetic PCM and verify the backend gate, HMAC proof, replay rejection, expiry, and authorization separately.

Run `RESET_DEMO.bat` before a session. For a physical test, run `./reset_demo.ps1 -EnableBeacon`; use silent mode for every non-physical demo. Record each row as `NOT RUN`, `PASS`, or `FAIL`—never infer a result from the UI.

## Required evidence for every run

| Field | Record |
|---|---|
| Setup | Laptop model, speaker route/volume, phone model/OS, listener build, Wi-Fi SSID (non-secret identifier) |
| Input | Exact test condition and distance/orientation |
| Expected | Expected detector, challenge, and authorization outcome |
| Actual | Detector display plus doctor validation-panel state |
| Timestamp | Local ISO time |
| Result | PASS / FAIL / NOT RUN |
| Failure reason | Device, signal, network, session, challenge, or backend reason |

Never record a nonce, HMAC proof, password, JWT, or presence secret in this worksheet.

## Acceptance worksheet

| # | Test input | Expected result | Actual result | Timestamp | Result | Failure reason |
|---:|---|---|---|---|---|---|
| 1 | Baseline: phone near the intended speaker | Target tone reaches detector threshold; fresh challenge may be verified once | NOT RUN | — | NOT RUN | — |
| 2 | Distance variation: 0.25 m, 0.5 m, 1 m, 1.5 m | Record threshold behavior; no distance claim is accepted without data | NOT RUN | — | NOT RUN | — |
| 3 | Phone orientation: face speaker, edge-on, reverse | Record detection differences; no false authorization without valid proof | NOT RUN | — | NOT RUN | — |
| 4 | Pocket/bag condition | Record expected attenuation or no detection; no workaround claim | NOT RUN | — | NOT RUN | — |
| 5 | Background noise at normal OPD level | Detector does not authorize on noise alone | NOT RUN | — | NOT RUN | — |
| 6 | Multiple phones nearby | Only the phone with the valid patient-bound proof can authorize | NOT RUN | — | NOT RUN | — |
| 7 | Wi-Fi interruption after detection | No authorization until backend proof reaches the local service; draft/session UI explains state | NOT RUN | — | NOT RUN | — |
| 8 | App/listener restart | Old arrival is not restored; a new session/challenge is required | NOT RUN | — | NOT RUN | — |
| 9 | Phone lock then unlock | Record actual listener behavior; do not claim background survival unless observed | NOT RUN | — | NOT RUN | — |
| 10 | Stale challenge | Backend rejects expired challenge | NOT RUN | — | NOT RUN | — |
| 11 | Replay prior valid proof | Backend rejects consumed challenge | NOT RUN | — | NOT RUN | — |
| 12 | Wrong doctor session | Backend rejects wrong session/doctor context | NOT RUN | — | NOT RUN | — |
| 13 | False-positive attempt: silence/off-target tone | No detection or authorization | NOT RUN | — | NOT RUN | — |
| 14 | False-negative attempt: known tone does not appear | Record device/signal failure; no authorization occurs | NOT RUN | — | NOT RUN | — |

## Acceptance decision

Physical validation is accepted only if the completed worksheet has timestamps, evidence, and an explicit reviewer decision. Until then, describe AASPAS as a **software-validated prototype with physical-device validation pending**.
