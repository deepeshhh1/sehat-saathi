/* Frontend-only Lab & Pharmacist handoff. Order source is the sealed prescription;
   displayed tariffs are editable demo estimates, never a live tariff catalog. */
(() => {
  "use strict";
  const STORE = "sehat-saathi-lab-bill-v1";
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  const data = () => window.SehatSaathiData;
  const read = key => { try { return JSON.parse(localStorage.getItem(STORE) || "{}")[key] || {}; } catch { return {}; } };
  const write = (key, value) => { try { const all = JSON.parse(localStorage.getItem(STORE) || "{}"); all[key] = value; localStorage.setItem(STORE, JSON.stringify(all)); } catch {} };
  const cents = value => Math.round(Number(value || 0));
  const demoTariff = row => {
    const label = String(row.label || "").toLowerCase();
    if (row.kind === "Consultation") return 300;
    if (label.includes("metformin")) return 60;
    if (label.includes("amlodipine")) return 45;
    if (label === "cbc") return 180;
    if (label.includes("creatinine") || label.includes("electrolytes")) return 320;
    if (label.includes("urinalysis") || label.includes("albumin")) return 250;
    return row.kind === "Medicine" ? 120 : 250;
  };

  function getRecord(patientId, consultationId) {
    return (data()?.prescriptions || []).find(rx => rx.patientId === patientId &&
      (!consultationId || rx.consultationId === consultationId) && rx.status === "FINALIZED") || null;
  }

  function render(patient, consultationId) {
    const rx = getRecord(patient.id, consultationId);
    if (!rx) return `<section class="card"><div class="eyebrow">Lab &amp; Pharmacist</div><h1>Finalized order unavailable</h1><p class="subtle">This step requires the exact finalized prescription for this patient. No editable draft will be used.</p><a class="button secondary" href="#/doctor/prescriptions">Return to Prescriptions</a></section>`;
    const key = rx.consultationId || rx.id;
    const saved = read(key);
    const medicines = rx.items || [];
    const labs = rx.investigations || [];
    const summary = rx.clinicalAssessment?.map(item => typeof item === "string" ? item : item.title || item.name).filter(Boolean) || [];
    const rows = [
      ...medicines.map((item, index) => ({ id: `medicine-${index}`, kind: "Medicine", label: [item.medicine, item.strength].filter(Boolean).join(" ") || "Medicine not named", detail: [item.dose, item.frequency, item.duration, item.route].filter(Boolean).join(" · ") })),
      ...labs.map((item, index) => ({ id: `investigation-${index}`, kind: "Investigation", label: typeof item === "string" ? item : item.name || item.title || item.test || "Investigation not named", detail: typeof item === "string" ? "" : item.notes || "" })),
      { id: "consultation-fee", kind: "Consultation", label: "Consultation fee", detail: "Demo tariff · editable by operator" }
    ];
    const rowMarkup = rows.map((row, index) => {
      const stored = saved[row.id];
      const amount = stored === undefined || stored === null || stored === "" ? demoTariff(row) : stored;
      return `<div class="list-row" style="gap:16px;align-items:center"><div style="min-width:0;flex:1"><span class="tag neutral">${esc(row.kind)}</span><b style="margin-left:8px">${esc(row.label)}</b>${row.detail ? `<div class="meta">${esc(row.detail)}</div>` : ""}</div><label style="display:flex;align-items:center;gap:6px;white-space:nowrap">₹ <input aria-label="Demo tariff for ${esc(row.label)}" type="number" min="0" step="1" inputmode="decimal" data-bill-price="${index}" value="${esc(amount)}" style="width:124px"></label></div>`;
    }).join("");

    return `<div class="continuous-consultation lab-handoff-page">
      <header class="consult-top-header"><div class="consult-crumbs"><a href="#/doctor/consultations/${esc(patient.id)}">Consultation</a> / Lab &amp; Pharmacist</div><div class="consult-title-row"><div><div class="eyebrow">POST-CONSULTATION OPERATIONS</div><h1 class="consult-patient-name">Lab &amp; Pharmacist</h1><p class="subtle">${esc(patient.name)} · UHID ${esc(patient.uhid || "Not recorded")} · Prescription ${esc(rx.id)}</p></div><span class="tag ok">DOCTOR ATTESTED · READ ONLY ORDERS</span></div></header>
      <div class="lab-handoff-flow" aria-label="Post consultation handoff"><span class="is-complete">Consultation complete</span><span class="is-complete">Doctor attested</span><span class="is-complete">Orders sealed</span><span class="is-current">Lab / Pharmacy</span></div>
      <section class="card lab-order-summary"><div class="section-head"><div><div class="eyebrow">SEALED CLINICAL ORDERS</div><h2>What happens next</h2><p class="subtle">Read from the finalized prescription; clinical orders cannot be edited here.</p></div><a class="button secondary" href="#/doctor/prescription-record/${encodeURIComponent(rx.id)}">View sealed prescription</a></div>${summary.length ? `<p><b>Assessment:</b> ${summary.map(esc).join(" · ")}</p>` : `<p class="subtle">No assessment was recorded.</p>`}<div class="lab-destination-grid"><div><span class="eyebrow">PHARMACY</span><h3>Medicines · ${medicines.length}</h3>${medicines.length ? medicines.map(item=>`<div class="list-row"><b>${esc([item.medicine,item.strength].filter(Boolean).join(" ")||"Medicine not named")}</b><span>${esc([item.dose,item.frequency,item.duration].filter(Boolean).join(" · "))}</span></div>`).join("") : `<p class="subtle">No medicines prescribed.</p>`}</div><div><span class="eyebrow">LAB</span><h3>Investigations · ${labs.length}</h3>${labs.length ? labs.map(item=>`<div class="list-row"><b>${esc(typeof item === "string" ? item : item.name||item.title||item.test||"Investigation not named")}</b><span>${esc(typeof item === "string" ? "" : item.notes||"")}</span></div>`).join("") : `<p class="subtle">No investigations ordered.</p>`}</div></div><p><b>Advice:</b> ${esc(rx.doctorInstructions || "Not recorded")}</p></section>
      <section class="card lab-billing-summary"><div class="eyebrow">DEMO BILLING REVIEW</div><h2>Checkout summary</h2><p class="subtle">Demo tariff estimates only. They are not a live hospital tariff catalog.</p><div id="lab-bill-rows">${rowMarkup}</div><div class="lab-total-row"><b>Total</b><strong id="lab-bill-total">—</strong></div><div id="beacon-payment-animation" aria-live="polite" hidden style="text-align:center;padding:22px;margin-top:16px;border:1px solid #bae6fd;border-radius:12px;background:#f0f9ff"><style>.beacon-waves{height:90px;width:90px;position:relative;margin:14px auto}.beacon-waves i{position:absolute;inset:8px;border:2px solid #0284c7;border-radius:50%;animation:beacon-wave 1.1s ease-out infinite}.beacon-waves i:nth-child(2){animation-delay:.28s}.beacon-waves i:nth-child(3){animation-delay:.56s}.beacon-waves b{position:absolute;inset:35px;border-radius:50%;background:#0284c7;color:#fff;font-size:10px;display:grid;place-items:center}@keyframes beacon-wave{0%{transform:scale(.35);opacity:.85}100%{transform:scale(1.4);opacity:0}}#beacon-payment-animation[data-beacon-phase="identify"] .beacon-waves i{animation-direction:reverse}#beacon-payment-animation[data-beacon-phase="sent"] .beacon-waves i{animation-play-state:paused;opacity:.35}</style><div class="eyebrow">AASPAS · PAYMENT REQUEST</div><div id="beacon-payment-state" style="font-weight:750;font-size:18px;margin:12px">Sending beacon waves…</div><div class="beacon-waves" aria-hidden="true"><i></i><i></i><i></i><b>●</b></div><small>Sound Beacon interaction is a demo handoff visual; it does not confirm or move money.</small></div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px"><button type="button" class="button primary" data-lab-pay>Pay with Sound Beacon UPI</button><a class="button secondary" href="#/doctor/consultations/${esc(patient.id)}">Back to Consultation</a></div></section>
      <section class="lab-payment-note" id="lab-payment-state"><div class="eyebrow">PAYMENT STATUS</div><p class="subtle">Payment request is available after the bill is reviewed. A request never marks a payment successful.</p></section>
    </div>`;
  }

  function mount(patient, consultationId) {
    const root = document.getElementById("main-content");
    const rx = getRecord(patient.id, consultationId);
    if (!root || !rx) return;
    const key = rx.consultationId || rx.id;
    const rows = [...(rx.items || []), ...(rx.investigations || []), { kind: "consultation-fee" }];
    const ids = rows.map((_, index) => index < (rx.items || []).length ? `medicine-${index}` : index < (rx.items || []).length + (rx.investigations || []).length ? `investigation-${index - (rx.items || []).length}` : "consultation-fee");
    const inputs = [...root.querySelectorAll("[data-bill-price]")];
    const action = root.querySelector("[data-lab-pay]");
    const renderPayment = intent => {
      const host = root.querySelector("#lab-payment-state");
      if (!host) return;
      host.innerHTML = `<div class="eyebrow">PAYMENT STATUS</div>${intent ? window.AASPASPay.renderDoctorBillingHtml(intent, patient) : `<p class="subtle">No payment request yet. Enter verified tariffs above to enable the request.</p>`}`;
      if (intent) {
        host.querySelector("#btn-retry-payment-request")?.addEventListener("click", () => {
          root.querySelector("#lab-bill-rows")?.scrollIntoView({ behavior: "smooth", block: "center" });
          root.querySelector("[data-bill-price]")?.focus();
        });
        host.querySelector("#btn-simulate-phone-confirm")?.addEventListener("click", () => {
          window.AASPASPay?.openUPIModal(intent, confirmed => {
            if (confirmed) renderPayment(confirmed);
          });
        });
      }
    };
    const watchPayment = () => {
      window.AASPASPay?.stopPolling();
      window.AASPASPay?.clearSubscribers?.();
      window.AASPASPay?.startPolling(patient.id, rx.consultationId);
      window.AASPASPay?.subscribe(updated => updated && renderPayment(updated));
    };
    const amounts = () => inputs.map(input => input.value === "" ? null : Number(input.value));
    const updateTotal = () => {
      const values = amounts();
      const valid = values.length === ids.length && values.every(value => value !== null && Number.isInteger(value) && value >= 0);
      const total = valid ? values.reduce((sum, value) => sum + value, 0) : null;
      const totalNode = root.querySelector("#lab-bill-total");
      if (totalNode) totalNode.textContent = total === null ? "Pricing unavailable · enter verified amounts" : `₹${total.toLocaleString("en-IN")}`;
      if (action) action.disabled = !valid || total <= 0;
      write(key, Object.fromEntries(inputs.map((input, i) => [ids[i], input.value])));
    };
    inputs.forEach(input => input.addEventListener("input", updateTotal));
    updateTotal();

    window.AASPASPay?.stopPolling();
    window.AASPASPay?.clearSubscribers?.();
    window.AASPASPay?.getOrFetchIntent(patient.id, rx.consultationId).then(intent => {
      if (intent) {
        const curVals = amounts();
        const curTotal = (curVals.length === ids.length && curVals.every(v => v !== null && !isNaN(v))) ? curVals.reduce((a, b) => a + b, 0) : null;
        if (intent.status === "PENDING" || (curTotal !== null && Number(intent.amount_total) === Number(curTotal))) {
          renderPayment(intent);
          watchPayment();
        } else {
          renderPayment(null);
        }
      }
    });
    let busy = false;
    action?.addEventListener("click", async () => {
      if (busy || action.disabled) return;
      busy = true;
      action.disabled = true;
      const animation = root.querySelector("#beacon-payment-animation");
      const state = root.querySelector("#beacon-payment-state");
      animation.hidden = false;
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      try {
        state.textContent = "Sending beacon waves…";
        animation.dataset.beaconPhase = "send";
        await wait(700);
        state.textContent = "Identifying payment point…";
        animation.dataset.beaconPhase = "identify";
        await wait(700);
        state.textContent = "Establishing payment request…";
        animation.dataset.beaconPhase = "sent";
        await wait(600);
        const values = amounts();
        const medCount = (rx.items || []).length;
        const labCount = (rx.investigations || []).length;
        const medTotal = values.slice(0, medCount).reduce((a, b) => a + b, 0);
        const intent = await window.AASPASPay.createIntent({
          patient_id: patient.id,
          consultation_id: rx.consultationId,
          prescription_id: rx.id,
          amount_consultation: cents(values[medCount + labCount]),
          amount_medicines: cents(medTotal),
          amount_other: cents(values.slice(medCount, medCount + labCount).reduce((a, b) => a + b, 0)),
          other_description: labCount ? "Verified investigation tariff entered in lab workspace" : null,
          amount_total: cents(values.reduce((a, b) => a + b, 0))
        });
        if (!intent?.id) throw new Error("Payment request was not created by the payment service.");
        await window.AASPASPay.updateStage(intent.id, "WAITING_FOR_PHONE");
        state.textContent = "Payment request sent";
        renderPayment(intent);
        await wait(350);
        watchPayment();
        animation.hidden = true;
      } catch (error) {
        state.textContent = `Payment request not sent · ${error.message}`;
      } finally {
        busy = false;
        action.disabled = false;
      }
    });
  }

  window.SehatSaathiLabPharmacy = Object.freeze({ render, mount });
})();
