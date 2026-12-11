/**
 * aaspas-pay.js — AASPAS PAY: Phone-First Outpatient Payment Experience
 * =====================================================================
 * Core Principles:
 *   - The doctor laptop is strictly a display terminal for billing.
 *   - The doctor selects/adjusts bill components and clicks "⚡ Request Payment".
 *   - The doctor screen changes to "Waiting for patient phone..." and does NOT enter any UPI PIN.
 *   - The payment intent is securely handed off to the patient's phone.
 *   - The patient phone is the ONLY device where:
 *       • payment request appears
 *       • patient reviews bill
 *       • patient confirms payment (UPI PIN simulation)
 *       • payment authorization occurs
 *       • final receipt is shown
 *   - The doctor laptop automatically updates in real time without page refresh:
 *       WAITING FOR PATIENT -> PHONE READY -> PATIENT CONFIRMING -> PROCESSING -> ✓ PAYMENT RECEIVED
 */
(() => {
  "use strict";

  const DEFAULT_CONSULTATION_FEE = 300;
  const DEFAULT_MEDICINES_FEE = 450;
  const DEFAULT_TOTAL = 750;

  let _activeIntent = null;
  let _pollInterval = null;
  let _subscribers = [];
  let _countdownTimerId = null;
  const _offlineSyncingIntentIds = new Set();

  function api() {
    return window.SehatSaathiAPI;
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function formatCountdown(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  // ── 5 Canonical Workflow Stages ───────────────────────────────────────────
  const WORKFLOW_STAGES = [
    { key: "WAITING_FOR_PHONE", label: "WAITING FOR PATIENT", sub: "Waiting for patient phone..." },
    { key: "READY_ON_PHONE",    label: "PHONE READY",         sub: "Bill ready on patient phone..." },
    { key: "CONFIRMING",        label: "PATIENT CONFIRMING",  sub: "Patient confirming payment on phone..." },
    { key: "PROCESSING",        label: "DEMO RECORDING",      sub: "Recording simulated authorization..." },
    { key: "SIMULATED",         label: "SIMULATION RECORDED", sub: "Demo authorization recorded; no funds moved" }
  ];

  function _getStageIndex(stage) {
    if (!stage || stage === "CREATED" || stage === "WAITING_FOR_PHONE") return 0;
    if (stage === "READY_ON_PHONE") return 1;
    if (stage === "CONFIRMING") return 2;
    if (stage === "PROCESSING") return 3;
    if (stage === "PAID" || stage === "SIMULATED") return 4;
    return 0;
  }

  // ── Backend API Calls ─────────────────────────────────────────────────────

  async function getOrFetchIntent(patientId = "p-ramesh", consultationId = null) {
    try {
      const q = new URLSearchParams({ patient_id: patientId });
      if (consultationId) q.append("consultation_id", consultationId);
      const res = await api().request(`/payments/intent?${q.toString()}`);
      _activeIntent = res;
      _notifySubscribers(res);
      return res;
    } catch (err) {
      _activeIntent = null;
      _notifySubscribers(null);
      return null;
    }
  }

  async function createIntent(data) {
    try {
      const res = await api().request("/payments/intent", {
        method: "POST",
        body: JSON.stringify(data)
      });
      _activeIntent = res;
      _notifySubscribers(res);
      return res;
    } catch (err) {
      console.warn("[AASPAS PAY] Failed to create payment intent:", err);
      throw err;
    }
  }

  async function updateStage(intentId, stage) {
    try {
      const res = await api().request("/payments/stage", {
        method: "POST",
        body: JSON.stringify({ intent_id: intentId, stage: stage })
      });
      if (_activeIntent && _activeIntent.id === intentId) {
        _activeIntent.stage = stage;
        _notifySubscribers(_activeIntent);
      }
      return res;
    } catch (err) {
      console.warn("[AASPAS PAY] Failed to update stage:", err);
      return null;
    }
  }

  async function confirmPayment(intentId, paymentMethod = "DEMO", transactionRef = null, offlineDemo = false) {
    try {
      const res = await api().request(`/payments/${encodeURIComponent(intentId)}/confirm`, {
        method: "POST",
        body: JSON.stringify({
          payment_method: paymentMethod,
          transaction_ref: transactionRef,
          offline_demo: offlineDemo
        })
      });
      _activeIntent = res;
      _notifySubscribers(res);
      return res;
    } catch (err) {
      console.warn("[AASPAS PAY] Failed to confirm payment:", err);
      throw err;
    }
  }

  async function rejectPayment(intentId) {
    try {
      const res = await api().request(`/payments/${encodeURIComponent(intentId)}/reject`, {
        method: "POST"
      });
      _activeIntent = res;
      _notifySubscribers(res);
      return res;
    } catch (err) {
      console.warn("[AASPAS PAY] Failed to reject payment:", err);
      throw err;
    }
  }

  function subscribe(fn) {
    if (typeof fn === "function" && !_subscribers.includes(fn)) {
      _subscribers.push(fn);
    }
    return () => {
      _subscribers = _subscribers.filter(s => s !== fn);
    };
  }

  function clearSubscribers() {
    _subscribers = [];
  }

  function _notifySubscribers(intent) {
    _subscribers.forEach(fn => {
      try { fn(intent); } catch (e) { console.error(e); }
    });
  }

  function startPolling(patientId = "p-ramesh", consultationId = null, intervalMs = 1500) {
    stopPolling();
    getOrFetchIntent(patientId, consultationId);
    _pollInterval = setInterval(async () => {
      const prevStatus = _activeIntent?.status;
      const prevStage = _activeIntent?.stage;
      const cur = await getOrFetchIntent(patientId, consultationId);
      if ((prevStatus === "PENDING" && ["SIMULATED", "PAID"].includes(cur?.status)) || (prevStage !== cur?.stage)) {
        console.log(`[AASPAS PAY] Status / Stage transition: status=${cur?.status}, stage=${cur?.stage}`);
      }
    }, intervalMs);
  }

  function stopPolling() {
    if (_pollInterval) {
      clearInterval(_pollInterval);
      _pollInterval = null;
    }
  }

  // ── Voice Assistance (Speech Synthesis & Recognition) ─────────────────────

  function speakPrompt(text) {
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "en-IN";
        u.rate = 1.0;
        window.speechSynthesis.speak(u);
      } catch (_) {}
    }
  }

  function listenVoiceCommand(onMatch, onStatus) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      if (typeof onStatus === "function") onStatus("Voice recognition not supported in this browser. Tap to authorize.");
      return null;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = "en-IN";
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        if (typeof onStatus === "function") onStatus("Listening for 'Pay' or 'Confirm'...");
      };

      rec.onresult = (evt) => {
        const transcript = evt.results[0][0].transcript.toLowerCase();
        console.log("[AASPAS PAY Voice] Heard:", transcript);
        if (transcript.includes("pay") || transcript.includes("750") || transcript.includes("confirm") || transcript.includes("yes") || transcript.includes("haan")) {
          if (typeof onMatch === "function") onMatch(transcript);
        } else {
          if (typeof onStatus === "function") onStatus(`Heard: "${transcript}". Please tap Confirm & Pay.`);
        }
      };

      rec.onerror = (e) => {
        console.warn("[AASPAS PAY Voice Error]", e);
        if (typeof onStatus === "function") onStatus("Microphone tap registered.");
      };

      rec.start();
      return rec;
    } catch (e) {
      console.warn("Could not start speech recognition:", e);
      return null;
    }
  }

  // ── Doctor Modal: Create Payment Request with Component Selection ─────────

  function openDoctorPaymentCreateModal(patientInfo, consultationId, onCreated) {
    const p = patientInfo || {};
    if (!p.id) return;
    let modal = document.getElementById("aaspas-payment-create-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "aaspas-payment-create-modal";
      modal.className = "modal-overlay aaspas-payment-create-overlay";
      document.body.appendChild(modal);
    }

    modal.style.display = "flex";
    modal.innerHTML = `
      <div class="modal-card" style="max-width:490px;width:92%">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:10px">
            <span style="font-size:22px">⚡</span>
            <div>
              <h3 style="margin:0;font-size:17px;font-weight:750">AASPAS Pay · Request Payment</h3>
              <p style="margin:2px 0 0;font-size:12px;color:var(--muted)">Phone-first outpatient bill handoff</p>
            </div>
          </div>
          <button type="button" class="icon-btn" id="modal-pay-close-btn">✕</button>
        </div>

        <div class="modal-body" style="padding:16px 20px">
          <div style="background:var(--card-sub, #f8fafc);padding:10px 14px;border-radius:8px;border:1px solid var(--line, #e2e8f0);margin-bottom:16px;display:flex;justify-content:space-between;align-items:center">
            <div>
              <b style="font-size:14px;color:var(--ink, #0f172a)">${esc(p.name || "Patient record")}</b>
              <div style="font-size:12px;color:var(--muted, #64748b)">UHID ${esc(p.uhid || "Not recorded")} · Token ${esc(p.token || "Not recorded")}</div>
            </div>
            <span class="tag ok" style="font-size:11px">PRESCRIPTION SEALED</span>
          </div>

          <div style="font-size:11.5px;font-weight:750;color:var(--muted, #64748b);text-transform:uppercase;letter-spacing:0.04em;margin-bottom:10px">Demo Bill Components · Editable</div>
          <p class="subtle" style="font-size:12px">These sample charges are for simulation only; verify the actual bill before making a real payment outside this prototype.</p>

          <!-- Component 1: Consultation -->
          <div class="pay-component-row" style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--line, #f1f5f9)">
            <label style="display:flex;align-items:center;gap:10px;font-size:13.5px;cursor:pointer;font-weight:600">
              <input type="checkbox" id="chk-fee-consult" checked style="width:16px;height:16px">
              <span>Doctor Consultation Fee</span>
            </label>
            <div style="display:flex;align-items:center;gap:4px">
              <span style="font-weight:700;color:var(--muted, #475569)">₹</span>
              <input type="number" id="input-fee-consult" value="${DEFAULT_CONSULTATION_FEE}" min="0" step="10" style="width:80px;padding:6px 8px;border:1.5px solid var(--line, #cbd5e1);border-radius:6px;font-weight:750;text-align:right;font-size:14px;background:var(--paper, #fff);color:var(--ink, #0f172a)">
            </div>
          </div>

          <!-- Component 2: Medicines -->
          <div class="pay-component-row" style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--line, #f1f5f9)">
            <label style="display:flex;align-items:center;gap:10px;font-size:13.5px;cursor:pointer;font-weight:600">
              <input type="checkbox" id="chk-fee-meds" checked style="width:16px;height:16px">
              <span>Prescribed Medicines</span>
            </label>
            <div style="display:flex;align-items:center;gap:4px">
              <span style="font-weight:700;color:var(--muted, #475569)">₹</span>
              <input type="number" id="input-fee-meds" value="${DEFAULT_MEDICINES_FEE}" min="0" step="10" style="width:80px;padding:6px 8px;border:1.5px solid var(--line, #cbd5e1);border-radius:6px;font-weight:750;text-align:right;font-size:14px;background:var(--paper, #fff);color:var(--ink, #0f172a)">
            </div>
          </div>

          <!-- Component 3: Other Approved Charges -->
          <div class="pay-component-row" style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--line, #f1f5f9)">
            <label style="display:flex;align-items:center;gap:10px;font-size:13.5px;cursor:pointer;font-weight:600">
              <input type="checkbox" id="chk-fee-other" style="width:16px;height:16px">
              <span>Other Charges</span>
            </label>
            <div style="display:flex;align-items:center;gap:4px">
              <span style="font-weight:700;color:var(--muted, #475569)">₹</span>
              <input type="number" id="input-fee-other" value="0" min="0" step="10" disabled style="width:80px;padding:6px 8px;border:1.5px solid var(--line, #cbd5e1);border-radius:6px;font-weight:750;text-align:right;font-size:14px;background:var(--card-sub, #f1f5f9);color:var(--muted, #64748b)">
            </div>
          </div>

          <div id="other-desc-row" style="display:none;margin-top:8px">
            <input type="text" id="input-other-desc" placeholder="Specify charge (e.g. Diagnostic Lab / ECG)" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1.5px solid var(--line, #cbd5e1);border-radius:6px;font-size:12.5px;background:var(--paper, #fff);color:var(--ink, #0f172a)">
          </div>

          <!-- Total Calculation -->
          <div style="display:flex;justify-content:space-between;align-items:baseline;padding:14px 0 6px;margin-top:10px;border-top:2px dashed var(--line, #cbd5e1)">
            <b style="font-size:16px;color:var(--ink, #0f172a)">TOTAL AMOUNT:</b>
            <span id="modal-pay-total" style="font-size:26px;font-weight:850;color:#0284c7">₹${DEFAULT_TOTAL}</span>
          </div>

          <div style="background:var(--mint, #f0f9ff);border:1px solid var(--line, #bae6fd);border-radius:8px;padding:10px 12px;margin-top:14px;font-size:12px;color:var(--teal-deep, #0369a1);line-height:1.45">
            <b>Patient-controlled bill review:</b> The phone shows the itemized request and the patient can accept or reject it. This prototype does not process UPI or move money.
          </div>
        </div>

        <div class="modal-footer" style="padding:12px 20px;display:flex;justify-content:flex-end;gap:10px;background:var(--card-sub, #f8fafc);border-top:1px solid var(--line, #e2e8f0)">
          <button type="button" class="button secondary" id="modal-pay-cancel-btn">Cancel</button>
          <button type="button" class="button primary" id="modal-pay-submit-btn" style="font-weight:750">⚡ Request Payment</button>
        </div>
      </div>
    `;

    const chkConsult = modal.querySelector("#chk-fee-consult");
    const numConsult = modal.querySelector("#input-fee-consult");
    const chkMeds = modal.querySelector("#chk-fee-meds");
    const numMeds = modal.querySelector("#input-fee-meds");
    const chkOther = modal.querySelector("#chk-fee-other");
    const numOther = modal.querySelector("#input-fee-other");
    const otherDescRow = modal.querySelector("#other-desc-row");
    const otherDescInput = modal.querySelector("#input-other-desc");
    const totalEl = modal.querySelector("#modal-pay-total");

    function calcTotal() {
      const c = chkConsult.checked ? (parseFloat(numConsult.value) || 0) : 0;
      const m = chkMeds.checked ? (parseFloat(numMeds.value) || 0) : 0;
      const o = chkOther.checked ? (parseFloat(numOther.value) || 0) : 0;
      const t = Math.max(0, c + m + o);
      totalEl.textContent = `₹${t}`;
      return { c, m, o, t };
    }

    chkConsult.addEventListener("change", () => {
      numConsult.disabled = !chkConsult.checked;
      numConsult.style.background = chkConsult.checked ? "var(--paper, #fff)" : "var(--card-sub, #f1f5f9)";
      calcTotal();
    });
    numConsult.addEventListener("input", calcTotal);

    chkMeds.addEventListener("change", () => {
      numMeds.disabled = !chkMeds.checked;
      numMeds.style.background = chkMeds.checked ? "var(--paper, #fff)" : "var(--card-sub, #f1f5f9)";
      calcTotal();
    });
    numMeds.addEventListener("input", calcTotal);

    chkOther.addEventListener("change", () => {
      numOther.disabled = !chkOther.checked;
      numOther.style.background = chkOther.checked ? "var(--paper, #fff)" : "var(--card-sub, #f1f5f9)";
      otherDescRow.style.display = chkOther.checked ? "block" : "none";
      if (chkOther.checked && !otherDescInput.value) {
        otherDescInput.value = "Diagnostic / Lab Procedure";
      }
      calcTotal();
    });
    numOther.addEventListener("input", calcTotal);

    modal.querySelector("#modal-pay-close-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });
    modal.querySelector("#modal-pay-cancel-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });

    const submitBtn = modal.querySelector("#modal-pay-submit-btn");
    submitBtn?.addEventListener("click", async () => {
      const { c, m, o, t } = calcTotal();
      if (t <= 0) {
        alert("Total bill amount must be greater than zero.");
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = "Creating Request...";

      try {
        const payload = {
          patient_id: p.id || "p-ramesh",
          consultation_id: consultationId || null,
          amount_consultation: c,
          amount_medicines: m,
          amount_other: o,
          other_description: o > 0 ? (otherDescInput.value.trim() || "Other charges") : null,
          amount_total: t
        };
        const intent = await createIntent(payload);
        if (intent && intent.id) {
          await updateStage(intent.id, "WAITING_FOR_PHONE");
        }
        modal.style.display = "none";
        if (typeof onCreated === "function") {
          onCreated(intent);
        }
      } catch (err) {
        alert("Error creating payment intent: " + err.message);
        submitBtn.disabled = false;
        submitBtn.textContent = "⚡ Request Payment";
      }
    });
  }

  // ── UI Helper: Exact 5-Stage Stepper ───────────────────────────────────────

  function _getStageChipsHtml(stage, isPaid) {
    if (isPaid) {
      return `
        <div class="aaspas-stage-stepper" style="display:flex;gap:6px;flex-wrap:wrap;margin:12px 0 16px">
          ${WORKFLOW_STAGES.map(s => `
            <span class="aaspas-stage-chip completed" style="background:#eefbf1;color:#15803d;border:1px solid #bbf7d0;font-size:11px;font-weight:750;padding:4px 9px;border-radius:12px">
              ✓ ${s.label}
            </span>
          `).join("")}
        </div>
      `;
    }

    const activeIdx = _getStageIndex(stage);

    return `
      <div class="aaspas-stage-stepper" style="display:flex;gap:6px;flex-wrap:wrap;margin:12px 0 16px">
        ${WORKFLOW_STAGES.map((s, idx) => {
          if (idx < activeIdx) {
            return `<span class="aaspas-stage-chip completed" style="background:#eefbf1;color:#15803d;border:1px solid #bbf7d0;font-size:11px;font-weight:750;padding:4px 9px;border-radius:12px">✓ ${s.label}</span>`;
          } else if (idx === activeIdx) {
            return `<span class="aaspas-stage-chip active" style="background:#eff6ff;color:#0284c7;border:1.5px solid #0284c7;font-size:11px;font-weight:800;padding:4px 9px;border-radius:12px">● ${s.label}</span>`;
          } else {
            return `<span class="aaspas-stage-chip" style="background:var(--card-sub, #f8fafc);color:var(--muted, #94a3b8);border:1px solid var(--line, #e2e8f0);font-size:11px;font-weight:600;padding:4px 9px;border-radius:12px">○ ${s.label}</span>`;
          }
        }).join("")}
      </div>
    `;
  }

  // ── UI Rendering: Doctor / Laptop Billing Card ─────────────────────────────
  // NOTE: Doctor laptop is strictly a display terminal; it never collects UPI PINs.

  function attachDoctorBillingEvents(rootEl, intent, onUpdated) {
    if (!rootEl) return;
    const retryButton = rootEl.querySelector("#btn-retry-payment-request");
    retryButton?.addEventListener("click", () => {
      const patientInfo = {
        id: intent?.patient_id,
        name: intent?.patient_name,
        uhid: intent?.patient_uhid,
        token: intent?.patient_token
      };
      openDoctorPaymentCreateModal(patientInfo, intent?.consultation_id, created => {
        if (created && typeof onUpdated === "function") onUpdated(created);
      });
    });
  }

  function renderDoctorBillingHtml(intent, pInfo = null) {
    if (!intent) {
      return `<section class="aaspas-billing-card" role="status"><h3>No payment request</h3><p>A payment request will appear here after the doctor creates one for this encounter.</p></section>`;
    }
    const it = intent;

    const isPaid = it.status === "PAID" || it.status === "SIMULATED";
    const patientName = pInfo?.name || it.patient_name || "Patient record";
    const patientUhid = pInfo?.uhid || it.patient_uhid || "Not recorded";
    const patientToken = pInfo?.token || it.patient_token || "Not recorded";
    const consultationLabel = it.consultation_label || "General Medicine Consultation";
    const doctorName = it.doctor_name || "Doctor not recorded";
    const clinicName = it.clinic_name || "Clinic not recorded";
    const curStage = it.stage || (isPaid ? "PAID" : "WAITING_FOR_PHONE");
    const activeStageObj = WORKFLOW_STAGES[_getStageIndex(curStage)] || WORKFLOW_STAGES[0];

    return `
      <section class="aaspas-billing-card ${isPaid ? 'aaspas-billing-card--paid' : 'aaspas-billing-card--pending'}" id="aaspas-doctor-billing-card" style="border: 2px solid ${isPaid ? '#16a34a' : '#0284c7'}; border-radius: 12px; padding: 20px; margin-bottom: 20px; background: var(--paper, #ffffff); box-shadow: 0 4px 16px ${isPaid ? 'rgba(22,163,74,0.08)' : 'rgba(2,132,199,0.08)'};">
        <header class="aaspas-billing-header" style="display:flex; justify-content:space-between; align-items:center; border-bottom:1.5px solid var(--line, #e2e8f0); padding-bottom:12px; margin-bottom:14px; flex-wrap:wrap; gap:10px">
          <div>
            <div class="eyebrow" style="margin:0; font-size:11.5px; font-weight:800; color:${isPaid ? '#15803d' : '#0284c7'}; letter-spacing:0.06em">
              ${isPaid ? 'AASPAS PAY · ✓ SIMULATED AUTHORIZATION' : 'AASPAS PAY · POST-CONSULTATION BILLING'}
            </div>
            <h3 style="margin:4px 0 2px; font-size:18px; font-weight:800; color:var(--ink, #0f172a)">
              ${isPaid ? 'Simulated payment authorized on patient phone' : 'Waiting for patient phone...'}
            </h3>
            <span class="subtle" style="font-size:12px">${esc(consultationLabel)} · ${esc(clinicName)}</span>
          </div>
          <div>
            <span class="tag ${isPaid ? 'ok' : 'warn'}" style="font-size:12.5px; font-weight:800; padding:6px 14px">
              ${isPaid ? '✓ Simulated' : `● ${esc(activeStageObj.label)}`}
            </span>
          </div>
        </header>

        ${_getStageChipsHtml(curStage, isPaid)}

        <div class="aaspas-billing-body" style="display:grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap:20px; align-items:start">
          <!-- Billing Breakdown Column -->
          <div class="aaspas-billing-summary-col" style="background:var(--card-sub, #f8fafc); border:1px solid var(--line, #e2e8f0); border-radius:10px; padding:16px">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px">
              <span style="font-size:11.5px; font-weight:800; color:var(--muted, #64748b); text-transform:uppercase; letter-spacing:0.04em">ITEMIZED BILL BREAKDOWN</span>
              <span class="tag neutral" style="font-size:10px">UHID ${esc(patientUhid)}</span>
            </div>
            <div class="aaspas-billing-line" style="display:flex; justify-content:space-between; font-size:13.5px; margin-bottom:8px">
              <span style="color:var(--muted, #475569)">Consultation Fee</span>
              <b style="color:var(--ink, #0f172a)">₹${esc(it.amount_consultation)}</b>
            </div>
            <div class="aaspas-billing-line" style="display:flex; justify-content:space-between; font-size:13.5px; margin-bottom:8px">
              <span style="color:var(--muted, #475569)">Medicines</span>
              <b style="color:var(--ink, #0f172a)">₹${esc(it.amount_medicines)}</b>
            </div>
            ${it.amount_other > 0 ? `
              <div class="aaspas-billing-line" style="display:flex; justify-content:space-between; font-size:13.5px; margin-bottom:8px">
                <span style="color:var(--muted, #475569)">${esc(it.other_description || "Other charges")}</span>
                <b style="color:var(--ink, #0f172a)">₹${esc(it.amount_other)}</b>
              </div>
            ` : `
              <div class="aaspas-billing-line" style="display:flex; justify-content:space-between; font-size:13.5px; margin-bottom:8px">
                <span style="color:var(--muted, #475569)">Other</span>
                <b style="color:var(--ink, #0f172a)">₹0</b>
              </div>
            `}
            <div style="border-top:1.5px dashed var(--line, #cbd5e1); margin:10px 0"></div>
            <div class="aaspas-billing-line total" style="display:flex; justify-content:space-between; align-items:baseline">
              <span style="font-size:15px; font-weight:800; color:var(--ink, #0f172a)">TOTAL</span>
              <span style="color:#0284c7; font-size:24px; font-weight:850">₹${esc(it.amount_total)}</span>
            </div>
          </div>

          <!-- Handoff & Status Column -->
          <div class="aaspas-billing-handoff-col">
            ${isPaid ? `
              <div style="background:#f0fdf4; border:1.5px solid #bbf7d0; border-radius:10px; padding:18px">
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px">
                  <span style="color:#16a34a; font-weight:900; font-size:22px">✓</span>
                  <h4 style="margin:0; font-size:18px; font-weight:800; color:#15803d">✓ Demo Authorization Recorded</h4>
                </div>
                <div style="font-size:28px; font-weight:900; color:var(--ink, #0f172a); margin:4px 0 2px">₹${esc(it.amount_total)}</div>
                <div style="font-size:13.5px; font-weight:750; color:#166534; margin-bottom:10px">Demo authorization recorded on patient phone</div>
                <div style="font-size:12px; color:var(--muted, #475569); display:flex; flex-direction:column; gap:4px; border-top:1px solid #dcfce7; padding-top:8px">
                  <span>Encounter: <b>${esc(consultationLabel)}</b></span>
                  <span>Authorization: <b>Simulated payment recorded</b></span>
                  <span>Doctor / Clinic: <b>${esc(clinicName)} · ${esc(doctorName)}</b></span>
                  <span>Recorded at: <b>${esc(it.paid_at ? new Date(it.paid_at).toLocaleTimeString() : 'Today')}</b></span>
                  <span style="color:#15803d; font-weight:600">Simulated payment — no real money moved</span>
                </div>
              </div>
            ` : (it.status === "REJECTED" ? `
              <div style="background:#fef2f2; border:1.5px solid #fecaca; border-radius:10px; padding:16px">
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px">
                  <span style="color:#dc2626; font-weight:900; font-size:18px">✕</span>
                  <b style="color:#b91c1c; font-size:14px">Payment Request Rejected by Patient</b>
                </div>
                <p style="margin:0 0 10px; font-size:12.5px; color:var(--ink, #334155); line-height:1.4">
                  The patient declined the payment request of ₹${esc(it.amount_total)} on their mobile device.
                </p>
                <button type="button" class="button secondary small" id="btn-retry-payment-request" style="font-weight:750">
                  Create Adjusted Payment Request →
                </button>
              </div>
            ` : `
              <!-- State and context below come from the persisted payment intent. -->
              <div class="aaspas-protocol-animation-card" style="background:var(--card-sub, #f8fafc); border:1.5px solid var(--line, #e2e8f0); border-radius:10px; padding:16px;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; border-bottom:1px solid var(--line, #e2e8f0); padding-bottom:8px">
                  <div style="display:flex; align-items:center; gap:8px">
                    <span class="sync-dot" style="background:#0284c7"></span>
                    <b style="color:var(--teal-deep, #0369a1); font-size:13.5px">PAYMENT REQUEST STATUS</b>
                  </div>
                  <span class="tag info" style="font-size:10px; font-weight:800">${esc(it.status)}</span>
                </div>

                <div class="aaspas-7steps-list" style="display:flex; flex-direction:column; gap:8px; font-size:12.5px">
                  <div><b>Patient:</b> ${esc(patientName)} · UHID ${esc(patientUhid)}</div>
                  <div><b>Doctor / clinic:</b> ${esc(doctorName)} · ${esc(clinicName)}</div>
                  <div><b>Encounter:</b> ${esc(consultationLabel)}</div>
                  <div><b>Current state:</b> ${esc(activeStageObj.label)}</div>
                  <div><b>Expires:</b> ${it.expires_at ? esc(new Date(it.expires_at).toLocaleString()) : "Expiry not recorded"}</div>
                </div>

                <!-- Dual Channel Architecture Separation -->
                <details class="aaspas-dual-channel-box" style="margin-top:14px; background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; padding:10px 12px; font-size:11.5px;">
                  <summary style="font-weight:800; color:#0369a1; cursor:pointer;">Technical demo and protocol detail</summary>
                  <div style="display:flex; flex-direction:column; gap:3px; color:#334155; line-height:1.4;">
                    <div><b>Encounter context:</b> The backend associates this request with its recorded patient, doctor, consultation, itemized amounts, expiry, and payment state.</div>
                    <div><b>Phone handoff:</b> The patient screen reads the request through backend polling. The local demo runs over HTTP.</div>
                    <div style="font-size:11px; color:#0369a1; border-top:1px dashed #bae6fd; padding-top:4px; margin-top:3px;">
                      ℹ️ <i>No payment data is sent over ultrasound. Payment authorization is simulated; no bank payment occurs.</i>
                    </div>
                  </div>
                </details>

                <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap; margin-top:12px">
                  <a href="/phone.html" target="_blank" rel="noopener" class="button secondary small" style="font-weight:700">
                    📱 View Patient Phone Screen (/phone.html) ↗
                  </a>
                  <button type="button" class="button small" id="btn-simulate-phone-confirm" style="font-weight:750;background:#e0f2fe;color:#0369a1;border:1px solid #bae6fd">
                    📱 Authorize on Patient Phone (UPI PIN Simulation) →
                  </button>
        <span class="subtle" style="font-size:11.5px">Clinic app sync active (1.5s) · demo only</span>
                </div>
              </div>
            `)}
          </div>
        </div>
      </section>
    `;
  }

  // ── UI Rendering: Native Patient Phone Payment Screen ─────────────────────

  function renderPhoneCardHtml(intent, pInfo = null) {
    if (!intent) {
      return `<section class="aaspas-pay-phone-card" role="status"><h2>No payment request yet</h2><p>When your doctor creates a request for this visit, it will appear here. No amount is due on this screen.</p></section>`;
    }
    const it = intent;

    const isPaid = it.status === "PAID" || it.status === "SIMULATED";
    const isRejected = it.status === "REJECTED" || it.stage === "REJECTED";
    const patientName = it.patient_name || pInfo?.name || "Patient record";
    const patientUhid = it.patient_uhid || pInfo?.uhid || "Not recorded";
    const patientToken = it.patient_token || pInfo?.token || "Not recorded";
    const consultationLabel = it.consultation_label || "General Medicine Consultation";
    const doctorName = it.doctor_name || "Doctor not recorded";
    const clinicName = it.clinic_name || "Clinic not recorded";
    const expiresIn = it.expires_in_seconds != null ? it.expires_in_seconds : 900;
    const medicinesList = Array.isArray(it.medicines) ? it.medicines : [];

    if (it.status === "PENDING_SYNC") {
      return `<section class="aaspas-pay-phone-card" role="status" style="padding:24px;border:1px solid #fcd34d;border-radius:12px;background:#fffbeb;text-align:center">
        <h2 style="color:#92400e">SIMULATED · PENDING SYNC</h2>
        <p>₹${esc(it.amount_total)} was recorded against the synthetic demo balance for bill ${esc(it.id)}. No bank or UPI payment was made.</p>
        <p>This receipt is saved on this phone. It will reconcile with the clinic app when the local network returns.</p>
      </section>`;
    }

    if (isRejected) {
      return `
        <div class="aaspas-pay-phone-card" style="text-align:center; padding:32px 16px;">
          <div style="width:52px; height:52px; background:#fef2f2; border:2px solid #ef4444; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:24px; color:#ef4444; margin:0 auto 12px; font-weight:900;">✕</div>
          <div style="display:inline-flex; align-items:center; gap:6px; background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; border-radius:20px; padding:3px 12px; font-size:11px; font-weight:800; margin-bottom:8px;">
            PAYMENT REQUEST DECLINED
          </div>
          <h3 style="margin:0 0 6px; font-size:20px; font-weight:800; color:var(--ink, #0f172a)">Payment Request Rejected</h3>
          <p style="margin:0 0 20px; font-size:13px; color:var(--muted, #64748b); line-height:1.45">You declined the payment request of ₹${esc(it.amount_total)}. The Doctor Command Center has received your response.</p>
          <button type="button" class="button secondary" id="btn-phone-pay-done" style="padding:10px 24px; font-weight:750">
            [ Done ]
          </button>
        </div>
      `;
    }

    if (isPaid) {
      return `
        <div class="aaspas-pay-phone-card aaspas-pay-phone-card--paid" id="aaspas-pay-phone-card">
          <!-- Success Badge -->
          <div style="text-align:center; padding:16px 0 8px;">
            <div style="width:52px; height:52px; background:#eefbf1; border:2.5px solid #16a34a; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:26px; color:#16a34a; margin:0 auto 10px; font-weight:900;">✓</div>
            <div style="display:inline-flex; align-items:center; gap:6px; background:#eefbf1; color:#15803d; border:1px solid #bbf7d0; border-radius:20px; padding:2px 10px; font-size:11px; font-weight:800; margin-bottom:6px;">
              ✓ AUTHORIZATION RECEIVED · ₹${esc(it.amount_total)}
            </div>
            <h3 style="color:#15803d; font-size:22px; font-weight:800; margin:0 0 4px;">Payment Request Authorized</h3>
            <p style="margin:0; font-size:12.5px; color:var(--muted, #64748b);">Simulated payment — no real money moved</p>
          </div>

          <!-- DIGITAL PARCHI (VISIT SUMMARY & PRESCRIPTION) -->
          <div class="aaspas-digital-parchi" style="background:var(--paper, #fff); border:1.5px solid #bbf7d0; border-radius:12px; padding:16px; margin:16px 0; box-shadow:0 2px 10px rgba(22,163,74,0.06);">
            <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1.5px solid #dcfce7; padding-bottom:10px; margin-bottom:12px;">
              <div>
                <span style="font-size:10.5px; font-weight:800; color:#15803d; text-transform:uppercase; letter-spacing:0.05em;">DIGITAL VISIT SUMMARY &amp; PARCHI</span>
                <h4 style="margin:2px 0 0; font-size:15px; font-weight:800; color:var(--ink, #0f172a);">${esc(clinicName)}</h4>
              </div>
              <span class="tag ok" style="font-size:10.5px; font-weight:750">PROTOTYPE PARCHI</span>
            </div>

            <!-- Doctor & Encounter Metadata -->
            <div style="font-size:12px; color:var(--ink, #334155); display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-bottom:12px; background:var(--card-sub, #f8fafc); padding:10px; border-radius:8px;">
              <div><b>Doctor:</b> ${esc(doctorName)}</div>
              <div><b>Token:</b> ${esc(patientToken)} (OPD)</div>
              <div><b>Patient:</b> ${esc(patientName)}</div>
              <div><b>UHID:</b> ${esc(patientUhid)}</div>
              <div><b>Encounter:</b> ${esc(consultationLabel)}</div>
              <div><b>Authorized:</b> ${esc(it.paid_at ? new Date(it.paid_at).toLocaleString() : 'Time not recorded')}</div>
            </div>

            <!-- PRESCRIPTION ITEMS (Real Encounter Prescriptions) -->
            <div style="margin-bottom:14px;">
              <div style="font-size:11.5px; font-weight:800; color:var(--muted, #64748b); text-transform:uppercase; letter-spacing:0.04em; margin-bottom:8px; display:flex; justify-content:space-between;">
                <span>PRESCRIBED MEDICINES</span>
                <span class="tag ok" style="font-size:9.5px">${medicinesList.length} ITEMS</span>
              </div>
              <div style="display:flex; flex-direction:column; gap:8px;">
                ${medicinesList.map((m, idx) => `
                <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:9px 12px; font-size:12.5px;">
                  <div style="display:flex; justify-content:space-between; align-items:baseline">
                    <b style="color:var(--ink, #0f172a)">${idx + 1}. ${esc(m.medicine_name || m.name || 'Medicine')}</b>
                    <span class="tag ok" style="font-size:9.5px">${esc(m.route || 'Oral')}</span>
                  </div>
                  <div style="color:var(--muted, #475569); font-size:11.5px; margin-top:2px;">
                    ${[m.dosage, m.timing, m.duration].filter(Boolean).map(esc).join(' · ') || 'Prescription details not recorded'}
                  </div>
                </div>
                `).join('')}
              </div>
            </div>

            <!-- Clinical Assessment & Instructions -->
            <div style="background:var(--card-sub, #f8fafc); border:1px solid var(--line, #e2e8f0); border-radius:8px; padding:10px 12px; font-size:12px; margin-bottom:12px;">
              <div style="font-weight:750; color:var(--ink, #0f172a); margin-bottom:2px">Clinical Assessment:</div>
              <div style="color:var(--muted, #475569); margin-bottom:6px">${esc(it.clinical_assessment || "No assessment is attached to this payment record.")}</div>
              <div style="font-weight:750; color:var(--ink, #0f172a); margin-bottom:2px">Doctor Instructions:</div>
              <div style="color:var(--muted, #475569)">${esc(it.doctor_instructions || "No instructions are attached to this payment record.")}</div>
            </div>

            <!-- Official Itemized Bill Summary -->
            <div style="background:var(--card-sub, #f8fafc); border:1px solid var(--line, #e2e8f0); border-radius:8px; padding:10px 12px; font-size:12px;">
              <div style="display:flex; justify-content:space-between; margin-bottom:4px">
                <span style="color:var(--muted, #64748b)">Doctor Consultation Fee:</span>
                <b>₹${esc(it.amount_consultation)}</b>
              </div>
              <div style="display:flex; justify-content:space-between; margin-bottom:4px">
                <span style="color:var(--muted, #64748b)">Medicines:</span>
                <b>₹${esc(it.amount_medicines)}</b>
              </div>
              ${it.amount_other > 0 ? `
                <div style="display:flex; justify-content:space-between; margin-bottom:4px">
                  <span style="color:var(--muted, #64748b)">${esc(it.other_description || 'Other')}:</span>
                  <b>₹${esc(it.amount_other)}</b>
                </div>
              ` : ''}
              <div style="border-top:1px dashed var(--line, #cbd5e1); margin:6px 0;"></div>
              <div style="display:flex; justify-content:space-between; font-weight:800; font-size:13.5px">
                <span>DEMO TOTAL (no funds moved):</span>
                <span style="color:#15803d">₹${esc(it.amount_total)}</span>
              </div>
              <div style="font-size:11px; color:var(--muted, #64748b); margin-top:4px;">
                General Medicine consultation · simulated authorization receipt
              </div>
            </div>
          </div>

          <!-- Document Action Buttons -->
          <div style="display:flex; gap:10px; margin-bottom:12px;">
            <button type="button" class="button secondary" id="btn-phone-view-prescription" style="flex:1; padding:12px; font-size:12.5px; font-weight:750; border-radius:8px;">
              📄 View Full Prescription
            </button>
            <button type="button" class="button secondary" id="btn-phone-view-receipt" style="flex:1; padding:12px; font-size:12.5px; font-weight:750; border-radius:8px;">
              🧾 View Receipt
            </button>
          </div>

          <button type="button" class="button primary" id="btn-phone-pay-done" style="width:100%; font-weight:800; padding:13px; border-radius:10px;">
            [ Done · Return to Health Home ]
          </button>
        </div>
      `;
    }

    return `
      <div class="aaspas-pay-phone-card" id="aaspas-pay-phone-card">
        <!-- Brand Header -->
        <div class="aaspas-pay-phone-header" style="text-align:center;margin-bottom:16px">
          <div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:6px">
            <span style="font-size:18px">⚡</span>
            <span style="font-weight:900;font-size:16px;letter-spacing:0.04em;color:var(--ink, #0f172a)">SEHAT SAATHI</span>
            <span class="aaspas-pill-tag" style="background:#eff6ff;color:#0284c7;border:1px solid #bfdbfe;font-size:11px;font-weight:800;padding:2px 8px;border-radius:12px">AASPAS PAY</span>
          </div>
          <h2 style="margin:4px 0 2px;font-size:22px;font-weight:800;color:var(--ink, #0f172a)">Payment Request Received</h2>
          <p style="margin:0;font-size:13px;color:var(--muted, #64748b)">Context-aware authorization · Simulated payment — no real money moved</p>
        </div>

        <!-- Doctor / Clinic & Patient Strip -->
        <div class="aaspas-pay-patient-strip" style="background:var(--card-sub, #f8fafc);padding:12px 14px;border-radius:10px;border:1px solid var(--line, #e2e8f0);margin-bottom:14px">
          <div style="font-size:11px;font-weight:750;color:var(--muted, #64748b);text-transform:uppercase;letter-spacing:0.04em;margin-bottom:4px">Doctor / Clinic</div>
          <div style="font-weight:800;font-size:14.5px;color:var(--ink, #0f172a)">${esc(clinicName)} · ${esc(doctorName)}</div>
          <div style="margin-top:6px;font-size:12px;color:var(--muted, #64748b);display:flex;justify-content:space-between">
            <span>Patient: <b>${esc(patientName)}</b></span>
            <span>UHID ${esc(patientUhid)} · Token ${esc(patientToken)}</span>
          </div>
        </div>

        <!-- Expiry Countdown -->
        <div class="aaspas-pay-expiry-bar" id="aaspas-expiry-box" style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:9px 14px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;font-size:12.5px;color:#92400e">
          <span>⏱️ Payment request expires in:</span>
          <b id="aaspas-countdown-display" data-seconds="${expiresIn}" style="font-size:14px;font-family:monospace;letter-spacing:0.5px">${formatCountdown(expiresIn)}</b>
        </div>

        <!-- Itemized Bill Breakdown -->
        <div class="aaspas-pay-bill-box" style="background:var(--paper, #ffffff);border:1.5px solid var(--line, #e2e8f0);border-radius:12px;padding:18px;margin-bottom:16px">
          <div class="aaspas-pay-bill-row" style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:10px">
            <span style="color:var(--muted, #475569)">Doctor Consultation Fee</span>
            <b style="color:var(--ink, #0f172a)">₹${esc(it.amount_consultation)}</b>
          </div>
          <div class="aaspas-pay-bill-row" style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:10px">
            <span style="color:var(--muted, #475569)">Medicines</span>
            <b style="color:var(--ink, #0f172a)">₹${esc(it.amount_medicines)}</b>
          </div>
          <div class="aaspas-pay-bill-row" style="display:flex;justify-content:space-between;font-size:14px;margin-bottom:12px">
            <span style="color:var(--muted, #475569)">${esc(it.other_description || "Other")}</span>
            <b style="color:var(--ink, #0f172a)">₹${esc(it.amount_other || 0)}</b>
          </div>
          <div class="aaspas-pay-bill-divider" style="border-top:1.5px dashed var(--line, #cbd5e1);margin:12px 0"></div>
          <div class="aaspas-pay-bill-row total" style="display:flex;justify-content:space-between;align-items:baseline">
            <span style="font-size:16px;font-weight:800;color:var(--ink, #0f172a)">TOTAL</span>
            <span class="aaspas-pay-total-amount" style="font-size:26px;font-weight:900;color:#0284c7">₹${esc(it.amount_total)}</span>
          </div>
        </div>

        <!-- Voice Trigger -->
        <div class="aaspas-pay-voice-box" style="margin-bottom:14px">
          <button type="button" class="aaspas-pay-voice-trigger" id="aaspas-voice-btn" title="Tap to authorize with voice" style="width:100%;display:flex;align-items:center;gap:12px;background:var(--card-sub, #f8fafc);border:1.5px solid var(--line, #cbd5e1);border-radius:10px;padding:10px 14px;cursor:pointer;text-align:left">
            <span class="aaspas-mic-icon" style="font-size:22px">🎙️</span>
            <div class="aaspas-voice-labels">
              <b style="display:block;font-size:13.5px;color:var(--ink, #0f172a)">"Pay ₹${esc(it.amount_total)}"</b>
              <small id="aaspas-voice-feedback" style="color:var(--muted, #64748b);font-size:11.5px">Tap to voice-authorize payment (Simulated)</small>
            </div>
          </button>
        </div>

        <!-- Actions: Accept & Authorize / Reject -->
        <div class="aaspas-pay-actions-area">
          <div style="display:flex; gap:10px; margin-bottom:10px">
            <button type="button" class="button secondary" id="btn-phone-pay-reject" style="flex:1; padding:13px; font-size:14px; font-weight:750; border-radius:10px; color:#dc2626; border-color:#fca5a5;">
              [ REJECT ]
            </button>
            <button type="button" class="button primary aaspas-pay-submit-btn" id="aaspas-pay-confirm-btn" style="flex:2; padding:13px; font-size:15px; font-weight:800; border-radius:10px;">
              [ ACCEPT &amp; AUTHORIZE ]
            </button>
          </div>
          <button type="button" class="button secondary" id="btn-phone-demo-offline" style="display:none;width:100%;margin-bottom:10px;padding:11px;font-weight:750">
            Use simulated offline balance
          </button>
          <p id="aaspas-offline-receipt-note" style="display:none;font-size:12px;color:#92400e;text-align:center">SIMULATED · PENDING SYNC — no bank or UPI payment was made.</p>
          <div class="aaspas-pay-security-note" style="text-align:center;font-size:11.5px;color:var(--muted, #64748b)">
            🔒 Context-aware payment · Authorized exclusively on patient device.
          </div>
        </div>
      </div>
    `;
  }

  // ── Phone-Only UPI PIN Simulation Modal ───────────────────────────────────

  function openUPIModal(intent, onDone) {
    const it = intent || _activeIntent || {
      id: "pay-demo-750",
      amount_total: DEFAULT_TOTAL
    };

    let modal = document.getElementById("aaspas-upi-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "aaspas-upi-modal";
      modal.className = "modal-overlay aaspas-upi-overlay";
      document.body.appendChild(modal);
    }

    modal.style.display = "flex";
    modal.innerHTML = `
      <div class="aaspas-upi-dialog" role="dialog" aria-modal="true">
        <div class="aaspas-upi-dialog-header">
          <div style="display:flex;align-items:center;gap:10px">
            <div class="upi-logo-box">DEMO</div>
            <div>
              <h3 style="margin:0;font-size:16px;font-weight:700">AASPAS Pay — Demo Payment</h3>
              <p style="margin:0;font-size:12px;color:var(--muted)">Simulated payment — no real money moved</p>
            </div>
          </div>
          <button type="button" class="aaspas-upi-close" id="aaspas-upi-close-btn">&times;</button>
        </div>

        <div class="aaspas-upi-amount-hero">
          <div class="aaspas-upi-amount-num">₹${esc(it.amount_total)}.00</div>
          <div class="aaspas-upi-ref-tag">OPD Demo Bill · ${esc(it.clinic_name || "Clinic not recorded")}</div>
        </div>

        <div style="margin:12px 0;padding:10px 12px;border:1px solid #bfdbfe;border-radius:9px;background:#eff6ff;color:#1e40af;font-size:12px;text-align:center">
          Prototype confirmation only · no UPI app or bank account is contacted
        </div>

        <div class="aaspas-upi-pin-section" id="aaspas-upi-pin-step">
          <div class="aaspas-upi-pin-title">🔐 PATIENT CONFIRMATION (SIMULATED)</div>
          <p style="margin:4px 0 14px;font-size:13px;color:var(--muted)">Confirm authorization on patient phone. No real bank account is debited.</p>

          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button type="button" class="button secondary" id="aaspas-upi-decline-btn" style="flex:1;color:#dc2626;border-color:#fca5a5;padding:10px 14px;font-weight:750">
              Decline Request
            </button>
            <button type="button" class="button primary aaspas-upi-authorize-btn" id="aaspas-upi-auth-btn" style="flex:2">
              Authorize Simulated Payment (₹${esc(it.amount_total)})
            </button>
          </div>
        </div>

        <div class="aaspas-upi-processing" id="aaspas-upi-processing" style="display:none">
          <div class="aaspas-spinner"></div>
          <h4>Processing Simulated Payment...</h4>
          <p class="subtle">Recording a simulated authorization &amp; updating the Doctor Command Center</p>
        </div>

        <div class="aaspas-upi-footer">
          <span>Demo Mode · Simulated payment — no real money moved</span>
        </div>
      </div>
    `;

    // Event Handlers
    modal.querySelector("#aaspas-upi-close-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });

    const declineBtn = modal.querySelector("#aaspas-upi-decline-btn");
    declineBtn?.addEventListener("click", async () => {
      declineBtn.disabled = true;
      try {
        if (it && it.id) {
          const rejected = await rejectPayment(it.id);
          modal.style.display = "none";
          if (typeof onDone === "function") onDone(rejected);
        } else {
          modal.style.display = "none";
        }
      } catch (err) {
        declineBtn.disabled = false;
        alert("Payment decline failed: " + err.message);
      }
    });

    const authBtn = modal.querySelector("#aaspas-upi-auth-btn");
    authBtn?.addEventListener("click", async () => {
      authBtn.disabled = true;
      modal.querySelector("#aaspas-upi-pin-step").style.display = "none";
      modal.querySelector("#aaspas-upi-processing").style.display = "flex";

      try {
        if (it && it.id) {
          await updateStage(it.id, "PROCESSING");
        }
        const confirmed = await confirmPayment(it.id);
        setTimeout(() => {
          modal.style.display = "none";
          if (typeof onDone === "function") onDone(confirmed);
        }, 800);
      } catch (err) {
        modal.querySelector("#aaspas-upi-processing").style.display = "none";
        modal.querySelector("#aaspas-upi-pin-step").style.display = "block";
        authBtn.disabled = false;
        alert("Payment confirmation failed: " + err.message);
      }
    });
  }

  // ── Digital Parchi & Receipt Phone Modals ─────────────────────────────────

  function openPrescriptionModal(intent) {
    const it = intent || _activeIntent || {};
    const medicinesList = Array.isArray(it.medicines) ? it.medicines : [];
    const patientName = it.patient_name || "Patient record";
    const patientUhid = it.patient_uhid || "Not recorded";
    const patientToken = it.patient_token || "Not recorded";
    const clinicalAssessment = it.clinical_assessment || "No assessment is attached to this payment record.";
    const doctorInstructions = it.doctor_instructions || "No instructions are attached to this payment record.";

    let modal = document.getElementById("aaspas-prescription-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "aaspas-prescription-modal";
      modal.className = "modal-overlay";
      modal.style.position = "fixed";
      modal.style.inset = "0";
      modal.style.background = "rgba(15, 23, 42, 0.75)";
      modal.style.zIndex = "9999";
      modal.style.display = "flex";
      modal.style.alignItems = "center";
      modal.style.justifyContent = "center";
      modal.style.padding = "16px";
      document.body.appendChild(modal);
    }
    modal.style.display = "flex";
    modal.innerHTML = `
      <div class="modal-card" style="max-width:520px; width:100%; max-height:88vh; overflow-y:auto; padding:22px; border-radius:14px; background:var(--paper, #fff); box-shadow:0 12px 36px rgba(0,0,0,0.3); border:1.5px solid var(--line, #e2e8f0);">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #0284c7; padding-bottom:12px; margin-bottom:14px;">
          <div>
            <div style="font-size:10.5px; font-weight:800; color:#0284c7; text-transform:uppercase; letter-spacing:0.06em;">GOVERNMENT OF HIMACHAL PRADESH · HEALTH DEPT</div>
            <h3 style="margin:2px 0 0; font-size:17px; font-weight:850; color:var(--ink, #0f172a);">${esc(it.clinic_name || "Clinic not recorded")}</h3>
            <div style="font-size:12px; color:var(--muted, #64748b);">Outpatient Department (OPD) · General Medicine</div>
          </div>
          <button type="button" id="modal-presc-close-btn" style="font-size:24px; border:none; background:none; cursor:pointer; color:var(--muted, #64748b); line-height:1;">&times;</button>
        </div>

        <div style="background:var(--card-sub, #f8fafc); border:1px solid var(--line, #e2e8f0); border-radius:8px; padding:10px 12px; font-size:12px; margin-bottom:14px; display:grid; grid-template-columns:1fr 1fr; gap:6px;">
          <div><b>Doctor:</b> ${esc(it.doctor_name || "Dr. Divya Mehta")} (MD)</div>
          <div><b>Date:</b> ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</div>
          <div><b>Patient:</b> ${esc(patientName)}</div>
          <div><b>UHID:</b> ${esc(patientUhid)} · <b>Token:</b> ${esc(patientToken)}</div>
        </div>

        <div style="margin-bottom:14px;">
          <div style="font-size:11px; font-weight:800; color:var(--muted, #64748b); text-transform:uppercase; margin-bottom:4px;">Clinical Assessment &amp; Diagnosis</div>
          <div style="background:#eff6ff; border-left:3px solid #0284c7; padding:8px 12px; font-size:13px; font-weight:600; color:var(--ink, #0f172a); border-radius:0 6px 6px 0;">
            ${esc(clinicalAssessment)}
          </div>
        </div>

        <div style="margin-bottom:14px;">
          <div style="font-size:11px; font-weight:800; color:var(--muted, #64748b); text-transform:uppercase; margin-bottom:6px; display:flex; justify-content:space-between;">
            <span>Rx — Prescribed Medicines</span>
            <span style="color:#15803d; font-weight:750">${medicinesList.length} Verified</span>
          </div>
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${medicinesList.map((m, idx) => `
            <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:10px 12px;">
              <div style="font-weight:750; font-size:13.5px; color:var(--ink, #0f172a);">${idx + 1}. ${esc(m.medicine_name || m.name || 'Medicine')}</div>
              <div style="font-size:12px; color:var(--muted, #475569); margin-top:2px;">${[m.dosage, m.timing, m.duration].filter(Boolean).map(esc).join(' · ') || 'Prescription details not recorded'}</div>
            </div>
            `).join('')}
          </div>
        </div>

        <div style="margin-bottom:16px;">
          <div style="font-size:11px; font-weight:800; color:var(--muted, #64748b); text-transform:uppercase; margin-bottom:4px;">Advice &amp; Instructions</div>
          <div style="font-size:12.5px; color:var(--ink, #334155); background:var(--card-sub, #f8fafc); padding:10px 12px; border-radius:8px; border:1px solid var(--line, #e2e8f0); line-height:1.5; white-space:pre-line;">
            ${esc(doctorInstructions)}
          </div>
        </div>

        <div style="border-top:1px solid var(--line, #e2e8f0); padding-top:12px; display:flex; justify-content:space-between; align-items:center;">
          <div style="font-size:11px; color:#15803d; font-weight:750;">
            Doctor-reviewed prototype copy · No digital signature or ABDM connection
          </div>
          <button type="button" class="button primary small" id="modal-presc-ok-btn" style="padding:8px 18px; border-radius:6px;">
            Close
          </button>
        </div>
      </div>
    `;

    modal.querySelector("#modal-presc-close-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });
    modal.querySelector("#modal-presc-ok-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });
  }

  function openReceiptModal(intent) {
    const it = intent || _activeIntent || {};
    const patientName = it.patient_name || "Patient record";
    const patientUhid = it.patient_uhid || "Not recorded";
    let modal = document.getElementById("aaspas-receipt-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "aaspas-receipt-modal";
      modal.className = "modal-overlay";
      modal.style.position = "fixed";
      modal.style.inset = "0";
      modal.style.background = "rgba(15, 23, 42, 0.75)";
      modal.style.zIndex = "9999";
      modal.style.display = "flex";
      modal.style.alignItems = "center";
      modal.style.justifyContent = "center";
      modal.style.padding = "16px";
      document.body.appendChild(modal);
    }
    modal.style.display = "flex";
    modal.innerHTML = `
      <div class="modal-card" style="max-width:480px; width:100%; max-height:88vh; overflow-y:auto; padding:22px; border-radius:14px; background:var(--paper, #fff); box-shadow:0 12px 36px rgba(0,0,0,0.3); border:1.5px solid #16a34a;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px dashed #bbf7d0; padding-bottom:12px; margin-bottom:14px;">
          <div>
            <div style="font-size:10.5px; font-weight:800; color:#15803d; text-transform:uppercase; letter-spacing:0.06em;">DEMO OPD PAYMENT RECORD</div>
            <h3 style="margin:2px 0 0; font-size:17px; font-weight:850; color:var(--ink, #0f172a);">${esc(it.clinic_name || "Clinic not recorded")}</h3>
            <div style="font-size:12px; color:var(--muted, #64748b);">AASPAS Pay prototype · Simulated outpatient payment</div>
          </div>
          <button type="button" id="modal-receipt-close-btn" style="font-size:24px; border:none; background:none; cursor:pointer; color:var(--muted, #64748b); line-height:1;">&times;</button>
        </div>

        <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:10px 12px; font-size:12px; margin-bottom:14px; display:grid; grid-template-columns:1fr 1fr; gap:6px;">
          <div><b>Receipt:</b> Simulated AASPAS Pay authorization</div>
          <div><b>Date &amp; Time:</b> Today, ${it.paid_at ? new Date(it.paid_at).toLocaleTimeString() : new Date().toLocaleTimeString()}</div>
          <div><b>Patient:</b> ${esc(patientName)} (${esc(patientUhid)})</div>
          <div><b>Doctor:</b> ${esc(it.doctor_name || "Dr. Divya Mehta")}</div>
          <div><b>Channel:</b> Patient phone · browser handoff</div>
          <div><b>Status:</b> <span class="tag ok" style="font-size:10px">SIMULATED / AUTHORIZED</span></div>
        </div>

        <div style="border:1.5px solid var(--line, #e2e8f0); border-radius:10px; padding:14px; margin-bottom:16px; background:var(--card-sub, #f8fafc);">
          <div style="font-size:11px; font-weight:800; color:var(--muted, #64748b); text-transform:uppercase; margin-bottom:8px;">Itemized Charges</div>
          <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:6px;">
            <span>Doctor Consultation Fee</span>
            <b>₹${esc(it.amount_consultation || 300)}.00</b>
          </div>
          <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:6px;">
            <span>Prescription Medicines</span>
            <b>₹${esc(it.amount_medicines || 450)}.00</b>
          </div>
          ${(it.amount_other && it.amount_other > 0) ? `
          <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:6px;">
            <span>${esc(it.other_description || "Other")}</span>
            <b>₹${esc(it.amount_other)}.00</b>
          </div>` : ''}
          <div style="border-top:1.5px dashed var(--line, #cbd5e1); margin:10px 0;"></div>
          <div style="display:flex; justify-content:space-between; align-items:baseline;">
            <b style="font-size:15px; color:var(--ink, #0f172a);">Simulated total</b>
            <span style="font-size:22px; font-weight:900; color:#15803d;">₹${esc(it.amount_total || 750)}.00</span>
          </div>
        </div>

        <div style="font-size:11px; color:var(--muted, #64748b); text-align:center; margin-bottom:14px;">
          Simulated payment — no real money moved. Authorized exclusively on patient phone.
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center;">
          <button type="button" class="button secondary small" onclick="window.print()" style="padding:8px 16px;">
            🖨️ Print
          </button>
          <button type="button" class="button primary small" id="modal-receipt-ok-btn" style="padding:8px 20px; border-radius:6px;">
            Close
          </button>
        </div>
      </div>
    `;

    modal.querySelector("#modal-receipt-close-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });
    modal.querySelector("#modal-receipt-ok-btn")?.addEventListener("click", () => {
      modal.style.display = "none";
    });
  }

  // ── Phone Card Event Wiring & Live Countdown ──────────────────────────────

  function wirePhoneCardEvents(rootEl, intent, onConfirmed) {
    if (!rootEl) return;
    const it = intent || _activeIntent;

    // Start live countdown timer on phone
    if (_countdownTimerId) {
      clearInterval(_countdownTimerId);
      _countdownTimerId = null;
    }

    const countdownEl = rootEl.querySelector("#aaspas-countdown-display");
    if (countdownEl && it && !["PAID", "SIMULATED"].includes(it.status)) {
      let remaining = parseInt(countdownEl.getAttribute("data-seconds"), 10);
      if (isNaN(remaining) || remaining <= 0) remaining = 900;

      _countdownTimerId = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
          clearInterval(_countdownTimerId);
          _countdownTimerId = null;
          countdownEl.textContent = "00:00 (EXPIRED)";
          const confirmBtn = rootEl.querySelector("#aaspas-pay-confirm-btn");
          if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.textContent = "Payment Request Expired";
          }
          const expiryBox = rootEl.querySelector("#aaspas-expiry-box");
          if (expiryBox) {
            expiryBox.style.background = "#fef2f2";
            expiryBox.style.borderColor = "#fca5a5";
            expiryBox.style.color = "#991b1b";
            expiryBox.innerHTML = "<b>⚠️ Payment request expired (15-min TTL elapsed). Doctor must create a new request.</b>";
          }
        } else {
          countdownEl.textContent = formatCountdown(remaining);
        }
      }, 1000);
    }

    const voiceBtn = rootEl.querySelector("#aaspas-voice-btn");
    const feedbackEl = rootEl.querySelector("#aaspas-voice-feedback");
    const confirmBtn = rootEl.querySelector("#aaspas-pay-confirm-btn");
    const offlineBtn = rootEl.querySelector("#btn-phone-demo-offline");
    const offlineReceiptKey = `aaspas_offline_receipt_${it?.id || ""}`;
    const pendingReceipt = it?.id && localStorage.getItem(offlineReceiptKey);
    if (pendingReceipt && it.status === "PENDING") {
      const note = rootEl.querySelector("#aaspas-offline-receipt-note");
      if (note) note.style.display = "block";
      if (confirmBtn) confirmBtn.disabled = true;
    }
    if (offlineBtn && it?.status === "PENDING" && !pendingReceipt) {
      offlineBtn.style.display = "block";
      offlineBtn.addEventListener("click", async () => {
        if (it.expires_at && Date.now() >= new Date(it.expires_at).getTime()) {
          alert("This cached bill has expired. Ask the doctor to create a fresh request while connected.");
          offlineBtn.disabled = true;
          return;
        }
        const key = "aaspas_demo_balance_inr";
        const balance = Number(localStorage.getItem(key) || 0);
        if (!localStorage.getItem("aaspas_demo_balance_enabled")) {
          if (!confirm("Enable a synthetic demo balance of ₹2,000? This is not real money.")) return;
          localStorage.setItem("aaspas_demo_balance_enabled", "1");
          localStorage.setItem(key, "2000");
        }
        const available = Number(localStorage.getItem(key) || 0);
        if (!Number.isFinite(available) || available < Number(it.amount_total)) {
          alert(`Demo balance is ₹${Math.max(0, available)}. This simulated bill is ₹${it.amount_total}.`);
          return;
        }
        if (!confirm(`Use ₹${it.amount_total} of simulated demo balance? No bank payment will be made.`)) return;
        localStorage.setItem(key, String(available - Number(it.amount_total)));
        localStorage.setItem(offlineReceiptKey, JSON.stringify({ intent_id: it.id, amount: it.amount_total, recorded_at: new Date().toISOString(), status: "PENDING_SYNC" }));
        if (navigator.onLine) {
          _offlineSyncingIntentIds.add(it.id);
          try {
            const synced = await confirmPayment(it.id, "OFFLINE_DEMO", null, true);
            localStorage.removeItem(offlineReceiptKey);
            if (typeof onConfirmed === "function") onConfirmed(synced);
            return;
          } catch (_) { /* Keep the local pending-sync receipt until connectivity returns. */ }
          finally { _offlineSyncingIntentIds.delete(it.id); }
        }
        if (typeof onConfirmed === "function") onConfirmed({ ...it, status: "PENDING_SYNC", stage: "PENDING_SYNC", transaction_ref: `DEMO/OFFLINE/${it.id}` });
      });
    }
    if (pendingReceipt && navigator.onLine && !_offlineSyncingIntentIds.has(it.id)) {
      _offlineSyncingIntentIds.add(it.id);
      confirmPayment(it.id, "OFFLINE_DEMO", null, true).then(synced => {
        localStorage.removeItem(offlineReceiptKey);
        if (typeof onConfirmed === "function") onConfirmed(synced);
      }).catch(() => {}).finally(() => _offlineSyncingIntentIds.delete(it.id));
    }

    voiceBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      voiceBtn.classList.add("listening");
      if (feedbackEl) feedbackEl.textContent = `🎙️ Listening... Say 'Pay ₹${it?.amount_total || DEFAULT_TOTAL}'`;
      speakPrompt(`AASPAS Pay. Please authorize payment of ${it?.amount_total || DEFAULT_TOTAL} rupees.`);

      listenVoiceCommand((heard) => {
        voiceBtn.classList.remove("listening");
        voiceBtn.classList.add("authorized");
        if (feedbackEl) feedbackEl.textContent = `✓ Voice authorized: "${heard}"`;
        speakPrompt("Voice confirmed. Opening demo confirmation.");
        if (it && it.id) {
          updateStage(it.id, "CONFIRMING");
        }
        setTimeout(() => {
          openUPIModal(it, onConfirmed);
        }, 700);
      }, (status) => {
        if (feedbackEl) feedbackEl.textContent = status;
      });
    });

    confirmBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      if (it && it.id) {
        updateStage(it.id, "CONFIRMING");
      }
      openUPIModal(it, onConfirmed);
    });

    rootEl.querySelector("#btn-phone-pay-reject")?.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!confirm("Are you sure you want to reject this payment request?")) return;
      const rejectBtn = rootEl.querySelector("#btn-phone-pay-reject");
      if (rejectBtn) {
        rejectBtn.disabled = true;
        rejectBtn.textContent = "Rejecting...";
      }
      try {
        if (it && it.id) {
          await rejectPayment(it.id);
          if (typeof onConfirmed === "function") {
            onConfirmed({ ...it, status: "REJECTED", stage: "REJECTED" });
          }
        }
      } catch (err) {
        alert("Failed to reject payment: " + err.message);
        if (rejectBtn) {
          rejectBtn.disabled = false;
          rejectBtn.textContent = "[ REJECT ]";
        }
      }
    });

    rootEl.querySelector("#btn-phone-view-prescription")?.addEventListener("click", (e) => {
      e.preventDefault();
      openPrescriptionModal(it);
    });

    rootEl.querySelector("#btn-phone-view-receipt")?.addEventListener("click", (e) => {
      e.preventDefault();
      openReceiptModal(it);
    });

    const doneBtn = rootEl.querySelector("#btn-phone-pay-done");
    doneBtn?.addEventListener("click", () => {
      if (location.pathname.includes("phone.html")) {
        location.reload();
      } else {
        location.href = "#/patient/p-ramesh/dashboard";
      }
    });
  }

  // ── Exports ───────────────────────────────────────────────────────────────

  window.AASPASPay = Object.freeze({
    getOrFetchIntent,
    createIntent,
    updateStage,
    confirmPayment,
    rejectPayment,
    subscribe,
    clearSubscribers,
    startPolling,
    stopPolling,
    openDoctorPaymentCreateModal,
    attachDoctorBillingEvents,
    renderDoctorBillingHtml,
    renderPhoneCardHtml,
    openUPIModal,
    openPrescriptionModal,
    openReceiptModal,
    wirePhoneCardEvents,
    speakPrompt
  });
})();
