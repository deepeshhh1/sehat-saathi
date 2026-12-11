# Sehat Saathi — implementation roadmap and AI handoff

Last updated: 2026-09-19. Start here before changing the project.

## Objective and boundaries

Make the existing FastAPI + SQLAlchemy + SQLite + Streamlit prototype runnable,
testable, easier to maintain, and explicit about what remains unfinished. Preserve
patient/proxy/guardian provenance, uncertain medicine identities, deterministic
reconciliation, evidence tiers, and the physician review boundary. This is a
synthetic-data demonstration, not a clinically validated or production service.
OCR, speech, and ABDM integration are future capabilities, not implemented claims.

## Initial audit (before implementation)

- `frontend/app.py` is a roughly 100 KB file collapsed onto one line. Python cannot
  parse it. No recoverable source backup or Git repository was found in this folder.
- Backend code already includes intake conversations, doctor review, timelines,
  proxy/guardian sessions, identity resolution, and versioned evidence. The README
  and version metadata describe older milestones and are not a reliable inventory.
- Existing tests import the application's database engine and several call
  `reset_and_reseed_database()`. Running them without isolation can reset the demo DB.
- Patient authorization is optional when `X-Session-ID` is absent. Some reconciliation
  and directory endpoints lack authorization. Existing doctor endpoints have a guard.
- Login accepts the default `1234` even after a different PIN is configured; doctor
  lookup accepts substrings, including an empty string. Proxy actor lookup uses SQL
  wildcard matching. Existing sessions do not re-check revoked proxy/guardian grants.
- CORS currently allows every origin with credentials. Dependencies have lower bounds
  only. There is no CI configuration or automated frontend startup coverage.
- The existing `sehat_saathi.db` must be preserved. Do not reset it for verification.

## Execution order and status

`TODO` means planned; `IN PROGRESS` means unverified work; `DONE` requires recorded
checks. Complete one independently testable slice at a time. Dates are not deadlines.

| ID | Priority | Status | Deliverable | Depends on |
| --- | --- | --- | --- | --- |
| P0.1 | Immediate | DONE | Isolated test DB and reproducible baseline | None |
| P0.2 | Immediate | IN PROGRESS | Restore runnable modular patient and doctor UI | P0.1 |
| P0.3 | Immediate | TODO | Regression tests for startup and primary UI journeys | P0.2 |
| P0.4 | Immediate | IN PROGRESS | Exact login matching and live delegated-grant checks | P0.1 |
| P0.5 | Immediate | TODO | Setup/run guide, configuration example, CI, final handoff | P0.1–4 |
| P1 | Next | TODO | Complete authorization across the API | P0 |
| P2 | Next | TODO | Database migrations, integrity, and transaction safety | P1 |
| P3 | Next | TODO | Reliable intake and doctor review workflow | P1–2 |
| P4 | Later | TODO | Evidence provenance and clinical validation workflow | P2–3 |
| P5 | Later | TODO | Accessibility, localization, performance, observability | P3 |
| P6 | Gated | TODO | Real document/speech integrations and interoperability | P4–5 |
| P7 | Gated | TODO | Deployment and independent production-readiness review | P1–6 |

## P0 — runnable, maintainable baseline

1. Set a newly generated temporary SQLite `DATABASE_URL` in `tests/conftest.py`
   **before application imports**. Seed it for standalone test modules. Never inherit
   a developer's DB URL in tests. Dispose the engine and remove only that temporary
   directory at teardown. Record original failures before changing business logic.
2. Preserve the broken UI in a backup, then replace it with readable Python modules:
   app entry point, API client, authentication, patient workspace, doctor workspace.
   Use the existing API schemas and seed IDs as the contract. Keep backend errors
   visible and understandable, configure the backend URL, and clear cached actor and
   patient state on logout. Never display another patient's static example reports.
3. Support self/proxy/guardian/doctor login, registration, conversation intake,
   submission, patient history/medications, doctor queue, story, timeline, notes,
   verification, and review. Label unfinished upload/voice integrations honestly.
   Review checkboxes start unchecked. Show reported and prescribed states separately.
4. Remove PIN override and wildcard/substring identity matches. Re-check the active
   grant and current scopes for delegated sessions. Test both denial and valid flows.
   This is incremental hardening; it does not complete P1 or production authentication.
5. Add syntax, API-client, Streamlit AppTest, and regression coverage. Run the full
   suite on an isolated database. Record dependency versions and exact test results.
   Add CI so a collapsed frontend or broken imports cannot silently recur.

Acceptance: frontend executes; all four login modes and core patient/doctor flows
are covered; verification leaves the existing DB unchanged; new denial cases are
tested; setup and remaining gaps are clearly documented.

## P1 — complete API authorization (first follow-up)

Files: `app/services/access_control.py`, `app/api/{access,patients,visits,
preconsultation,reconciliation,evidence,doctor}.py`, corresponding schemas and UI client.

1. Inventory every endpoint into public metadata, public demo login, patient-scoped,
   delegated patient-scoped, doctor-only, or administrative. Write a route/role/scope
   matrix before changing guards. Directory and relationship-list responses are
   currently demo conveniences; replace them with minimum necessary login metadata.
2. Require authentication for patient data even when the header is absent. Remove
   the permissive `return None` in `validate_session_for_patient`. Explicitly define
   whether doctors use separate routes or a unified role guard; do not grant doctor
   sessions arbitrary patient write privileges as a shortcut.
3. Protect reconciliation results and mutation endpoints. Verify patient ownership
   when dereferencing visit/conversation/finding IDs. Derive provenance only from
   authenticated identity, never actor fields supplied by a client.
4. Move credentials out of URL paths and prefer a single token transport. Require
   ownership for session inspection/termination; omit tokens from read responses.
   Add hashed credentials, bounded token lifetime, revoke-all, and login throttling.
5. Migrate legacy tests to explicit patient/doctor sessions. Do not make tests pass
   by globally enabling anonymous access. Add a parametrized route matrix covering
   missing, blank, invalid, expired, terminated, wrong-role, cross-patient, revoked,
   and insufficient-scope credentials, with no record contents in denied responses.

Acceptance: every sensitive endpoint fails closed; positive roles still work;
unauthorized mutations cause no DB changes; UI expiration returns to login cleanly.

## P2 — data integrity and persistence

Files: `app/database.py`, `app/models/*`, `app/data/seed.py`, API write paths.

1. Introduce Alembic and a baseline migration matching the existing schema. Test an
   upgrade against a copy of the current DB; never use `drop_all` as migration logic.
2. Audit relationships before enabling SQLite foreign-key enforcement. Resolve
   delete order and orphan handling; add DB constraints for visit/patient ownership.
3. Replace count-based patient codes with collision-safe allocation and handle
   duplicate identifiers using transactions and meaningful conflict responses.
4. Make submission/review idempotent; add optimistic concurrency or revision checks
   so simultaneous updates do not silently overwrite another review.
5. Separate seed creation from updating existing rows; provide explicit backup and
   restore commands and verify a restore on a disposable database.

Acceptance: migrations preserve all existing records; duplicate/concurrent writes
are tested; repeat submission creates no duplicate assertions/findings; restore works.

## P3 — intake and reviewer workflow

Files: `app/services/preconsultation_service.py`, `doctor_review_service.py`,
`timeline_service.py`, related schemas, `frontend/*`.

1. Split the large conversational service into extraction, dialogue state, persistence,
   and rendering responsibilities without changing its tested semantics.
2. Model correction, negation, temporal state, unknown medicines, interrupted/resumed
   intake, and double-submit explicitly. Preserve raw text and source spans.
3. Add editable confirmation before submission, visit-specific drafts, filters and
   pagination, and clear empty/offline/error states. Keep patient wording separate
   from doctor-facing findings and evidence.
4. Store review events as an append-only audit history with actor, timestamp, reason,
   and changed fields. Require explicit checklist selections before review completion.
5. Replace any static reports with persisted patient/visit-bound document metadata.

Acceptance: bilingual end-to-end scenarios cover correction/resume/submission,
history is not rewritten, and navigation cannot leak another actor's drafts.

## P4 — evidence quality and domain validation

Files: `app/services/{identity_resolver,reconciliation,evidence_service}.py`,
`app/rules/*`, `app/models/evidence.py`, evidence seed data.

1. Maintain an evidence record schema with source URL/identifier, publication date,
   reviewed date, reviewer identity, tier rationale, limitations, and KB version.
2. Add a curated import/review/publish workflow with versioned immutable snapshots.
   Verify actual source contents before adding medical claims; seed examples are not
   proof of clinical validity. Seek qualified domain review for new safety rules.
3. Expand fixtures for identity uncertainty, aliases, dose units, stopped/current
   contradictions, duplicate ingredients, missing evidence, and provenance.
4. Build a versioned evaluation set and report abstention, false positives, and false
   negatives separately. Never merge identity confidence and evidence strength.

Acceptance: every displayed evidence claim is traceable; uncertain identity skips
evidence-specific findings; missing evidence is never described as proof of safety.

## P5 — usability and operational quality

1. Centralize English/Hindi strings and check keyboard navigation, focus, contrast,
   mobile widths, screen-reader labels, date presentation, and long names/messages.
2. Measure the doctor queue/story/timeline with larger synthetic datasets. Add
   pagination and query/index improvements based on timings, not assumptions.
3. Add structured logs with request IDs and redaction, consistent error envelopes,
   separate liveness/readiness, timeouts, and user-triggered retry. Never blindly retry
   non-idempotent writes or log patient text, PINs, or session tokens.
4. Pin a tested dependency set, schedule updates, add lint/type checks incrementally,
   and test supported Python versions in CI.

Acceptance: measured latency/error budgets recorded; accessibility review complete;
logs contain no sensitive fields; offline and session-expiry paths are exercised.

## P6 — optional integrations, only after prerequisites

1. Add file storage with file-size/type limits and malware scanning; bind each upload
   to an authorized visit. Extract OCR candidates with provenance and explicit user
   confirmation. Document retention/deletion behavior.
2. Implement opt-in speech transcription and translation behind provider interfaces.
   Use deterministic mock providers in tests. Obtain user approval before transmitting
   real records or enabling a paid external service.
3. Add FHIR export/import and then an ABDM sandbox adapter using current official
   specifications. Keep consent, record transport, and reconciliation separate.
4. Any LLM assists language tasks only. It must not decide safety, silently resolve
   ambiguous medicines, or overwrite the clinician's decision.

Acceptance: integration failures degrade gracefully, raw data and consent are
traceable, contracts have tests, and no live-integration claim precedes verification.

## P7 — release gate

Set deployment requirements with the owner. Introduce managed secrets, TLS, real
identity/roles, least-privilege infrastructure, backups, monitoring, retention and
deletion policy, incident response, and an independent security review. Obtain
qualified clinical and jurisdiction-specific review before real patient use. Compare
SQLite and PostgreSQL based on measured concurrency. Pilot only after the owner
approves a concrete deployment plan and the preceding acceptance criteria pass.

## Working protocol for any continuing AI

1. Read this file, `README.md`, `AGENTS.md`, and relevant schemas/tests. Inspect actual
   source; older README milestone claims are historical context.
2. Confirm the project path and working changes. Do not overwrite user edits. Preserve
   `sehat_saathi.db`; use the isolated tests and a disposable DB for smoke checks.
3. Select the earliest unfinished dependency-ready item. Write its acceptance checks
   here before editing. Implement a small complete slice and run focused checks, then
   the full suite when shared contracts change.
4. Update status, changed files, exact commands/results, limitations, and the next
   concrete task below. Never mark planned features or untested paths as complete.
5. Do not upload records, add external services, deploy, reset data, or initialize a
   remote repository without authorization. Local prototype maintenance is in scope.

## Current handoff / checkpoint

The owner requested a quick documentation handoff and explicitly stopped further
implementation/testing on 2026-09-19. Do not interpret this roadmap as a request to
implement every phase at once. Agree on the next slice with the owner when resuming.

**Authoritative project:** `C:\Users\rahul\Documents\Codex\Deepesh`.
Earlier Desktop and D-drive locations were not writable. Changes are now in this
Documents folder; do not continue from the earlier staging copy.

### Changes already applied, before the documentation-only request

- Added `tests/conftest.py`: chooses a disposable SQLite database before app imports,
  seeds it, disposes connections, and cleans it up. The existing 205 backend tests
  passed with this isolation in the staging copy (9.87 seconds; two dependency
  deprecation warnings). This result predates the following repairs.
- Replaced the unparseable `frontend/app.py` with an entry point and new
  `frontend/api_client.py`, `auth.py`, `patient.py`, `doctor.py`, and `ui.py`.
  Implemented four demo login modes, registration, patient intake/review/submission,
  medicines/history/profile, and doctor queue/story/timeline/notes/review screens.
  These screens have **not been run or verified**. Do not claim they are working yet.
- Preserved the damaged original at `backups/frontend-app-before-repair.py.txt`.
- Changed `app/services/access_control.py` and `app/api/patients.py` to remove the
  universal default-PIN override, require exact actor-name/doctor-name matching,
  and re-check current delegated grants/scopes. These changes are **not tested yet**.
- Changed `app/services/doctor_review_service.py` so item verification requires an
  existing visit and an item belonging to the same patient. Historical items for
  that patient remain reviewable. This change is **not tested yet**.
- Updated version metadata to `0.9.0`; added configurable local CORS origins in
  `app/config.py` and `app/main.py`. These changes are **not tested yet**.
- The existing `sehat_saathi.db` was not used for tests or deliberately modified.
- No CI, dependency lock, complete authorization migration, or frontend regression
  suite has been added. P0.3 and P0.5 remain unfinished.

### Exact next steps for the continuing model

1. Inspect the files above and read the schemas they call. First run syntax checks
   and the isolated full suite; fix actual failures before adding more features.
   The earlier **205 passed** is a baseline, not validation of the current source.
2. Create an environment inside the project and run from the project root:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   .\.venv\Scripts\python.exe -m compileall -q app frontend tests
   .\.venv\Scripts\python.exe -m pytest -q
   ```

   Tests must load `tests/conftest.py`; do not run old scratch scripts against the
   existing database. Never use `python -m app.data.seed --reset` on the user's DB.
3. Use a disposable demo DB for UI verification. In the backend terminal set
   `$env:DATABASE_URL='sqlite:///./scratch/ui-smoke.db'` before starting
   `.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000`.
   In a separate terminal run
   `.\.venv\Scripts\python.exe -m streamlit run frontend/app.py`.
4. Add Streamlit AppTest/API tests for self/proxy/guardian/doctor login, an entire
   intake to REVIEW then submission, logout/session expiry, doctor notes, all review
   checkboxes, empty/offline states, and switching patients without retained drafts.
   Conversation readiness comes from `review_summary.ready_to_submit`; `completed`
   alone is not the pre-submit readiness flag. Check actual service responses.
5. Add security regressions for a changed PIN rejecting `1234`, blank/partial doctor
   IDs, wildcard proxy/guardian names, revoked grants, reduced scopes, and a doctor
   attempting to verify another patient's item through the selected visit.
6. Review the restored UI for rough edges: raw structured doctor summary presentation,
   manual verification item IDs, correct field names, refresh after mutations, and
   request errors. Prefer choosing an item from the patient's records over typing IDs.
7. After P0 passes, begin P1's route/role/scope matrix. The missing-session fallback
   and unguarded data endpoints still exist; the application is not production-secure.
8. Update this checkpoint with exact commands/results and the next unfinished item.
   Keep the owner informed of scope and avoid broad rewrites or paid integrations.
