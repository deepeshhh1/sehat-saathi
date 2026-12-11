"""
ultrasonic_beacon.py — Sehat Saathi Phase 1: Ultrasonic Near-Field Presence Detection
======================================================================================
Run on the hospital Victus laptop.

Continuously emits a 19.2 kHz sine-wave beacon through the laptop speaker.
The Narzo 50A runs patient_listener.py and detects this tone via microphone FFT.

Phase 2 (NOT YET IMPLEMENTED) will add:
  - LAN authentication handshake with the FastAPI backend
  - Patient identity binding
  - HMAC challenge-response over the acoustic + LAN channel

Usage:
    python ultrasonic_beacon.py [--freq 19200] [--sr 48000] [--amp 0.6]

Controls:
    Ctrl+C — clean shutdown
"""
from __future__ import annotations


import argparse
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

# ---------------------------------------------------------------------------
# Default configuration — override via CLI flags
# ---------------------------------------------------------------------------
DEFAULT_FREQUENCY_HZ: float = 19_200.0   # 19.2 kHz  (near-ultrasonic)
DEFAULT_SAMPLE_RATE: int    = 48_000      # 48 kHz is standard for most laptop audio HW
DEFAULT_AMPLITUDE: float    = 0.6        # 0.0–1.0 (0.6 is a safe starting point)
DEFAULT_BLOCK_DURATION_MS: int = 50      # internal audio block size in milliseconds


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Sehat Saathi — Ultrasonic Presence Beacon (Phase 1)",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    p.add_argument(
        "--freq", type=float, default=DEFAULT_FREQUENCY_HZ,
        metavar="HZ",
        help="Beacon frequency in Hz (19200 recommended; keep >=18000 for near-ultrasonic)",
    )
    p.add_argument(
        "--sr", type=int, default=DEFAULT_SAMPLE_RATE,
        metavar="RATE",
        help="Audio output sample rate in Hz (must be >= 2× --freq for Nyquist)",
    )
    p.add_argument(
        "--amp", type=float, default=DEFAULT_AMPLITUDE,
        metavar="AMP",
        help="Beacon amplitude 0.0–1.0 (0.6 is safe; do not exceed 1.0)",
    )
    p.add_argument(
        "--block-ms", type=int, default=DEFAULT_BLOCK_DURATION_MS,
        metavar="MS",
        help="Internal audio block duration in milliseconds",
    )
    p.add_argument(
        "--device", type=int, default=None,
        metavar="ID",
        help="Output device index (omit to use system default). Use --list-devices to discover.",
    )
    p.add_argument(
        "--list-devices", action="store_true",
        help="List all audio output devices and exit",
    )
    return p.parse_args()


def list_output_devices() -> None:
    """Print all audio devices that support output channels."""
    _require_sd()
    print("\n=== Available Audio Output Devices ===")
    devices = sd.query_devices()
    for i, d in enumerate(devices):
        if d["max_output_channels"] > 0:
            print(
                f"  [{i:2d}] {d['name']!r:40s}  "
                f"channels={d['max_output_channels']}  "
                f"default_sr={int(d['default_samplerate'])} Hz"
            )
    default_out = sd.default.device[1]
    print(f"\n  Default output device index: {default_out}")
    print()


def print_startup_info(freq: float, sr: int, amp: float, device_name: str) -> None:
    nyquist = sr / 2
    print()
    print("╔══════════════════════════════════════════════════════════════╗")
    print("║      Sehat Saathi — Ultrasonic Presence Beacon  Phase 1     ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print(f"║  Beacon frequency : {freq:>10.1f} Hz                           ║")
    print(f"║  Sample rate      : {sr:>10d} Hz  (Nyquist limit: {nyquist:.0f} Hz)  ║")
    print(f"║  Amplitude        : {amp:>10.3f}                                ║")
    print(f"║  Output device    : {device_name[:38]:<38s}  ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print("║  NOTE: 19.2 kHz is inaudible to most adults (20 kHz limit)  ║")
    print("║  Children & dogs may hear it. Keep session duration short.  ║")
    print("╠══════════════════════════════════════════════════════════════╣")
    print("║  Run patient_listener.py on the Narzo 50A (Termux/Python)   ║")
    print("║  Press Ctrl+C to stop the beacon cleanly.                   ║")
    print("╚══════════════════════════════════════════════════════════════╝")
    print()
    # Sanity checks
    if freq >= nyquist:
        print(f"[WARNING] Frequency {freq} Hz exceeds Nyquist limit {nyquist} Hz for "
              f"sample rate {sr} Hz! Increase --sr or reduce --freq.")
    if amp > 1.0:
        print("[WARNING] Amplitude > 1.0 will clip the signal! Clamping to 1.0.")
    if freq < 18_000:
        print(f"[WARNING] {freq} Hz is in the audible range for many people. "
              "Consider using >=18000 Hz for ultrasonic operation.")


class SineBeacon:
    """
    Stateless, phase-continuous sine-wave generator.

    sounddevice calls the callback in real-time with the number of frames
    required. We track phase across calls so there are no discontinuities.
    """

    def __init__(self, frequency: float, sample_rate: int, amplitude: float) -> None:
        self.frequency   = frequency
        self.sample_rate = sample_rate
        self.amplitude   = min(1.0, max(0.0, amplitude))  # clamp safely
        self._phase      = 0.0  # current phase in radians
        self._cue_phase = 0.0
        self._cue_frequency = 1046.5
        self._cue_amplitude = 0.16
        self._cue_frames_remaining = 0

    def queue_audible_cue(self, duration_seconds: float = 0.32) -> None:
        """Add a short audible proof-of-output cue without stopping the beacon."""
        self._cue_frames_remaining = max(1, int(self.sample_rate * duration_seconds))

    def callback(
        self,
        outdata: np.ndarray,
        frames: int,
        time_info: object,
        status: sd.CallbackFlags,
    ) -> None:
        """sounddevice output callback — called from a real-time audio thread."""
        if status:
            # Log underruns / overruns to stderr; do not crash
            print(f"[BEACON][AUDIO STATUS] {status}", file=sys.stderr)

        # Build phase array for this block
        t = (
            self._phase
            + 2.0 * np.pi * self.frequency
            * np.arange(frames) / self.sample_rate
        )
        # Advance by the whole buffer so consecutive callbacks remain continuous.
        self._phase = (self._phase + 2.0 * np.pi * self.frequency * frames / self.sample_rate) % (2.0 * np.pi)

        wave = self.amplitude * np.sin(t).astype(np.float32)

        # 19.2 kHz is intentionally not audible on many laptop speakers. A
        # brief 1 kHz cue proves that this exact output stream reached the
        # selected speaker; the ultrasonic carrier remains present underneath.
        cue_frames = min(frames, self._cue_frames_remaining)
        if cue_frames:
            cue_t = self._cue_phase + 2.0 * np.pi * self._cue_frequency * np.arange(cue_frames) / self.sample_rate
            cue = self._cue_amplitude * np.sin(cue_t).astype(np.float32)
            wave[:cue_frames] += cue
            self._cue_phase = (self._cue_phase + 2.0 * np.pi * self._cue_frequency * cue_frames / self.sample_rate) % (2.0 * np.pi)
            self._cue_frames_remaining -= cue_frames

        # Write to all output channels
        if outdata.shape[1] == 1:
            outdata[:, 0] = wave
        else:
            # Stereo / multi-channel: broadcast the same sine to every channel
            outdata[:] = wave[:, np.newaxis]


class AudioDeviceUnavailableError(RuntimeError):
    """Raised when the specified or required audio output device cannot be found or opened."""
    pass


def resolve_output_device(device_spec: str | int | None = None) -> tuple[int, str]:
    _require_sd()
    """
    Resolve audio output device index and name.
    Supports index (int), string representation of index, or substring name match.
    Raises AudioDeviceUnavailableError if the device is not found or has no output channels.
    """
    devices = sd.query_devices()
    if device_spec is None:
        idx = sd.default.device[1]
        if idx is None or idx < 0 or idx >= len(devices):
            raise AudioDeviceUnavailableError("No default audio output device available on this system.")
        info = devices[idx]
        if info.get("max_output_channels", 0) <= 0:
            raise AudioDeviceUnavailableError(f"Default audio device {idx} ({info.get('name')}) has 0 output channels.")
        return idx, info.get("name", "Default Output")

    # If spec is an integer or numeric string
    if isinstance(device_spec, int) or (isinstance(device_spec, str) and device_spec.strip().isdigit()):
        idx = int(device_spec)
        if idx < 0 or idx >= len(devices):
            raise AudioDeviceUnavailableError(f"Audio device index {idx} out of range (0-{len(devices)-1}).")
        info = devices[idx]
        if info.get("max_output_channels", 0) <= 0:
            raise AudioDeviceUnavailableError(f"Audio device index {idx} ({info.get('name')}) has 0 output channels.")
        return idx, info.get("name", f"Device #{idx}")

    # Substring name search
    name_query = str(device_spec).strip().lower()
    for idx, d in enumerate(devices):
        if d.get("max_output_channels", 0) > 0 and name_query in d.get("name", "").lower():
            return idx, d.get("name", f"Device #{idx}")

    raise AudioDeviceUnavailableError(f"No audio output device matching '{device_spec}' found on this system.")


class BeaconController:
    """
    Thread-safe programmatic controller for the ultrasonic beacon.
    Allows Windows Presence Agent and CLI to start and stop the 19.2 kHz sine wave.
    """

    def __init__(self) -> None:
        import threading
        self._lock = threading.Lock()
        self._stream: sd.OutputStream | None = None
        self._beacon: SineBeacon | None = None
        self._active: bool = False
        self._info: dict = {
            "active": False,
            "frequency": DEFAULT_FREQUENCY_HZ,
            "sample_rate": DEFAULT_SAMPLE_RATE,
            "amplitude": DEFAULT_AMPLITUDE,
            "device_index": None,
            "device_name": None,
            "started_at": None,
        }

    def is_active(self) -> bool:
        with self._lock:
            return self._refresh_stream_state_locked()

    def get_status(self) -> dict:
        with self._lock:
            self._refresh_stream_state_locked()
            return dict(self._info)

    def play_status_cue(self) -> bool:
        """Play a short audible cue through the already-active beacon stream."""
        with self._lock:
            if not self._refresh_stream_state_locked() or self._beacon is None:
                return False
            self._beacon.queue_audible_cue()
            return True

    def _refresh_stream_state_locked(self) -> bool:
        """Reconcile cached state with the PortAudio stream before lifecycle checks."""
        stream_is_live = False
        if self._stream is not None:
            try:
                stream_is_live = bool(self._stream.active)
            except Exception:
                stream_is_live = False
        if self._active and stream_is_live:
            return True
        if self._stream is not None:
            try:
                self._stream.close()
            except Exception:
                pass
        self._stream = None
        self._beacon = None
        self._active = False
        self._info["active"] = False
        self._info["started_at"] = None
        return False

    def start(
        self,
        device: str | int | None = None,
        frequency: float = DEFAULT_FREQUENCY_HZ,
        sample_rate: int = DEFAULT_SAMPLE_RATE,
        amplitude: float = DEFAULT_AMPLITUDE,
        block_ms: int = DEFAULT_BLOCK_DURATION_MS,
    ) -> dict:
        """
        Start the ultrasonic beacon stream.
        Raises AudioDeviceUnavailableError or ValueError on invalid parameters.
        """
        _require_sd()
        with self._lock:
            if self._refresh_stream_state_locked():
                return dict(self._info)

            # Nyquist validation
            if frequency >= sample_rate / 2:
                raise ValueError(
                    f"Frequency {frequency} Hz >= Nyquist limit {sample_rate / 2} Hz for sample rate {sample_rate} Hz."
                )

            dev_idx, dev_name = resolve_output_device(device)
            block_size = int(sample_rate * block_ms / 1000)

            self._beacon = SineBeacon(frequency, sample_rate, amplitude)
            try:
                self._stream = sd.OutputStream(
                    samplerate=sample_rate,
                    device=dev_idx,
                    channels=1,
                    dtype="float32",
                    blocksize=block_size,
                    callback=self._beacon.callback,
                )
                self._stream.start()
            except Exception as exc:
                self._stream = None
                self._beacon = None
                self._active = False
                raise AudioDeviceUnavailableError(f"Failed to open audio stream on device {dev_idx} ({dev_name}): {exc}") from exc

            self._active = True
            self._info = {
                "active": True,
                "frequency": frequency,
                "sample_rate": sample_rate,
                "amplitude": amplitude,
                "device_index": dev_idx,
                "device_name": dev_name,
                "started_at": time.time(),
            }
            return dict(self._info)

    def stop(self) -> bool:
        """Stop the ultrasonic beacon stream cleanly."""
        with self._lock:
            if not self._refresh_stream_state_locked():
                return False

            try:
                self._stream.stop()
                self._stream.close()
            except Exception as exc:
                print(f"[BEACON][WARNING] Error closing audio stream: {exc}", file=sys.stderr)
            finally:
                self._stream = None
                self._beacon = None
                self._active = False
                self._info["active"] = False
                self._info["started_at"] = None
            return True


# Global shared controller instance
beacon_controller = BeaconController()


def run_beacon(args: argparse.Namespace) -> None:
    """Main beacon loop — runs until Ctrl+C."""
    dev_idx, dev_name = resolve_output_device(args.device)
    print_startup_info(args.freq, args.sr, args.amp, dev_name)

    # Graceful Ctrl+C handler
    shutdown_requested = False

    def _sigint_handler(sig, frame):
        nonlocal shutdown_requested
        shutdown_requested = True

    signal.signal(signal.SIGINT, _sigint_handler)

    print("[BEACON] Starting continuous 19.2 kHz emission via BeaconController...")
    print("[BEACON] Ctrl+C to stop.\n")

    beacon_controller.start(
        device=args.device,
        frequency=args.freq,
        sample_rate=args.sr,
        amplitude=args.amp,
        block_ms=args.block_ms,
    )

    tick = 0
    try:
        while not shutdown_requested:
            time.sleep(0.5)
            tick += 1
            if tick % 10 == 0:  # status line every 5 s
                elapsed = tick * 0.5
                print(
                    f"[BEACON] Running  {elapsed:6.0f}s  |  "
                    f"{args.freq:.0f} Hz  amp={args.amp:.2f}  device={dev_name[:25]}"
                )
    finally:
        print("\n[BEACON] Shutdown requested — stopping audio stream cleanly.")
        beacon_controller.stop()
        print("[BEACON] Stream stopped.")


def main() -> None:
    args = parse_args()

    if args.list_devices:
        list_output_devices()
        sys.exit(0)

    run_beacon(args)


if __name__ == "__main__":
    main()
