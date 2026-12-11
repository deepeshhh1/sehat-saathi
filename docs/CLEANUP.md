# Folder cleanup

The application was reorganized without changing launch commands, canonical database IDs, the database location or private configuration. Speaker output remains disabled by default.

Frontend pages and assets are under frontend/. Service supervision/web serving are under runtime/. AASPAS Python modules are under aaspas/. Active backend regression suites are under tests/backend/. Original handover and pasted setup are under docs/reference/.

Removed 23 obsolete files: legacy browser audit/capture/test scripts with previous developer paths, old unsafe/manual presence code, unused database/tunnel helpers, prompt dumps, one-time migration scripts, and superseded smoke/live test helpers. Failed screenshots, old isolated QA databases and stale bytecode caches were also removed.

Preserved: canonical SQLite, root/backend private .env, original backups, installed dependencies, maintained tests, useful screenshots, reports and phone package. The pre-cleanup source snapshot is .runtime/backups/before-folder-cleanup.zip.

Run START_DEMO.bat or start_demo.ps1 from the root. Stop with STOP_DEMO.bat. Run developer QA with .venv/Scripts/python.exe tools/test_all.py and npm run test:browser. Fresh outputs are organized in artifacts/reports, artifacts/screenshots and artifacts/packages.
