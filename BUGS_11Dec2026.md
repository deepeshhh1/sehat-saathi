# Sehat Saathi — Live Bug List (11 Dec 2026, evening test)

Tested https://sehat-saathi-brown.vercel.app as doctor / patient / caregiver.

## Critical / flow-breaking
1. Wrong patient identity (Deepesh vs Ramesh): patient portal auto-auths as deepesh@sehatsaathi.demo but lands on /patient/p-ramesh/dashboard; Ramesh's diabetic history under Deepesh's name/age. Token GM-18 flips Ramesh Chandra → Deepesh Chauhan after demo check-in; queue shows blank identity; Ramesh missing from doctor Patients list.
2. "Start Consultation" dialog dead trap: Continue/Begin buttons do nothing, Escape does nothing, modal blocks sidebar; reload restores dialog.
3. Identity confirmation broken: Overview confirm resets to scanning; Clinical Stories needs 2 clicks; Consultations Confirm UHID never changes state → attestation impossible; confirmation doesn't carry across pages.
4. Presence state contradicts itself: fresh login shows Presence EXPIRED (timestamp before login); queue WAITING vs "Waiting for arrival" vs locked pages "No verified patient arrival"; NaN Hz / NaN dB acoustic evidence; 119S vs "5 minutes" copy.
5. Medicine Review dead end: no Generate button, no patient selector, silently defaults to Deepesh.
6. Queue/Patients have no actions: ACTION column plain text, row clicks do nothing; Retry button inert.

## Major data/UI
7. Duplicate meds (Metformin/Amlodipine ×2), raw values leak (UNKNOWN, NEEDS VERIFICATIONNEEDS VERIFICATION, DOCTOR_VERIFIED enums), empty allergy record, HbA1c/creatinine without values, Renal Panel ×3.
8. Dates/times/vitals disagree: raw ISO µs timestamps in UTC; "Good morning" at 17:24 IST; appointment 4 Oct (patient) vs 11 Dec (doctor); glucose 142/138/104; BP 148/92, 138/86, 128/82.
9. Consultation stepper: two "current" steps, Identity after Assessment; blank Reason; CONFIRMED vs "Encounter in progress".
10. Patient portal: no patient-side check-in; doctor arrival never reflects patient-side; Intake complete vs "No completed pre-consultation record"; 100% complete with all fields "Not recorded", no edit; Payments empty; Profile = Family page; no settings anywhere.
11. Caregiver: stubs + role leakage into Patient Portal (23-patient switcher, Switch to Doctor Mode); mislabeled BACKEND UNAVAILABLE error; doctor branding (DM avatar, CLINICAL COMMAND) in caregiver header.
12. Nav/label slips: wrong sidebar highlights; Civil Hospital Kangra vs Kangra District Hospital; unknown routes → login silently.
13. Login fully automatic (auto-fill + auto-submit); shared password printed on login page (demo-intentional, note only).

## Works
Login rendering, 3 portals land correctly, logout, role guards, attestation validation, AI draft, Save Draft, Health Pulse tabs, Call for Assistance dialog, Reports/Timeline.

## User requests for fix phase
- Fix bugs (with ChatGPT help), improve UI (white base, teal-green + royal blue, mobile-friendly).
- Father name for Deepesh = "Tirthraj" wherever it appears (seed/profile).

## Code audit P0 root causes (11 Dec 2026)
1. Doctor heartbeat never starts when session already ACTIVE (presence-status.js:178-181) → DEGRADED after 15s → 403s. Fix: start heartbeat whenever ACTIVE observed + visibilitychange; preserve verifications on restart.
2. 120s presence TTL lockout loop → extend TTL / refresh while heartbeat alive / carry-over after re-check-in + countdown UI.
3. "Review your story" wipes CONFIRMED intake (POST /preconsultation/start overwrites). Fix: 409/version-preserve on CONFIRMED unless restart:true; review CTA without start token.
4. Vercel per-instance SQLite /tmp + in-memory stage store → flaky live. Fix: persistent DB (Supabase/Postgres), stage in DB, idempotent seed.
P1: OCR 503 (no GEMINI_API_KEY on Vercel) — set key or honest unavailable state; /runtime/status 404 on Vercel; dead 409 recovery (err.status + /preconsultation/active); blank prescription item accepted (min_length=1); wrong-password says "Session expired" (special-case /auth/login 401); clinical story gate cosmetic + doctor timeline links dead-end.
P2: fallback Rx finalize 422; backend-ai.js null crash risk; caregiver UI guard loose; login email inconsistency (deepesh vs ramesh display); stale seed dates (seed relative to today); Health Pulse consent pre-shared in seed.
Father name sites: data.js:66 "Suresh Chauhan" → Tirthraj; seed.py:43 "Suresh Kumar" → Tirthraj; seed.py:39 relationship → "Father".
Tests: 15/15 pass with correct deps (numpy).
