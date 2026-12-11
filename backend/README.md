# SEHAT SUTRA API

Use the root START_DEMO.bat or start_demo.ps1 for the complete stack. See ../QUICK_START.md. No separate static server or manual seed reset is needed.

FastAPI/SQLAlchemy stores canonical local SQLite at backend/sehat_saathi.db. Auth uses root .env generated JWT secret and bcrypt demo account hashes. Doctor clinical access requires assignment plus verified arrival, or the doctor's authenticated in-progress encounter. Confirmation, consent, immutable final records and atomic attestation are enforced on the API.

backend/.env configures optional AI. AI_PROVIDER=local generates a deterministic review-only draft without cloud credentials. Optional Gemini OCR/STT requires provider credentials; local mode returns 503 rather than invented extraction/transcription. Keys remain on the backend. A proposed expansion of cloud context to transcripts/structured notes remains unapplied pending permission.

All local demo accounts use SehatSaathi2026!:

- doctor@sehatsaathi.demo
- ramesh@sehatsaathi.demo (visible Ramesh Chandra; internal p-ramesh retained)
- caregiver@sehatsaathi.demo

Root tools/test_all.py runs isolated fresh-database regressions. Synthetic PCM tests never open sound streams. See ../docs/DELIVERY.md for acceptance limits and ../artifacts/reports/test-results.json for actual results.

### Hosted demo database

Set `SEHAT_SAATHI_DATABASE_URL` on the Vercel project to a PostgreSQL connection
string using a direct connection or Supabase's session pooler. Set the same
`SEHAT_SAATHI_SECRET_KEY` across instances. The application creates the schema and
inserts missing synthetic records at startup under a PostgreSQL advisory lock.
It preserves existing intake, consent, consultations, and check-ins. Without a
database URL, the hosted demo uses instance-local SQLite under `/tmp`.

Running `python backend/seed.py` explicitly resets the demo workflow data.
