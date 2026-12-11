"""Small helpers for writing useful child-process failure diagnostics."""
from pathlib import Path


def child_failure_record(component: str, exit_code: int | None, log_path: str | Path, tail_lines: int = 12) -> dict:
    """Return the failed child identity, exit code, and most recent output lines."""
    try:
        lines = Path(log_path).read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError as exc:
        lines = [f"Unable to read child log: {exc}"]
    return {
        "component": component,
        "exit_code": exit_code,
        "last_output": lines[-max(0, tail_lines):] if tail_lines else [],
    }
