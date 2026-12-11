"""Supervisor exit records retain the failed process and its recent output."""
from pathlib import Path
from uuid import uuid4

from runtime.diagnostics import child_failure_record


def test_child_failure_record_has_component_exit_code_and_log_tail():
    runtime_test_dir = Path(__file__).resolve().parents[2] / ".runtime" / "tests"
    runtime_test_dir.mkdir(parents=True, exist_ok=True)
    directory = runtime_test_dir / f"diagnostics-{uuid4().hex}"
    directory.mkdir()
    log = directory / "backend.log"
    log.write_text("one\ntwo\nthree\nfour\n", encoding="utf-8")
    record = child_failure_record("backend", 7, log, tail_lines=2)
    assert record == {
        "component": "backend",
        "exit_code": 7,
        "last_output": ["three", "four"],
    }


if __name__ == "__main__":
    test_child_failure_record_has_component_exit_code_and_log_tail()
    print("PASS supervisor failure diagnostics")
