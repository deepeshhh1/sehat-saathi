"""
simulate_arrival.py — Sehat Saathi Deterministic Arrival Simulation
===================================================================
Simulates the cryptographic check-in flow without requiring physical ultrasonic audio.

Flow:
1. Obtains the live, fresh challenge and nonce from the LAN Presence Proxy (port 9876).
2. Computes the HMAC-SHA256 presence proof token using the configured patient secret.
3. Submits the proof to the proxy /checkin endpoint.
4. Proxy relays the proof to the FastAPI backend with the Doctor JWT.
5. Backend verifies HMAC, consumes the nonce (replay protection), and records the verified presence.
6. Doctor Command Center UI and OPD queue unlock the patient's Clinical Story.

NOTE: This exercises the exact cryptographic handshake and backend arrival gate.
      It does NOT pretend that physical ultrasonic acoustic hardware was used.
"""

import argparse
import hashlib
import hmac
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

from aaspas.config import load_env
load_env(ROOT / ".env")


def simulate_arrival(host: str, port: int, patient_id: str, secret: str, timeout: int = 6) -> bool:
    proxy_base = f"http://{host}:{port}"
    print()
    print("=" * 64)
    print("  SEHAT SAATHI — AASPAS DETERMINISTIC ARRIVAL SIMULATION")
    print("=" * 64)
    print(f"  Target Proxy      : {proxy_base}")
    print(f"  Patient Identity  : {patient_id}")
    print("  Verification Mode : Cryptographic LAN Simulation")
    print("=" * 64)
    print()

    # Step 1: Fetch fresh challenge from proxy
    print(f"[1/4] Requesting active presence challenge from {proxy_base}/challenge ...")
    try:
        req = urllib.request.Request(
            f"{proxy_base}/challenge",
            headers={"Accept": "application/json"}
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            challenge = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"[FAIL] Could not reach proxy at {proxy_base}: {exc}", file=sys.stderr)
        print("       Ensure the demo is running (double-click START_DEMO.bat or start_demo.ps1).", file=sys.stderr)
        return False

    challenge_id = challenge.get("challenge_id")
    nonce = challenge.get("nonce")
    visit_id = challenge.get("visit_id")
    resp_patient = challenge.get("patient_id", patient_id)

    if not challenge_id or not nonce:
        print(f"[FAIL] Invalid challenge received from proxy: {challenge}", file=sys.stderr)
        return False

    print(f"      [OK] Challenge ID : {challenge_id}")
    print(f"      [OK] Nonce (256-bit): {nonce[:16]}...{nonce[-8:]}")
    print(f"      [OK] Visit ID     : {visit_id}")

    # Step 2: Compute HMAC-SHA256 proof token
    print(f"\n[2/4] Generating cryptographic HMAC-SHA256 proof token...")
    key = secret.encode("utf-8")
    msg = f"{resp_patient}:{visit_id or ''}:{nonce}".encode("utf-8")
    proof = hmac.new(key, msg, hashlib.sha256).hexdigest()[:12]
    print(f"      [OK] Proof token computed (12 hex chars): {proof}")

    # Step 3: Submit proof to proxy /checkin
    print(f"\n[3/4] Submitting proof token to {proxy_base}/checkin ...")
    payload = json.dumps({
        "patient_id": resp_patient,
        "challenge_id": challenge_id,
        "proof_token": proof
    }).encode("utf-8")

    checkin_req = urllib.request.Request(
        f"{proxy_base}/checkin",
        data=payload,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST"
    )

    try:
        with urllib.request.urlopen(checkin_req, timeout=timeout) as resp:
            status_code = resp.status
            result = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        status_code = exc.code
        try:
            result = json.loads(exc.read().decode("utf-8"))
        except Exception:
            result = {"detail": str(exc)}
    except Exception as exc:
        print(f"[FAIL] Error connecting to proxy checkin: {exc}", file=sys.stderr)
        return False

    # Step 4: Verification result
    print(f"\n[4/4] Verification response (HTTP {status_code}):")
    if status_code == 200 and result.get("status") == "VERIFIED":
        print("      " + "-" * 56)
        print(f"      STATUS       : VERIFIED")
        print(f"      PATIENT      : {result.get('patient_name')} ({result.get('patient_id')})")
        print(f"      MESSAGE      : {result.get('message')}")
        print("      " + "-" * 56)
        print()
        print("[SUMMARY OF VERIFICATION LAYERS]")
        print("  A) Physical Ultrasonic Hardware  : SKIPPED (simulation mode)")
        print("  B) Synthetic FFT Signal Analysis : SKIPPED (direct cryptographic check-in)")
        print("  C) Cryptographic / Backend Gate  : VERIFIED (HMAC validated, nonce consumed, 120s TTL)")
        print("  D) Doctor Command Center UI      : UNLOCKED (Arrival verified; Clinical Story accessible)")
        print()
        print("Success: Doctor Command Center will reflect the verified arrival immediately.")
        return True
    else:
        print(f"      [FAIL] Verification rejected: {result}", file=sys.stderr)
        return False


def main():
    parser = argparse.ArgumentParser(
        description="Sehat Saathi — AASPAS Deterministic Arrival Simulation",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--host",
        default=os.environ.get("AASPAS_PROXY_HOST") or os.environ.get("VICTUS_IP", "127.0.0.1"),
        help="LAN Presence Proxy host or IP",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PROXY_PORT", "9876")),
        help="LAN Presence Proxy port",
    )
    parser.add_argument(
        "--patient",
        default=os.environ.get("PATIENT_ID", "p-ramesh"),
        help="Patient identifier",
    )
    parser.add_argument(
        "--secret",
        default=os.environ.get("PRESENCE_SECRET", "sec-ramesh-presence-2026"),
        help="Patient presence secret",
    )
    args = parser.parse_args()

    success = simulate_arrival(
        host=args.host,
        port=args.port,
        patient_id=args.patient,
        secret=args.secret,
    )
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
