"""One laptop supervisor. No arrival simulation or credential exposure."""
import argparse
import json
import os
from pathlib import Path
import signal
import socket
import sqlite3
import subprocess
import sys
import time
from urllib.request import Request, urlopen
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from aaspas.config import load_env
from runtime.diagnostics import child_failure_record

RUNTIME = ROOT / ".runtime"
RUNTIME.mkdir(exist_ok=True)
load_env(ROOT / ".env")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")
os.environ.setdefault("PYTHONUNBUFFERED", "1")

if sys.stdout is None or not hasattr(sys.stdout, "isatty") or not sys.stdout.isatty():
    try:
        _lout = (RUNTIME / "launcher.log").open("w", encoding="utf-8", buffering=1)
        _lerr = (RUNTIME / "launcher-error.log").open("w", encoding="utf-8", buffering=1)
        sys.stdout = _lout
        sys.stderr = _lerr
    except Exception:
        pass


def request(url, payload=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    body = json.dumps(payload).encode() if payload is not None else None
    with urlopen(Request(url, data=body, headers=headers), timeout=4) as response:
        return json.load(response)


def lan_addresses():
    addresses = set()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            addresses.add(sock.getsockname()[0])
    except OSError:
        pass
    try:
        addresses.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    return sorted(ip for ip in addresses if not ip.startswith(("127.", "169.254.")))


def run(enable_beacon=True):
    # The physical transmitter is enabled by default for the AASPAS demo.
    os.environ["AASPAS_BEACON_ENABLED"] = "1" if enable_beacon else "0"
    # OS lock releases after a crash. Do not kill or reuse unrelated processes.
    lock = (RUNTIME / "supervisor.lock").open("a+b")
    lock.seek(0)
    lock.write(b"0")
    lock.flush()
    lock.seek(0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("SEHAT SAATHI is already running. Open http://127.0.0.1:5500/", flush=True)
        return
    ports = {"backend": int(os.getenv("BACKEND_PORT", "8000")), "frontend": int(os.getenv("FRONTEND_PORT", "5500")), "proxy": int(os.getenv("PROXY_PORT", "9876"))}
    for name, port in ports.items():
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                err_msg = f"Port {port} is occupied ({name}). Stop the old manual service first; no process was killed."
                print(f"[FAIL] {err_msg}", file=sys.stderr, flush=True)
                print(f"[FAIL] {err_msg}", flush=True)
                raise RuntimeError(err_msg)
    (RUNTIME / "stop-request").unlink(missing_ok=True)
    api = f"http://127.0.0.1:{ports['backend']}/api"
    os.environ["FASTAPI_BASE"] = api
    children = []
    logs = []
    state = {"running": True, "started_at": time.time(), "updated_at": time.time(), "ports": ports, "lan_addresses": lan_addresses(), "services": {}, "phone": "WAITING", "message": "Starting services"}
    service_procs = {}
    service_args = {}
    restart_counts = {}
    stopping = False

    def stop(*_):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    def persist():
        try:
            state["updated_at"] = time.time()
            payload = json.dumps(state, indent=2)
            temp = RUNTIME / "status.tmp"
            for attempt in range(5):
                try:
                    temp.write_text(payload, encoding="utf-8")
                    temp.replace(RUNTIME / "status.json")
                    return
                except (PermissionError, OSError):
                    time.sleep(0.04 * (attempt + 1))
            try:
                (RUNTIME / "status.json").write_text(payload, encoding="utf-8")
            except Exception:
                pass
        except Exception:
            pass

    def start(name, args, cwd=ROOT):
        log = (RUNTIME / f"{name}.log").open("a", encoding="utf-8")
        logs.append(log)
        child = subprocess.Popen([sys.executable, "-u", *args], cwd=cwd, stdout=log, stderr=subprocess.STDOUT,
                                 creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        service_procs[name] = child
        service_args[name] = (args, cwd)
        state["services"][name] = {
            "status": "STARTING",
            "pid": child.pid,
            "restart_count": restart_counts.get(name, 0)
        }
        persist()
        return child

    def wait_ready(name, url):
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline and not stopping:
            child = service_procs.get(name)
            if child and child.poll() is not None:
                code = child.poll()
                state["failure"] = child_failure_record(name, code, RUNTIME / f"{name}.log")
                state["failure"]["message"] = f"{name} exited during startup (exit code {code})."
                persist()
                raise RuntimeError(state["failure"]["message"])
            try:
                value = request(url)
                state["services"][name]["status"] = "READY"
                print(f"[OK] {name.title()}", flush=True)
                persist()
                return value
            except Exception:
                time.sleep(0.5)
        raise RuntimeError(f"{name} did not become ready. See .runtime/{name}.log")

    token = None
    try:
        db = ROOT / "backend/sehat_saathi.db"
        if not db.exists():
            subprocess.run([sys.executable, "backend/seed.py"], cwd=ROOT, check=True)
        with sqlite3.connect(db) as conn:
            if conn.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise RuntimeError("Database integrity check failed. Restore a backup before starting.")
            if not conn.execute("SELECT id FROM users WHERE role='DOCTOR'").fetchone():
                raise RuntimeError("Database has no doctor account. Run setup_demo.ps1.")
        state["services"]["database"] = {"status": "READY"}
        print("[OK] Database", flush=True)
        start("backend", ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(ports["backend"])], ROOT / "backend")
        wait_ready("backend", api + "/health")
        start("frontend", ["runtime/web_server.py", "--port", str(ports["frontend"]), "--backend-port", str(ports["backend"])])
        wait_ready("frontend", f"http://127.0.0.1:{ports['frontend']}/api/health")
        token = request(api + "/auth/login", {"email": os.getenv("DOCTOR_EMAIL", "doctor@sehatsaathi.demo"), "password": os.getenv("DOCTOR_PASS", "")})["access_token"]
        state["services"]["session"] = {"status": "OFF", "message": "Starts when the doctor opens Command Center."}
        start("proxy", ["-m", "aaspas.proxy_server"])
        wait_ready("proxy", f"http://127.0.0.1:{ports['proxy']}/health")
        print(f"Open http://127.0.0.1:{ports['frontend']}/#/login", flush=True)
        print("[WAIT] Phone arrival - physical detection and verification pending", flush=True)
        while not stopping and not (RUNTIME / "stop-request").exists():
            # Core services resilience check:
            for core_name in ("backend", "frontend"):
                cp = service_procs.get(core_name)
                if cp and cp.poll() is not None:
                    code = cp.poll()
                    err = f"{core_name} stopped unexpectedly (exit code {code}). See .runtime/{core_name}.log"
                    state["services"][core_name]["status"] = "STOPPED"
                    state["services"][core_name]["error"] = err
                    state["failure"] = child_failure_record(core_name, code, RUNTIME / f"{core_name}.log")
                    state["failure"]["message"] = err
                    print(f"[FAIL] {err}", flush=True)
                    for line in state["failure"]["last_output"]:
                        print(f"[CHILD {core_name}] {line}", flush=True)
                    persist()
                    raise RuntimeError(err)

            # Optional service resilience: proxy auto-recovery
            pp = service_procs.get("proxy")
            if pp and pp.poll() is not None and not stopping:
                code = pp.poll()
                cnt = restart_counts.get("proxy", 0) + 1
                restart_counts["proxy"] = cnt
                print(f"[WARN] AASPAS proxy stopped (code {code}). Restart count: {cnt}", flush=True)
                if cnt <= 5:
                    pargs, pcwd = service_args["proxy"]
                    start("proxy", pargs, pcwd)
                else:
                    state["services"]["proxy"] = {"status": "DEGRADED", "error": f"Proxy exited with code {code}"}

            try:
                session = request(api + "/presence/session/status", token=token)
                state["services"]["session"] = {"status": session["status"]}
                try:
                    proxy = request(f"http://127.0.0.1:{ports['proxy']}/health")
                    state["services"]["beacon"] = {"status": "DISABLED" if not enable_beacon else "ACTIVE" if proxy.get("beacon", {}).get("active") else "UNAVAILABLE" if session["status"] == "ACTIVE" else "OFF", "frequency": 19200, "message": "Silent mode. Restart with -EnableBeacon for a physical test." if not enable_beacon else proxy.get("beacon_error") or ""}
                    state["services"]["challenge"] = {"status": "READY" if proxy.get("challenge_ready") else "WAITING"}
                except Exception:
                    state["services"]["beacon"] = {"status": "OFF", "message": "Proxy connection pending"}
                    state["services"]["challenge"] = {"status": "WAITING"}

                presence = request(api + "/presence/status?patient_id=" + os.getenv("PATIENT_ID", "p-ramesh"), token=token)
                state["phone"] = "VERIFIED" if presence.get("present") else "WAITING"
                if presence.get("present"):
                    state["message"] = "Arrival verified by backend"
                elif enable_beacon:
                    state["message"] = "Waiting for the configured phone to detect the physical beacon"
                else:
                    state["message"] = "Silent mode: speaker beacon is disabled; no physical arrival can be detected."
            except Exception as exc:
                state["phone"] = "UNKNOWN"
                state["message"] = "Connection interrupted. Check service logs."
                print(f"[WARN] Runtime status: {type(exc).__name__}", flush=True)
            persist()
            time.sleep(2)
    except Exception as exc:
        state["error"] = str(exc)
        if "failure" not in state:
            state["failure"] = {"component": "supervisor", "exit_code": None, "last_output": [], "message": str(exc)}
        print(f"[FAIL] {exc}", flush=True)
    finally:
        if token:
            try:
                request(api + "/presence/session/stop", {}, token)
            except Exception:
                pass
        for name, child in reversed(list(service_procs.items())):
            try:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            except Exception:
                pass
            if name in state.get("services", {}):
                state["services"][name]["status"] = "STOPPED"
        for log in logs:
            try:
                log.close()
            except Exception:
                pass
        state["running"] = False
        persist()
        try:
            lock.close()
        except Exception:
            pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--silent-beacon", action="store_true", help="Disable speaker output for a silent UI-only run")
    parser.add_argument("--enable-beacon", action="store_true", help=argparse.SUPPRESS)  # Backward-compatible no-op.
    args = parser.parse_args()
    run(enable_beacon=not args.silent_beacon)
