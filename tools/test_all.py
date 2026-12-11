"""Portable QA runner. Fresh SQLite per suite; no audio playback or live AI calls."""
from pathlib import Path
import os
import subprocess
import sys
import json
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
runtime = ROOT / ".runtime/tests"
runtime.mkdir(parents=True, exist_ok=True)
if __name__ == "__main__":
    results = []
    for script in (
        "tests/security_workflow.py",
        "tests/aaspas_integration_test.py",
        "tests/backend/test_adaptive_preconsultation.py",
        "tests/backend/ocr_voice_workflow_test.py",
        "tests/backend/gemini_configuration_test.py",
        "tests/backend/gemini_parsing_test.py",
        "tests/backend/gemini_response_diagnostic_test.py",
        "tests/backend/cors_test.py",
        "tests/backend/test_aaspas_pay.py",
        "tests/backend/test_finalization_lifecycle.py",
        "tests/backend/test_workflow_isolation.py",
        "tests/backend/test_master_aaspas_integration.py",
        "tests/backend/test_proxy_initialization.py",
        "tests/backend/test_runtime_supervisor.py",
        "tests/backend/test_health_pulse.py",
    ):
        # tempfile.mkdtemp applies a private ACL on some Windows hosts.  The
        # child Python processes then cannot reopen the SQLite database that
        # this runner asks them to use.  A normal, unique workspace directory
        # inherits the project ACL and keeps every suite independently seeded.
        directory = runtime / f"qa-{uuid4().hex}"
        directory.mkdir()
        env = {**os.environ, "SEHAT_SAATHI_DATABASE_URL": "sqlite:///" + str(directory / "test.db").replace("\\", "/"),
               "AI_PROVIDER":"local", "GEMINI_API_KEY":"", "PYTHONIOENCODING":"utf-8", "PYTHONPATH": str(ROOT),
               "SEHAT_SAATHI_TESTING": "1"}
        seed = subprocess.run([sys.executable, "backend/seed.py"], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8")
        if seed.returncode: print(seed.stderr); sys.exit(seed.returncode)
        result = subprocess.run([sys.executable, script], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8")
        print("\n" + script)
        print(result.stdout)
        if result.returncode: print(result.stderr)
        (directory / "result.log").write_text(result.stdout + result.stderr, encoding="utf-8")
        results.append({"suite":script,"passed":result.returncode == 0,"log":str(directory / "result.log")})
    (ROOT / "artifacts/reports").mkdir(parents=True, exist_ok=True)
    (ROOT / "artifacts/reports/test-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    sys.exit(0 if all(x["passed"] for x in results) else 1)

