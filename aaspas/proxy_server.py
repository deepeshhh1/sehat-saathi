"""
proxy_server.py — Sehat Saathi Phase 2: LAN Presence Proxy
===========================================================
Runs on the Victus laptop alongside the FastAPI backend and
ultrasonic_beacon.py.

Responsibilities
----------------
1. Authenticate to the local FastAPI backend as DOCTOR once at startup.
2. Obtain a PresenceChallenge (nonce + challenge_id) from /api/presence/challenge.
3. Expose a lightweight HTTP server on LAN port 9876 with two endpoints:

   GET  /challenge
        Returns the current active challenge JSON so the patient phone can
        retrieve the nonce it must sign.

   POST /checkin
        Body: { "patient_id": str, "challenge_id": str, "proof_token": str }
        Forwards the proof to /api/presence/verify using the DOCTOR JWT stored
        here on the laptop, then relays the verification result to the phone.

4. Auto-refresh the JWT before it expires (token TTL = 8 h; refreshed at 7 h).
5. Auto-renew the challenge whenever the current one is expired (TTL = 60 s;
   renewed 5 s before expiry so the phone never hits an expired challenge).

Security note
-------------
The DOCTOR JWT never leaves the laptop. The phone only receives:
  - The nonce (public — useless without presence_secret)
  - The VERIFIED/FAILED status

Configuration — set via environment variables (or .env file next to this script):
  FASTAPI_BASE   FastAPI base URL            default: http://127.0.0.1:8000/api
  DOCTOR_EMAIL   DOCTOR user email           default: doctor@sehatsaathi.demo
  DOCTOR_PASS    DOCTOR password             *** NO DEFAULT — must be supplied ***
  PATIENT_ID     Patient to issue challenge  default: p-ramesh
  PROXY_PORT     LAN port for this server    default: 9876
  PROXY_HOST     LAN bind address            default: 0.0.0.0  (all interfaces)

Usage
-----
  # Minimal (password via env var):
  set DOCTOR_PASS=SehatSaathi2026!
  python -m aaspas.proxy_server

  # All options explicit:
  set DOCTOR_EMAIL=doctor@sehatsaathi.demo
  set DOCTOR_PASS=SehatSaathi2026!
  set PATIENT_ID=p-ramesh
  set PROXY_PORT=9876
  python -m aaspas.proxy_server

Ctrl+C to stop.
"""

import hashlib
import hmac
import json
import logging
import os
import sys
if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .ultrasonic_beacon import (
    beacon_controller,
    AudioDeviceUnavailableError,
    DEFAULT_FREQUENCY_HZ,
)

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-7s  %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("proxy")

# ---------------------------------------------------------------------------
# Load optional .env file (simple KEY=VALUE, no library needed)
# ---------------------------------------------------------------------------
_env_file = Path(__file__).resolve().parents[1] / ".env"
if _env_file.exists():
    for _line in _env_file.read_text(encoding="utf-8").splitlines():
        _line = _line.strip()
        if _line and not _line.startswith("#") and "=" in _line:
            _k, _, _v = _line.partition("=")
            os.environ.setdefault(_k.strip(), _v.strip())

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
FASTAPI_BASE  = os.environ.get("FASTAPI_BASE",  "http://127.0.0.1:8000/api")
DOCTOR_EMAIL  = os.environ.get("DOCTOR_EMAIL",  "doctor@sehatsaathi.demo")
DOCTOR_PASS   = os.environ.get("DOCTOR_PASS",   "")
PATIENT_ID    = os.environ.get("PATIENT_ID",    "p-ramesh")
PROXY_PORT    = int(os.environ.get("PROXY_PORT", "9876"))
PROXY_HOST    = os.environ.get("PROXY_HOST",    "0.0.0.0")
PRESENCE_AUDIO_DEVICE = os.environ.get("PRESENCE_AUDIO_DEVICE") or None
BEACON_ENABLED = os.environ.get("AASPAS_BEACON_ENABLED", "0") == "1"

# JWT is valid for 8 h (auth.py); refresh 1 h early
JWT_REFRESH_AFTER_SECONDS = 7 * 3600
# Challenge expires in 60 s (routers.py); renew 5 s early
CHALLENGE_RENEW_BEFORE_SECONDS = 5
# Poll presence state gently during service startup and AASPAS calibration.
INITIALIZATION_POLL_SECONDS = 1.0
INACTIVE_SESSION_POLL_SECONDS = 2.0
# HTTP timeout for backend calls (seconds)
HTTP_TIMEOUT = 8

# ---------------------------------------------------------------------------
# Shared state — protected by a RLock for cross-thread safety
# ---------------------------------------------------------------------------
_state_lock      = threading.RLock()
_jwt: str        = ""                 # current DOCTOR Bearer token
_jwt_obtained_at: float = 0.0        # time.monotonic() when JWT was issued
_challenge: dict = {}                 # last PresenceChallengeResponse from backend
_challenge_expires_at: float = 0.0   # monotonic time when challenge expires
_challenge_retry_at: float = 0.0
_challenge_failure_status: int | None = None
_beacon_error = ""
_presence_bootstrapped = False
_last_presence_heartbeat_at = 0.0

# ---------------------------------------------------------------------------
# Low-level HTTP helpers (stdlib only — no requests/httpx needed)
# ---------------------------------------------------------------------------
def _http_post(url: str, payload: dict, token: str | None = None) -> tuple[int, dict]:
    """POST JSON payload; return (http_status, parsed_response_dict)."""
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(payload).encode("utf-8")
    req  = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        body = {}
        try:
            body = json.loads(exc.read())
        except Exception:
            pass
        return exc.code, body
    except (urllib.error.URLError, OSError):
        return 503, {"detail": "Backend unavailable. Retry after network recovery."}


def _http_get(url: str, token: str | None = None) -> tuple[int, dict]:
    """GET request; return (http_status, parsed_response_dict)."""
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        body = {}
        try:
            body = json.loads(exc.read())
        except Exception:
            pass
        return exc.code, body
    except (urllib.error.URLError, OSError):
        return 503, {"detail": "Backend unavailable. Retry after network recovery."}


# ---------------------------------------------------------------------------
# Auth — login and token refresh
# ---------------------------------------------------------------------------
def _login() -> bool:
    """
    POST /api/auth/login; store JWT in _jwt.
    Returns True on success, False on failure.
    """
    global _jwt, _jwt_obtained_at

    if not DOCTOR_PASS:
        log.error("DOCTOR_PASS environment variable is not set. Cannot authenticate.")
        return False

    status, resp = _http_post(
        f"{FASTAPI_BASE}/auth/login",
        {"email": DOCTOR_EMAIL, "password": DOCTOR_PASS},
    )
    if status == 200 and "access_token" in resp:
        with _state_lock:
            _jwt = resp["access_token"]
            _jwt_obtained_at = time.monotonic()
        user = resp.get("user", {})
        log.info(
            "Authenticated  role=%s  display=%r  doctor_id=%s",
            user.get("role"), user.get("display_name"), user.get("doctor_id"),
        )
        return True
    else:
        log.error("Login failed  http=%d  detail=%s", status, resp.get("detail", resp))
        return False


def _jwt_needs_refresh() -> bool:
    with _state_lock:
        age = time.monotonic() - _jwt_obtained_at
    return age >= JWT_REFRESH_AFTER_SECONDS


# ---------------------------------------------------------------------------
# Presence challenge management
# ---------------------------------------------------------------------------
def _request_challenge() -> bool:
    """
    POST /api/presence/challenge; store result in _challenge.
    Returns True on success.
    """
    global _challenge, _challenge_expires_at, _challenge_retry_at, _challenge_failure_status

    with _state_lock:
        token = _jwt

    now = time.monotonic()
    if now < _challenge_retry_at:
        return False

    # Do not create a challenge while no doctor session is active. The backend
    # independently enforces its INITIALIZING gate as a security boundary.
    session_status, session = _http_get(f"{FASTAPI_BASE}/presence/session/status", token=token)
    if session_status == 401:
        _challenge_failure_status = 401
        _challenge_retry_at = now + INACTIVE_SESSION_POLL_SECONDS
        log.warning("Presence session status returned 401; authentication refresh is required.")
        return False
    if session_status != 200:
        _challenge_failure_status = session_status
        _challenge_retry_at = now + INACTIVE_SESSION_POLL_SECONDS
        log.warning("Presence session status unavailable (http=%d); retrying after backoff.", session_status)
        return False

    status_name = session.get("status")
    if status_name == "INITIALIZING":
        remaining = max(0.0, float(session.get("initialization_remaining_seconds", 0.0)))
        _challenge_failure_status = None
        _challenge_retry_at = now + min(INITIALIZATION_POLL_SECONDS, max(0.2, remaining))
        log.info("AASPAS is initializing (%.1fs remaining); challenge polling is paused.", remaining)
        return False
    if status_name != "ACTIVE":
        _challenge_failure_status = None
        _challenge_retry_at = now + INACTIVE_SESSION_POLL_SECONDS
        log.info("Waiting for an active doctor AASPAS session (status=%s).", status_name or "UNKNOWN")
        return False

    status, resp = _http_post(
        f"{FASTAPI_BASE}/presence/challenge",
        {"patient_id": PATIENT_ID, "visit_id": None},
        token=token,
    )
    if status == 200 and "challenge_id" in resp:
        with _state_lock:
            _challenge = resp
            expires_in = resp.get("expires_in_seconds", 60)
            _challenge_expires_at = time.monotonic() + expires_in
            _challenge_retry_at = 0.0
            _challenge_failure_status = None
        log.info(
            "Challenge issued  id=%s  nonce=%s  visit_id=%s  expires_in=%ds",
            resp["challenge_id"], resp["nonce"], resp.get("visit_id"), expires_in,
        )
        return True
    elif status == 401:
        log.warning("Challenge request rejected (401) — JWT may have expired; re-login.")
        _challenge_failure_status = 401
        _challenge_retry_at = now + INACTIVE_SESSION_POLL_SECONDS
        return False
    else:
        _challenge_failure_status = status
        _challenge_retry_at = now + INACTIVE_SESSION_POLL_SECONDS
        if status == 503:
            log.info("Challenge endpoint is temporarily unavailable (503); retrying after backoff.")
        else:
            log.error("Challenge request failed  http=%d  detail=%s", status, resp.get("detail", resp))
        return False


def _challenge_needs_renewal() -> bool:
    with _state_lock:
        expires_at = _challenge_expires_at
        has_chal   = bool(_challenge)
    if not has_chal:
        return True
    remaining = expires_at - time.monotonic()
    return remaining <= CHALLENGE_RENEW_BEFORE_SECONDS


def _get_current_challenge() -> dict:
    with _state_lock:
        return dict(_challenge)


# ---------------------------------------------------------------------------
# Background refresh and beacon synchronization thread
# ---------------------------------------------------------------------------
def _sync_beacon_lifecycle() -> None:
    """
    Keeps the physical ultrasonic transmitter running for the demo lifetime.
    It also owns the doctor-presence heartbeat so the physical check-in path
    does not depend on a browser tab remaining open or in the foreground.
    The first startup keeps the five-second calibration gate; later heartbeats
    keep the already-running terminal available for arrivals.
    """
    global _beacon_error, _presence_bootstrapped, _last_presence_heartbeat_at
    if not BEACON_ENABLED:
        if beacon_controller.is_active():
            beacon_controller.stop()
        return
    with _state_lock:
        token = _jwt
    if not token:
        return

    if not beacon_controller.is_active():
        try:
            res = beacon_controller.start(device=PRESENCE_AUDIO_DEVICE)
            _beacon_error = ""
            log.info(
                "BEACON TRANSMITTER STARTED  freq=%.1f Hz  device=%r",
                res.get("frequency", DEFAULT_FREQUENCY_HZ),
                res.get("device_name"),
            )
            beacon_controller.play_status_cue()
            log.info("BEACON OUTPUT CUE PLAYED  physical speaker path confirmed")
        except AudioDeviceUnavailableError as exc:
            _beacon_error = str(exc)
            log.warning("BEACON TRANSMITTER START FAILED (Audio device error): %s", exc)
            return
        except Exception as exc:
            _beacon_error = str(exc)
            log.error("BEACON TRANSMITTER START ERROR: %s", exc)
            return

    now = time.monotonic()
    if not _presence_bootstrapped:
        status, resp = _http_post(f"{FASTAPI_BASE}/presence/session/start", {}, token=token)
        if status == 200:
            _presence_bootstrapped = True
            _last_presence_heartbeat_at = now
            log.info("AASPAS presence session started; five-second calibration gate is active.")
        elif status == 401:
            log.warning("Presence session start needs authentication refresh.")
        else:
            log.warning("AASPAS presence session could not start (http=%d): %s", status, resp)
    elif now - _last_presence_heartbeat_at >= 4.0:
        status, resp = _http_post(f"{FASTAPI_BASE}/presence/session/heartbeat", {}, token=token)
        if status == 200:
            _last_presence_heartbeat_at = now
        elif status == 401:
            log.warning("Presence session heartbeat needs authentication refresh.")
        else:
            log.warning("AASPAS presence heartbeat unavailable (http=%d): %s", status, resp)

    status, resp = _http_get(f"{FASTAPI_BASE}/presence/session/status", token=token)
    if status == 200:
        session_status = resp.get("status")
        if session_status == "INITIALIZING":
            rem = resp.get("initialization_remaining_seconds", 5.0)
            log.info("AASPAS Check-In INITIALIZING: transmitter remains active; check-in gate opens in %.1fs", rem)
        elif session_status == "ACTIVE":
            log.debug("AASPAS check-in gate is active; transmitter is live.")
    elif status == 401:
        log.warning("Session status 401 — doctor token expired.")
    else:
        log.warning("FastAPI session status unavailable (http=%d); transmitter remains active and check-in stays backend-gated", status)


def _refresh_loop() -> None:
    """
    Background daemon thread that keeps the JWT and challenge fresh,
    and synchronizes the ultrasonic beacon with the Doctor Presence Session.
    Runs every second; actual work is O(1) when nothing needs refreshing.
    """
    while True:
        time.sleep(1)
        try:
            if _jwt_needs_refresh():
                log.info("JWT approaching expiry — refreshing...")
                if not _login():
                    log.warning("Re-login failed; will retry next cycle.")
                    continue

            if _challenge_needs_renewal() and time.monotonic() >= _challenge_retry_at:
                if not _request_challenge():
                    # Only authentication failures justify re-login. Expected
                    # initialization/OFF states never renew credentials.
                    if _challenge_failure_status == 401:
                        log.warning("Challenge renewal needs authentication refresh.")
                        _login()

            _sync_beacon_lifecycle()
        except Exception as exc:
            log.exception("Unexpected error in refresh loop: %s", exc)


# ---------------------------------------------------------------------------
# LAN HTTP server — serves the phone
# ---------------------------------------------------------------------------
class _ProxyHandler(BaseHTTPRequestHandler):
    """
    Lightweight HTTP request handler for the patient-phone side.

    GET  /challenge  → current challenge JSON
    POST /checkin    → verify proof via FastAPI, return result
    GET  /health     → simple liveness check
    """

    def log_message(self, fmt, *args):  # noqa: N802
        # Route BaseHTTPRequestHandler access log through our logger
        log.info("HTTP  " + fmt % args)

    # ── /health ──────────────────────────────────────────────────────────
    def _handle_health(self):
        chal = _get_current_challenge()
        with _state_lock:
            token = _jwt
        session_info = {}
        if token:
            s_code, s_resp = _http_get(f"{FASTAPI_BASE}/presence/session/status", token=token)
            if s_code == 200:
                session_info = s_resp
        body = json.dumps({
            "status": "ok",
            "patient_id": PATIENT_ID,
            "session_status": session_info.get("status", "ACTIVE"),
            "initialization_remaining_seconds": session_info.get("initialization_remaining_seconds", 0.0),
            "challenge_ready": bool(chal),
            "challenge_id": chal.get("challenge_id"),
            "beacon": beacon_controller.get_status(),
            "beacon_error": _beacon_error,
            "beacon_enabled": BEACON_ENABLED,
        }).encode()
        self._send(200, body)

    # ── GET /challenge ───────────────────────────────────────────────────
    def _handle_get_challenge(self):
        client_addr = self.client_address[0] if self.client_address else "unknown"
        log.info("[ AASPAS BRIDGE ][LAPTOP PROXY] GET /challenge received from client: %s", client_addr)

        # 10-Second Initialization Gate: Do not issue challenge if proximity is initializing
        with _state_lock:
            token = _jwt
        if token:
            s_code, s_resp = _http_get(f"{FASTAPI_BASE}/presence/session/status", token=token)
            if s_code == 200 and s_resp.get("status") == "INITIALIZING":
                rem = s_resp.get("initialization_remaining_seconds", 10.0)
                log.info("[ AASPAS BRIDGE ][LAPTOP PROXY] GET /challenge rejected: proximity system initializing (%.1fs remaining)", rem)
                self._send(503, json.dumps({
                    "error": f"AASPAS proximity initializing ({rem}s remaining). Acoustic detection standby."
                }).encode())
                return

        chal = _get_current_challenge()
        if not chal or _challenge_needs_renewal():
            if not _request_challenge():
                self._send(503, b'{"error":"Challenge unavailable. Retry."}')
                return
            chal = _get_current_challenge()
        if not chal:
            self._send(503, json.dumps({"error": "No active challenge available yet. Retry."}).encode())
            return
        # Return only what the phone needs — no JWT, no secrets
        safe = {
            "challenge_id": chal["challenge_id"],
            "nonce":        chal["nonce"],
            "patient_id":   chal["patient_id"],
            "visit_id":     chal.get("visit_id"),
        }
        # Notify backend of acoustic detection / challenge in flight
        with _state_lock:
            token = _jwt
        if token:
            _http_post(
                f"{FASTAPI_BASE}/presence/stage",
                {"patient_id": chal["patient_id"], "stage": "CHALLENGE_ISSUED", "ttl": 15.0},
                token=token,
            )
        self._send(200, json.dumps(safe).encode())

    def _handle_post_beacon_cue(self):
        if not BEACON_ENABLED:
            self._send(409, b'{"error":"Beacon is disabled"}')
            return
        if not beacon_controller.play_status_cue():
            self._send(503, b'{"error":"Beacon output is unavailable"}')
            return
        log.info("BEACON OUTPUT CUE REQUESTED")
        self._send(200, json.dumps({"status": "cue_playing", "beacon": beacon_controller.get_status()}).encode())

    # ── POST /checkin ─────────────────────────────────────────────────────
    def _handle_post_checkin(self):
        client_addr = self.client_address[0] if self.client_address else "unknown"
        log.info("[ AASPAS BRIDGE ][LAPTOP PROXY] POST /checkin received from client: %s", client_addr)
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            self._send(400, b'{"error":"Invalid content length"}')
            return
        if length <= 0 or length > 4096:
            self._send(400, json.dumps({"error": "Empty request body"}).encode())
            return

        try:
            body = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, ValueError) as exc:
            self._send(400, json.dumps({"error": f"Invalid JSON: {exc}"}).encode())
            return

        required = {"patient_id", "challenge_id", "proof_token"}
        if not isinstance(body, dict):
            self._send(400, b'{"error":"Expected JSON object"}')
            return
        missing  = required - body.keys()
        if missing:
            self._send(400, json.dumps({"error": f"Missing fields: {sorted(missing)}"}).encode())
            return

        with _state_lock:
            token = _jwt

        if token:
            _http_post(
                f"{FASTAPI_BASE}/presence/stage",
                {"patient_id": body["patient_id"], "stage": "HMAC_VERIFYING", "ttl": 10.0},
                token=token,
            )

        status, resp = _http_post(
            f"{FASTAPI_BASE}/presence/verify",
            {
                "challenge_id": body["challenge_id"],
                "patient_id":   body["patient_id"],
                "proof_token":  body["proof_token"],
                "acoustic_evidence": body.get("acoustic_evidence"),
            },
            token=token,
        )

        if status == 200:
            global _challenge, _challenge_expires_at
            with _state_lock:
                _challenge = {}
                _challenge_expires_at = 0
            log.info(
                "CHECK-IN VERIFIED  patient=%s  challenge=%s  acoustic_evidence=%s",
                body.get("patient_id"), body.get("challenge_id"), bool(body.get("acoustic_evidence")),
            )
        else:
            log.warning(
                "CHECK-IN FAILED  http=%d  patient=%s  detail=%s",
                status, body.get("patient_id"), resp.get("detail", resp),
            )

        # Forward the backend response verbatim (with our http status)
        self._send(status, json.dumps(resp).encode())

    # ── Payment Handlers ──────────────────────────────────────────────────
    def _handle_get_payment_pending(self):
        parsed = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(parsed.query)
        target_patient = q.get("patient_id", [PATIENT_ID])[0]
        with _state_lock:
            token = _jwt
        status, resp = _http_get(f"{FASTAPI_BASE}/payments/intent?patient_id={target_patient}", token=token)
        if status == 200 and resp.get("status") == "PENDING":
            self._send(200, json.dumps({
                "pending": True,
                "intent": resp
            }).encode())
        else:
            self._send(200, json.dumps({"pending": False}).encode())

    def _handle_post_payment_stage(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length))
        except Exception:
            self._send(400, b'{"error":"Invalid JSON"}')
            return
        with _state_lock:
            token = _jwt
        status, resp = _http_post(f"{FASTAPI_BASE}/payments/stage", body, token=token)
        self._send(status, json.dumps(resp).encode())

    def _handle_post_payment_confirm(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length))
            intent_id = body.get("intent_id")
        except Exception:
            self._send(400, b'{"error":"Invalid JSON"}')
            return
        if not intent_id:
            self._send(400, b'{"error":"intent_id required"}')
            return
        with _state_lock:
            token = _jwt
        status, resp = _http_post(f"{FASTAPI_BASE}/payments/{urllib.parse.quote(intent_id)}/confirm", body, token=token)
        self._send(status, json.dumps(resp).encode())

    def _handle_post_payment_reject(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length))
            intent_id = body.get("intent_id")
        except Exception:
            self._send(400, b'{"error":"Invalid JSON"}')
            return
        if not intent_id:
            self._send(400, b'{"error":"intent_id required"}')
            return
        with _state_lock:
            token = _jwt
        status, resp = _http_post(f"{FASTAPI_BASE}/payments/{urllib.parse.quote(intent_id)}/reject", body, token=token)
        self._send(status, json.dumps(resp).encode())

    # ── Routing ───────────────────────────────────────────────────────────
    def do_GET(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        if path == "/health":
            self._handle_health()
        elif path == "/challenge":
            self._handle_get_challenge()
        elif path == "/payment/pending":
            self._handle_get_payment_pending()
        else:
            self._send(404, json.dumps({"error": "Not found"}).encode())

    def do_POST(self):  # noqa: N802
        path = urllib.parse.urlparse(self.path).path
        if path == "/checkin":
            self._handle_post_checkin()
        elif path == "/beacon/cue":
            self._handle_post_beacon_cue()
        elif path == "/payment/stage":
            self._handle_post_payment_stage()
        elif path == "/payment/confirm":
            self._handle_post_payment_confirm()
        elif path == "/payment/reject":
            self._handle_post_payment_reject()
        else:
            self._send(404, json.dumps({"error": "Not found"}).encode())

    # ── Response helper ───────────────────────────────────────────────────
    def _send(self, status: int, body: bytes, content_type: str = "application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------
def _print_banner(server_address: tuple) -> None:
    host, port = server_address
    print()
    print("╔══════════════════════════════════════════════════════════════╗")
    print("║   Sehat Saathi — Presence Proxy Server  Phase 2             ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print(f"║  FastAPI backend  : {FASTAPI_BASE:<41s}║")
    print(f"║  Doctor account   : {DOCTOR_EMAIL:<41s}║")
    print(f"║  Patient          : {PATIENT_ID:<41s}║")
    print(f"║  Listening on     : http://{host}:{port:<5d}                      ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print("║  Phone endpoints:                                            ║")
    print("║    GET  /challenge  → current nonce + challenge_id           ║")
    print("║    POST /checkin    → submit HMAC proof, get VERIFIED result ║")
    print("║    GET  /health     → liveness check                         ║")
    print("╚══════════════════════════════════════════════════════════════╝")
    print()


def main() -> None:
    if not DOCTOR_PASS:
        print(
            "[ERROR] DOCTOR_PASS environment variable is not set.\n"
            "        Export it before starting the proxy:\n"
            "          set DOCTOR_PASS=<password>   (Windows)\n"
            "          export DOCTOR_PASS=<password> (Linux/macOS/Termux)\n",
            file=sys.stderr,
        )
        sys.exit(1)

    # Step 1 — authenticate
    log.info("Authenticating with FastAPI backend at %s ...", FASTAPI_BASE)
    if not _login():
        log.error("Initial authentication failed. Check DOCTOR_EMAIL / DOCTOR_PASS / backend URL.")
        sys.exit(1)

    # Step 2 — obtain first challenge
    log.info("Requesting initial presence challenge for patient %s ...", PATIENT_ID)
    if not _request_challenge():
        log.info("Initial challenge request in standby/initializing; refresh loop will obtain challenge once session activates.")

    # Step 3 — start background refresh daemon
    t = threading.Thread(target=_refresh_loop, daemon=True, name="refresh-loop")
    t.start()

    # Step 4 — start HTTP server
    server = ThreadingHTTPServer((PROXY_HOST, PROXY_PORT), _ProxyHandler)
    _print_banner(server.server_address)
    log.info("Proxy ready. Ctrl+C to stop.")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info("Shutdown requested — stopping proxy server.")
        server.shutdown()
    finally:
        if beacon_controller.is_active():
            beacon_controller.stop()
            log.info("Beacon stopped cleanly during proxy shutdown.")


if __name__ == "__main__":
    main()
