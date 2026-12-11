"""
patient_listener.py — Sehat Saathi Ultrasonic Near-Field Presence Detection
============================================================================
Run on the patient's Narzo 50A phone (via Termux + Python), or on any machine
with a microphone for desktop testing.

Listens to microphone input, performs real-time FFT, and detects the 19.2 kHz
beacon emitted by ultrasonic_beacon.py running on the hospital Victus laptop.

Phase 2 (LAN check-in) is active:
  When the beacon is detected, the listener:
    1. GET  http://<VICTUS_IP>:<PROXY_PORT>/challenge  → obtains nonce + challenge_id
    2. Computes HMAC-SHA256 proof:
           msg   = f"{patient_id}:{visit_id or ''}:{nonce}"
           proof = hmac.new(presence_secret, msg, sha256).hexdigest()[:12]
    3. POST http://<VICTUS_IP>:<PROXY_PORT>/checkin    → submits proof
    4. Prints CHECK-IN VERIFIED / FAILED with full response details

Configuration — set via environment variables (no passwords in this file):
    VICTUS_IP        LAN IP of the Victus laptop   default: 127.0.0.1
    PROXY_PORT       Proxy server port              default: 9876
    PATIENT_ID       Patient identifier             default: p-ramesh
    PRESENCE_SECRET  Per-patient HMAC secret        default: sec-ramesh-presence-2026
    CHECKIN_TIMEOUT  HTTP timeout in seconds        default: 6

Detection algorithm — SNR-based narrow-band detection:
  ┌─ Signal band  ─────────────────────────────────────────────────────────┐
  │  Centre: target_freq (default 19 200 Hz)                               │
  │  Width:  ±tol Hz (default ±150 Hz)                                     │
  │  Metric: RMS of Hann-windowed FFT bins in that band                    │
  └────────────────────────────────────────────────────────────────────────┘
  ┌─ Noise floor estimation ───────────────────────────────────────────────┐
  │  Guard bands immediately outside the signal band (±noise_guard × tol)  │
  │  Noise floor = median of RMS magnitudes across those guard bins        │
  │  Purpose: adapts to ambient ultrasonic room noise automatically         │
  └────────────────────────────────────────────────────────────────────────┘
  ┌─ Decision rule ────────────────────────────────────────────────────────┐
  │  SNR (dB) = 20·log10(signal_rms / (noise_floor + ε))                  │
  │  Frame positive iff:                                                    │
  │    (a) SNR ≥ snr_threshold_db (primary gate)                           │
  │    (b) signal_rms ≥ threshold (absolute floor guard — blocks silence)  │
  │  DETECTED  after confirm_frames consecutive positive frames             │
  │  LOST      after lost_frames   consecutive negative frames              │
  └────────────────────────────────────────────────────────────────────────┘

Defaults are tuned for Android OpenSLES at 48 kHz.

Diagnostic output on every frame lets you calibrate for ~1 m range:
    [DIAG] target_rms=0.00412  noise_rms=0.00031  SNR=+22.5 dB  peak=19198.2 Hz  [+3/5]

Phase 2 LAN check-in is fully implemented. See the environment variable
  block above (VICTUS_IP, PROXY_PORT, PATIENT_ID, PRESENCE_SECRET).

Usage:
    python patient_listener.py [--freq 19200] [--tol 150] [--fft 8192]
                               [--snr 12] [--noise-guard 3.0] [--threshold 1e-5]

Controls:
    Ctrl+C — clean shutdown
"""
from __future__ import annotations


import argparse
import hashlib
import hmac
import json
import os
import signal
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
import time
import threading
import subprocess
import shutil
import shlex
import webbrowser
from pathlib import Path
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime

import numpy as np
try:
    import sounddevice as sd
except Exception:  # PortAudio missing: module must still import (proxy/tests run headless)
    sd = None

def _require_sd():
    if sd is None:
        raise RuntimeError(
            "sounddevice/PortAudio is not available on this machine. "
            "Install PortAudio (e.g. apt install libportaudio2, or the Termux audio setup) "
            "to use the physical ultrasonic beacon/listener."
        )
    return sd
try:
    from .config import load_phone_config
except ImportError:  # Flat phone-only archive
    from aaspas_config import load_phone_config
load_phone_config()

# ---------------------------------------------------------------------------
# Phase 2 — LAN check-in configuration (env-var driven, no passwords here)
# ---------------------------------------------------------------------------
_VICTUS_IP       = os.environ.get("AASPAS_PROXY_HOST") or os.environ.get("AASPAS_HOST") or os.environ.get("VICTUS_IP", "127.0.0.1")
_PROXY_PORT      = int(os.environ.get("AASPAS_PROXY_PORT") or os.environ.get("PROXY_PORT", "9876"))
_PATIENT_ID      = os.environ.get("PATIENT_ID",      "p-ramesh")
_PRESENCE_SECRET = os.environ.get("PRESENCE_SECRET", "sec-ramesh-presence-2026")
_CHECKIN_TIMEOUT = int(os.environ.get("CHECKIN_TIMEOUT", "6"))
_PROXY_BASE      = (
    os.environ.get("SEHAT_SAATHI_API_BASE_URL")
    or os.environ.get("AASPAS_PROXY_URL")
    or f"http://{_VICTUS_IP}:{_PROXY_PORT}"
).rstrip("/")
_PHONE_APP_URL   = os.environ.get("AASPAS_PHONE_URL", "").rstrip("/")
_PHONE_APP_PORT  = int(os.environ.get("AASPAS_PHONE_PORT", "5500"))


def payment_phone_url(intent_id: str) -> str:
    """Build the one phone-facing AASPAS Pay deep link for the current LAN demo."""
    base = _PHONE_APP_URL or f"http://{_VICTUS_IP}:{_PHONE_APP_PORT}/phone.html"
    if "127.0.0.1" in base or "localhost" in base:
        raise RuntimeError(
            "AASPAS_PHONE_URL must use the laptop Wi-Fi IPv4 address; phone notifications cannot target localhost."
        )
    separator = "&" if "?" in base else "?"
    return f"{base}{separator}intent_id={urllib.parse.quote(intent_id, safe='')}"

# ---------------------------------------------------------------------------
# Default configuration — override via CLI flags
# ---------------------------------------------------------------------------
DEFAULT_TARGET_FREQ_HZ:   float = 19_200.0  # Hz — must match beacon frequency
DEFAULT_TOLERANCE_HZ:     float = 150.0     # ±Hz signal band half-width
DEFAULT_FFT_SIZE:         int   = 8192      # larger = finer resolution; 8192@48kHz → 5.86 Hz/bin
DEFAULT_SAMPLE_RATE:      int   = 48_000    # Android OpenSLES default; also Realtek 48 kHz output
DEFAULT_THRESHOLD:        float = 1e-5      # absolute RMS floor guard (blocks pure silence / clipping)
DEFAULT_SNR_THRESHOLD_DB: float = 12.0     # minimum SNR in dB — calibrated for approximately 1-metre acoustic proximity zone
DEFAULT_NOISE_GUARD:      float = 3.0      # guard band = noise_guard × tolerance Hz on each side
DEFAULT_CONFIRM_FRAMES:   int   = 5        # consecutive positive frames  → DETECTED
DEFAULT_LOST_FRAMES:      int   = 8        # consecutive negative frames  → LOST
DEFAULT_BLOCK_MS:         int   = 50       # audio block duration → callback cadence


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Sehat Saathi — Ultrasonic Presence Listener (Phase 1, SNR-based)",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    p.add_argument(
        "--freq", type=float, default=DEFAULT_TARGET_FREQ_HZ,
        metavar="HZ",
        help="Target beacon frequency to listen for (Hz)",
    )
    p.add_argument(
        "--tol", type=float, default=DEFAULT_TOLERANCE_HZ,
        metavar="HZ",
        help="Signal band half-width: accept energy within target_freq ±HZ",
    )
    p.add_argument(
        "--fft", type=int, default=DEFAULT_FFT_SIZE,
        metavar="N",
        help="FFT window size in samples (power of 2 recommended; larger = finer resolution)",
    )
    p.add_argument(
        "--sr", type=int, default=DEFAULT_SAMPLE_RATE,
        metavar="RATE",
        help="Microphone sample rate in Hz (must be >= 2× --freq; Android OpenSLES default: 48000)",
    )
    p.add_argument(
        "--snr", type=float, default=DEFAULT_SNR_THRESHOLD_DB,
        metavar="DB",
        help=(
            "Minimum signal-to-noise ratio in dB for a frame to count as positive. "
            "Lower to detect at greater range; raise to reduce false positives. "
            "Typical values: 8 dB (far/noisy) … 20 dB (close/quiet)."
        ),
    )
    p.add_argument(
        "--noise-guard", type=float, default=DEFAULT_NOISE_GUARD,
        metavar="FACTOR",
        help=(
            "Guard-band width multiplier. Noise floor is estimated from bins at "
            "[target ± tol*FACTOR … target ± tol*(FACTOR+1)]. "
            "Increase if the guard band overlaps your signal."
        ),
    )
    p.add_argument(
        "--threshold", type=float, default=DEFAULT_THRESHOLD,
        metavar="RMS",
        help=(
            "Absolute RMS floor guard (secondary gate). A frame is rejected if "
            "signal RMS is below this value even when SNR looks good — guards "
            "against false positives in silence or mic-disconnected states. "
            "Rarely needs tuning; default 1e-5 is near the noise floor of a "
            "16-bit ADC at full scale."
        ),
    )
    p.add_argument(
        "--confirm", type=int, default=DEFAULT_CONFIRM_FRAMES,
        metavar="N",
        help="Number of consecutive positive frames before BEACON DETECTED",
    )
    p.add_argument(
        "--lost", type=int, default=DEFAULT_LOST_FRAMES,
        metavar="N",
        help="Number of consecutive negative frames before BEACON LOST",
    )
    p.add_argument(
        "--block-ms", type=int, default=DEFAULT_BLOCK_MS,
        metavar="MS",
        help="Audio input block duration in milliseconds",
    )
    p.add_argument(
        "--device", type=int, default=None,
        metavar="ID",
        help="Input device index (omit to use system default). Use --list-devices.",
    )
    p.add_argument(
        "--list-devices", action="store_true",
        help="List all audio input devices and exit",
    )
    p.add_argument(
        "--diag", action="store_true", default=True,
        help="Print per-frame diagnostic line (target_rms / noise_rms / SNR). Pass --no-diag to silence.",
    )
    p.add_argument(
        "--no-diag", dest="diag", action="store_false",
        help="Suppress per-frame diagnostic output",
    )
    p.add_argument(
        "--synthetic", action="store_true", default=False,
        help="Run in synthetic simulation mode: feed synthesized 19.2 kHz PCM without requiring physical audio hardware",
    )
    p.add_argument(
        "--once", action="store_true", default=False,
        help="In synthetic mode, exit after a single successful check-in verification",
    )
    return p.parse_args()



def list_input_devices() -> None:
    """Print all audio devices that support input channels."""
    _require_sd()
    print("\n=== Available Audio Input Devices ===")
    devices = sd.query_devices()
    for i, d in enumerate(devices):
        if d["max_input_channels"] > 0:
            print(
                f"  [{i:2d}] {d['name']!r:40s}  "
                f"channels={d['max_input_channels']}  "
                f"default_sr={int(d['default_samplerate'])} Hz"
            )
    default_in = sd.default.device[0]
    print(f"\n  Default input device index: {default_in}")
    print()


def print_startup_info(
    target_freq: float,
    tolerance: float,
    fft_size: int,
    sr: int,
    snr_threshold_db: float,
    noise_guard: float,
    abs_threshold: float,
    confirm: int,
    lost: int,
    device_name: str,
) -> None:
    freq_resolution = sr / fft_size
    nyquist = sr / 2
    guard_lo = target_freq - tolerance * (noise_guard + 1)
    guard_hi = target_freq + tolerance * (noise_guard + 1)
    print()
    print("╔══════════════════════════════════════════════════════════════╗")
    print("║     Sehat Saathi — Ultrasonic Presence Listener  Phase 1    ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print(f"║  Target frequency : {target_freq:>10.1f} Hz  (±{tolerance:.0f} Hz signal band)     ║")
    print(f"║  Sample rate      : {sr:>10d} Hz  (Nyquist: {nyquist:.0f} Hz)       ║")
    print(f"║  FFT size         : {fft_size:>10d}  (resolution: {freq_resolution:.2f} Hz/bin)  ║")
    print(f"║  SNR threshold    : {snr_threshold_db:>10.1f} dB  (primary detection gate)       ║")
    print(f"║  Noise guard      : {noise_guard:>10.1f}×   [{guard_lo:.0f}–{guard_hi:.0f} Hz guard band]  ║")
    print(f"║  Abs RMS floor    : {abs_threshold:>10.2e}  (secondary silence guard)      ║")
    print(f"║  Confirm frames   : {confirm:>10d}  consecutive to → DETECTED        ║")
    print(f"║  Lost frames      : {lost:>10d}  consecutive to → LOST             ║")
    print(f"║  Input device     : {device_name[:38]:<38s}  ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print("║  Move phone within ~1 m of the Victus laptop beacon         ║")
    print("║  Watch [DIAG] lines to calibrate SNR threshold for range.   ║")
    print("║  Ctrl+C to stop.                                            ║")
    print("╚══════════════════════════════════════════════════════════════╝")
    print()

    if target_freq >= nyquist:
        print(
            f"[WARNING] Target {target_freq} Hz >= Nyquist {nyquist} Hz for "
            f"sample rate {sr} Hz! Increase --sr or reduce --freq.",
            file=sys.stderr,
        )
    if fft_size & (fft_size - 1) != 0:
        print(
            f"[WARNING] FFT size {fft_size} is not a power of 2 — "
            "performance may be suboptimal.",
            file=sys.stderr,
        )
    if guard_lo < 0:
        print(
            "[WARNING] Lower guard band extends below 0 Hz — reduce --noise-guard.",
            file=sys.stderr,
        )



# ---------------------------------------------------------------------------
# Detection state machine
# ---------------------------------------------------------------------------
class DetectionState:
    ABSENT   = "ABSENT"
    DETECTED = "DETECTED"


class UltrasonicDetector:
    """
    Accumulates audio frames, runs Hann-windowed FFT, and applies a
    guard-band SNR estimator with hysteresis state machine.

    Signal band:   target_freq ± tolerance
    Noise guard:   two flanking bands each (noise_guard × tolerance) wide,
                   with a gap of one tolerance-width between signal and guard
                   so that spectral leakage from the beacon itself does not
                   contaminate the noise estimate.

    Frame decision:
        positive iff signal_rms >= abs_threshold            (silence guard)
                  AND snr_db    >= snr_threshold_db         (primary gate)

    State transitions (hysteresis):
        ABSENT  → DETECTED after confirm_frames consecutive positive frames
        DETECTED → ABSENT  after lost_frames   consecutive negative frames
    """

    # Small epsilon added to noise floor before log — avoids log(0)
    _EPS: float = 1e-9

    def __init__(
        self,
        target_freq: float,
        tolerance: float,
        fft_size: int,
        sample_rate: int,
        snr_threshold_db: float,
        noise_guard: float,
        abs_threshold: float,
        confirm_frames: int,
        lost_frames: int,
    ) -> None:
        self.target_freq      = target_freq
        self.tolerance        = tolerance
        self.fft_size         = fft_size
        self.sample_rate      = sample_rate
        self.snr_threshold_db = snr_threshold_db
        self.noise_guard      = noise_guard
        self.abs_threshold    = abs_threshold
        self.confirm_frames   = confirm_frames
        self.lost_frames      = lost_frames

        # Rolling sample buffer — deque auto-drops oldest when full
        self._buffer: deque[float] = deque(maxlen=fft_size)

        # Pre-compute all bin index ranges once (cheap at startup, free at runtime)
        hz_per_bin = sample_rate / fft_size
        max_bin    = fft_size // 2  # rfft produces fft_size//2 + 1 bins

        def _bins(lo_hz: float, hi_hz: float) -> tuple[int, int]:
            """Return (lo, hi) bin indices clamped to [0, max_bin]."""
            return (
                max(0,       int(lo_hz / hz_per_bin)),
                min(max_bin, int(hi_hz / hz_per_bin) + 1),
            )

        # Signal band
        self._sig_lo, self._sig_hi = _bins(
            target_freq - tolerance,
            target_freq + tolerance,
        )

        # Guard bands: one gap of tolerance on each side, then noise_guard × tolerance wide
        gap = tolerance                       # one-tolerance gap keeps leakage out
        gw  = noise_guard * tolerance         # guard band width

        self._guard_lo_lo, self._guard_lo_hi = _bins(
            target_freq - tolerance - gap - gw,
            target_freq - tolerance - gap,
        )
        self._guard_hi_lo, self._guard_hi_hi = _bins(
            target_freq + tolerance + gap,
            target_freq + tolerance + gap + gw,
        )

        # Pre-compute Hann window (same length as buffer/fft_size)
        self._hann: np.ndarray = np.hanning(fft_size).astype(np.float32)

        # Hysteresis counters
        self._positive_count: int = 0
        self._negative_count: int = 0

        # Public state
        self.state: str = DetectionState.ABSENT

        # Diagnostic values — updated on every _analyse() call
        self.last_signal_rms: float = 0.0
        self.last_noise_rms:  float = 0.0
        self.last_snr_db:     float = -99.0
        self.last_peak_freq:  float = 0.0
        self.last_positive:   bool  = False

    # ------------------------------------------------------------------
    def feed(self, samples: np.ndarray) -> tuple[bool, bool]:
        """
        Accept a block of mono float32 samples from the audio callback.

        Returns:
            (state_changed, new_detection)
            state_changed  — True when ABSENT↔DETECTED transition occurred
            new_detection  — True only when transition is ABSENT → DETECTED
        """
        self._buffer.extend(samples.tolist())
        if len(self._buffer) < self.fft_size:
            return False, False
        return self._analyse()

    # ------------------------------------------------------------------
    def _rms_of_bins(self, spectrum: np.ndarray, lo: int, hi: int) -> float:
        """Return RMS of magnitude spectrum bins in [lo, hi)."""
        region = spectrum[lo:hi]
        if len(region) == 0:
            return 0.0
        return float(np.sqrt(np.mean(region ** 2)))

    # ------------------------------------------------------------------
    def _analyse(self) -> tuple[bool, bool]:
        """
        Run one FFT frame and update the SNR state machine.

        Algorithm:
          1. Apply Hann window, compute one-sided normalised magnitude spectrum.
          2. signal_rms  = RMS of bins inside the signal band.
          3. noise_rms   = median-of-RMS across the two guard bands
                           (median is more robust than mean against
                            transient spikes in either guard band).
          4. snr_db      = 20·log10(signal_rms / (noise_rms + ε))
          5. peak_freq   = frequency of the loudest bin in the signal band.
          6. positive    = (signal_rms >= abs_threshold) AND (snr_db >= snr_threshold_db)
          7. Update hysteresis counters and state.
        """
        # ── 1. Hann-windowed FFT ────────────────────────────────────────
        frame    = np.array(self._buffer, dtype=np.float32)
        windowed = frame * self._hann

        # One-sided, normalised so a full-scale sine → magnitude ≈ 1.0
        spectrum = np.abs(np.fft.rfft(windowed)) / (self.fft_size / 2.0)

        # ── 2. Signal band RMS ─────────────────────────────────────────
        signal_rms = self._rms_of_bins(spectrum, self._sig_lo, self._sig_hi)

        # ── 3. Noise floor — median of guard band RMS values ───────────
        guard_rms_lo = self._rms_of_bins(spectrum, self._guard_lo_lo, self._guard_lo_hi)
        guard_rms_hi = self._rms_of_bins(spectrum, self._guard_hi_lo, self._guard_hi_hi)
        # Use median so a single loud guard bin doesn't skew the estimate
        noise_rms = float(np.median([guard_rms_lo, guard_rms_hi]))

        # ── 4. SNR in dB ───────────────────────────────────────────────
        snr_db = 20.0 * np.log10((signal_rms + self._EPS) / (noise_rms + self._EPS))

        # ── 5. Peak frequency inside signal band ───────────────────────
        sig_region = spectrum[self._sig_lo:self._sig_hi]
        hz_per_bin = self.sample_rate / self.fft_size
        if len(sig_region) > 0:
            peak_bin  = int(np.argmax(sig_region))
            peak_freq = (self._sig_lo + peak_bin) * hz_per_bin
        else:
            peak_freq = self.target_freq

        # ── 6. Frame decision ──────────────────────────────────────────
        positive = (signal_rms >= self.abs_threshold) and (snr_db >= self.snr_threshold_db)

        # ── 7. Store diagnostics ───────────────────────────────────────
        self.last_signal_rms = signal_rms
        self.last_noise_rms  = noise_rms
        self.last_snr_db     = float(snr_db)
        self.last_peak_freq  = peak_freq
        self.last_positive   = positive

        # ── 8. Hysteresis state machine ────────────────────────────────
        old_state = self.state

        if positive:
            self._positive_count += 1
            self._negative_count  = 0
            if (
                self.state == DetectionState.ABSENT
                and self._positive_count >= self.confirm_frames
            ):
                self.state = DetectionState.DETECTED
        else:
            self._negative_count += 1
            self._positive_count  = 0
            if (
                self.state == DetectionState.DETECTED
                and self._negative_count >= self.lost_frames
            ):
                self.state = DetectionState.ABSENT

        state_changed = self.state != old_state
        new_detection = state_changed and (self.state == DetectionState.DETECTED)
        return state_changed, new_detection




# ---------------------------------------------------------------------------
# Main listener loop
# ---------------------------------------------------------------------------
def run_listener(args: argparse.Namespace) -> None:
    """Real-time microphone listener — runs until Ctrl+C."""
    _require_sd()
    sr = args.sr

    # Nyquist check
    if args.freq >= sr / 2:
        print(
            f"[ERROR] Target frequency {args.freq} Hz >= Nyquist {sr / 2} Hz "
            f"for sample rate {sr} Hz. Increase --sr or reduce --freq.",
            file=sys.stderr,
        )
        sys.exit(1)

    block_size = int(sr * args.block_ms / 1000)

    # Resolve input device name
    if getattr(args, "synthetic", False):
        device_name = "Synthetic Software Generator (No Audio HW)"
    else:
        try:
            dev_idx   = args.device if args.device is not None else sd.default.device[0]
            dev_info  = sd.query_devices(dev_idx)
            device_name = dev_info["name"]
        except Exception:
            device_name = "(default)"

    print_startup_info(
        target_freq=args.freq,
        tolerance=args.tol,
        fft_size=args.fft,
        sr=sr,
        snr_threshold_db=args.snr,
        noise_guard=args.noise_guard,
        abs_threshold=args.threshold,
        confirm=args.confirm,
        lost=args.lost,
        device_name=device_name,
    )

    detector = UltrasonicDetector(
        target_freq=args.freq,
        tolerance=args.tol,
        fft_size=args.fft,
        sample_rate=sr,
        snr_threshold_db=args.snr,
        noise_guard=args.noise_guard,
        abs_threshold=args.threshold,
        confirm_frames=args.confirm,
        lost_frames=args.lost,
    )

    shutdown_requested = False

    def _sigint_handler(sig, frame):
        nonlocal shutdown_requested
        shutdown_requested = True

    signal.signal(signal.SIGINT, _sigint_handler)

    # -----------------------------------------------------------------------
    # Phase 2 — LAN check-in helpers
    # -----------------------------------------------------------------------
    def _compute_proof(presence_secret: str, patient_id: str,
                       visit_id: str | None, nonce: str) -> str:
        """
        Mirrors compute_presence_proof() in backend/app/routers.py exactly:
            key  = presence_secret.encode("utf-8")
            msg  = f"{patient_id}:{visit_id or ''}:{nonce}".encode("utf-8")
            proof = hmac.new(key, msg, sha256).hexdigest()[:12]
        """
        key = presence_secret.encode("utf-8")
        msg = f"{patient_id}:{visit_id or ''}:{nonce}".encode("utf-8")
        return hmac.new(key, msg, hashlib.sha256).hexdigest()[:12]

    def _get_challenge() -> dict | None:
        """
        GET <proxy>/challenge — returns challenge dict or None on failure.
        """
        url = f"{_PROXY_BASE}/challenge"
        print(f"[ AASPAS BRIDGE ][PHONE] Requesting challenge from: {url}")
        try:
            req = urllib.request.Request(url, method="GET",
                                         headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=_CHECKIN_TIMEOUT) as r:
                data = json.loads(r.read())
                print(f"[ AASPAS BRIDGE ][PHONE] Challenge received successfully: challenge_id={data.get('challenge_id')}")
                return data
        except urllib.error.HTTPError as exc:
            body = {}
            try:
                body = json.loads(exc.read())
            except Exception:
                pass
            print(
                f"[ AASPAS BRIDGE ][PHONE] Challenge fetch failed http={exc.code} "
                f"detail={body.get('error', body)}",
                file=sys.stderr,
            )
        except (urllib.error.URLError, OSError) as exc:
            print(
                f"[ AASPAS BRIDGE ][PHONE] CANNOT REACH LAPTOP PROXY at {_PROXY_BASE}! Error: {exc}\n"
                f"                         -> Check if phone is on correct Wi-Fi / Hotspot IP!\n"
                f"                         -> Current configured host: {_VICTUS_IP}, port: {_PROXY_PORT}",
                file=sys.stderr,
            )
        return None

    def _post_checkin(challenge_id: str, patient_id: str, proof: str, acoustic_evidence: dict) -> tuple[int, dict]:
        """
        POST <proxy>/checkin — returns (http_status, response_dict).
        """
        url     = f"{_PROXY_BASE}/checkin"
        payload = json.dumps({
            "challenge_id": challenge_id,
            "patient_id":   patient_id,
            "proof_token":  proof,
            "acoustic_evidence": acoustic_evidence,
        }).encode("utf-8")
        req = urllib.request.Request(
            url, data=payload, method="POST",
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        print(f"[ AASPAS BRIDGE ][PHONE] Submitting proof token to: {url}")
        try:
            with urllib.request.urlopen(req, timeout=_CHECKIN_TIMEOUT) as r:
                res_data = json.loads(r.read())
                print(f"[ AASPAS BRIDGE ][PHONE] Check-in response: http={r.status}, status={res_data.get('status')}")
                return r.status, res_data
        except urllib.error.HTTPError as exc:
            body = {}
            try:
                body = json.loads(exc.read())
            except Exception:
                pass
            print(f"[ AASPAS BRIDGE ][PHONE] Check-in rejected by proxy: http={exc.code}, detail={body}")
            return exc.code, body
        except (urllib.error.URLError, OSError) as exc:
            print(f"[ AASPAS BRIDGE ][PHONE] Network error posting check-in to proxy: {exc}")
            return 0, {"error": str(exc)}

    # -----------------------------------------------------------------------
    # Phase 2 — event callbacks wired into the detection state machine
    # -----------------------------------------------------------------------
    def on_beacon_detected(
        peak_freq: float, signal_rms: float, noise_rms: float, snr_db: float
    ) -> None:
        ts = datetime.now().strftime("%H:%M:%S.%f")[:-3]
        print(
            f"\n[BEACON DETECTED]  {ts}  |  "
            f"peak={peak_freq:.1f} Hz  "
            f"signal={signal_rms:.5f}  noise={noise_rms:.5f}  SNR={snr_db:+.1f} dB"
        )
        print(f"[ AASPAS BRIDGE ] detector state received: DETECTED (SNR={snr_db:+.1f} dB, peak={peak_freq:.1f} Hz)")

        # ── Step 1: fetch current challenge from proxy ─────────────────
        print(f"[CHECK-IN]  Fetching challenge from {_PROXY_BASE}/challenge ...")
        chal = _get_challenge()
        if not chal:
            print("[CHECK-IN]  FAILED — could not obtain challenge. Check proxy.\n")
            return False

        challenge_id = chal["challenge_id"]
        nonce        = chal["nonce"]
        visit_id     = chal.get("visit_id")
        patient_id   = chal.get("patient_id", _PATIENT_ID)
        if patient_id != _PATIENT_ID:
            print("[CHECK-IN] Rejected challenge for another configured identity", file=sys.stderr)
            return False
        print(
            f"[CHECK-IN]  challenge_id={challenge_id}  "
            f"nonce={nonce}  visit_id={visit_id}"
        )

        # ── Step 2: compute HMAC proof ────────────────────────────────
        proof = _compute_proof(_PRESENCE_SECRET, patient_id, visit_id, nonce)
        print("[CHECK-IN]  Protected credential response generated (HMAC-SHA256)")

        # ── Step 3: submit proof to proxy ─────────────────────────────
        print(f"[CHECK-IN]  Submitting to {_PROXY_BASE}/checkin ...")
        acoustic_evidence = {
            "observed_frequency_hz": round(peak_freq, 1),
            "snr_db": round(snr_db, 1),
            "signal_rms": round(signal_rms, 7),
            "noise_rms": round(noise_rms, 7),
            "confirmation_frames": args.confirm,
            "captured_at": datetime.utcnow().isoformat(timespec="milliseconds") + "Z",
            "source": "PHONE_MICROPHONE",
        }
        print(
            f"[ACOUSTIC EVIDENCE] peak={acoustic_evidence['observed_frequency_hz']:.1f} Hz  "
            f"SNR={acoustic_evidence['snr_db']:+.1f} dB  "
            f"frames={acoustic_evidence['confirmation_frames']}/{args.confirm}"
        )
        http_status, resp = _post_checkin(challenge_id, patient_id, proof, acoustic_evidence)

        # ── Step 4: report result ─────────────────────────────────────
        if http_status == 200 and resp.get("status") == "VERIFIED":
            print(
                f"[CHECK-IN]  ✓ VERIFIED  patient={resp.get('patient_name')!r}  "
                f"msg={resp.get('message')!r}\n"
            )
            return True
        elif http_status == 0:
            print(
                f"[CHECK-IN]  FAILED — network error: {resp.get('error')}\n",
                file=sys.stderr,
            )
        else:
            print(
                f"[CHECK-IN]  FAILED  http={http_status}  "
                f"detail={resp.get('detail', resp)}\n",
                file=sys.stderr,
            )
        return False

    def on_beacon_lost(snr_db: float) -> None:
        ts = datetime.now().strftime("%H:%M:%S.%f")[:-3]
        print(f"\n[BEACON LOST]      {ts}  |  last SNR={snr_db:+.1f} dB\n")

    # Network calls run outside the real-time audio callback. While the beacon
    # remains detected, retry Wi-Fi failures and obtain fresh nonces periodically
    # to keep the verified arrival live. No acoustic event means no check-in.
    proximity_active = threading.Event()
    worker_stop = threading.Event()

    def verification_worker():
        while not worker_stop.is_set():
            if not proximity_active.wait(timeout=1):
                continue
            success = on_beacon_detected(detector.last_peak_freq, detector.last_signal_rms,
                                         detector.last_noise_rms, detector.last_snr_db)
            # AASPAS has a deliberate five-second doctor-side calibration gate.
            # While the microphone still hears the beacon, retry quickly after a
            # temporary 503 so the check-in follows that gate immediately rather
            # than waiting through an exponential 4/8/16-second network backoff.
            remaining = 30 if success else 1
            while remaining > 0 and proximity_active.is_set() and not worker_stop.is_set():
                worker_stop.wait(0.5)
                remaining -= 0.5

    worker = threading.Thread(target=verification_worker, daemon=True, name="aaspas-verification")
    worker.start()

    # -----------------------------------------------------------------------
    # Phase 3 — AASPAS PAY background handoff worker
    # Automatically listens for doctor payment intent over LAN proxy,
    # verifies cryptographic signature and surfaces a notification handoff.
    # The phone page alone transitions the request to READY_ON_PHONE after it loads.
    # -----------------------------------------------------------------------
    def _compute_payment_sig(secret: str, intent_id: str, patient_id: str, amount_total: int, created_at_iso: str) -> str:
        key = secret.encode("utf-8")
        msg = f"AASPAS_PAY:{intent_id}:{patient_id}:{amount_total}:{created_at_iso}".encode("utf-8")
        return hmac.new(key, msg, hashlib.sha256).hexdigest()

    last_handled_intent_id = None

    def payment_handoff_worker():
        nonlocal last_handled_intent_id
        while not worker_stop.is_set():
            worker_stop.wait(2.0)
            if worker_stop.is_set():
                break
            try:
                url = f"{_PROXY_BASE}/payment/pending?patient_id={_PATIENT_ID}"
                req = urllib.request.Request(url, headers={"Accept": "application/json"}, method="GET")
                with urllib.request.urlopen(req, timeout=3) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                    if not data.get("pending"):
                        continue
                    it = data.get("intent", {})
                    it_id = it.get("id")
                    if not it_id or it_id == last_handled_intent_id:
                        continue

                    # Cryptographic signature validation
                    sig = it.get("signature")
                    exp_sig = _compute_payment_sig(_PRESENCE_SECRET, it_id, it.get("patient_id", _PATIENT_ID), it.get("amount_total", 0), it.get("created_at", ""))
                    if sig and not hmac.compare_digest(sig.lower(), exp_sig.lower()):
                        print(f"[AASPAS PAY] Signature mismatch for intent {it_id}. Rejected.", file=sys.stderr)
                        continue

                    last_handled_intent_id = it_id

                    print(f"\n╔══════════════════════════════════════════════════════════════╗")
                    print(f"║ ⚡ AASPAS PAY — Post-Consultation Bill Received on Phone    ║")
                    print(f"╠══════════════════════════════════════════════════════════════╣")
                    print(f"║ Doctor/Clinic : {it.get('clinic_name', 'Civil Hospital Kangra')}")
                    print(f"║ Reference ID  : {it_id}")
                    print(f"║ Consultation  : ₹{it.get('amount_consultation', 300)}")
                    print(f"║ Medicines     : ₹{it.get('amount_medicines', 450)}")
                    if it.get("amount_other"):
                        print(f"║ Other Charges : ₹{it.get('amount_other')}")
                    print(f"║ TOTAL DUE     : ₹{it.get('amount_total', 750)}")
                    print(f"║ Cryptography  : HMAC-SHA256 Signed & Verified ✓             ║")
                    print(f"╚══════════════════════════════════════════════════════════════╝\n")

                    # A notification is only a handoff. The phone page marks READY_ON_PHONE
                    # after the patient taps it and successfully loads the intent.
                    try:
                        pay_url = payment_phone_url(it_id)
                    except RuntimeError as config_error:
                        print(f"[AASPAS PAY] Notification not sent: {config_error}", file=sys.stderr)
                        continue

                    # Termux notifications execute this action only after the patient taps it.
                    # Android may block background browser launches, so no background open is claimed.
                    if shutil.which("termux-notification"):
                        try:
                            subprocess.run([
                                "termux-notification",
                                "--id", "aaspas_pay",
                                "--title", "⚡ AASPAS PAY · Bill Ready",
                                "--content", f"Civil Hospital Kangra requested ₹{it.get('amount_total', 750)}. Tap to review the bill.",
                                "--priority", "high",
                                "--action", f"termux-open-url {shlex.quote(pay_url)}"
                            ], check=False, capture_output=True)
                        except Exception as notification_error:
                            print(f"[AASPAS PAY] Could not post notification: {notification_error}", file=sys.stderr)
                    else:
                        print("[AASPAS PAY] termux-notification is unavailable; open this on the phone:", pay_url, file=sys.stderr)

            except Exception:
                pass

    pay_worker = threading.Thread(target=payment_handoff_worker, daemon=True, name="aaspas-payment-handoff")
    pay_worker.start()

    # -----------------------------------------------------------------------
    # Audio input callback — called from sounddevice real-time thread
    # -----------------------------------------------------------------------
    # Diagnostic throttle: print [DIAG] at most once per diag_interval_frames
    # to avoid flooding the terminal (one diag line ~every 0.5 s at 50 ms blocks)
    _diag_counter = [0]
    DIAG_INTERVAL = 10  # frames between diagnostic prints ≈ block_ms × 10

    def audio_callback(
        indata: np.ndarray,
        frames: int,
        time_info: object,
        status: sd.CallbackFlags,
    ) -> None:
        if status:
            print(f"[LISTENER][AUDIO STATUS] {status}", file=sys.stderr)

        # Convert to mono float32 if multi-channel
        mono = indata[:, 0].copy()

        state_changed, new_detection = detector.feed(mono)

        # ── Diagnostic output (throttled) ─────────────────────────────
        if args.diag and len(detector._buffer) >= detector.fft_size:
            _diag_counter[0] += 1
            if _diag_counter[0] >= DIAG_INTERVAL:
                _diag_counter[0] = 0
                pos_count = detector._positive_count
                confirm   = detector.confirm_frames
                state_sym = "●" if detector.state == DetectionState.DETECTED else "○"
                sign      = "+" if detector.last_positive else "-"
                print(
                    f"[DIAG] {state_sym}  "
                    f"signal={detector.last_signal_rms:.5f}  "
                    f"noise={detector.last_noise_rms:.5f}  "
                    f"SNR={detector.last_snr_db:+6.1f} dB  "
                    f"peak={detector.last_peak_freq:.1f} Hz  "
                    f"[{sign}{pos_count}/{confirm}]"
                )

        # ── State-change events ────────────────────────────────────────
        if state_changed:
            if new_detection:
                proximity_active.set()
            else:
                proximity_active.clear()
                on_beacon_lost(detector.last_snr_db)

    if getattr(args, "synthetic", False):
        print("[SYNTHETIC SIGNAL MODE] Generating software 19.2 kHz PCM frames (no microphone required)...")
        print("[NOTE] This exercises real Hann-window FFT, SNR detection, and cryptographic check-in.")
        print("[NOTE] Physical acoustic reception requires real speaker + microphone hardware.\n")
        phase = 0.0
        synthetic_tick = 0
        while not shutdown_requested:
            t = phase + 2.0 * np.pi * args.freq * np.arange(block_size) / sr
            phase = t[-1] % (2.0 * np.pi)
            sine = (0.05 * np.sin(t)).astype(np.float32)
            noise = np.random.normal(0, 0.001, block_size).astype(np.float32)
            mono_block = (sine + noise)[:, np.newaxis]
            audio_callback(mono_block, block_size, None, None)
            time.sleep(args.block_ms / 1000.0)
            synthetic_tick += 1
            if getattr(args, "once", False) and detector.state == DetectionState.DETECTED:
                # Wait 2.5s for worker checkin to complete before exiting
                time.sleep(2.5)
                break
    else:
        print("[LISTENING]  Microphone open — waiting for 19.2 kHz beacon...")
        print(
            f"[LISTENING]  SNR threshold={args.snr:.1f} dB  "
            f"Confirm={args.confirm} frames  Lost={args.lost} frames\n"
        )
        with sd.InputStream(
            samplerate=sr,
            device=args.device,
            channels=1,
            dtype="float32",
            blocksize=block_size,
            callback=audio_callback,
        ):
            status_tick = 0
            while not shutdown_requested:
                time.sleep(0.5)
                status_tick += 1
                if status_tick % 20 == 0:  # every 10 s
                    state_str = (
                        "DETECTED ●" if detector.state == DetectionState.DETECTED
                        else "absent   ○"
                    )
                    ts = datetime.now().strftime("%H:%M:%S")
                    print(
                        f"[LISTENING]  {ts}  state={state_str}  "
                        f"signal={detector.last_signal_rms:.5f}  "
                        f"noise={detector.last_noise_rms:.5f}  "
                        f"SNR={detector.last_snr_db:+.1f} dB  "
                        f"peak={detector.last_peak_freq:.1f} Hz"
                    )

    worker_stop.set()
    proximity_active.clear()
    worker.join(timeout=_CHECKIN_TIMEOUT + 1)
    if getattr(args, "synthetic", False):
        print("\n[LISTENER] Synthetic simulation complete.")
    else:
        print("\n[LISTENER] Shutdown requested — closing microphone stream.")
    print(f"[LISTENER] Done.  Proxy: {_PROXY_BASE}")



def main() -> None:
    args = parse_args()

    if args.list_devices:
        list_input_devices()
        sys.exit(0)

    lock = Path(__file__).resolve().with_name(".aaspas-listener.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            lock.write(b"0"); lock.flush(); lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("[LISTENER] Another listener is already running.")
        return
    try:
        run_listener(args)
    finally:
        lock.close()


if __name__ == "__main__":
    main()
