/*
 * presence-status.js — Sehat Saathi: Doctor Overview Presence Polling
 * ====================================================================
 * Polls GET /api/presence/status?patient_id=p-ramesh every second while
 * the Doctor Overview page is open.  On state change, calls a registered
 * listener so app.js can re-render only the presence banner — no full
 * page reload, no layout change.
 *
 * This module is purely additive.  It does not touch:
 *   - presence.js  (acoustic FSK challenge-response)
 *   - proxy_server.py / patient_listener.py (physical acoustic flow)
 *   - any existing route, consultation, or patient workflow
 *
 * Exports (on window.SehatSaathiPresenceStatus):
 *   start(patientId)   — begin polling; idempotent
 *   stop()             — stop polling; called on route change
 *   onUpdate(fn)       — register a callback fn(statusObj) on every change
 *   last()             — returns the most recent status object or null
 */
(() => {
  "use strict";

  const POLL_INTERVAL_MS  = 1000;   // 1-second polling
  let PATIENT_ID        = "p-ramesh";

  let _timer      = null;
  let _listener   = null;
  let _sessionListener = null;
  let _last       = null;
  let _demoMode   = false;   // set from backend session/status responses
  let _pollGeneration = 0;
  let _inFlightGeneration = null;
  let _lastKey    = "";   // stringified "present+visit_id" — avoids needless re-renders
  let _countdownDeadline = null;  // epoch ms of check-in expiry (server expires_at)
  let _countdownTimer = null;

  // Live 1s countdown driven by the backend expiry timestamp. Polls
  // re-sync the deadline from expires_at (a fixed server deadline), so
  // the display ticks down smoothly and never resets to full.
  function _syncCountdown(status) {
    if (!status?.present) { _countdownDeadline = null; return; }
    let deadline = null;
    if (status.expires_at) {
      const parsed = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(status.expires_at) ? status.expires_at : `${status.expires_at}Z`);
      if (!Number.isNaN(parsed)) deadline = parsed;
    }
    if (deadline === null && status.expires_in_seconds != null) {
      deadline = Date.now() + Math.max(0, status.expires_in_seconds) * 1000;
    }
    if (deadline !== null) _countdownDeadline = deadline;
  }

  function _tickCountdown() {
    const el = document.querySelector("[data-presence-countdown]");
    if (!el || _countdownDeadline === null) return;
    el.textContent = formatCountdown((_countdownDeadline - Date.now()) / 1000);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  function _api() {
    return window.SehatSaathiAPI;
  }

  function _changeKey(s) {
    if (!s) return "";
    const dimStates = s.dimensions ? `${s.dimensions.device_presence?.state}|${s.dimensions.crypto_verification?.state}|${s.dimensions.patient_identity?.state}|${s.dimensions.visit_consent?.state}` : "";
    return `${s.present}|${s.is_simulated ? "sim" : "real"}|${s.demo_mode ? "demo" : ""}|${s.stage || ""}|${s.trust_state || ""}|${dimStates}|${s.visit_id || ""}|${s.expires_in_seconds > 0 ? "live" : "exp"}|${s.acoustic_evidence?.captured_at || ""}`;
  }

  async function _poll() {
    const api = _api();
    if (!api || !api.session?.token) return;   // not logged in — skip silently
    const patientId = PATIENT_ID;
    const generation = _pollGeneration;
    if (_inFlightGeneration === generation) return;
    _inFlightGeneration = generation;
    try {
      const status = await api.request(
        `/presence/status?patient_id=${encodeURIComponent(patientId)}`
      );
      if (generation !== _pollGeneration) return;
      _syncCountdown(status);
      _tickCountdown();
      const oldStage = _last?.stage || (_last?.present ? "VERIFIED" : "WAITING");
      const newStage = status.stage || (status.present ? "VERIFIED" : "WAITING");
      if (oldStage !== newStage) {
        console.log("[ AASPAS BRIDGE ] frontend state transition:", oldStage, "->", newStage);
      }
      if (typeof status.demo_mode === "boolean") _demoMode = status.demo_mode;
      _last = status;
      const key = _changeKey(status);
      if (key !== _lastKey) {
        _lastKey = key;
        console.log("[ AASPAS BRIDGE ] event dispatched:", key);
        if (typeof _listener === "function") {
          try { _listener(status); } catch (e) { /* renderer error — don't crash poller */ }
        }
      }
    } catch (err) {
      if (generation !== _pollGeneration) return;
      const isForbidden = err && (err.status === 403 || String(err).includes("403"));
      _last = {
        present: false,
        patient_id: PATIENT_ID,
        stage: isForbidden ? "ACCESS_DENIED" : "WAITING",
        trust_state: isForbidden ? "ACCESS_DENIED" : "NO_DEVICE_DETECTED",
        connection_lost: !isForbidden,
        access_denied: isForbidden,
        dimensions: isForbidden ? {
          device_presence: { state: "ACCESS_DENIED", label: "Device Presence", timestamp: null, detail: "Access to this patient is restricted or unauthorized" },
          crypto_verification: { state: "CRYPTOGRAPHIC_PROOF_FAILED", label: "Cryptographic Proof", timestamp: null, detail: "Access denied by security gateway" },
          patient_identity: { state: "PATIENT_IDENTITY_PENDING", label: "Patient Identity Assurance", timestamp: null, detail: "Unauthorized patient access" },
          visit_consent: { state: "CONSENT_PENDING", label: "Visit Consent", timestamp: null, detail: "Access restricted" }
        } : undefined
      };
      const key = _changeKey(_last);
      if (key !== _lastKey) {
        _lastKey = key;
        console.log("[ AASPAS BRIDGE ] event dispatched:", key);
        _listener?.(_last);
      }
    } finally {
      if (_inFlightGeneration === generation) _inFlightGeneration = null;
    }
  }

  // ── Public API ────────────────────────────────────────────────────────────

  function start(patientId = "p-ramesh") {
    if (patientId !== PATIENT_ID) { stop(); PATIENT_ID = patientId; }
    if (_timer) return;           // already polling
    _poll();                      // immediate first call
    _timer = setInterval(_poll, POLL_INTERVAL_MS);
    if (!_countdownTimer) _countdownTimer = setInterval(_tickCountdown, 1000);
  }

  function formatCountdown(seconds) {
    const remaining = Math.max(0, Math.ceil(seconds || 0));
    return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  }

  function onUpdate(fn) {
    _listener = fn;
  }

  function last() {
    return _last;
  }

  function stop() {
    _pollGeneration++;
    _countdownDeadline = null;
    if (_countdownTimer) {
      clearInterval(_countdownTimer);
      _countdownTimer = null;
    }
    if (_timer) {
      clearInterval(_timer);
      _timer = null;
    }
    _lastKey = "";
    _last = null;
  }

  // ── Doctor OPD Presence Session Management (Phase 3) ──────────────────────
  const HEARTBEAT_INTERVAL_MS = 5000;   // 5s periodic heartbeat (backend timeout is 15s)
  let _heartbeatTimer     = null;
  let _doctorSession      = null;
  let _initPollTimer = null;
  let _ensureSessionPromise = null;
  let _startSessionPromise = null;

  function _notifySession(session) {
    if (session && typeof session.demo_mode === "boolean") _demoMode = session.demo_mode;
    _doctorSession = session;
    if (["ACTIVE", "INITIALIZING", "DEGRADED"].includes(session?.status) && !_heartbeatTimer) {
      _heartbeatTimer = setInterval(heartbeatDoctorSession, HEARTBEAT_INTERVAL_MS);
    }
    if (session && session.status === "INITIALIZING") {
      if (!_initPollTimer) {
        _initPollTimer = setInterval(async () => {
          const s = await fetchDoctorSessionStatus();
          if (s && s.status !== "INITIALIZING") {
            clearInterval(_initPollTimer);
            _initPollTimer = null;
          }
        }, 1000);
      }
    } else {
      if (_initPollTimer) {
        clearInterval(_initPollTimer);
        _initPollTimer = null;
      }
    }
    if (typeof _sessionListener === "function") {
      try { _sessionListener(session); } catch (e) { /* listener error */ }
    }
  }

  async function fetchDoctorSessionStatus() {
    const api = _api();
    if (!api || !api.session?.token) return null;
    try {
      const resp = await api.request("/presence/session/status");
      _notifySession(resp);
      return resp;
    } catch (_) {
      return null;
    }
  }

  function ensureDoctorSession() {
    if (_ensureSessionPromise) return _ensureSessionPromise;
    const api = _api();
    if (!api || !api.session?.token) return Promise.reject(new Error("Doctor sign-in is required."));
    _ensureSessionPromise = api.request("/presence/session/status").then(session => {
      _notifySession(session);
      if (session.status === "OFF") return startDoctorSession();
      if (session.status === "DEGRADED") return heartbeatDoctorSession();
      return session;
    }).finally(() => {
      _ensureSessionPromise = null;
    });
    return _ensureSessionPromise;
  }

  function startDoctorSession(deviceId) {
    if (_doctorSession && ["INITIALIZING", "ACTIVE"].includes(_doctorSession.status)) {
      return Promise.resolve(_doctorSession);
    }
    if (_startSessionPromise) return _startSessionPromise;
    const api = _api();
    if (!api || !api.session?.token) return null;
    const payload = deviceId ? JSON.stringify({ device_id: deviceId }) : undefined;
    _startSessionPromise = api.request("/presence/session/start", {
        method: "POST",
        body: payload,
      }).then(resp => {
      _notifySession(resp);


      return resp;
    }).catch(err => {
      console.warn("Failed to start OPD presence session:", err);
      return null;
    }).finally(() => {
      _startSessionPromise = null;
    });
    return _startSessionPromise;
  }

  async function heartbeatDoctorSession() {
    const api = _api();
    if (!api || api.session?.user?.role !== "DOCTOR") return null;
    try {
      const resp = await api.request("/presence/session/heartbeat", { method: "POST" });
      _notifySession(resp);
      return resp;
    } catch (err) {
      console.warn("OPD presence session heartbeat failed:", err);
      return null;
    }
  }

  async function stopDoctorSession() {
    if (_heartbeatTimer) {
      clearInterval(_heartbeatTimer);
      _heartbeatTimer = null;
    }
    const api = _api();
    if (!api || !api.session?.token) {
      _notifySession({ status: "OFF", message: "Presence session OFF." });
      return null;
    }
    try {
      const resp = await api.request("/presence/session/stop", { method: "POST" });
      _notifySession(resp);
      return resp;
    } catch (_) {
      _notifySession({ status: "OFF", message: "Presence session OFF." });
      return null;
    }
  }

  function getDoctorSession() {
    return _doctorSession;
  }

  function onDoctorSessionUpdate(fn) {
    _sessionListener = fn;
  }

  // Note: Tab unloads no longer abruptly terminate the OPD presence session.
  // The backend automatically degrades/expires inactive sessions via heartbeat timeout (15s),
  // and explicit doctor logout or toggle button cleanly stops the session.

  // ── AASPAS Medical Radar Lifecycle Controller ──────────────────────────────
  let _activeRadar = null;

  class AASPASRadarController {
    constructor(containerId, options = {}) {
      this.containerId = containerId;
      this.sweepDuration = 10000; // 10s continuous sweep
      this.resetInterval = 20000; // 20s (2 full sweeps) reset
      this.onReset = options.onReset || null;
      this.timer = null;
      this.elapsed = 0;
      this.isDestroyed = false;
      this.audioCtx = null;
    }

    start() {
      if (this.timer) return;
      this.elapsed = 0;
      this.timer = setInterval(() => {
        if (this.isDestroyed) return;
        this.elapsed += 1000;
        if (this.elapsed >= this.resetInterval) {
          this.elapsed = 0;
          this.triggerNoDetectionReset();
        }
      }, 1000);
    }

    triggerNoDetectionReset() {
      // Visual status only; no browser audio in this product.
      const statusEl = document.getElementById("aaspas-radar-status-text");
      if (statusEl) {
        statusEl.textContent = "No arrival detected";
        statusEl.style.color = "var(--sutra-warning)";
        setTimeout(() => {
          if (!this.isDestroyed && statusEl) {
            statusEl.textContent = "Searching for nearby arrival...";
            statusEl.style.color = "var(--sutra-brand-teal)";
          }
        }, 2400);
      }
      if (typeof this.onReset === "function") {
        this.onReset();
      }
    }

    destroy() {
      this.isDestroyed = true;
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      if (this.audioCtx) {
        try { this.audioCtx.close(); } catch (_) {}
        this.audioCtx = null;
      }
    }
  }

  function getRadarController(containerId, options) {
    if (_activeRadar) {
      _activeRadar.destroy();
      _activeRadar = null;
    }
    _activeRadar = new AASPASRadarController(containerId, options);
    return _activeRadar;
  }

  function stopRadar() {
    if (_activeRadar) {
      _activeRadar.destroy();
      _activeRadar = null;
    }
  }

  function injectPresenceStatus(status) {
    if (status.patient_id === PATIENT_ID) _pollGeneration++;
    _syncCountdown(status);
    _last = status;
    const key = _changeKey(status);
    _lastKey = key;
    if (typeof _listener === "function") {
      try { _listener(status); } catch (_) {}
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && _heartbeatTimer) heartbeatDoctorSession();
  });

  window.SehatSaathiPresenceStatus = Object.freeze({
    formatCountdown,
    demoMode: () => _demoMode,
    start,
    stop,
    onUpdate,
    last,
    injectPresenceStatus,
    startDoctorSession,
    ensureDoctorSession,
    stopDoctorSession,
    heartbeatDoctorSession,
    getDoctorSession,
    fetchDoctorSessionStatus,
    onDoctorSessionUpdate,
    getRadarController,
    stopRadar
  });
})();
