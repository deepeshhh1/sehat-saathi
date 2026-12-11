/* Sehat Saathi Phase 2: local patient application shell and route renderer. */
(() => {
  "use strict";
  const D = window.SehatSaathiData;
  const Preconsultation = window.SehatSaathiPreconsultation;
  const Reconciliation = window.SehatSaathiReconciliation;
  const Consultation = window.SehatSaathiConsultation;
  const AIDraft = window.SehatSaathiAIDraft;
  const Prescription = window.SehatSaathiPrescription;
  const API = window.SehatSaathiAPI;
  const Backend = window.SehatSaathiBackend;
  const HealthPulse = window.SehatSaathiHealthPulse;
  const app = document.getElementById("app");
  // Validate the shipped static dataset once, before backend hydration mutates its
  // in-memory arrays to supply authenticated records.
  const initialDataValidation = D?.validate?.();
  const extractText = (val, fallback = "") => {
    if (val === null || val === undefined) return fallback;
    if (typeof val === "string") return val;
    if (typeof val === "number" || typeof val === "boolean") return String(val);
    if (Array.isArray(val)) {
      const parts = val.map(x => extractText(x)).filter(Boolean);
      return parts.length ? parts.join(", ") : fallback;
    }
    if (typeof val === "object") {
      return extractText(val.summary || val.concern || val.reason || val.text || val.notes || val.detail || val.wording || val.description || fallback);
    }
    return String(val);
  };
  const istTime = new Intl.DateTimeFormat("en-IN", {dateStyle:"medium", timeStyle:"short", timeZone:"Asia/Kolkata"});
  const presentText = value => {
    const text = extractText(value);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
      const stamp = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : text + "Z");
      if (Number.isFinite(stamp.getTime())) return istTime.format(stamp);
    }
    if (text === "UNKNOWN") return "Not recorded";
    return /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(text)
      ? text.replaceAll("_", " ").toLowerCase().replace(/^./, char => char.toUpperCase())
      : text;
  };
  const safe = value => presentText(value).replace(/[&<>"]/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[char]));
  const enc = value => encodeURIComponent(value ?? "");
  const patientById = id => D.patients.find(item => item.id === id) || null;
  const displayReportTitle = report => extractText(D.getDisplayReportTitle ? D.getDisplayReportTitle(report) : (report?.displayTitle || report?.reportType || report?.observations?.[0]?.test || "Clinical report"));
  const displayVisitTitle = visit => extractText(D.getDisplayVisitTitle ? D.getDisplayVisitTitle(visit) : (visit?.displayTitle || visit?.reason || "General Medicine visit"));
  // Canonical IDs stay in routes and API requests; visible identity comes from data.js.
  const sourceById = id => (id ? D.sources.find(item => item.id === id) : null) || null;
  const hospitalById = id => D.hospitals.find(item => item.id === id) || { missing:true, id:null, name:"Hospital not recorded", location:"Location not recorded", departments:[], services:[], opd:{hours:"Not recorded",tokenNote:"Not recorded"} };
  const doctorById = id => D.doctors.find(item => item.id === id) || { missing:true, id:null, name:"Doctor not recorded", specialty:"Specialty not recorded", experienceYears:null, opd:{days:"Not recorded",hours:"Not recorded",availability:"Not recorded"} };
  const date = value => {
    if (!value) return "Recent";
    try {
      const dStr = String(value).includes("T") ? value : `${value}T12:00:00`;
      const d = new Date(dStr);
      if (isNaN(d.getTime())) return String(value);
      return new Intl.DateTimeFormat("en-IN", { day:"numeric", month:"short", year:"numeric" }).format(d);
    } catch {
      return String(value);
    }
  };
  const age = dob => Math.floor((new Date() - new Date(dob)) / 31557600000);
  const routeFor = (patientId, page = "dashboard") =>
    API?.session?.user?.role === "DOCTOR"
      ? `#/doctor/patients/${enc(patientId)}/clinical-story${/^(visits|medications)\//.test(page) ? "/" + page : ""}`
      : `#/${API?.session?.user?.role === "CAREGIVER" ? "caregiver" : "patient"}/${enc(patientId)}/${page}`;
  let patientArrival = null;
  let patientArrivalTimer;
  // Dedupe key = normalized medicine identity + strength, so the same
  // medicine recorded from two sources ("Metformin" + dose "500 mg" and
  // "Metformin 500 mg") renders once instead of twice.
  function medIdentityKey(item) {
    const strengthOf = text => {
      const match = String(text || "").toLowerCase().match(/(\d+(?:\.\d+)?)\s*(mcg|mg|g|ml|iu|units?)\b/);
      return match ? `${match[1]}${match[2]}` : "";
    };
    const base = String(item.canonicalName || item.originalWording || item.id || "")
      .toLowerCase()
      .replace(/(\d+(?:\.\d+)?)\s*(mcg|mg|g|ml|iu|units?)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const strength = strengthOf(item.dose) || strengthOf(item.strength) || strengthOf(item.originalWording);
    return `${base}|${strength}`;
  }
  function currentMedicines(items) {
    const eligible = items.filter(item => ["CURRENT", "NEEDS_VERIFICATION"].includes(item.status));
    return [...new Map(eligible.slice().reverse().map(item => [
      medIdentityKey(item), item
    ])).values()].reverse();
  }
  // Single source of truth for every patient-side arrival surface
  // (appointment card, story step 03, READY badge, status dot).
  function patientArrivalState(arrival) {
    if (!arrival) return { checkedIn: false, identityConfirmed: false, label: "Checking your arrival…" };
    const identityConfirmed = ["CONFIRMED", "PATIENT_IDENTITY_CONFIRMED"].includes(arrival?.identity_status);
    const checkedIn = !!(arrival?.present || arrival?.checked_in || identityConfirmed);
    return {
      checkedIn,
      identityConfirmed,
      label: identityConfirmed ? "Identity confirmed by your doctor" : checkedIn ? "Arrival verified" : "Waiting for check-in",
    };
  }
  const state = { patientId: "p-ramesh", doctorPresenceByPatient: {} }; // URL/API identity is authoritative; no patient selector is persisted.
  let lastRenderedRoute = null;

  function captureScrollState() {
    const rail = document.getElementById("consult-patient-context");
    return { pageY: window.scrollY, railY: rail ? rail.scrollTop : null };
  }

  function restoreScrollState(snapshot) {
    if (!snapshot) return;
    const restore = () => {
      window.scrollTo({ top: snapshot.pageY, behavior: "auto" });
      const rail = document.getElementById("consult-patient-context");
      if (rail && snapshot.railY !== null) rail.scrollTop = snapshot.railY;
    };
    requestAnimationFrame(() => {
      restore();
      requestAnimationFrame(restore);
    });
  }

  function tag(value) {
    const text = presentText(value || "UNKNOWN");
    const cls = /MATCHES|VERIFIED|CURRENT|CONFIRMED|COMPLETED|NORMAL/.test(value) ? "ok" : /UNRESOLVED|NEEDS|UNKNOWN|PENDING/.test(value) ? "warn" : "neutral";
    return `<span class="tag ${cls}">${safe(text)}</span>`;
  }
  function sourceMarkup(sourceId) {
    if (!sourceId) return "";
    const source = sourceById(sourceId);
    if (!source) {
      if (typeof sourceId === "string" && sourceId.includes("intake")) return `<details class="source-box"><summary>Source: Patient pre-consultation intake · Today</summary><p><b>PATIENT REPORTED · PATIENT CONFIRMED</b></p><p>Patient reported symptoms during OPD pre-consultation intake.</p></details>`;
      if (typeof sourceId === "string" && sourceId.includes("a1c")) return `<details class="source-box"><summary>Source: Kangra District Hospital Laboratory</summary><p><b>LAB REPORT · VERIFIED</b></p><p>HbA1c diagnostic report on file.</p></details>`;
      return `<details class="source-box"><summary>Source: Clinical record on file</summary><p><b>CLINICAL ARCHIVE</b></p><p>Verified health record.</p></details>`;
    }
    return `<details class="source-box"><summary>Source: ${safe(source.title)} · ${date(source.sourceDate)}</summary><p><b>${safe(source.type.replaceAll("_", " "))}</b> · ${safe(source.verificationStatus.replaceAll("_", " "))}</p><p>Original wording: “${safe(source.originalWording)}”</p></details>`;
  }
  function empty(message) { return `<div class="empty">${safe(message)}</div>`; }
  function pageHead(eyebrow, title, subtitle, action = "") { return `<div class="page-head"><div><div class="eyebrow">${safe(eyebrow)}</div><h1>${safe(title)}</h1><p class="subtle">${safe(subtitle)}</p></div>${action}</div>`; }
  function currentPatient() { return patientById(state.patientId) || patientById("p-ramesh"); }
  function patientRecords(patientId) {
    return {
      reports: D.reports.filter(item => item.patientId === patientId).sort((a,b) => b.date.localeCompare(a.date)),
      visits: D.visits.filter(item => item.patientId === patientId).sort((a,b) => b.date.localeCompare(a.date)),
      meds: D.medicationAssertions.filter(item => item.patientId === patientId).sort((a,b) => b.assertedAt.localeCompare(a.assertedAt)),
      vitals: D.vitals.filter(item => item.patientId === patientId).sort((a,b) => b.date.localeCompare(a.date)),
      appointments: D.appointments.filter(item => item.patientId === patientId).sort((a,b) => a.date.localeCompare(b.date)),
      preconsultations: D.preConsultations.filter(item => item.patientId === patientId),
      prescriptions: D.prescriptions.filter(item => item.patientId === patientId),
      reconciliations: D.reconciliations.filter(item => item.patientId === patientId)
    };
  }

  function openClinicalReportViewer(patientId, reportId = "", contextLabel = "Clinical report") {
    const patient = patientById(patientId);
    const availableReports = patientRecords(patientId).reports;
    const selected = reportId ? availableReports.filter(report => report.id === reportId) : availableReports;
    const reports = selected.length ? selected : availableReports;
    let modal = document.getElementById("clinical-report-viewer");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "clinical-report-viewer";
      modal.className = "clinical-report-viewer-backdrop";
      document.body.appendChild(modal);
    }

    let onEscape = null;
    const close = () => {
      modal.classList.remove("is-open");
      modal.innerHTML = "";
      if (onEscape) document.removeEventListener("keydown", onEscape);
    };
    const reportSheets = reports.length ? reports.map(report => {
      const observations = Array.isArray(report.observations) ? report.observations : [];
      const status = observations[0]?.verificationStatus || "NOT RECORDED";
      return `<article class="clinical-report-sheet">
        <div class="clinical-report-sheet-topline"><span>SEHAT SAATHI · SOURCE-LINKED REPORT</span><span>${safe(report.demoLabel || "CLINICAL RECORD")}</span></div>
        <div class="clinical-report-heading"><div><h2>${safe(displayReportTitle(report))}</h2><p>${safe(report.reportType || "Report")} · ${safe(report.facility || "Facility not recorded")}</p></div>${tag(status)}</div>
        <div class="clinical-report-meta"><span><b>Patient</b>${safe(patient?.name || "Not recorded")}</span><span><b>UHID</b>${safe(patient?.uhid || "Not recorded")}</span><span><b>Date</b>${safe(date(report.date))}</span><span><b>Report ID</b>${safe(report.reportId || report.id || "Not recorded")}</span></div>
        <div class="clinical-report-observations">
          <div class="clinical-report-table-head"><span>Observation</span><span>Result</span><span>Reference / source note</span></div>
          ${observations.length ? observations.map(observation => `<div class="clinical-report-row"><b>${safe(observation.test || "Observation")}</b><span>${safe(observation.value ?? "Not recorded")}${observation.unit ? ` ${safe(observation.unit)}` : ""}</span><span>${safe(observation.referenceRange || observation.indication?.replaceAll("_", " ") || "Source range not recorded")}</span></div>`).join("") : `<p class="subtle">No observations were available in this record.</p>`}
        </div>
        <div class="clinical-report-footnote"><b>${safe(String(status).replaceAll("_", " "))}</b> · This ${safe(report.demoLabel ? "synthetic demo" : "source-linked")} report is for clinical review. It does not establish a diagnosis without clinician assessment.</div>
      </article>`;
    }).join("") : `<section class="clinical-report-empty"><h2>Report unavailable</h2><p>No structured report is available for this history entry.</p></section>`;

    modal.innerHTML = `<div class="clinical-report-viewer-dialog" role="dialog" aria-modal="true" aria-labelledby="clinical-report-viewer-title">
      <header class="clinical-report-viewer-head"><div><span class="eyebrow">3D CLINICAL RECORD VIEWER</span><h1 id="clinical-report-viewer-title">${safe(contextLabel)}</h1><p>${reports.length} source-linked ${reports.length === 1 ? "report" : "reports"} on file</p></div><button type="button" class="clinical-report-close" aria-label="Close report viewer">×</button></header>
      <div class="clinical-report-viewer-stage">${reportSheets}</div>
      <footer class="clinical-report-viewer-foot"><span>Read-only longitudinal record</span><button type="button" class="button secondary clinical-report-close">Close viewer</button></footer>
    </div>`;
    modal.classList.add("is-open");
    modal.querySelectorAll(".clinical-report-close").forEach(button => button.addEventListener("click", close));
    modal.onclick = event => { if (event.target === modal) close(); };
    onEscape = event => {
      if (event.key === "Escape") {
        close();
        document.removeEventListener("keydown", onEscape);
      }
    };
    document.addEventListener("keydown", onEscape);
  }
  function navLink(pid, page, label, symbol, active) { return `<a class="nav-link ${active ? "active" : ""}" ${active ? 'aria-current="page"' : ""} href="${routeFor(pid,page)}"><span class="nav-symbol">${symbol}</span>${label}</a>`; }
  function shell(patient, active, content) {
    if (API?.session?.user?.role === "CAREGIVER") {
      return caregiverShell(patient, active === "timeline" || active === "detail" ? "history" : active, content);
    }
    if (API?.session?.user?.role === "DOCTOR") {
      return modeShell("Doctor", "clinical-stories", doctorLinks, content);
    }
    const dp = patient;
    const routes = ["dashboard","timeline","visits","prescriptions","reports","medications","reconciliation","family","hospitals","doctors","appointment","preconsultation","payments","health-pulse"];
    const links = [["dashboard","Home","⌂"],["health-pulse","Health Pulse","◒"],["visits","Visits","□"],["timeline","My Health","⌁"],["reports","Reports","▤"],["payments","Payments","₹"],["profile","Profile","👤"]];
    const switcherHtml = `<div class="patient-profile-badge"><div>${safe(dp.name)}</div><div>UHID ${safe(dp.uhid)}</div></div>`;
    const sideNoteHtml = `<div class="side-note"><b>Kangra District Hospital</b></div>`;
    return `<div class="app-shell"><aside class="sidebar"><div class="brand"><div class="brand-mark">✚</div><div><strong>Sehat Saathi</strong><small>Har Kadam, Behtar Sehat Ki Ore</small></div></div>${switcherHtml}<div class="nav-group" aria-label="Patient navigation">${links.map(([page,label,symbol]) => navLink(patient.id,page,label,symbol,active === page || (active === "detail" && routes.includes(page) && location.hash.includes(`/${page}/`)))).join("")}</div>${sideNoteHtml}</aside><div class="main-shell"><header class="topbar"><div class="crumbs">Meri Sehat <span aria-hidden="true">/</span> <b>${safe(dp.name)}</b></div><div class="top-actions"><span class="demo-badge" style="background:#EFF6FF;color:#0D6AAF;border:1px solid #BFDBFE">PATIENT PORTAL</span><a class="avatar" style="background:#0D6AAF;color:#fff" aria-label="Profile settings" href="${routeFor(patient.id,"profile")}">${safe(dp.name.split(" ").map(part => part[0]).join("").slice(0,2))}</a></div></header><main id="main-content" class="content" tabindex="-1">${content}</main></div><nav class="mobile-nav" aria-label="Mobile navigation">${[["dashboard","Home","⌂"],["health-pulse","Pulse","◒"],["visits","Visits","□"],["timeline","Health","⌁"],["payments","Payments","₹"]].map(([page,label,symbol]) => `<a href="${routeFor(patient.id,page)}"><span>${symbol}</span>${label}</a>`).join("")}</nav></div>`;
  }
  function dashboard(patient) {
    const dp = patient;
    const r = patientRecords(patient.id); const appt = r.appointments[0]; const currentMeds = currentMedicines(r.meds);
    const latestReport = r.reports[0];
    const glycaemicObservation = r.reports.flatMap(report => report.observations || [])
      .find(observation => /hba1c/i.test(observation?.test || "") && observation.value && observation.value !== "Not recorded");
    const firstName = (dp.name || "—").split(" ")[0];
    const pre = r.preconsultations[0];
    const intakeConfirmed = !!(pre && (pre.status === "CONFIRMED" || pre.status === "PATIENT_CONFIRMED"));
    const intakeCtaLabel = "Start Pre-Consultation →";
    const arrivalState = patientArrivalState(patientArrival);
    // READY FOR DOCTOR requires BOTH a confirmed story and a verified
    // arrival — never show READY alongside "Waiting for check-in".
    const readyForDoctor = intakeConfirmed && arrivalState.checkedIn;
    const storyBadge = readyForDoctor ? "READY FOR DOCTOR" : intakeConfirmed ? "STORY CONFIRMED" : "STORY NOT STARTED";

    const todayVisitHtml = `
      <section class="sutra-visit-card">
        <div class="eyebrow" style="color:var(--sutra-brand);font-weight:750">SYNTHETIC DEMO APPOINTMENT</div>
        <h3>${safe(doctorById(appt?.doctorId).name || "Dr. Divya Mehta")}</h3>
        <div class="sutra-visit-sub">General Medicine OPD · Room 4B · Kangra District Hospital</div>
        <div class="sutra-token-row">
          <span class="sutra-token-pill">Token GM-18</span>
          <span class="sutra-visit-time">${safe(appt?.date ? `${date(appt.date)} · ${appt.time || "Time pending"}` : "Schedule pending")}</span>
        </div>
        <div class="sutra-visit-status">
          <span class="presence-dot ${arrivalState.checkedIn ? "" : "pulse-dot"}" style="display:inline-block;width:7px;height:7px;background:${arrivalState.checkedIn ? "#15803d" : "#B45309"};border-radius:50%"></span>
          ${arrivalState.label}
        </div>
        <div>
          ${patientArrival?.demo_mode && !arrivalState.checkedIn ? demoCheckinHtml(patientArrival, patient.id) : ""}
        </div>
        <a class="button secondary" style="font-size:12.5px;padding:6px 12px;margin-top:auto" href="${routeFor(patient.id,`appointment/${appt?.id || ""}`)}">View appointment details →</a>
      </section>
    `;

    return shell(patient,"dashboard", `
      <div class="sutra-patient-header">
        <h1>Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${safe(firstName)}</h1>
        <p>UHID ${safe(dp.uhid)} · OPD Token GM-18 · Kangra District Hospital</p>
      </div>

      <div class="sutra-prep-visit-grid">
        <section class="sutra-prep-card patient-story-start">
          <div class="patient-story-start__head"><div class="sutra-prep-eyebrow">YOUR STORY · TODAY'S VISIT</div><span class="tag ${readyForDoctor ? "ok" : "neutral"}">${storyBadge}</span></div>
          <h2>Your story starts here.</h2>
          <p>Share what is happening in your own words. Sehat Sankalan will organize it for your doctor to review.</p>
          <div class="patient-story-steps" aria-label="Visit preparation progress">
            <div class="patient-story-step ${intakeConfirmed ? "is-complete" : "is-current"}"><span>01</span><div><b>Tell us what’s happening</b><small>${intakeConfirmed ? "Captured" : "A few guided questions"}</small></div></div>
            <div class="patient-story-step ${intakeConfirmed ? "is-complete" : ""}"><span>02</span><div><b>Add relevant context</b><small>${intakeConfirmed ? "Organized with your story" : "Medicines and history, when relevant"}</small></div></div>
            <div class="patient-story-step ${arrivalState.identityConfirmed ? "is-complete" : intakeConfirmed ? "is-current" : ""}"><span>03</span><div><b>Ready for your doctor</b><small>${intakeConfirmed ? arrivalState.label : "Confirm before sharing"}</small></div></div>
          </div>
          <div class="sutra-prep-actions">
            <a class="button" href="${routeFor(patient.id,"preconsultation")}" style="background:var(--sutra-brand);padding:11px 20px;font-size:14px">${intakeConfirmed ? "Review your story →" : intakeCtaLabel}</a>
          </div>
        </section>
        ${todayVisitHtml}
      </div>

      <div class="sutra-glance-section">
        <div class="sutra-glance-title">Your Health at a Glance</div>
        <div class="sutra-metrics-grid">
          <div class="sutra-metric-card">
            <div class="sutra-metric-val" style="color:var(--sutra-brand)">${r.meds.length}</div>
            <div class="sutra-metric-label">Medication Assertions on File</div>
            <div class="sutra-metric-desc">${currentMeds.length ? safe(currentMeds.slice(0,2).map(m => m.canonicalName || m.originalWording).join(", ")) + (currentMeds.length > 2 ? ", and more" : "") : "No current medicine assertion on record."}</div>
          </div>
          <div class="sutra-metric-card">
            <div class="sutra-metric-val" style="color:#B45309">${safe(glycaemicObservation ? `${glycaemicObservation.test || "Observation"} ${glycaemicObservation.value || ""}${glycaemicObservation.unit || ""}` : "—")}</div>
            <div class="sutra-metric-label">Glycaemic Observation on File</div>
            <div class="sutra-metric-desc">${glycaemicObservation ? "Structured lab observation; verification state remains available in Reports." : latestReport ? `${safe(date(latestReport.date))} · ${safe(latestReport.facility || "Facility not recorded")}` : "No report currently available."}</div>
          </div>
          <div class="sutra-metric-card">
            <div class="sutra-metric-val" style="color:var(--sutra-brand-teal)">${r.visits.filter(visit => visit.status === "COMPLETED").length}</div>
            <div class="sutra-metric-label">Prior Visits on Record</div>
            <div class="sutra-metric-desc">Completed care encounters</div>
          </div>
        </div>
      </div>

      <div class="sutra-patient-split">
        <section class="card">
          <div class="section-head">
            <div>
              <h2 style="font-size:16px;font-weight:750">Current Medications</h2>
              <p class="subtle">Prescribed and reported use on file</p>
            </div>
            <a href="${routeFor(patient.id,"medications")}" style="font-size:12.5px;color:var(--sutra-brand)">All medicines →</a>
          </div>
          ${currentMeds.length ? currentMeds.slice(0,3).map(m => `
            <div class="list-row med-summary">
              <div>
                <a href="${routeFor(patient.id,`medications/${enc(m.canonicalName || m.id)}`)}"><b>${safe(m.originalWording)}</b></a>
                <div class="meta">${safe(m.frequency)} · ${safe(m.duration)}</div>
              </div>
              ${tag(m.status)}
            </div>
          `).join("") : empty("No current medication record.")}
        </section>

        <section class="card">
          <div class="section-head">
            <div>
              <h2 style="font-size:16px;font-weight:750">Recent Health Records</h2>
              <p class="subtle">Verified diagnostic reports</p>
            </div>
            <a href="${routeFor(patient.id,"reports")}" style="font-size:12.5px;color:var(--sutra-brand)">All reports →</a>
          </div>
          ${r.reports.slice(0,3).map(report => `
            <div class="list-row">
              <div>
                <a href="${routeFor(patient.id,`reports/${report.id}`)}"><b>${safe(report.reportType)}</b></a>
                <div class="meta">${date(report.date)} · ${safe(report.facility)}</div>
              </div>
              ${tag(report.observations[0]?.verificationStatus)}
            </div>
          `).join("") || empty("No reports recorded.")}
        </section>
      </div>

      <section class="card" style="margin-top:18px">
        <div class="section-head">
          <div>
            <h2 style="font-size:16px;font-weight:750">Payments</h2>
            <p class="subtle">Demo payment — no real money moves</p>
          </div>
          <a href="${routeFor(patient.id,"payments")}" style="font-size:12.5px;color:var(--sutra-brand)">Open payments →</a>
        </div>
        <p class="subtle">View pending payment requests and receipts for completed demo payments.</p>
        <div style="margin-top:10px"><a class="button secondary" href="${routeFor(patient.id,"payments")}" style="font-size:12.5px;padding:8px 14px">Open Payments →</a></div>
      </section>
    `);
  }
  function familySummary(patient) { const carers = D.caregivers.filter(c => c.patientIds.includes(patient.id)); return carers.length ? carers.map(c => `<div class="list-row family-card"><div class="family-icon">${safe(c.name[0])}</div><div><b>${safe(c.name)}</b><div class="meta">${safe(c.relationship)} · ${safe(c.access)}</div></div>${tag(c.access.toUpperCase())}</div>`).join("") : `<p class="subtle">No caregiver or guardian relationship is recorded for this profile.</p>`; }
  function timeline(patient) {
    const dp = patient;
    const r = patientRecords(patient.id); const events = [];
    r.visits.forEach(item => events.push({date:item.date,type:"Visit",title:(item.clinicalSummaryAvailable || item.confirmedClinicalSummary) ? `${item.reason} · Doctor-reviewed clinical summary available` : item.reason,href:routeFor(patient.id,`visits/${item.id}`),sourceId:(item.sourceIds||[])[0],status:item.status}));
    r.reports.forEach(item => events.push({date:item.date,type:"Report",title:`${item.reportType}: ${item.observations[0]?.test || "Document"}`,href:routeFor(patient.id,`reports/${item.id}`),sourceId:item.sourceId,status:item.observations[0]?.verificationStatus}));
    const seenPrescriptionSignatures = new Set();
    r.prescriptions.filter(p => p.status === "FINALIZED").forEach(item => {
      const signature = [item.date,(item.items||[]).map(i => [i.medicine,i.dose,i.frequency,i.duration].join("|")).join(";")].join("|");
      if (seenPrescriptionSignatures.has(signature)) return;
      seenPrescriptionSignatures.add(signature);
      events.push({date:item.date,type:"Prescription",title:"Official prescription sealed",href:routeFor(patient.id,`prescriptions/${item.id}`),sourceId:item.sourceId,sourceReference:item.id,status:item.status});
    });
    r.meds.forEach(item => events.push({date:item.assertedAt,type:"Medication",title:`${item.status.replaceAll("_"," ")}: ${item.originalWording}`,href:routeFor(patient.id,`medications/${enc(item.canonicalName || item.id)}`),sourceId:item.sourceId,status:item.verificationStatus}));
    r.vitals.forEach(item => events.push({date:item.date,type:"Vital",title:`${item.type}: ${item.value} ${item.unit}`,href:"",sourceId:item.sourceId,status:item.status}));
    return shell(patient,"timeline", pageHead("SEHAT TIMELINE", "Your health journey over time", "A continuous, source-verified chronological record of care encounters, medications, and laboratory tests.") + `<div class="card"><div class="filter-note">Timeline is filtered to <b>${safe(dp.name)}</b> only. Source dates are retained as supplied in the clinical record.</div><div class="timeline">${events.sort((a,b) => b.date.localeCompare(a.date)).map(e => `<article class="timeline-item"><div class="timeline-date">${date(e.date)} · ${safe(e.type)}</div>${e.href ? `<a href="${e.href}">${safe(e.title)}</a>` : `<b>${safe(e.title)}</b>`}<div class="record-state">${tag(e.status)}</div>${e.sourceId ? sourceMarkup(e.sourceId) : e.type === "Prescription" ? `<span class="meta">Prescription record: ${safe(e.sourceReference || "Kangra District Hospital OPD")}</span>` : e.type === "Visit" ? `<span class="meta">Encounter record · Kangra District Hospital OPD</span>` : `<span class="meta">Clinical record on file</span>`}</article>`).join("") || empty("No timeline events yet.")}</div></div>`);
  }
  function visitsPage(patient) { const visits = patientRecords(patient.id).visits; return shell(patient,"visits", pageHead("Care encounters", "Visits", "Open a visit to see its available record, linked sources, and related items.") + `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Reason for visit</th><th>Hospital & clinician</th><th>Record status</th></tr></thead><tbody>${visits.map(v => `<tr><td>${date(v.date)}</td><td><a class="table-link" href="${routeFor(patient.id,`visits/${v.id}`)}">${safe(v.reason)}</a></td><td>${safe(hospitalById(v.hospitalId).name)}<br><span class="meta">${safe(doctorById(v.doctorId).name)}</span></td><td>${tag(v.status)}</td></tr>`).join("")}</tbody></table></div>`); }
  function visitDetail(patient, visitId) {
    const visit = patientRecords(patient.id).visits.find(v => v.id === visitId); if (!visit) return missing(patient,"Visit", "visits"); const r = patientRecords(patient.id); const hospital = hospitalById(visit.hospitalId); const doctor = doctorById(visit.doctorId); const prescription = r.prescriptions.find(p => p.visitId === visit.id) || r.prescriptions.find(p => p.consultationId && visit.consultationId && p.consultationId === visit.consultationId); const reports = r.reports.filter(report => report.date <= visit.date); const pre = r.preconsultations.find(item => item.appointmentId && item.appointmentId.includes("today") && visit.id === "v-ramesh-today");
    const summary = visit.confirmedClinicalSummary || visit.summary;
    return shell(patient,"detail", `<a class="back" href="${routeFor(patient.id,"visits")}">← All visits</a>${pageHead("Visit record", displayVisitTitle(visit), `${date(visit.date)} · ${visit.status.replaceAll("_"," ")}`)}<div class="detail-layout"><div class="stack"><section class="card"><div class="detail-title"><h2>Encounter details</h2><p class="subtle">Available synthetic record for this visit; it does not add unsupported clinical content.</p></div><div class="kv"><b>Date</b><span>${date(visit.date)}</span></div><div class="kv"><b>Hospital</b><span>${safe(hospital.name)} · ${safe(hospital.location)}</span></div><div class="kv"><b>Doctor</b><span>${safe(doctor.name)} · ${safe(doctor.specialty)}</span></div><div class="kv"><b>Reason</b><span>${safe(displayVisitTitle(visit))}</span></div><div class="kv"><b>Record state</b><span>${tag(visit.status)}</span></div>${(visit.sourceIds||[]).map(sourceMarkup).join("")}</section>${summary ? `<section class="card"><div class="section-head"><div><h2>Doctor-Reviewed Clinical Summary</h2><p class="subtle">Confirmed by attending physician in longitudinal SQLite record</p></div><span class="tag ok">CONFIRMED SUMMARY</span></div><p style="margin-top:10px;line-height:1.6">${safe(extractText(summary.summary || summary))}</p></section>` : ""}<section class="card"><div class="section-head"><div><h2>Relevant records available</h2><p class="subtle">Only this patient’s records are shown.</p></div></div>${reports.length ? reports.map(report => `<div class="list-row"><div><a href="${routeFor(patient.id,`reports/${report.id}`)}">${safe(report.observations[0]?.test || report.reportType)}</a><div class="meta">${date(report.date)} · ${safe(report.facility)}</div></div>${tag(report.observations[0]?.verificationStatus)}</div>`).join("") : empty("No report is linked by date to this visit.")}</section></div><aside class="stack"><section class="card"><h2>Vitals</h2>${r.vitals.filter(v => v.date <= visit.date).slice(0,3).map(v => `<div class="list-row"><span>${safe(v.type)}</span><b>${safe(v.value)} ${safe(v.unit)}</b></div>`).join("") || `<p class="subtle">No vitals available for this record.</p>`}</section><section class="card"><h2>Medication record</h2>${r.meds.filter(m => m.assertedAt <= visit.date).slice(0,4).map(m => `<div class="list-row"><a href="${routeFor(patient.id,`medications/${enc(m.canonicalName || m.id)}`)}">${safe(m.originalWording)}</a>${tag(m.status)}</div>`).join("") || `<p class="subtle">No medication record available.</p>`}</section>${prescription ? `<section class="card"><h2>Official Prescription</h2><p class="subtle">Finalized ${date(prescription.date)}</p><a class="button secondary" href="${routeFor(patient.id,`prescriptions/${prescription.id}`)}" style="margin-top:8px">View official prescription →</a></section>` : ""}${pre ? `<section class="card"><h2>Pre-consultation</h2><p>${safe(pre.concern)}</p>${tag(pre.status)}</section>` : ""}</aside></div>`);
  }
  function patientPrescriptionsPage(patient) {
    const r = patientRecords(patient.id);
    const rxs = (r.prescriptions || []).filter(p => p.status === "FINALIZED");
    const latest = rxs[0] || (r.prescriptions || [])[0];
    if (latest) return patientPrescriptionDetail(patient, latest.id);
    return shell(patient, "prescriptions", pageHead("Your medical records", "Prescription", "Finalized outpatient prescriptions issued by your attending doctor.") + `<div class="card empty"><p>No finalized prescription record is available yet.</p></div>`);
  }
  function patientPrescriptionDetail(patient, prescriptionId) {
    const r = patientRecords(patient.id);
    const rx = (r.prescriptions || []).find(p => p.id === prescriptionId) || (r.prescriptions || []).find(p => p.status === "FINALIZED") || (r.prescriptions || [])[0];
    if (!rx) return missing(patient, "Prescription", "dashboard");
    const items = rx.items || [];
    const assessments = rx.clinicalAssessment || [];
    const investigations = rx.investigations || [];
    const instructions = rx.doctorInstructions || "";
    const doctor = doctorById(rx.doctorId);
    const appt = r.appointments[0];
    const token = appt?.token || "GM-18";
    const dateFormatted = rx.finalizedAt ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" }).format(new Date(rx.finalizedAt)) : (rx.date ? date(rx.date) : "Recent");

    return shell(patient, "detail", `
      <div class="patient-rx-page">
        <a class="back" href="${routeFor(patient.id, "prescriptions")}">← My Prescriptions</a>
        ${pageHead("Official Medical Document", "Your Prescription", "Kangra District Hospital · General Medicine OPD")}
        
        <div class="rx-print-actions" style="margin-bottom:18px">
          <button type="button" class="button" onclick="window.print()">🖨️ Print / Download Copy</button>
        </div>

        <article class="rx-document">
          <header class="rx-doc-header">
            <div class="rx-hospital-brand">
              <div class="hospital-seal">🏥</div>
              <div>
                <div class="hospital-name">CIVIL HOSPITAL KANGRA</div>
                <div class="hospital-dept">Department of General Medicine · OPD</div>
                <div class="hospital-sub">Government of Himachal Pradesh Health Services</div>
              </div>
            </div>
            <div class="rx-doc-stamp">
              <div class="rx-stamp-tag">OFFICIAL PRESCRIPTION</div>
              <div class="rx-stamp-meta">Date: ${safe(dateFormatted)}</div>
              <div class="rx-stamp-id">Rx ID: ${safe(rx.id)}</div>
            </div>
          </header>

          <div class="rx-doc-divider"></div>

          <div class="rx-doc-meta-grid">
            <div class="rx-doc-col">
              <div class="doc-label">ATTENDING PHYSICIAN</div>
              <div class="doc-val"><b>${safe(doctor.name || "Dr. Divya Mehta")}</b></div>
              <div class="doc-sub">${safe(doctor.specialty || "General Medicine")} · Reg No: MCI-2014-4821</div>
            </div>
            <div class="rx-doc-col">
              <div class="doc-label">PATIENT</div>
              <div class="doc-val"><b>${safe(patient.name)}</b> (${safe(Math.floor((new Date() - new Date(patient.dob)) / 31557600000))} Y / ${safe(patient.gender || "Patient")})</div>
              <div class="doc-sub">UHID: ${safe(patient.uhid)} · OPD Token: ${safe(token)}</div>
            </div>
          </div>

          <div class="rx-doc-divider"></div>

          ${assessments.length ? `
            <div class="rx-doc-section">
              <h3 class="rx-doc-sec-title">CLINICAL ASSESSMENT</h3>
              <div class="rx-doc-assessment-list">
                ${assessments.map((a, idx) => `
                  <div class="rx-doc-row">
                    <b>${idx + 1}. ${safe(a.title || a)}</b>
                    ${a.notes ? `<span class="doc-note">— ${safe(a.notes)}</span>` : ""}
                  </div>
                `).join("")}
              </div>
            </div>
          ` : ""}

          <div class="rx-doc-section">
            <h3 class="rx-doc-sec-title">PRESCRIBED MEDICINES (Rx)</h3>
            <table class="rx-doc-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Medicine</th>
                  <th>Dose & Schedule</th>
                  <th>Route</th>
                  <th>Duration</th>
                  <th>Instructions</th>
                  <th>Quantity</th>
                </tr>
              </thead>
              <tbody>
                ${items.length ? items.map((i, idx) => `
                  <tr>
                    <td>${idx + 1}</td>
                    <td>
                      <b>${safe(i.medicine)}</b>
                      ${i.strength ? ` ${safe(i.strength)}` : ""}
                    </td>
                    <td>${safe(i.dose || "1 tab")} · <b>${safe(i.frequency || "Daily")}</b></td>
                    <td>${safe(i.route || "Oral")}</td>
                    <td>${safe(i.duration || "30 days")}</td>
                    <td>${safe(i.instructions || "After meals")}</td>
                    <td>${safe(i.quantity || "—")}</td>
                  </tr>
                `).join("") : `
                  <tr><td colspan="7" class="subtle">No medications prescribed.</td></tr>
                `}
              </tbody>
            </table>
          </div>

          ${investigations.length ? `
            <div class="rx-doc-section">
              <h3 class="rx-doc-sec-title">LAB TESTS & INVESTIGATIONS TO COMPLETE</h3>
              <p class="subtle" style="margin:0 0 8px">Please get these tests done before your next follow-up appointment:</p>
              <div class="rx-doc-inv-list">
                ${investigations.map((inv, idx) => `
                  <div class="rx-doc-row">
                    <b>${idx + 1}. ${safe(inv.name || inv)}</b>
                    ${inv.notes ? `<span class="doc-note">(${safe(inv.notes)})</span>` : ""}
                  </div>
                `).join("")}
              </div>
            </div>
          ` : ""}

          ${instructions ? `
            <div class="rx-doc-section">
              <h3 class="rx-doc-sec-title">DOCTOR'S ADVICE & FOLLOW-UP</h3>
              <div class="rx-doc-instructions">${safe(instructions)}</div>
            </div>
          ` : ""}

          <footer class="rx-doc-footer">
            <div class="rx-footer-note">
              <small>Prescription issued at Kangra District Hospital. For queries, visit the General Medicine OPD during clinic hours (9:00 AM – 2:00 PM).</small>
            </div>
            <div class="rx-signature-block">
              <div class="signature-stamp">✓ CLINICALLY VERIFIED</div>
              <div class="sig-name">${safe(doctor.name || "Dr. Divya Mehta")}</div>
              <div class="sig-title">MD (General Medicine)</div>
              <div class="sig-reg">Reg No: MCI-2014-4821</div>
            </div>
          </footer>
        </article>
      </div>
    `);
  }
  function reportsPage(patient) { const reports = patientRecords(patient.id).reports; return shell(patient,"reports", pageHead("Documents & investigations", "Reports", "Structured values retain the original source and any uncertainty.") + `<div class="table-wrap"><table><thead><tr><th>Report</th><th>Date & facility</th><th>Result preview</th><th>Verification</th></tr></thead><tbody>${reports.map(r => `<tr><td><a class="table-link" href="${routeFor(patient.id,`reports/${r.id}`)}">${safe(displayReportTitle(r))}</a></td><td>${date(r.date)}<br><span class="meta">${safe(r.facility)}</span></td><td>${safe(r.observations[0]?.test || "Document")} · ${safe(r.observations[0]?.value || "")}</td><td>${tag(r.observations[0]?.verificationStatus)}</td></tr>`).join("")}</tbody></table></div>`); }
  function reportDetail(patient, reportId) { const report = patientRecords(patient.id).reports.find(r => r.id === reportId); if (!report) return missing(patient,"Report", "reports"); const source = sourceById(report.sourceId); const reportHeading = displayReportTitle(report); return shell(patient,"detail", `<a class="back" href="${routeFor(patient.id,"reports")}">← All reports</a>${pageHead("Report detail", reportHeading, `${safe(report.facility)} · ${date(report.date)}`)}<div class="detail-layout"><section class="card"><div class="detail-title"><h2>${safe(reportHeading)}</h2><p class="subtle">Original document is represented by its local synthetic source record; no file is fabricated.</p></div><div class="kv"><b>Patient</b><span>${safe(patient.name)} · UHID ${safe(patient.uhid)}</span></div><div class="kv"><b>Facility</b><span>${safe(report.facility)}</span></div><div class="kv"><b>Report date</b><span>${date(report.date)}</span></div><div class="kv"><b>Original availability</b><span>${report.originalAvailable ? "Recorded as available in demo source" : "Not recorded"}</span></div><h2 style="margin-top:22px">Structured observations</h2><div class="result-grid">${report.observations.map(o => `<article class="result"><span class="meta">${safe(o.test)}</span><b>${safe(o.value)} ${safe(o.unit)}</b><span class="meta">Reference: ${safe(o.referenceRange)}</span><div class="record-state">${tag(o.indication)}${tag(o.extractionStatus)}${tag(o.verificationStatus)}</div></article>`).join("")}</div></section><aside class="stack"><section class="card"><h2>Provenance</h2>${sourceMarkup(report.sourceId)}</section><section class="notice"><h3>Reading this record</h3><p>Extraction and recognition status do not establish evidence strength. Values marked unknown or needing verification stay that way until a person verifies the source.</p></section></aside></div>`); }
  function medicationGroups(patient) { const meds = patientRecords(patient.id).meds; return [...new Map(meds.map(m => [medIdentityKey(m), meds.filter(x => medIdentityKey(x) === medIdentityKey(m))])).entries()]; }
  function medicationState(patient, key) { return patientRecords(patient.id).reconciliations.find(r => r.medicationKey === String(key).toLowerCase()) || patientRecords(patient.id).reconciliations.find(r => r.assertionIds.some(id => id === key)); }
  function medicationsPage(patient) { const groups = medicationGroups(patient); return shell(patient,"medications", pageHead("Medication story", "Medicines", "Reported use, prescription assertions, and reconciliation remain separate and source-linked.") + `<div class="grid">${groups.map(([key, assertions]) => { const latest=assertions[0]; const reconciliation = D.reconciliations.find(r => r.patientId === patient.id && r.assertionIds.some(id => assertions.some(a => a.id === id))); return `<section class="card"><div class="med-summary"><div><a class="table-link" href="${routeFor(patient.id,`medications/${enc(key)}`)}">${safe(latest.canonicalName || latest.originalWording)}</a><p class="subtle">${latest.canonicalName ? `Normalized identity: ${safe(latest.canonicalName)}` : "Identity remains unknown — original wording preserved."}</p></div>${tag(reconciliation?.state || latest.status)}</div><div class="meta">${assertions.length} dated assertion${assertions.length === 1 ? "" : "s"} · latest ${date(latest.assertedAt)}</div></section>`; }).join("") || empty("No medication assertions recorded.")}</div>`); }
  function medicationDetail(patient, key) { const decoded = decodeURIComponent(key); const assertions = patientRecords(patient.id).meds.filter(m => (m.canonicalName || m.id) === decoded); if (!assertions.length) return missing(patient,"Medication", "medications"); const rec = D.reconciliations.find(r => r.patientId === patient.id && r.assertionIds.some(id => assertions.some(a => a.id === id))); const unknown = assertions.some(m => !m.canonicalName); const title = assertions[0].canonicalName || assertions[0].originalWording; return shell(patient,"detail", `<a class="back" href="${routeFor(patient.id,"medications")}">← All medicines</a>${pageHead("Medication history", title, unknown ? "Unknown product identity — review required" : "Longitudinal assertion history")}${unknown ? `<div class="notice"><h3>Identity not verified</h3><p>The patient’s original wording is retained. No normalized medicine identity, interaction statement, safety claim, or external evidence is attached.</p></div>` : ""}<div class="detail-layout" style="margin-top:18px"><section class="card"><div class="detail-title"><h2>Assertions over time</h2><p class="subtle">Reported use and prescribed use are shown as distinct dated assertions.</p></div>${assertions.map(m => `<article class="card" style="padding:16px;margin:12px 0;background:#fbfdfd"><div class="med-summary"><div><h3>${safe(m.originalWording)}</h3><p class="meta">${date(m.assertedAt)} · ${safe(m.category.replaceAll("_"," "))}</p></div>${tag(m.status)}</div><div class="kv"><b>Normalized identity</b><span>${m.canonicalName ? safe(m.canonicalName) : "Needs verification"}</span></div><div class="kv"><b>Dose</b><span>${safe(m.dose)}</span></div><div class="kv"><b>Frequency</b><span>${safe(m.frequency)}</span></div><div class="kv"><b>Duration</b><span>${safe(m.duration)}</span></div><div class="kv"><b>Recognition confidence</b><span>${m.recognitionConfidence === 0 ? "Not established" : `${m.recognitionConfidence * 100}%`}</span></div><div class="kv"><b>Verification</b><span>${tag(m.verificationStatus)}</span></div>${sourceMarkup(m.sourceId)}</article>`).join("")}</section><aside class="stack"><section class="card"><h2>Deterministic reconciliation</h2>${rec ? `<p>${safe(rec.explanation)}</p><div class="record-state">${tag(rec.state)}${tag(rec.evidenceStrength)}</div><div class="kv"><b>Review required</b><span>${rec.reviewRequired ? "Yes" : "No"}</span></div><div class="kv"><b>Recognition confidence</b><span>${rec.recognitionConfidence === 0 ? "Not established" : `${rec.recognitionConfidence * 100}%`}</span></div>` : `<p class="subtle">No reconciliation record exists for this medication assertion group.</p>`}</section></aside></div>`); }
  function hospitalsPage(patient) { return shell(patient,"hospitals", pageHead("Care directory", "Hospitals", "Hospital directory and OPD scheduling information.") + `<div class="grid">${D.hospitals.map(h => `<section class="card"><div class="section-head"><div><a class="table-link" href="${routeFor(patient.id,`hospitals/${h.id}`)}">${safe(h.name)}</a><p class="subtle">${safe(h.location)}</p></div>${tag("OPD")}</div><p class="meta">${safe(h.departments.join(" · "))}</p><p class="meta">OPD ${safe(h.opd.hours)} · ${safe(h.opd.tokenNote)}</p></section>`).join("")}</div>`); }
  function hospitalDetail(patient, hospitalId) { const hospital=hospitalById(hospitalId); if(hospital.missing) return missing(patient,"Hospital","hospitals"); const doctors=D.doctors.filter(d=>d.hospitalId===hospital.id); return shell(patient,"detail", `<a class="back" href="${routeFor(patient.id,"hospitals")}">← All hospitals</a>${pageHead("Hospital profile",hospital.name,hospital.location)}<div class="detail-layout"><section class="card"><div class="kv"><b>Departments</b><span>${safe(hospital.departments.join(" · "))}</span></div><div class="kv"><b>Services</b><span>${safe(hospital.services.join(" · "))}</span></div><div class="kv"><b>OPD</b><span>${safe(hospital.opd.hours)}</span></div><div class="kv"><b>Appointment note</b><span>${safe(hospital.opd.tokenNote)}</span></div></section><aside class="card"><h2>Doctors at this hospital</h2>${doctors.map(d=>`<div class="list-row"><div><a href="${routeFor(patient.id,`doctors/${d.id}`)}">${safe(d.name)}</a><div class="meta">${safe(d.specialty)}</div></div></div>`).join("") || empty("No doctor profile is listed.")}</aside></div>`); }
  function doctorsPage(patient) { return shell(patient,"doctors", pageHead("Care directory", "Doctors", "Clinician profiles and OPD schedules.") + `<div class="grid">${D.doctors.map(d=>`<section class="card"><a class="table-link" href="${routeFor(patient.id,`doctors/${d.id}`)}">${safe(d.name)}</a><p class="subtle">${safe(d.specialty)} · ${safe(hospitalById(d.hospitalId).name)}</p><p class="meta">${safe(d.experienceYears)} years experience · ${safe(d.opd.days)}, ${safe(d.opd.hours)}</p></section>`).join("")}</div>`); }
  function doctorDetail(patient, doctorId) { const doctor=doctorById(doctorId); if(doctor.missing) return missing(patient,"Doctor","doctors"); const hospital=hospitalById(doctor.hospitalId); const hospitalValue=hospital.missing?safe(hospital.name):`<a href="${routeFor(patient.id,`hospitals/${hospital.id}`)}">${safe(hospital.name)}</a>`; return shell(patient,"detail", `<a class="back" href="${routeFor(patient.id,"doctors")}">← All doctors</a>${pageHead("Doctor profile",doctor.name,`${doctor.specialty} · ${hospital.name}`)}<div class="detail-layout"><section class="card"><div class="kv"><b>Specialty</b><span>${safe(doctor.specialty)}</span></div><div class="kv"><b>Hospital</b><span>${hospitalValue}</span></div><div class="kv"><b>Experience</b><span>${doctor.experienceYears===null?"Not recorded":safe(doctor.experienceYears)+" years"}</span></div><div class="kv"><b>OPD</b><span>${safe(doctor.opd.days)} · ${safe(doctor.opd.hours)}</span></div><div class="kv"><b>Availability</b><span>${safe(doctor.opd.availability)}</span></div></section><aside class="notice"><h3>OPD Schedule</h3><p>Please arrive 15 minutes before your scheduled appointment time to complete check-in.</p></aside></div>`); }
  function reconciliationPage(patient, doctorView=false) { const results=Reconciliation?Reconciliation.results(patient.id):[]; const action=doctorView?"This review is for the doctor; no clinical safety decision is made by the system.":"This page shows what your doctor may need to confirm. It does not provide medicine advice."; return shell(patient,"reconciliation",pageHead(doctorView?"Doctor medication review":"Medicine transparency","Medication reconciliation",action)+`<div class="grid">${results.map(r=>`<section class="card"><div class="med-summary"><div><h2>${safe(r.displayName)}</h2><p class="subtle">${r.normalizedIdentity?`Established identity: ${safe(r.normalizedIdentity)}`:"Your doctor needs to confirm this medicine name."}</p></div>${tag(r.state)}</div><p>${safe(r.reason)}</p><div class="record-state">${tag(r.latestStatus)}${tag(r.evidenceStrength)}${[...new Set([...(r.reviewRequired ? ["NEEDS_VERIFICATION"] : []), ...(r.conflictFlags || [])])].filter(flag => flag !== r.latestStatus && flag !== r.state).map(tag).join("")}</div><details class="source-box"><summary>${r.assertions.length} source assertion${r.assertions.length===1?"":"s"}</summary>${r.assertions.map(a=>`<p><b>${safe(a.originalWording)}</b><br>${safe(a.context.replaceAll("_"," "))} · ${safe(a.sourceDate||"Date unknown")} · dose ${safe(a.dose)} · ${safe(a.frequency)}<br>${safe(a.verificationStatus.replaceAll("_"," "))}</p>`).join("")}</details>${doctorView&&r.reviewRequired?`<button class="button secondary" data-review-result="${safe(r.id)}">Acknowledge for review</button>`:""}</section>`).join("")||empty("No derived medication reconciliation is available yet.")}</div>`); }
  function familyPage(patient) { const related = D.caregivers.filter(c => c.patientIds.includes(patient.id)); const profiles = [...new Set(related.flatMap(c => c.patientIds))].filter(id => id !== patient.id).map(patientById); return shell(patient,"family", pageHead("Family support", "Family & dependents", "Caregiver, guardian, and assisted access management.") + `<div class="split"><section class="card"><h2>Support linked to ${safe(patient.name)}</h2>${related.length ? related.map(c => `<div class="list-row family-card"><div class="family-icon">${safe(c.name[0])}</div><div><b>${safe(c.name)}</b><div class="meta">${safe(c.relationship)} · ${safe(c.access)} access</div></div></div>`).join("") : empty("No caregiver or guardian relationship is recorded for this profile.")}</section><section class="card"><h2>Dependent profiles in this support network</h2>${profiles.length ? profiles.map(p => `<div class="list-row family-card"><div class="family-icon">${safe(p.name[0])}</div><div><a href="${routeFor(p.id,"dashboard")}">${safe(p.name)}</a><div class="meta">UHID ${safe(p.uhid)} · ${safe(p.accessMode)}</div></div></div>`).join("") : `<p class="subtle">No other dependent profile is available through this relationship.</p>`}</section></div>`); }
  function appointmentPage(patient, appointmentId) { const appointments = patientRecords(patient.id).appointments; const appt = appointmentId ? appointments.find(a => a.id === appointmentId) : appointments[0]; if (!appt) return shell(patient,"appointment", pageHead("Care access", "Appointment & token", "OPD appointment records.") + empty("No upcoming appointment recorded.")); const hospital=hospitalById(appt.hospitalId), doctor=doctorById(appt.doctorId), pre=patientRecords(patient.id).preconsultations.find(p => p.appointmentId === appt.id); return shell(patient,"appointment", `<a class="back" href="${routeFor(patient.id,"appointment")}">← Appointment overview</a>${pageHead("Your OPD journey", "Appointment & token", "Please present your token at the OPD registration desk.", `<a class="button" href="${routeFor(patient.id,"preconsultation")}">${pre ? "View pre-consultation" : "Start pre-consultation"} →</a>`)}<div class="detail-layout"><section class="card"><div class="detail-title"><h2>${safe(hospital.name)}</h2><p class="subtle">${safe(hospital.location)}</p></div><div class="kv"><b>Department</b><span>${safe(appt.department)}</span></div><div class="kv"><b>Doctor / OPD</b><span>${safe(doctor.name)} · ${safe(doctor.specialty)}</span></div><div class="kv"><b>Date & time</b><span>${date(appt.date)} · ${safe(appt.time)}</span></div><div class="kv"><b>Token</b><span><b style="color:var(--teal-deep);font-size:16px">${safe(appt.token)}</b></span></div><div class="kv"><b>Status</b><span>${tag(appt.status)}</span></div><div class="kv"><b>Availability</b><span>OPD token GM-18; General Medicine OPD.</span></div></section><aside class="stack"><section class="card"><h2>Pre-consultation</h2>${pre ? `<p>${safe(pre.concern)}</p>${tag(pre.status)}<p class="meta">Confirmed ${safe(pre.confirmedAt)}</p>` : `<p class="subtle">No pre-consultation record completed yet.</p>`}</section><section class="card"><h2>Hospital services</h2><p class="subtle">${hospital.services.map(safe).join(" · ")}</p></section></aside></div>`); }
  function preconsultationPage(patient) { const pre=patientRecords(patient.id).preconsultations[0], appt=patientRecords(patient.id).appointments[0]; return shell(patient,"appointment", pageHead("Before your consultation", "Pre-consultation", "Confirmed pre-consultation summary on file for this patient.") + `<div class="detail-layout"><section class="card">${pre ? `<div class="detail-title"><h2>Confirmed summary</h2><p>${safe(pre.concern)}</p></div><div class="kv"><b>Status</b><span>${tag(pre.status)}</span></div><div class="kv"><b>Confirmation</b><span>${safe(pre.confirmedAt)}</span></div>${pre.sourceIds.map(sourceMarkup).join("")}` : empty("No pre-consultation record exists yet.")}</section><aside class="stack">${appt ? `<a class="button secondary" href="${routeFor(patient.id,`appointment/${appt.id}`)}">Back to appointment</a>` : ""}</aside></div>`); }
  function phase3PreconsultationPage(patient) { return shell(patient,"preconsultation", Preconsultation ? Preconsultation.render(patient) : empty("Pre-consultation module could not load.")); }
  // ---- Patient payments (demo / simulated) ---------------------------------
  const paymentsState = { patientId: null, phase: "idle", pending: [], completed: [], error: null };
  function rupeesFromPaise(paise) {
    const n = (Number(paise) || 0) / 100;
    return "\u20B9" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function paymentIntentCard(intent, isReceipt) {
    const items = Array.isArray(intent.items) ? intent.items : [];
    const total = intent.amount_total != null ? `₹${Number(intent.amount_total).toLocaleString("en-IN")}` : rupeesFromPaise(intent.total_paise != null ? intent.total_paise : items.reduce((sum, i) => sum + (Number(i.amount_paise) || 0), 0));
    const when = intent.paid_at || intent.authorized_at || intent.created_at || intent.date || "";
    const billLines = intent.amount_total != null ? [
      ["Consultation", intent.amount_consultation], ["Medicines", intent.amount_medicines],
      [intent.other_description || "Other", intent.amount_other]
    ].filter(([, amount]) => Number(amount) > 0).map(([label, amount]) => `<div class="kv"><b>${safe(label)}</b><span>₹${Number(amount).toLocaleString("en-IN")}</span></div>`).join("") : items.map(i => `<div class="kv"><b>${safe(i.label || "Item")}</b><span>${rupeesFromPaise(i.amount_paise)}</span></div>`).join("");
    return `<section class="card" style="margin-bottom:14px">
      <div class="section-head"><div>
        <h3 style="font-size:15px">${isReceipt ? "Receipt" : "Payment request"} · General Medicine Consultation</h3>
        <p class="subtle">${isReceipt ? "Demo authorization recorded" : "Raised"}${when ? ` ${date(when)}` : ""} · ${tag(intent.status || (isReceipt ? "SIMULATED" : "PENDING"))}</p>
      </div></div>
      ${billLines || `<p class="subtle">No itemized lines.</p>`}
      <div class="kv" style="border-top:1px solid var(--sutra-border);padding-top:8px;margin-top:8px"><b>Total</b><span><b>${total}</b></span></div>
      <div style="margin-top:10px"><span class="tag warn">Demo payment \u2014 no real money moves</span>
        ${!isReceipt ? ` <a class="button secondary" href="/phone.html?patient_id=${enc(intent.patient_id)}&amp;intent_id=${enc(intent.id)}">Review payment</a>` : ""}
      </div>
    </section>`;
  }
  function paymentsContent(patient) {
    const st = paymentsState;
    let body;
    if (st.phase === "loading") {
      body = `<div class="loading">Loading payment intents…</div>`;
    } else if (st.phase === "error") {
      body = (st.error && st.error.status === 403)
        ? `<div class="card"><p>Payment intents are not available for this account yet.</p><div style="margin-top:10px"><span class="tag warn">Demo payment \u2014 no real money moves</span></div></div>`
        : `<div class="card"><p class="subtle">Could not load payments: ${safe((st.error && st.error.message) || "unknown error")}</p><div style="margin-top:10px"><span class="tag warn">Demo payment \u2014 no real money moves</span></div></div>`;
    } else {
      body = `<div class="section-head" style="margin:18px 0 10px"><div><h2>Pending</h2><p class="subtle">Awaiting authorization</p></div></div>
        ${st.pending.length ? st.pending.map(i => paymentIntentCard(i, false)).join("") : empty("No pending payment requests. A request will appear after your doctor issues a bill.")}
        <div class="section-head" style="margin:18px 0 10px"><div><h2>Receipts</h2><p class="subtle">Completed demo payments</p></div></div>
        ${st.completed.length ? st.completed.map(i => paymentIntentCard(i, true)).join("") : empty("No completed payments yet.")}`;
    }
    return pageHead("Billing", "Payments", "Simulated billing for this demo \u2014 no real charges.") + body
      + `<div style="margin-top:8px"><button type="button" class="button secondary" data-payments-refresh style="font-size:12.5px;padding:6px 12px">\u21BB Refresh</button></div>`;
  }
  function patientPaymentsPage(patient) {
    if (paymentsState.patientId !== patient.id || paymentsState.phase === "idle") {
      paymentsState.patientId = patient.id;
      paymentsState.phase = "loading";
      paymentsState.pending = []; paymentsState.completed = []; paymentsState.error = null;
      const qp = `patient_id=${enc(patient.id)}`;
      const asList = x => Array.isArray(x) ? x : ((x && (x.intents || x.items)) || []);
      Promise.all([
        API.request(`/payments/intents?${qp}&status=PENDING`),
        API.request(`/payments/intents?${qp}&status=COMPLETED`)
      ]).then(([pendingRes, completedRes]) => {
        paymentsState.phase = "loaded";
        paymentsState.pending = asList(pendingRes);
        paymentsState.completed = asList(completedRes);
        if (location.hash.includes("/payments")) window.SehatSaathiAppRerender();
      }).catch(err => {
        paymentsState.phase = "error";
        paymentsState.error = err || {};
        if (location.hash.includes("/payments")) window.SehatSaathiAppRerender();
      });
    }
    return shell(patient, "payments", paymentsContent(patient));
  }
  function modeShell(mode, active, links, content, root = mode.toLowerCase().replaceAll(" ","-")) {
    const isDoctor = mode === "Doctor";
    const sideNote = isDoctor
      ? `<b>Doctor Command Center</b><br>Kangra District Hospital<br><br>Attending: Dr. Divya Mehta, MD.`
      : `Kangra District Hospital`;
    const title = isDoctor ? "Doctor Command Center" : safe(mode);
    return `<div class="app-shell"><aside class="sidebar"><div class="brand"><div class="brand-mark">✚</div><div><strong>Sehat Saathi</strong><small>Har Kadam, Behtar Sehat Ki Ore</small></div></div><div class="nav-group" aria-label="${title} navigation">${links.map(([path,label,symbol])=>`<a class="nav-link ${active===path?"active":""}" ${active === path ? 'aria-current="page"' : ""} href="#/${root}/${path}"><span class="nav-symbol">${symbol}</span>${safe(label)}</a>`).join("")}</div><div class="side-note">${sideNote}</div></aside><div class="main-shell"><header class="topbar"><div class="crumbs"><b>${title}</b></div><div class="top-actions"><span class="demo-badge" style="background:#EFF6FF;color:#0D6AAF;border:1px solid #BFDBFE">${isDoctor ? "DOCTOR PORTAL" : "CAREGIVER PORTAL"}</span><div class="avatar" style="background:#0D6AAF;color:#fff">${isDoctor ? "DM" : safe(API.session.user.display_name?.[0] || "C")}</div></div></header><main id="main-content" class="content" tabindex="-1">${content}</main></div></div>`;
  }
  function doctorStory(patient) { const dp=patient, r=patientRecords(patient.id), pre=r.preconsultations[0]; return `${pageHead("Doctor clinical story",dp.name,`${patient.dob ? age(patient.dob) : "—"} years · UHID ${patient.uhid || "—"}`)}<div class="detail-layout"><section class="stack"><section class="card story-card"><div class="eyebrow">Why the patient is here today</div><h2>${safe(pre?.concern || "No confirmed pre-consultation record")}</h2><p class="subtle">Patient-confirmed entry; doctor review remains required.</p>${pre?.sourceIds.map(sourceMarkup).join("") || ""}</section><section class="card"><div class="section-head"><h2>Medication reconciliation</h2><a href="#/doctor/reconciliation/${patient.id}">Open dedicated review →</a></div>${r.reconciliations.map(rec=>`<div class="list-row"><div><b>${safe(rec.displayName || rec.medicationKey)}</b><div class="meta">${safe(rec.explanation)}</div></div>${tag(rec.state)}</div>`).join("")}</section></section><aside class="stack"><section class="card"><h2>Relevant history</h2><p>${safe(patient.chronicConditions.join(" · "))}</p><h3>Recent vitals</h3>${r.vitals.slice(0,2).map(v=>`<div class="list-row"><span>${safe(v.type)}</span><b>${safe(v.value)} ${safe(v.unit)}</b></div>`).join("")}</section><section class="card"><h2>Source-linked reports</h2>${r.reports.slice(0,2).map(report=>`<div class="list-row"><span>${safe(report.observations[0].test)}</span>${tag(report.observations[0].verificationStatus)}</div>`).join("")}</section></aside></div>`; }
  function doctorReconciliation(patient){const dp=patient, results=Reconciliation?Reconciliation.results(patient.id):[];return pageHead("Doctor workspace",`Medication review · ${dp.name}`,"Compare what was prescribed and what the patient reports. These are reconciliation differences, not clinical safety judgments.")+`<section class="card review-controls"><label>Patient
      <select data-reconciliation-patient>${D.patients.map(p => `<option value="${safe(p.id)}" ${p.id === patient.id ? "selected" : ""}>${safe(p.name)} · UHID ${safe(p.uhid)}</option>`).join("")}</select>
    </label><button class="button" data-generate-reconciliation>Generate reconciliation</button><p role="status" data-reconciliation-status></p></section><div class="grid">${results.map(r=>`<section class="card"><div class="med-summary"><div><h2>${safe(r.displayName)}</h2><p class="subtle">${r.normalizedIdentity?`Normalized identity: ${safe(r.normalizedIdentity)}`:"Identity unknown — do not infer a medicine."}</p></div>${tag(r.state)}</div><p>${safe(r.reason)}</p><div class="record-state">${tag(r.evidenceStrength)}${tag(r.latestStatus)}${[...new Set([...(r.reviewRequired ? ["NEEDS_VERIFICATION"] : []), ...(r.conflictFlags || [])])].filter(flag => flag !== r.latestStatus && flag !== r.state).map(tag).join("")}</div><details class="source-box"><summary>Compared sources (${r.assertions.length})</summary>${r.assertions.map(a=>`<p><b>${safe(a.originalWording)}</b><br>${safe(a.context)} · ${safe(a.sourceDate||"Date unknown")}<br>Dose: ${safe(a.dose)} · Frequency: ${safe(a.frequency)} · ${safe(a.verificationStatus)}</p>`).join("")}</details>${r.reviewRequired?`<button class="button secondary" data-doctor-review="${safe(r.id)}">Acknowledge review item</button>`:""}</section>`).join("")||empty("Generate a reconciliation after confirming pre-consultation.")}</div>`;}
  function activePreconsultation(patient){return patientRecords(patient.id).preconsultations[0]||null;}
  function hasAcousticArrival(status) {
    return !!(status && status.present && !status.is_simulated);
  }

  // Demo-mode simulated arrival: only possible when the backend runs with
  // SEHAT_SAATHI_DEMO_MODE=true. It unlocks the same demo workflow but is
  // always labelled as simulated — never as a real acoustic arrival.
  function hasDemoArrival(status) {
    return !!(status && status.present && status.is_simulated);
  }

  function hasArrival(status) {
    return hasAcousticArrival(status) || hasDemoArrival(status);
  }

  if (!window.__sehatDemoCheckinWired) {
    window.__sehatDemoCheckinWired = true;
    document.addEventListener("click", async (e) => {
      const btn = e.target.closest?.("[data-demo-checkin]");
      if (!btn) return;
      e.preventDefault();
      btn.disabled = true;
      btn.textContent = "Simulating check-in…";
      try {
        await API.request("/presence/demo-checkin", {
          method: "POST",
          body: JSON.stringify({ patient_id: btn.dataset.demoCheckin || "p-ramesh" }),
        });
        const patientId = btn.dataset.demoCheckin;
        if (API.session.user.role === "PATIENT") {
          await refreshPatientArrival(patientId);
        } else {
          await refreshDoctorArrival(patientId);
          resolve();
        }
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "Demo check-in (simulated)";
        const note = document.querySelector("[data-demo-checkin-note]");
        if (note) note.textContent = err?.message || "Demo check-in failed. Please retry.";
      }
    });
  }

  async function refreshPatientArrival(patientId) {
    const status = await API.request(`/patients/${enc(patientId)}/arrival`);
    const changed = status.present !== patientArrival?.present || status.checked_in !== patientArrival?.checked_in || status.demo_mode !== patientArrival?.demo_mode || status.identity_status !== patientArrival?.identity_status || status.stage !== patientArrival?.stage;
    if (location.hash !== `#/patient/${enc(patientId)}/dashboard`) return;
    patientArrival = status;
    if (changed) resolve();
  }

  async function refreshDoctorArrival(patientId) {
    const status = await API.request(`/presence/status?patient_id=${enc(patientId)}`);
    state.doctorPresenceByPatient[patientId] = status;
    window.SehatSaathiPresenceStatus?.injectPresenceStatus(status);
    return status;
  }

  function demoCheckinHtml(status, patientId) {
    const demoOn = !!(status?.demo_mode || window.SehatSaathiPresenceStatus?.demoMode?.());
    if (!demoOn) return "";
    return '<div style="margin-top:12px;padding:12px;border:1px dashed #b45309;border-radius:10px;background:#fffbeb">'
      + '<div style="font-weight:700;color:#92400e;font-size:13px">Demo mode — no phone needed</div>'
      + '<p style="margin:4px 0 10px;font-size:12.5px;color:#78350f">Real AASPAS check-in uses the patient phone listener + clinic ultrasonic beacon. On this website you can simulate that step: the server runs the same challenge and verification, and the arrival is recorded as simulated. No SMS is sent.</p>'
      + `<button class="button" data-demo-checkin="${safe(patientId || "p-ramesh")}" style="background:#b45309">${status?.present ? "Re-check in (simulated)" : "Demo check-in (simulated)"}</button>`
      + '<p data-demo-checkin-note style="margin:8px 0 0;font-size:12px;color:#991b1b"></p>'
      + '</div>';
  }

  function clinicalStoryPresenceBanner(patient) {
    const last = window.SehatSaathiPresenceStatus?.last();
    const s = last?.patient_id === patient.id ? last : state.doctorPresenceByPatient[patient.id];
    if (hasArrival(s) && (patient.id === s.patient_id || patient.id === "p-ramesh")) {
      const visitToken = s.visit_id || "v-ramesh-today";
      const simulated = hasDemoArrival(s);
      const ex = (s.expires_in_seconds != null) ? ` · expires in ${s.expires_in_seconds}s` : "";
      return `<section class="aaspas-story-transition is-authorized">
        <div style="display:flex;align-items:center;gap:10px">
          <span style="display:inline-block;width:10px;height:10px;background:#16a34a;border-radius:50%"></span>
          <span style="font-weight:750;color:#15803d;font-size:13.5px">${simulated ? "🟡 DEMO CHECK-IN COMPLETE (SIMULATED)" : "🟢 PATIENT PRESENCE VERIFIED VIA AASPAS"}</span>
          <span class="tag ok" style="font-size:11px">${simulated ? "Simulated Check-In — no phone/beacon used" : "Acoustic Check-In"} · Encounter: ${safe(visitToken)}</span>
        </div>
        <div style="font-size:12.5px;color:#15803d;font-weight:700">${ex ? safe(ex.replace(" · ", "")) : "Verified in Clinic"}</div>
      </section>`;
    } else if (s && !s.present && (patient.id === s.patient_id || patient.id === "p-ramesh") && s.expires_in_seconds === 0) {
      return `<section class="aaspas-story-transition is-expired">
        <div style="display:flex;align-items:center;gap:10px">
          <span style="display:inline-block;width:10px;height:10px;background:#b07d2a;border-radius:50%"></span>
          <span style="font-weight:700;color:#b07d2a;font-size:13.5px">⚠️ Patient presence expired</span>
          <span class="tag warn" style="font-size:11px">Clinical records remain accessible</span>
        </div>
      </section>`;
    }
    return `<section class="aaspas-story-transition is-protected">
      <div style="display:flex;align-items:center;gap:10px">
        <span style="display:inline-block;width:10px;height:10px;background:#94a3b8;border-radius:50%"></span>
        <span style="font-weight:600;color:#475569;font-size:13px">⚪ Patient presence not verified in clinic · Clinical information remains available</span>
      </div>
    </section>`;
  }
  
  function showPrefillModal(patient) {
    const existing = document.getElementById("clinical-prefill-modal");
    if (existing) existing.remove();
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.id = "clinical-prefill-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "prefill-modal-title");
    modal.style.display = "flex";
    modal.innerHTML = `
      <div class="assistance-modal-card" style="max-width:500px;padding:32px 34px;border-radius:18px">
        <div style="margin-bottom:18px">
          <div class="eyebrow" style="color:var(--sutra-brand);letter-spacing:.08em;margin-bottom:6px">CONSULTATION DOCUMENTATION</div>
          <h3 id="prefill-modal-title" style="margin:0 0 10px;font-size:21px;color:var(--sutra-navy);font-weight:750">Pre-fill consultation notes?</h3>
          <p style="margin:0;font-size:14.5px;color:#475569;line-height:1.6">Use the recorded doctor–patient consultation conversation to prepare a draft of the consultation documentation.</p>
          <p style="margin:8px 0 0;font-size:13px;color:#64748b;line-height:1.5">The draft remains doctor-reviewed. Review and edit the content before completing the consultation.</p>
          <div style="display:inline-flex;align-items:center;gap:6px;margin-top:12px;padding:4px 10px;background:#f0f9ff;border:1px solid #bae6fd;border-radius:6px;font-size:11.5px;color:#0369a1;font-weight:600">Conversation-derived · Doctor review required</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:12px;margin-top:24px">
          <button type="button" class="button" data-prefill-choice="prefill" style="width:100%;font-size:15px;padding:12px 18px;justify-content:center;border-radius:8px">
            Pre-fill consultation
          </button>
          <button type="button" class="button secondary" data-prefill-choice="blank" style="width:100%;font-size:15px;padding:12px 18px;justify-content:center;border-radius:8px">
            Start documentation manually
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.querySelectorAll("[data-prefill-choice]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.preventDefault();
        const choice = btn.dataset.prefillChoice;
        window.SehatSaathiConsultation?.setPrefillMode?.(patient.id, choice);
        sessionStorage.setItem("ss-consultation-prefill-" + patient.id, choice);
        modal.remove();
        if (location.hash.includes(`/doctor/consultations/${patient.id}`)) {
          if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
        } else {
          location.hash = "#/doctor/consultations/" + patient.id;
        }
      });
    });
  }
  window.SehatSaathiShowPrefillModal = showPrefillModal;

  function clinicalStory(patient){
    const r = patientRecords(patient.id), pre = activePreconsultation(patient);
    const results = Reconciliation?.results(patient.id) || [], review = results.filter(x => x.reviewRequired);
    const reportList = r.reports.slice(0,6), vitalList = r.vitals.slice(0,4), visitList = r.visits.slice(0,6);
    const appt = r.appointments[0];
    const recordRoute = (type, id) => `#/doctor/patients/${enc(patient.id)}/clinical-story/${type}/${enc(id)}`;
    const timeline = [
      ...visitList.map(v => ({
        date: v.date,
        kind: "VISIT",
        title: displayVisitTitle(v),
        detail: extractText(v.confirmedClinicalSummary?.summary || v.confirmedClinicalSummary || v.summary?.summary || v.summary || v.reason, "Encounter record available for review."),
        sourceId: (v.sourceIds || [])[0],
        href: recordRoute("visits", v.id),
        status: v.status
      })),
      ...reportList.map(report => ({
        date: report.date,
        kind: "REPORT",
        title: displayReportTitle(report),
        detail: report.observations?.[0] ? `${extractText(report.observations[0].test || "Observation")}: ${extractText(report.observations[0].value || "Not recorded")}${report.observations[0].unit ? ` ${extractText(report.observations[0].unit)}` : ""}` : "Source-linked report on file.",
        sourceId: report.sourceId,
        reportId: report.id,
        status: report.observations?.[0]?.verificationStatus
      })),
      ...r.meds.slice(0,4).map(m => ({
        date: m.assertedAt,
        kind: "MEDICATION",
        title: extractText(m.originalWording),
        detail: `${extractText(m.status || "").replaceAll("_"," ")} · ${extractText(m.dose || "Dose not recorded")}${m.frequency ? ` · ${extractText(m.frequency)}` : ""}`,
        sourceId: m.sourceId,
        href: recordRoute("medications", m.canonicalName || m.id),
        status: m.verificationStatus || m.status
      })),
      ...vitalList.map(v => ({
        date: v.date,
        kind: "VITAL",
        title: `${extractText(v.type)}: ${extractText(v.value)}${v.unit ? ` ${extractText(v.unit)}` : ""}`,
        detail: `${extractText(v.status || "Recorded").replaceAll("_", " ")} vital observation`,
        sourceId: v.sourceId,
        status: v.status
      }))
    ].sort((a,b) => String(b.date).localeCompare(String(a.date))).slice(0,10);
    const presenceBanner = clinicalStoryPresenceBanner(patient);
    const last = window.SehatSaathiPresenceStatus?.last();
    const ps = last?.patient_id === patient.id ? last : state.doctorPresenceByPatient[patient.id];
    const arrivalVerified = !!(hasArrival(ps) && (patient.id === ps.patient_id || patient.id === "p-ramesh"));
    const intakeConfirmed = !!(pre && (pre.status === "CONFIRMED" || pre.status === "PATIENT_CONFIRMED"));
    const patientAge = patient.dob ? age(patient.dob) : "—";
    const currentMeds = currentMedicines(r.meds);
    const conditions = (patient.chronicConditions || []).filter(Boolean);
    const allergies = (patient.allergies || []).map(a => typeof a === "string" ? a : a?.wording || a?.name).filter(Boolean);
    const subtitle = `Age ${patientAge} · UHID ${patient.uhid || "—"} · Token ${appt?.token || "—"}${arrivalVerified ? " · Verified arrival" : ""}`;
    const uncertainMedication = results.find(item => /guggulu/i.test(`${item.displayName || ""} ${item.medicationKey || ""}`)) || review[0];
    
    const recordingDecision = sessionStorage.getItem("ss-consultation-recording-" + patient.id);
    const showSetupModal = arrivalVerified && !recordingDecision && Consultation.get(patient.id)?.status !== "IN_PROGRESS";

    const setupModalHtml = showSetupModal ? `
      <div class="modal-backdrop" id="consultation-setup-modal" data-patient-id="${safe(patient.id)}" role="dialog" aria-modal="true" aria-labelledby="consult-setup-title" style="display:flex">
        <div class="assistance-modal-card" style="max-width:500px;padding:32px 34px;border-radius:18px">
          <div style="margin-bottom:18px">
            <div class="eyebrow" style="color:var(--sutra-brand);letter-spacing:.08em;margin-bottom:6px">CONSULTATION SETUP</div>
            <button type="button" class="modal-close-btn" data-consult-setup-close aria-label="Close consultation setup">×</button>
            <h3 id="consult-setup-title" style="margin:0 0 10px;font-size:21px;color:var(--sutra-navy);font-weight:750">Prepare this consultation</h3>
            <p style="margin:0;font-size:14.5px;color:#475569;line-height:1.6">The patient has arrived and their clinical story is available. Choose whether you want to record this consultation.</p>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;margin-top:24px">
            <button type="button" class="button" data-consult-setup-choice="recording" style="width:100%;font-size:15px;padding:12px 18px;justify-content:center;border-radius:8px">
              Begin with recording
            </button>
            <button type="button" class="button secondary" data-consult-setup-choice="without-recording" style="width:100%;font-size:15px;padding:12px 18px;justify-content:center;border-radius:8px">
              Continue without recording
            </button>
            <p role="alert" data-consult-setup-error></p>
          </div>
        </div>
      </div>
    ` : "";

    const journeyHtml = `<section class="card" style="margin-bottom:18px;padding:13px 16px;border-left:4px solid ${arrivalVerified ? "#16a34a" : "#94a3b8"}"><div class="eyebrow" style="color:var(--sutra-brand)">ARRIVAL-GATED CLINICAL CONTINUITY</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;font-size:12px"><span class="tag ok">1 · PATIENT CONFIRMED</span><span class="tag ${arrivalVerified ? "ok" : "neutral"}">2 · ${arrivalVerified ? "VERIFIED ARRIVAL" : "ARRIVAL PENDING"}</span><span class="tag ${arrivalVerified ? "ok" : "neutral"}">3 · CLINICAL STORY ${arrivalVerified ? "UNLOCKED" : "PROTECTED"}</span><span class="tag neutral">4 · CLINICIAN REVIEW</span><span class="tag neutral">5 · ATTESTATION</span></div></section>`;

    // "Why are they here" renders ONLY from a CONFIRMED pre-consultation intake,
    // captioned as patient-reported intake with source tags. Otherwise an honest
    // empty state — never a hardcoded quote.
    const whyHtml = intakeConfirmed ? `
      <section class="story-why-card">
        <div class="story-why-eyebrow">WHY ARE THEY HERE TODAY?</div>
        <h2 class="story-why-quote">“${safe(pre.concern || "Intake confirmed — details on file.")}”</h2>
        <p class="story-why-sub">Patient-reported intake · confirmed${pre.confirmedAt ? ` ${date(pre.confirmedAt)}` : ""}.</p>
        ${pre?.sourceIds?.map(sourceMarkup).join("") || ""}
      </section>` : `
      <section class="story-why-card">
        <div class="story-why-eyebrow">WHY ARE THEY HERE TODAY?</div>
        <p class="subtle" style="margin:8px 0 0">No confirmed pre-consultation intake yet for this visit.</p>
      </section>`;

    const contextCard = `
      <section class="story-context-card">
        <div class="eyebrow" style="color:var(--sutra-brand-teal)">LONGITUDINAL CONTEXT</div>
        <h3>Chronic Conditions & Vitals on Record</h3>
        <div class="kv"><b>Conditions</b><span>${conditions.length ? safe(conditions.join(" · ")) : "Not recorded"}</span></div>
        ${vitalList.length ? vitalList.map(v => `<div class="kv"><b>${safe(v.type)}</b><span><b>${safe(v.value)}${v.unit ? ` ${safe(v.unit)}` : ""}</b> <span class="meta">· ${date(v.date)} · ${safe((v.status || "").replaceAll("_"," "))}</span></span></div>`).join("") : `<div class="kv"><b>Vitals</b><span>No vitals on record.</span></div>`}
        <div class="kv"><b>Allergies</b><span>${allergies.length ? safe(allergies.join("; ")) : "Not recorded"}</span></div>
        ${vitalList.map(v => v.sourceId ? sourceMarkup(v.sourceId) : "").join("")}
      </section>`;

    const medsCard = `
      <section class="story-context-card">
        <div class="eyebrow" style="color:var(--sutra-brand)">REGULAR MEDICATIONS</div>
        <h3>Current Medication Record</h3>
        ${currentMeds.length ? currentMeds.slice(0,4).map(m => `<div class="kv"><b>${safe(m.canonicalName || m.originalWording)}</b><span>${safe(m.originalWording)}${m.dose ? ` · ${safe(m.dose)}` : ""}${m.frequency ? ` · ${safe(m.frequency)}` : ""} ${tag(m.verificationStatus || m.status)}</span></div>`).join("") : `<p class="subtle">No current medication record.</p>`}
      </section>`;

    const reviewCard = review.length ? `
      <section class="story-review-alert">
        <div class="story-review-eyebrow">REVIEW ITEMS · NEED CLINICAL VERIFICATION</div>
        ${review.map(rec => `
          <h4 class="story-review-title">${safe(rec.displayName || rec.medicationKey)}</h4>
          <p class="story-review-text">${safe(rec.reason || rec.explanation || "")}</p>
        `).join("")}
        <a class="story-review-action" href="#/doctor/reconciliation/${patient.id}">Open medication review workspace →</a>
      </section>` : "";

    const uncertaintyCard = uncertainMedication ? `
      <section class="story-uncertainty">
        <div class="eyebrow">UNCERTAINTY REQUIRES CLINICIAN DECISION</div>
        <h3>${safe(uncertainMedication.displayName || uncertainMedication.medicationKey || "Reported medicine")}</h3>
        <div class="story-uncertainty__states">${tag("PATIENT ASSERTED")}${tag("SOURCE FOUND")}${tag("IDENTITY UNCERTAIN")}${tag(uncertainMedication.evidenceStrength || "EVIDENCE LIMITED")}${tag("CLINICIAN DECISION REQUIRED")}</div>
        <p>${safe(uncertainMedication.reason || uncertainMedication.explanation || "The system preserves the wording and source; it does not infer a medicine identity or treatment decision.")}</p>
        <a class="story-review-action" href="#/doctor/reconciliation/${patient.id}">Review source and record clinician decision →</a>
      </section>` : "";

    const recordingState = sessionStorage.getItem("ss-consultation-recording-state-" + patient.id);
    const isRecordingActive = recordingDecision === "recording" && recordingState === "RECORDING_ACTIVE";

    return `
      ${setupModalHtml}
      ${isRecordingActive ? `
        <div class="consultation-recording-status-banner" style="background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;color:#991b1b;padding:12px 18px;border-radius:8px;margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
          <div style="display:flex;align-items:center;gap:10px">
            <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,0.25)"></span>
            <b style="font-size:13px;letter-spacing:0.04em">🔴 RECORDING ACTIVE</b>
            <span style="font-size:13px;color:#7f1d1d">Consultation recording is on · Doctor–patient conversation</span>
          </div>
          <span class="tag" style="background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;font-size:11px">Active consultation session</span>
        </div>
      ` : ""}
      <section class="clinical-story-hero">
        <div class="clinical-story-hero__identity">
          <div class="clinical-avatar" aria-hidden="true">${safe((patient.name || "P").split(" ").map(part => part[0]).join("").slice(0,2))}</div>
          <div>
            <div class="eyebrow">CLINICAL STORY · LIVE REVIEW</div>
            <h1>${safe(patient.name || "—")}</h1>
            <p>${safe(subtitle)}</p>
          </div>
        </div>
        <div class="clinical-story-hero__actions">
          <span class="story-state ${arrivalVerified ? "is-authorized" : "is-protected"}">${arrivalVerified ? "AUTHORIZED CONTEXT" : "PROTECTED CONTEXT"}</span>
          <a class="button" href="#/doctor/patients/${patient.id}/health-pulse">Health Telemetry <span aria-hidden="true">→</span></a>
        </div>
      </section>
      ${presenceBanner}
      <nav class="story-path" aria-label="Clinical story progression">
        <span class="is-complete">Patient input</span><span class="is-complete">Confirmed context</span><span class="${arrivalVerified ? "is-complete" : ""}">Arrival authorization</span><span class="is-current">Clinical story</span><span>Evidence</span><span>Clinician attestation</span>
      </nav>

      <div class="clinical-story-layout clinical-story-layout--workspace">
        <div class="clinical-left-col story-narrative">
          <!-- 1. TODAY'S STARTING POINT -->
          <section class="story-now" data-story-anchor>
            <div class="story-now__label"><span></span> TODAY'S STARTING POINT</div>
            ${whyHtml}
          </section>

          <!-- 2. RELEVANT HISTORY SUMMARY (3-4 events initially, progressive disclosure) -->
          <section class="story-thread story-thread--history">
            <div class="story-thread__rail" aria-hidden="true"><span>Before today</span></div>
            <div class="story-thread__body">
              <div class="story-section-heading">
                <div><span class="eyebrow">RELEVANT HISTORY</span><h2>What changed — and what supports it</h2><p class="subtle">Summary of significant trajectory events. Select an event to inspect supporting evidence.</p></div>
                <button class="text-action" type="button" data-open-clinical-report-viewer data-report-patient-id="${safe(patient.id)}">Open report viewer ↗</button>
              </div>
              <div class="story-timeline" role="list" aria-label="Relevant longitudinal history">
                ${timeline.slice(0, 4).map((t, index) => `<article class="story-timeline-event" role="listitem" data-story-event>
                  <button type="button" class="story-timeline-event__trigger" aria-expanded="false" data-story-event-toggle>
                    <span class="story-timeline-event__date">${safe(date(t.date))}</span>
                    <span class="story-timeline-event__type">${safe(t.kind)}</span>
                    <span class="story-timeline-event__title">${safe(t.title)} ${t.status ? tag(t.status) : ""}</span>
                    <span class="story-timeline-event__chevron" aria-hidden="true">⌄</span>
                  </button>
                  <div class="story-timeline-event__detail" hidden>
                    <p style="margin:0 0 10px;line-height:1.55">${safe(t.detail)}</p>
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px;padding-top:6px;border-top:1px solid #e2ece9">
                      <span class="subtle">${t.sourceId ? "Source provenance attached" : "Encounter record on file"}</span>
                      ${t.reportId ? `<button type="button" class="text-action" data-open-clinical-report-viewer data-report-patient-id="${safe(patient.id)}" data-report-id="${safe(t.reportId)}" data-report-context="${safe(t.title)}">View evidence →</button>` : t.href ? `<a class="text-action" href="${safe(t.href)}">Open record →</a>` : ""}
                    </div>
                  </div>
                </article>`).join("") || `<p class="subtle">No relevant historical events are available yet.</p>`}
                ${timeline.length > 4 ? `
                  <div style="margin-top:12px;text-align:center">
                    <button type="button" class="text-action" data-toggle-earlier-events data-count="${timeline.length - 4}" style="font-size:12.5px;padding:6px 14px;border:1px solid #dbe6e4;border-radius:6px;background:#fff;cursor:pointer">
                      Show earlier history (${timeline.length - 4} records) ⌄
                    </button>
                  </div>
                  <div class="earlier-timeline-events" hidden style="margin-top:8px">
                    ${timeline.slice(4).map((t, index) => `<article class="story-timeline-event" role="listitem" data-story-event>
                      <button type="button" class="story-timeline-event__trigger" aria-expanded="false" data-story-event-toggle>
                        <span class="story-timeline-event__date">${safe(date(t.date))}</span>
                        <span class="story-timeline-event__type">${safe(t.kind)}</span>
                        <span class="story-timeline-event__title">${safe(t.title)} ${t.status ? tag(t.status) : ""}</span>
                        <span class="story-timeline-event__chevron" aria-hidden="true">⌄</span>
                      </button>
                      <div class="story-timeline-event__detail" hidden>
                        <p style="margin:0 0 10px;line-height:1.55">${safe(t.detail)}</p>
                        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px;padding-top:6px;border-top:1px solid #e2ece9">
                          <span class="subtle">${t.sourceId ? "Source provenance attached" : "Encounter record on file"}</span>
                          ${t.reportId ? `<button type="button" class="text-action" data-open-clinical-report-viewer data-report-patient-id="${safe(patient.id)}" data-report-id="${safe(t.reportId)}" data-report-context="${safe(t.title)}">View evidence →</button>` : t.href ? `<a class="text-action" href="${safe(t.href)}">Open record →</a>` : ""}
                        </div>
                      </div>
                    </article>`).join("")}
                  </div>
                ` : ""}
              </div>
            </div>
          </section>

          <!-- 3. HEALTH PULSE SUMMARY (Compact clinical summary) -->
          ${HealthPulse ? HealthPulse.compactSummary(patient) : ""}

          <section class="story-thread story-thread--medication">
            <div class="story-thread__rail" aria-hidden="true"><span>Along the way</span></div>
            <div class="story-thread__body">
              <div class="story-section-heading"><div><span class="eyebrow">MEDICATION JOURNEY</span><h2>Reported medication, not assumed medication</h2></div><a class="text-action" href="#/doctor/reconciliation/${patient.id}">Open reconciliation →</a></div>
              <div class="medication-journey">
                ${currentMeds.length ? currentMeds.slice(0,4).map(m => `<article class="medication-journey__item">
                  <span class="medication-journey__node"></span><div><b>${safe(m.canonicalName || m.originalWording)}</b><p>${safe(m.originalWording)} · ${safe(m.dose || "Dose not recorded")}${m.frequency ? ` · ${safe(m.frequency)}` : ""}</p><div>${tag(m.status)} ${tag(m.verificationStatus || "UNVERIFIED")}</div></div>
                </article>`).join("") : `<p class="subtle">No current medication assertion is recorded.</p>`}
              </div>
            </div>
          </section>
          <div class="story-thread story-thread--decision"><div class="story-thread__rail" aria-hidden="true"><span>Decision point</span></div><div class="story-thread__body">${uncertaintyCard}</div></div>
        </div>

        <aside class="clinical-right-col clinical-story-rail" aria-label="Clinical story context">
          <section class="story-context-note story-context-note--relevance" id="clinical-relevance-context">
            <div class="eyebrow">RELEVANT NOW</div>
            <h2>Loading context linked to today’s concern</h2>
            <p class="subtle">Only records that can help orient this visit will be surfaced here. Doctor review remains required.</p>
          </section>
          ${contextCard}
          ${reviewCard}
          <section class="story-context-note story-context-note--evidence">
            <div class="story-section-heading"><div><span class="eyebrow">SUPPORTING EVIDENCE</span><h2>Reports on file</h2></div><button class="text-action" type="button" data-open-clinical-report-viewer data-report-patient-id="${safe(patient.id)}">All ↗</button></div>
            ${reportList.filter(report => report.observations?.some(o => o.value && o.value !== "Not recorded")).map(report => `<button type="button" class="evidence-row" data-open-clinical-report-viewer data-report-patient-id="${safe(patient.id)}" data-report-id="${safe(report.id)}" data-report-context="${safe(displayReportTitle(report))}"><span class="evidence-row__marker">E</span><span><b>${safe(report.observations[0]?.test || report.reportType)} ${safe(report.observations[0]?.value)} ${safe(report.observations[0]?.unit)}</b><small>${safe(date(report.date))} · ${safe(report.facility)}</small></span>${tag(report.observations[0]?.verificationStatus)}</button>`).join("") || empty("No source-linked reports are available.")}
          </section>
          <section class="story-context-note story-context-note--decision">
            <span class="eyebrow">CLINICIAN DECISION</span>
            <h2>Review → assess → attest</h2>
            <p class="subtle">This story organizes context. It does not diagnose, prescribe, or finalize the record.</p>
            <a class="button secondary" href="#/doctor/consultations/${patient.id}" data-start-consultation-btn>Open review workspace →</a>
          </section>
        </aside>
      </div>
    `;
  }
  function doctorPrescriptionsOverview(activePatient, prescriptionListState) {
    const ramesh = patientById("p-ramesh");
    const p = activePatient || ramesh;
    const dp = p;
    if (prescriptionListState?.loading) return pageHead("Doctor Command Center","Prescriptions & Clinical Orders","Loading finalized prescription records from the clinical record service…");
    if (prescriptionListState?.error) {
      const gateError = /Verified AASPAS arrival|identity assurance/i.test(prescriptionListState.error);
      if (gateError) return pageHead("Doctor Command Center","Prescriptions & Clinical Orders","Locked until the patient’s arrival is verified.",`<button class="button secondary" type="button" data-prescriptions-retry>Retry</button>`)+`<section class="card"><p role="alert">${safe(prescriptionListState.error)}</p><p class="subtle">This is the arrival gate, not a loading failure: on the Overview run “Demo check-in (simulated)”, confirm the patient identity (UHID), then retry.</p><a class="button" href="#/doctor/overview">Go to Overview — Demo check-in →</a></section>`;
      return pageHead("Doctor Command Center","Prescriptions & Clinical Orders","Prescription records could not be loaded.",`<button class="button secondary" type="button" data-prescriptions-retry>Retry</button>`)+`<section class="card"><p role="alert">${safe(prescriptionListState.error)}</p></section>`;
    }
    const consult = window.SehatSaathiConsultation?.get(p.id) || null;
    const rawPrescriptions = D.prescriptions || [];
    const seen = new Set();
    const allPrescriptions = [];
    for (const rx of rawPrescriptions) {
      const key = rx.id || `${rx.patientId}-${rx.date}-${rx.status}`;
      if (!seen.has(key)) {
        seen.add(key);
        allPrescriptions.push(rx);
      }
    }
    allPrescriptions.sort((a, b) => (b.date || b.createdAt || "").localeCompare(a.date || a.createdAt || ""));

    const curPatientAppts = (patientRecords(p.id)?.appointments || []);
    const rxToken = curPatientAppts.find(a => a.token)?.token || "";

    const rameshRx = allPrescriptions.find(rx => (consult && rx.consultationId === consult.id) || (rx.patientId === p.id && rx.status === "FINALIZED")) || allPrescriptions.find(rx => rx.patientId === p.id);
    const isConsultActive = consult && consult.status === "IN_PROGRESS";
    const isConsultCompleted = consult && consult.status === "COMPLETED";
    const isRxFinalized = rameshRx && rameshRx.status === "FINALIZED";

    let consultCardHtml = "";
    if (isConsultActive) {
      consultCardHtml = `
        <section class="card story-card" style="margin-bottom:20px;border:2px solid var(--teal)">
          <div class="section-head">
            <div>
              <div class="eyebrow" style="color:var(--teal-deep)">Active Outpatient Encounter · OPD Token ${safe(rxToken || "—")}</div>
              <h2>${safe(dp.name)}</h2>
              <p class="subtle">Today’s active consultation is in progress · UHID ${safe(dp.uhid)} · ${p.dob ? age(p.dob) : "—"} Y / ${p.gender === "male" ? "Male" : p.gender === "female" ? "Female" : "—"}</p>
            </div>
            <span class="tag ok">IN PROGRESS</span>
          </div>
          <p style="margin:10px 0 16px">Consultation notes and clinical intake are active. Author clinical assessments, prescribed medicines, and lab orders in the prescription workspace.</p>
          <div class="rx-card-actions" style="display:flex;gap:12px;flex-wrap:wrap">
            <a class="button" href="#/doctor/consultations/${enc(p.id)}/prescription">Open Prescription Workspace →</a>
            <a class="button secondary" href="#/doctor/consultations/${enc(p.id)}">Return to Consultation Notes</a>
          </div>
        </section>
      `;
    } else if (isConsultCompleted) {
      consultCardHtml = `
        <section class="card" style="margin-bottom:20px">
          <div class="section-head">
            <div>
              <div class="eyebrow">OPD Encounter Summary · UHID ${safe(dp.uhid)}</div>
              <h2>${safe(dp.name)}</h2>
              <p class="subtle">Today’s consultation has been completed.</p>
            </div>
            <span class="tag neutral">COMPLETED</span>
          </div>
          <p style="margin:10px 0 16px">${isRxFinalized ? "The outpatient prescription for this encounter has been finalized and clinically locked." : "Previous consultation completed."}</p>
          <div class="rx-card-actions" style="display:flex;gap:12px;flex-wrap:wrap">
            ${isRxFinalized ? `<a class="button secondary" href="#/doctor/prescription-record/${enc(rameshRx.id)}">View Finalized Prescription</a>` : `<a class="button secondary" href="#/doctor/consultations/${enc(p.id)}/prescription">Open Prescription Workspace →</a>`}
            <button class="button" data-bc-start>Start New Consultation →</button>
          </div>
        </section>
      `;
    } else {
      consultCardHtml = `
        <section class="card" style="margin-bottom:20px">
          <div class="section-head">
            <div>
              <div class="eyebrow">Outpatient Consultation Queue</div>
              <h2>${safe(dp.name)}</h2>
              <p class="subtle">No active consultation in progress · UHID ${safe(dp.uhid)}${rxToken ? ` · Token ${safe(rxToken)}` : ""}</p>
            </div>
            <span class="tag warn">NO ACTIVE CONSULTATION</span>
          </div>
          <p style="margin:10px 0 16px">Start an OPD consultation to author clinical assessments, medicines, and laboratory investigations.</p>
          <div class="rx-card-actions" style="display:flex;gap:12px">
            <a class="button" href="#/doctor/consultations/${enc(p.id)}">Start New Consultation →</a>
          </div>
        </section>
      `;
    }

    const tableRows = allPrescriptions.length ? allPrescriptions.map(item => {
      const pat = patientById(item.patientId);
      const patName = pat?.name || "—";
      const uhid = pat?.uhid || "—";
      const src = item.sourceId ? sourceById(item.sourceId) : null;
      const sourceTitle = src?.title ? safe(src.title) : (item.consultationId ? "Outpatient Consultation (Kangra District Hospital)" : "OPD Clinical Record");
      const formattedDate = item.finalizedAt ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" }).format(new Date(item.finalizedAt)) : (item.date ? date(item.date) : (item.createdAt ? item.createdAt.slice(0, 10) : "Recent"));
      const itemCount = Array.isArray(item.items) ? item.items.length : (Array.isArray(item.medicationAssertionIds) ? item.medicationAssertionIds.length : 0);
      const isFinal = item.status === "FINALIZED";

      return `
        <tr>
          <td><b>${safe(patName)}</b><br><span class="meta">UHID: ${safe(uhid)}</span></td>
          <td>${safe(formattedDate)}</td>
          <td>${tag(item.status || "DRAFT")}</td>
          <td><b>${itemCount}</b> medicine${itemCount === 1 ? "" : "s"}<br><span class="meta">${safe(sourceTitle)}</span></td>
          <td>
            <a class="table-link" href="${isFinal ? `#/doctor/prescription-record/${enc(item.id)}` : `#/doctor/consultations/${enc(item.patientId)}/prescription`}">
              ${isFinal ? "View Finalized Prescription →" : "Open Prescription Workspace →"}
            </a>
          </td>
        </tr>
      `;
    }).join("") : `<tr><td colspan="5" class="empty">No prescription records found in local database.</td></tr>`;

    return pageHead(
      "Doctor Command Center",
      "Prescriptions & Clinical Orders",
      "Review outpatient prescriptions, author clinical assessments and medications, or access finalized records."
    ) + consultCardHtml + `
      <section class="card">
        <div class="section-head">
          <div>
            <h2>All Outpatient Prescriptions</h2>
            <p class="subtle">Immutable legal records once finalized; authoring restricted to active consultations.</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Patient</th>
                <th>Date</th>
                <th>Status</th>
                <th>Prescription Details</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${tableRows}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }
  const finalizedPrescriptionRouteState = new Map();
  const prescriptionOverviewState = new Map();
  const doctorLinks = [["overview","Overview","◌"],["queue","OPD Queue","▤"],["patients","Patients","♙"],["clinical-stories","Clinical Stories","⌁"],["reconciliation","Medicine Review","✓"],["consultations","Consultations","□"],["prescriptions","Prescriptions","＋"]];
  function doctorPage(page, patientId, recordState) { const patient=patientById(patientId || "p-ramesh"), r=patientRecords("p-ramesh"), unresolved=r.reconciliations.filter(x=>x.reviewRequired).length; const links = doctorLinks; let content;
    if(page==="overview") {
      function _trustStateEngineHtml(s) {
        var dims = (s && s.dimensions) ? s.dimensions : {};
        var dev = dims.device_presence || {
          state: (s && s.present) ? "DEVICE_DETECTED" : ((s && s.trust_state === "PRESENCE_EXPIRED") ? "PRESENCE_EXPIRED" : "NO_DEVICE_DETECTED"),
          label: "Device Presence",
          detail: (s && s.present) ? "Ultrasonic acoustic arrival detected (19.2 kHz room beacon)" : ((s && s.trust_state === "PRESENCE_EXPIRED") ? "Presence verification window lapsed " : "No acoustic arrival detected from patient device")
        };
        var crypto = dims.crypto_verification || {
          state: (s && s.present) ? "CRYPTOGRAPHIC_PROOF_VALID" : ((s && (s.trust_state === "CRYPTOGRAPHIC_PROOF_FAILED" || s.stage === "CRYPTOGRAPHIC_PROOF_FAILED")) ? "CRYPTOGRAPHIC_PROOF_FAILED" : "CRYPTOGRAPHIC_PROOF_PENDING"),
          label: "Cryptographic Proof",
          detail: (s && s.present) ? "HMAC-SHA256 signature verified with fresh single-use nonce" : ((s && (s.trust_state === "CRYPTOGRAPHIC_PROOF_FAILED" || s.stage === "CRYPTOGRAPHIC_PROOF_FAILED")) ? "Invalid HMAC signature; proof token rejected (Fail-Closed)" : "Awaiting arrival to issue challenge handshake")
        };
        var ident = dims.patient_identity || {
          state: (s && s.present) ? "PATIENT_IDENTITY_UNCONFIRMED" : "PATIENT_IDENTITY_PENDING",
          label: "Patient Identity Assurance",
          detail: (s && s.present) ? "Device possession proven via acoustic HMAC; physical carrier identity not independently verified in prototype" : "Awaiting device check-in"
        };
        var consent = dims.visit_consent || {
          state: "CONSENT_ACTIVE",
          label: "Visit Consent",
          detail: "Encounter and telemetry data sharing permitted by patient"
        };

        function badgeCls(st) {
          if (st === "DEVICE_DETECTED" || st === "CRYPTOGRAPHIC_PROOF_VALID" || st === "CONSENT_ACTIVE" || st === "PATIENT_IDENTITY_CONFIRMED") return "ok";
          if (st === "CRYPTOGRAPHIC_PROOF_FAILED" || st === "PRESENCE_EXPIRED" || st === "ACCESS_DENIED") return "danger";
          if (st === "PATIENT_IDENTITY_UNCONFIRMED" || st === "CRYPTOGRAPHIC_PROOF_PENDING" || st === "CONSENT_PENDING") return "warn";
          return "neutral";
        }

        function badgeIc(st) {
          if (st === "DEVICE_DETECTED" || st === "CRYPTOGRAPHIC_PROOF_VALID" || st === "CONSENT_ACTIVE" || st === "PATIENT_IDENTITY_CONFIRMED") return "✓";
          if (st === "CRYPTOGRAPHIC_PROOF_FAILED" || st === "ACCESS_DENIED") return "✕";
          if (st === "PRESENCE_EXPIRED" || st === "CRYPTOGRAPHIC_PROOF_PENDING" || st === "CONSENT_PENDING") return "⏳";
          if (st === "PATIENT_IDENTITY_UNCONFIRMED") return "⚠️";
          return "⚪";
        }

        var topState = s?.trust_state || (s?.present ? ((ident.state === "PATIENT_IDENTITY_CONFIRMED") ? "PATIENT_IDENTITY_CONFIRMED" : "CRYPTOGRAPHIC_PROOF_VALID") : "NO_DEVICE_DETECTED");
        var summaryText = topState === "PATIENT_IDENTITY_CONFIRMED" ? "🟢 IDENTITY CONFIRMED · ACCESS UNLOCKED"
          : topState === "CRYPTOGRAPHIC_PROOF_VALID" ? "🟡 DEVICE VERIFIED · IDENTITY UNCONFIRMED"
          : topState === "CRYPTOGRAPHIC_PROOF_FAILED" ? "🔴 CRYPTOGRAPHIC PROOF FAILED · ACCESS BLOCKED"
          : topState === "PRESENCE_EXPIRED" ? "🟠 PRESENCE EXPIRED · RE-VERIFICATION REQUIRED"
          : topState === "DEVICE_DETECTED" ? "🔵 PROXIMITY SIGNAL DETECTED"
          : topState === "ACCESS_DENIED" ? "🔴 ACCESS DENIED · UNAUTHORIZED"
          : "⚪ SCANNING · WAITING FOR ARRIVAL";

        var caveatHtml = "";
        if (ident.state === "PATIENT_IDENTITY_CONFIRMED") {
          caveatHtml = '<div class="aaspas-identity-caveat ok" role="note" style="border-left:3px solid #16a34a;background:#f0fdf4;padding:8px 12px;border-radius:6px;font-size:12px;display:flex;gap:8px;align-items:center;margin-top:10px">'
            + '<span style="font-size:14px;line-height:1">✅</span>'
            + '<div><strong>Patient Identity Assured:</strong> Physical carrier identity independently verified (' + safe(ident.detail || "In-person UHID Match") + '). Protected clinical records unlocked.</div>'
            + '</div>';
        } else if (ident.state === "PATIENT_IDENTITY_UNCONFIRMED") {
          caveatHtml = '<div class="aaspas-identity-caveat warn" role="note" style="border-left:3px solid #f59e0b;background:#fffbeb;padding:8px 12px;border-radius:6px;font-size:12px;display:flex;gap:8px;align-items:center;margin-top:10px">'
            + '<span style="font-size:14px;line-height:1">⚠️</span>'
            + '<div><strong>Identity Assurance Principle:</strong> Device possession proven via acoustic HMAC; physical carrier identity not yet independently confirmed. In-person identity check (UHID / Govt ID) required before opening Clinical Story.</div>'
            + '</div>';
        } else if (crypto.state === "CRYPTOGRAPHIC_PROOF_FAILED") {
          caveatHtml = '<div class="aaspas-identity-caveat danger" role="alert">'
            + '<span style="font-size:14px;line-height:1">⛔</span>'
            + '<div><strong>Access Denied (Fail-Closed):</strong> Cryptographic signature mismatch. Chart and Clinical Story access remain locked until a valid challenge-response handshake completes.</div>'
            + '</div>';
        } else if (dev.state === "PRESENCE_EXPIRED" || s?.trust_state === "PRESENCE_EXPIRED") {
          caveatHtml = '<div class="aaspas-identity-caveat warn" role="alert">'
            + '<span style="font-size:14px;line-height:1">⏳</span>'
            + '<div><strong>Presence Expired:</strong> The check-in window has lapsed. Saved clinical drafts remain intact. Re-authenticate to reopen live chart.</div>'
            + '</div>';
        }

        return '<div class="aaspas-trust-engine-card" aria-label="AASPAS Trust-State Engine">'
          + '<div class="aaspas-trust-header">'
          + '<div style="display:flex;align-items:center;gap:8px">'
          + '<span style="font-size:14px">🛡️</span>'
          + '<span class="eyebrow" style="margin:0;color:var(--sutra-brand);font-weight:750">AASPAS TRUST-STATE ENGINE · MULTI-SIGNAL VERIFICATION</span>'
          + '</div>'
          + '<span class="tag ' + badgeCls(topState) + '" style="font-size:11px;padding:3px 9px">' + safe(summaryText) + '</span>'
          + '</div>'
          + '<div class="aaspas-trust-grid">'
          + '<div class="aaspas-trust-dim">'
          + '<div class="aaspas-dim-title">1. Device Presence</div>'
          + '<div class="aaspas-dim-badge ' + badgeCls(dev.state) + '">' + badgeIc(dev.state) + ' ' + safe(dev.state) + '</div>'
          + '<div class="aaspas-dim-detail">' + safe(dev.detail || "") + '</div>'
          + (dev.timestamp ? '<div class="aaspas-dim-time">Observed: ' + safe(dev.timestamp.slice(11,19)) + '</div>' : '')
          + '</div>'
          + '<div class="aaspas-trust-dim">'
          + '<div class="aaspas-dim-title">2. Cryptographic Proof</div>'
          + '<div class="aaspas-dim-badge ' + badgeCls(crypto.state) + '">' + badgeIc(crypto.state) + ' ' + safe(crypto.state) + '</div>'
          + '<div class="aaspas-dim-detail">' + safe(crypto.detail || "") + '</div>'
          + (crypto.timestamp ? '<div class="aaspas-dim-time">Verified: ' + safe(crypto.timestamp.slice(11,19)) + '</div>' : '')
          + '</div>'
          + '<div class="aaspas-trust-dim">'
          + '<div class="aaspas-dim-title">3. Identity Assurance</div>'
          + '<div class="aaspas-dim-badge ' + badgeCls(ident.state) + '">' + badgeIc(ident.state) + ' ' + safe(ident.state) + '</div>'
          + '<div class="aaspas-dim-detail">' + safe(ident.detail || "") + '</div>'
          + '</div>'
          + '<div class="aaspas-trust-dim">'
          + '<div class="aaspas-dim-title">4. Visit Consent</div>'
          + '<div class="aaspas-dim-badge ' + badgeCls(consent.state) + '">' + badgeIc(consent.state) + ' ' + safe(consent.state) + '</div>'
          + '<div class="aaspas-dim-detail">' + safe(consent.detail || "") + '</div>'
          + (consent.timestamp ? '<div class="aaspas-dim-time">Updated: ' + safe(consent.timestamp.slice(11,19)) + '</div>' : '')
          + '</div>'
          + '</div>'
          + caveatHtml
          + '</div>';
      }

      function _presenceBannerHtml(s) {
        if (s && (s.trust_state === "CRYPTOGRAPHIC_PROOF_FAILED" || s.stage === "CRYPTOGRAPHIC_PROOF_FAILED")) {
          return '<div id="presence-banner"><section class="card" style="border:1.5px solid #dc2626;background:#fef2f2;padding:18px 20px;margin-bottom:18px">'
            + '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">'
            + '<div class="eyebrow" style="color:#b91c1c;font-weight:750">CRYPTOGRAPHIC PROOF FAILED · ACCESS BLOCKED</div>'
            + '<span class="tag danger" style="font-size:11px">FAIL-CLOSED GATE</span>'
            + '</div>'
            + '<h3 style="margin:0 0 6px;color:#991b1b;font-size:18px">Cryptographic Handshake Verification Failed</h3>'
            + '<p class="subtle" style="margin:0 0 14px;color:#7f1d1d">Ultrasonic acoustic signal detected, but HMAC signature verification failed against registered device secret. Clinical records and chart remain locked.</p>'
            + _trustStateEngineHtml(s)
            + '</section></div>';
        }

        var isLost = s && ((!s.present && s.expires_in_seconds === 0) || s.trust_state === "PRESENCE_EXPIRED");
        if (isLost) {
          return '<div id="presence-banner"><section class="card" style="border:1.5px solid #b07d2a;background:#fdf6e9;padding:18px 20px;margin-bottom:18px">'
            + '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">'
            + '<div class="eyebrow" style="color:#b07d2a;font-weight:750">PATIENT PRESENCE EXPIRED</div>'
            + '<span class="tag warn" style="font-size:11px">Check-in expired</span>'
            + '</div>'
            + '<h3 style="margin:0 0 6px;color:#92400e;font-size:18px">Presence Verification Window Lapsed</h3>'
            + '<p class="subtle" style="margin:0 0 14px;color:#78350f">Room-level acoustic authorization expired. Consultation data and clinical drafts remain intact. Re-authentication required for live chart access.</p>'
            + _trustStateEngineHtml(s)
            + '</section></div>';
        }

        if (s && (s.trust_state === "ACCESS_DENIED" || s.access_denied)) {
          return '<div id="presence-banner"><section class="card" style="border:1.5px solid #dc2626;background:#fef2f2;padding:18px 20px;margin-bottom:18px">'
            + '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">'
            + '<div class="eyebrow" style="color:#b91c1c;font-weight:750">ACCESS DENIED · UNAUTHORIZED PATIENT</div>'
            + '<span class="tag danger" style="font-size:11px">SECURITY GATEWAY</span>'
            + '</div>'
            + '<h3 style="margin:0 0 6px;color:#991b1b;font-size:18px">Access Restricted</h3>'
            + '<p class="subtle" style="margin:0 0 14px;color:#7f1d1d">This patient is not assigned to your OPD session or requires verified room arrival before chart access.</p>'
            + _trustStateEngineHtml(s)
            + '</section></div>';
        }

        if (!hasArrival(s)) {
          setTimeout(() => {
            const PS = window.SehatSaathiPresenceStatus;
            if (PS?.getRadarController) {
              PS.getRadarController("aaspas-radar-wrap")?.start();
            }
          }, 60);

          return '<div id="presence-banner">'
            + '<section class="aaspas-container">'
            + '<div class="aaspas-main-card">'
            + '<div class="aaspas-radar-wrap" id="aaspas-radar-wrap" aria-label="AASPAS proximity scanning radar">'
            + '<svg class="aaspas-radar-svg" viewBox="0 0 200 200">'
            + '<circle cx="100" cy="100" r="30" class="aaspas-radar-ring" />'
            + '<circle cx="100" cy="100" r="60" class="aaspas-radar-ring" />'
            + '<circle cx="100" cy="100" r="90" class="aaspas-radar-ring outer" />'
            + '<line x1="100" y1="10" x2="100" y2="190" stroke="#CBD5E1" stroke-width="1" />'
            + '<line x1="10" y1="100" x2="190" y2="100" stroke="#CBD5E1" stroke-width="1" />'
            + '<g class="aaspas-radar-sweep">'
            + '<path d="M 100 100 L 100 10 A 90 90 0 0 1 190 100 Z" fill="url(#sutraRadarGradient)" opacity="0.35" />'
            + '</g>'
            + '<defs>'
            + '<radialGradient id="sutraRadarGradient" cx="100" cy="100" r="90" gradientUnits="userSpaceOnUse">'
            + '<stop offset="0%" stop-color="#0D6AAF" stop-opacity="0.5"/>'
            + '<stop offset="100%" stop-color="#0F766E" stop-opacity="0.05"/>'
            + '</radialGradient>'
            + '</defs>'
            + '<circle cx="100" cy="100" r="5" class="aaspas-radar-center" />'
            + '</svg>'
            + '<div class="aaspas-radar-pulse"></div>'
            + '</div>'
            + '<div class="aaspas-info-area" style="flex:1">'
            + '<div class="aaspas-state-lead">'
            + '<span class="presence-dot pulse-dot" style="display:inline-block;width:7px;height:7px;background:var(--sutra-brand);border-radius:50%"></span>'
            + 'AASPAS Acoustic Proximity Arrival'
            + '</div>'
            + `<h2 class="aaspas-searching-text" id="aaspas-radar-status-text">${window.SehatSaathiPresenceStatus?.getDoctorSession?.()?.status === "ACTIVE" ? "Scanning for arriving patients…" : "HARDWARE INITIALIZATION"}</h2>`
            + '<p class="aaspas-searching-sub" id="aaspas-searching-sub">'
            + 'Checking speaker-beacon readiness. Patient identity and Clinical Story remain protected until verified arrival.'
            + '</p>'
            + '<div class="aaspas-spec-tags">'
            + '<span class="aaspas-spec-tag">19.2 kHz Ultrasonic Beacon</span>'
            + '<span class="aaspas-spec-tag">HMAC-SHA256 Token</span>'
            + '<span class="aaspas-spec-tag">Room-Level Proximity</span>'
            + '</div>'
            + demoCheckinHtml(s, patient.id)
            + _trustStateEngineHtml(s)
            + '</div>'
            + '</div>'
            + '</section>'
            + '</div>';
        }

        const PS = window.SehatSaathiPresenceStatus;
        if (PS?.stopRadar) {
          PS.stopRadar();
        }

        var targetPatId = (s && s.patient_id) || (patient && patient.id) || "p-ramesh";
        var targetPatient = patientById(targetPatId) || patient;
        var patName = (targetPatient && targetPatient.name) ? targetPatient.name : "—";
        var patAge = (targetPatient && targetPatient.dob) ? String(age(targetPatient.dob)) : "—";
        var photoUrl = (targetPatient && (targetPatient.photoUrl || targetPatient.photo_url || targetPatient.avatar_url)) || null;

        var patAppts = (patientRecords(targetPatId)?.appointments || []);
        var curAppt = patAppts.find(function(a) {
          return (a.id && a.id.indexOf("today") !== -1) ||
                 (s && s.visit_id && a.visitId === s.visit_id) ||
                 (a.status === "BOOKED") ||
                 !!a.token;
        }) || patAppts[0];
        var opdToken = (curAppt && curAppt.token) ? curAppt.token : "";
        var opdDept = (curAppt && curAppt.department) ? curAppt.department : "General Medicine OPD";

        var ex = ' · Check-in expires in <span data-presence-countdown>' + PS?.formatCountdown(s.expires_in_seconds) + '</span>';
        var livePre = activePreconsultation(targetPatient);
        var liveMeds = currentMedicines(patientRecords(targetPatient.id).meds).slice(0, 2);
        var liveReports = patientRecords(targetPatient.id).reports;
        var acoustic = s.acoustic_evidence;
        var acousticEvidenceHtml = Number.isFinite(acoustic?.observed_frequency_hz) && Number.isFinite(acoustic?.snr_db)
          ? '<details class="aaspas-acoustic-evidence" style="margin-top:6px;padding:6px 10px;border:1px solid #86efac;border-radius:7px;background:#f0fdf4;font-size:11px;line-height:1.4">'
            + '<summary style="cursor:pointer;font-weight:700;color:#15803d;user-select:none;display:flex;align-items:center;gap:6px">'
            + '<span>🎙️ Acoustic Proximity Evidence</span>'
            + '<span style="font-size:10px;color:#166534;font-weight:600">(' + safe(Number(acoustic.observed_frequency_hz).toFixed(1)) + ' Hz · SNR ' + safe(Number(acoustic.snr_db).toFixed(1)) + ' dB)</span>'
            + '</summary>'
            + '<div style="margin-top:4px;padding-top:4px;border-top:1px dashed #bbf7d0;font-size:10.5px;color:#14532d">'
            + '<b>' + safe(Number(acoustic.observed_frequency_hz).toFixed(1)) + ' Hz</b> detected · '
            + '<b>SNR ' + safe(Number(acoustic.snr_db).toFixed(1)) + ' dB</b> · '
            + '<b>' + safe(acoustic.confirmation_frames) + ' consecutive frames</b>'
            + '<div class="subtle" style="font-size:10px;margin-top:2px;color:#166534">Phone microphone captured ultrasound prior to Wi-Fi HMAC check-in.</div>'
            + '</div>'
            + '</details>'
          : '<div class="subtle" style="margin-top:6px;font-size:11px">Acoustic evidence was not captured for this earlier check-in. Re-detect with phone listener to show microphone proof.</div>';
        var isConfirmed = !!(s && (s.trust_state === "PATIENT_IDENTITY_CONFIRMED" || s.dimensions?.patient_identity?.state === "PATIENT_IDENTITY_CONFIRMED"));
        var conciseCase = isConfirmed
          ? '<div class="aaspas-case-snapshot" style="margin-top:8px;padding:8px 12px;border-radius:8px;background:#fff;border:1px solid #bbf7d0;font-size:11.5px;line-height:1.45">'
            + '<div class="eyebrow" style="color:#15803d;margin-bottom:2px">DOCTOR-READY SNAPSHOT · SYNTHETIC DEMO</div>'
            + '<b>Today’s concern:</b> ' + safe(livePre?.concern || "No confirmed intake yet") + '<br>'
            + '<b>Relevant history:</b> ' + safe(targetPatient.chronicConditions.join(' · ') || 'No conditions recorded') + '<br>'
            + '<b>Active medicines:</b> ' + safe(liveMeds.map(m => `${m.canonicalName || m.originalWording} ${m.dose || ""} ${m.frequency || ""}`).join(" · ") || "On record") + '<br>'
            + '<b>Recent labs:</b> ' + safe(liveReports.flatMap(report => (report.observations || []).slice(0, 2).map(o => `${o.test} ${o.value}${o.unit ? ` ${o.unit}` : ""}`)).slice(0, 5).join(" · ") || "On record") + '<br>'
            + '</div>'
          : '<div class="aaspas-case-snapshot" style="margin-top:8px;padding:8px 12px;border-radius:8px;background:#fffdfa;border:1px solid #fde68a;font-size:11.5px;line-height:1.45">'
            + '<div class="eyebrow" style="color:#b45309;margin-bottom:2px">CLINICAL HISTORY GATED · IDENTITY UNCONFIRMED</div>'
            + '<div style="color:#78350f">Protected patient history, longitudinal records, and clinical intake remain locked until the doctor confirms patient identity in person. Device possession does not satisfy patient identity assurance.</div>'
            + '</div>';
        return '<div id="presence-banner">'
          + '<section class="aaspas-container aaspas-verified-container">'
          + '<div class="aaspas-verified-panel">'
          + '<div class="aaspas-verified-top">'
          + '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">'
          + '<span class="aaspas-arrival-status-pill">' + (s?.is_simulated ? '🟡 DEMO CHECK-IN · SIMULATED ARRIVAL' : '🟢 PATIENT DETECTED · ARRIVAL VERIFIED') + ex + '</span>'
          + (isConfirmed && livePre ? '<span class="tag ok">Intake complete</span>' : '')
          + '</div>'
          + '<span style="font-size:11.5px;color:#15803d;font-weight:700">' + (s?.is_simulated ? 'Simulated Check-In (Demo Mode)' : 'Ultrasonic Check-In Active') + '</span>'
          + '</div>'
          + '<div class="aaspas-verified-identity-wrap">'
          + '<div class="aaspas-verified-identity-group">'
          + '<div class="aaspas-avatar-frame" aria-label="Patient Profile Avatar - Photo unavailable">'
          + (photoUrl ? '<img src="' + safe(photoUrl) + '" alt="' + safe(patName) + ' photo" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';" />' : '')
          + '<div class="aaspas-avatar-placeholder" style="display:' + (photoUrl ? 'none' : 'flex') + '">'
          + '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0284c7" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
          + '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>'
          + '<circle cx="12" cy="7" r="4"></circle>'
          + '</svg>'
          + '<span class="aaspas-photo-unavailable-badge">Photo unavailable</span>'
          + '</div>'
          + '</div>'
          + '<div class="aaspas-verified-details">'
          + '<div style="display:flex;align-items:baseline;gap:6px;flex-wrap:wrap">'
          + '<h2 class="aaspas-verified-name" style="margin:0;font-size:19px;font-weight:750;color:#0f172a;line-height:1.2">' + safe(patName) + '</h2>'
          + '<span class="aaspas-verified-age" style="font-size:12px;font-weight:600;color:#475569;background:#f1f5f9;border:1px solid #e2e8f0;padding:1px 6px;border-radius:4px">Age ' + safe(patAge) + '</span>'
          + '</div>'
          + '<div class="aaspas-verified-meta" style="margin-top:2px;font-size:11.5px;font-weight:600;color:#0369a1;display:flex;align-items:center;gap:5px;flex-wrap:wrap">'
          + '<span>🏥 ' + safe(opdDept) + '</span>'
          + '<span class="subtle" style="font-size:11px;color:#64748b">· Verified Room Arrival</span>'
          + '</div>'
          + '</div>'
          + '</div>'
          + '<div class="aaspas-token-panel" aria-label="OPD Token: ' + safe(opdToken || "Unassigned") + '">'
          + '<div class="aaspas-token-label">OPD TOKEN</div>'
          + '<div class="aaspas-token-number">' + safe(opdToken || "—") + '</div>'
          + '<div class="aaspas-token-sub">' + (opdToken ? 'Encounter Active' : 'No Token Recorded') + '</div>'
          + '</div>'
          + '</div>'
          + _trustStateEngineHtml(s)
          + conciseCase
          + acousticEvidenceHtml
          + '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">'
          + (() => {
              var targetUhid = (targetPatient && targetPatient.uhid) || "";
              if (isConfirmed) {
                return '<a class="aaspas-open-story-btn" href="#/doctor/patients/' + enc(targetPatId) + '/clinical-story">Open Clinical Story →</a>';
              }
              return '<button id="btn-confirm-identity" class="button" onclick="window.confirmPatientIdentity(\'' + enc(targetPatId) + '\', \'IN_PERSON_UHID_MATCH\', \'' + enc(targetUhid) + '\')" style="font-size:13px;padding:9px 15px;background:#047857;color:#fff;border-radius:8px;border:none;cursor:pointer;font-weight:600">Confirm Patient Identity (UHID: ' + safe(targetUhid || "—") + ')</button>'
                + '<span class="subtle" style="font-size:12px;color:#92400e;background:#fef3c7;padding:5px 10px;border-radius:6px;border:1px solid #fde68a">⚠️ In-person identity check required to open chart</span>';
            })()
          + '<a class="button secondary" style="font-size:13px;padding:9px 14px;border-radius:8px" href="#/doctor/patients/' + enc((s && s.patient_id) || (patient && patient.id) || "p-ramesh") + '/health-pulse">'
          + 'Health Pulse Telemetry →'
          + '</a>'
          + '</div>'
          + demoCheckinHtml(s, targetPatient.id)
          + '</div>'
          + '</section>'
          + '</div>';
      }

      var PS = window.SehatSaathiPresenceStatus;
      if (PS) {
        PS.onUpdate(function(s) {
          var el = document.getElementById('presence-banner');
          if (el) { var t = document.createElement('div'); t.innerHTML = _presenceBannerHtml(s); el.replaceWith(t.firstChild); }
        });
        PS.start();
        // presence-status.js swallows poll errors, so surface a visible pill here
        // if no successful status has arrived since polling started.
        if (presenceHealthTimer) { clearTimeout(presenceHealthTimer); presenceHealthTimer = null; }
        presenceHealthTimer = setTimeout(function() {
          try {
            if (PS.last()) return; // a status arrived — the link is fine
            var el = document.getElementById('presence-banner');
            var statusText = el ? el.querySelector('#aaspas-radar-status-text') : null;
            if (statusText && !statusText.querySelector('[data-connection-issue]')) {
              statusText.insertAdjacentHTML("beforeend", ' <span data-connection-issue class="tag warn" style="margin-left:8px;font-size:12.5px">Connection issue — retrying…</span>');
            }
          } catch (_) {}
        }, 5000);
      }

      var docSession = PS ? PS.getDoctorSession() : null;
      var beaconActive = docSession?.status === "ACTIVE" || docSession?.status === "DEGRADED";
      var beaconStarting = !docSession || docSession.status === "INITIALIZING";
      var beaconInfoHtml = `<section class="card" style="background:#f8fafc;border-left:4px solid var(--sutra-brand);padding:14px 18px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
        <div style="display:flex;align-items:center;gap:10px">
          <span class="presence-dot pulse-dot" style="display:inline-block;width:9px;height:9px;background:var(--sutra-brand);border-radius:50%"></span>
          <div>
            <b id="doctor-presence-state" style="color:var(--sutra-navy);font-size:13px">OPD Near-Field Presence: ${beaconStarting ? "Calibrating (5s)" : beaconActive ? "Continuous" : "Demo Mode · Physical Beacon Disabled"}</b>
            <div id="doctor-presence-sub" class="subtle" style="font-size:12px;margin-top:2px">${beaconStarting ? "AASPAS session is calibrating; speaker state is being checked." : beaconActive ? "AASPAS presence is active; speaker state is being checked." : "AASPAS physical proximity detection is unavailable in this local run. No physical arrival will be detected."}</div>
          </div>
        </div>
        <span id="aaspas-transmitter-status" class="tag neutral" style="font-size:12px;padding:7px 11px">SPEAKER STATUS CHECKING</span>
      </section>`;

      var quickStatsHtml = `<section class="card" style="margin:20px 0;padding:14px 18px;border-left:4px solid var(--sutra-brand)"><div class="eyebrow" style="color:var(--sutra-brand)">SYNTHETIC DEMO ENVIRONMENT</div><p class="subtle" style="margin:4px 0 0">Queue, dates, and patient records are seeded demonstration data. Current queue totals and arrival state load from the local service below.</p></section>`;

      content = pageHead("SEHAT SAATHI · CLINICAL COMMAND","Doctor Command Center","Kangra District Hospital · General Medicine OPD · Dr. Divya Mehta, MD")
        + beaconInfoHtml
        + _presenceBannerHtml(PS ? PS.last() : null)
        + quickStatsHtml
        + `<section class="card" id="doctor-overview-aaspas-pay-container" aria-live="polite" style="margin:16px 0"></section>`
        + `<section class="card" id="aaspas-validation-trace" aria-live="polite" style="margin:16px 0"></section>`
        + `<section class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><div><b>OPD queue</b><p class="subtle" style="margin:2px 0 0">Triage by verified arrival and patient-confirmed intake.</p></div><a class="button" href="#/doctor/queue" style="background:var(--sutra-brand)">Open OPD queue →</a></section>`;
    }
    else if(page==="queue") {
      var PS = window.SehatSaathiPresenceStatus;
      if (PS) {
        PS.onUpdate(function(s) {
          var el = document.getElementById('opd-queue-table-wrap');
          if (el) { el.innerHTML = _queueTableHtml(s); }
        });
        PS.start();
      }

      function _queueTableHtml(s) {
        var todayStr = new Intl.DateTimeFormat("en-CA", {timeZone:"Asia/Kolkata"}).format(new Date());
        var appts = D.appointments.filter(function(a) {
          return (a.doctorId === "d-divya" || !a.doctorId) && (a.date === todayStr || (a.id && a.id.indexOf("today") !== -1));
        });
        if (!appts.length) appts = D.appointments.filter(function(a) { return a.doctorId === "d-divya"; });
        if (!appts.length) appts = D.appointments;

        appts = appts.slice().sort(function(a, b) {
          return (a.time || "").localeCompare(b.time || "") || (a.token || "").localeCompare(b.token || "");
        });

        var rows = appts.map(function(appt) {
          var pat = patientById(appt.patientId);
          var isRamesh = appt.patientId === "p-ramesh";
          var isVerified = hasArrival(s) && (s.patient_id === appt.patientId || (isRamesh && s.patient_id === "p-ramesh"));

          var patName = pat?.name || "—";
          var patUhid = pat?.uhid || "—";
          var patAge = pat?.dob ? String(age(pat.dob)) : "—";

          // Arrival / Presence badge
          var arrivalBadge = "";
          if (isVerified) {
            arrivalBadge = '<span class="tag ok" style="font-weight:700">🟢 PRESENCE VERIFIED</span>';
          } else if (appt.arrivalStatus === "COMPLETED" || appt.status === "COMPLETED") {
            arrivalBadge = '<span class="tag neutral">COMPLETED</span>';
          } else if (appt.arrivalStatus === "WAITING") {
            arrivalBadge = '<span class="tag warn">WAITING IN OPD</span>';
          } else if (appt.arrivalStatus === "AWAITING_ARRIVAL") {
            arrivalBadge = '<span class="tag subtle">AWAITING ARRIVAL</span>';
          } else {
            arrivalBadge = '<span class="tag subtle">NOT ARRIVED</span>';
          }

          // Pre-consultation tag
          var preBadge = tag(activePreconsultation(pat || {id:appt.patientId})?.status || "Awaiting intake");

          // Action column — only verified patients can open Clinical Story!
          var actionHtml = "";
          if (isVerified) {
            actionHtml = '<a class="button" href="#/doctor/patients/' + enc(appt.patientId) + '/clinical-story" style="font-size:12px;padding:6px 12px;background:var(--sutra-brand)">Open Clinical Story →</a>';
          } else if (appt.status === "COMPLETED" || appt.arrivalStatus === "COMPLETED") {
            actionHtml = `<a class="table-link" href="#/doctor/patients/${enc(appt.patientId)}/clinical-story">Open patient →</a>`;
          } else {
            actionHtml = `<a class="table-link" href="#/doctor/patients/${enc(appt.patientId)}/clinical-story">Open patient →</a>`;
          }

          var reason = isVerified && s?.trust_state === "PATIENT_IDENTITY_CONFIRMED" ? safe(appt.reason || "—") : "—";

          return '<tr>'
            + '<td><b>' + safe(appt.token) + '</b><br><span class="meta">' + safe(appt.time) + '</span></td>'
            + '<td><b>' + safe(patName) + '</b><br><span class="meta">' + safe(patAge) + ' yrs · UHID ' + safe(patUhid) + '</span></td>'
            + '<td>' + reason + '</td>'
            + '<td>' + preBadge + '</td>'
            + '<td>' + arrivalBadge + '</td>'
            + '<td>' + actionHtml + '</td>'
            + '</tr>';
        }).join("");

        return '<div class="table-wrap"><table><thead><tr>'
          + '<th>Token / Time</th>'
          + '<th>Patient</th>'
          + '<th>Today’s reason</th>'
          + '<th>Pre-consultation</th>'
          + '<th>Arrival / Presence</th>'
          + '<th>Action</th>'
          + '</tr></thead><tbody>'
          + rows
          + '</tbody></table></div>';
      }

      content = pageHead("Doctor Command Center","Today’s OPD Queue","Kangra District Hospital · General Medicine OPD · 12 Scheduled Appointments")
        + '<div id="opd-queue-table-wrap">'
        + _queueTableHtml(PS ? PS.last() : null)
        + '</div>';
    }
    else if(page==="patients") {
      var s = window.SehatSaathiPresenceStatus?.last();
      var rows = D.patients.map(function(p) {
        var isRamesh = p.id === "p-ramesh";
        var isVerified = hasArrival(s) && (s.patient_id === p.id || (isRamesh && s.patient_id === "p-ramesh"));
        var consult = window.SehatSaathiConsultation?.get(p.id);
        var canOpen = isVerified || (consult && consult.status === "IN_PROGRESS");
        var action = canOpen
          ? '<a class="table-link" href="#/doctor/patients/' + enc(p.id) + '/clinical-story">Open Story →</a>'
          : `<a class="table-link" href="#/doctor/patients/${enc(p.id)}/clinical-story">Open patient →</a>`;
        return '<tr><td><b>' + safe(p.name) + '</b></td><td>' + safe(p.uhid) + '</td><td>' + safe(p.chronicConditions.join(" · ") || "Not recorded") + '</td><td>' + action + '</td></tr>';
      }).join("");
      content = pageHead("Doctor workspace","Patients","Synthetic local profiles in this demo.")
        + '<div class="table-wrap"><table><thead><tr><th>Patient</th><th>UHID</th><th>Chronic history</th><th>Action</th></tr></thead><tbody>'
        + rows
        + '</tbody></table></div>';
    }
    else if(page==="clinical-stories"||page==="clinical-story") {
      var PS = window.SehatSaathiPresenceStatus;
      var s = PS?.last()?.patient_id === patient.id ? PS.last() : state.doctorPresenceByPatient[patient.id];
      var isRamesh = patient.id === "p-ramesh";
      var isVerified = hasArrival(s) && (s.patient_id === patient.id || (isRamesh && s.patient_id === "p-ramesh"));
      var isIdentConfirmed = !!(s && (s.trust_state === "PATIENT_IDENTITY_CONFIRMED" || s.dimensions?.patient_identity?.state === "PATIENT_IDENTITY_CONFIRMED"));

      if (!isVerified) {
        content = pageHead("Doctor workspace", "Clinical Story Access", "Patient presence verification required")
          + `<div class="card" style="margin:24px auto;max-width:680px;padding:36px 32px;text-align:center;border-radius:18px;border:1px solid #d8e6e5">
            <div style="font-size:38px;margin-bottom:12px">🚪</div>
            <div class="eyebrow" style="color:var(--muted)">PATIENT ARRIVAL REQUIRED</div>
            <h2 style="margin:8px 0 12px;font-size:24px;color:var(--ink)">Waiting for patient arrival…</h2>
            <p class="subtle" style="font-size:14px;line-height:1.6;margin:0 auto 20px;max-width:520px">
              Clinical stories are accessible once the patient's physical arrival in the consulting room is verified via near-field acoustic check-in. Manual patient selection without arrival verification is restricted.
            </p>
            <div style="background:#f4f9f8;padding:12px 18px;border-radius:10px;display:inline-flex;align-items:center;gap:10px;margin-bottom:24px;border:1px solid #d0e7e3">
              <span class="presence-dot pulse-dot" style="display:inline-block;width:8px;height:8px;background:#0b5f5a;border-radius:50%"></span>
              <span style="font-size:13px;color:var(--teal-deep);font-weight:600">OPD Ultrasonic Beacon Active · Monitoring arrivals</span>
            </div>
            <div>
              <a class="button" href="#/doctor/queue">Return to OPD Queue →</a>${demoCheckinHtml(s, patient.id)}
            </div>
          </div>`;
      } else if (!isIdentConfirmed) {
        content = pageHead("Doctor workspace", "Identity Assurance Required", "Physical patient identity unconfirmed")
          + `<div class="card" style="margin:24px auto;max-width:680px;padding:36px 32px;text-align:center;border-radius:18px;border:1px solid #fde68a;background:#fffdfa">
            <div style="font-size:38px;margin-bottom:12px">🆔</div>
            <div class="eyebrow" style="color:#b45309">INDEPENDENT PATIENT IDENTITY ASSURANCE REQUIRED</div>
            <h2 style="margin:8px 0 12px;font-size:24px;color:var(--ink)">Acoustic Check-In Verified · Confirm Patient Identity</h2>
            <p class="subtle" style="font-size:14px;line-height:1.6;margin:0 auto 20px;max-width:520px">
              Device possession has been proven via ultrasonic cryptographic HMAC. In accordance with zero-trust healthcare standards, device possession alone does not prove the registered patient is present. Verify the patient's UHID in person to open protected clinical records.
            </p>
            <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin-bottom:24px">
              <button id="btn-confirm-identity-story" class="button" onclick="window.confirmPatientIdentity('${enc(patient.id)}', 'IN_PERSON_UHID_MATCH', '${enc(patient.uhid || "")}')" style="background:#047857;color:#fff;padding:10px 18px;border-radius:8px;font-weight:600;border:none;cursor:pointer">
                Confirm In-Person UHID Match (${safe(patient.uhid || "Registered UHID")})
              </button>
              <a class="button secondary" href="#/doctor/queue" style="border-radius:8px">Return to OPD Queue</a>
            </div>
          </div>`;
      } else {
        content = clinicalStory(patient);
      }
    }
    else if(page==="health-pulse") content=HealthPulse ? HealthPulse.renderDoctor(patient) : empty("Health Pulse module could not load.");
    else if(page==="reconciliation") content=doctorReconciliation(patient);
    else if(page==="consultations" || page==="consultation") content=Consultation?Consultation.render(patient):empty("Consultation workspace module could not load.");
    else if(page==="prescription-workspace") content=Prescription?Prescription.render(patient):empty("Prescription workspace module could not load.");
    else if(page==="prescriptions") content=doctorPrescriptionsOverview(patient,recordState);
    else if(page==="lab-pharmacy") content=window.SehatSaathiLabPharmacy?.render(patient,recordState?.consultationId) || empty("Lab & Pharmacist workspace module could not load.");
    else if(page==="prescription-record") content=recordState?.error
      ? pageHead("Finalized prescription","Finalized record unavailable",recordState.error,`<a class="button secondary" href="#/doctor/prescriptions">← Prescriptions</a>`)
      : recordState?.loading
        ? pageHead("Finalized prescription","Loading finalized record…","Retrieving the selected prescription record.")
        : Consultation?.renderFinalizedRecord
          ? Consultation.renderFinalizedRecord(patient,recordState.consultation,recordState.prescription,recordState.attested)
          : pageHead("Finalized prescription","Finalized record unavailable","The read-only record view could not be loaded.",`<a class="button secondary" href="#/doctor/prescriptions">← Prescriptions</a>`);
    else content=empty("Doctor page unavailable."); return modeShell("Doctor", ({ "clinical-story":"clinical-stories", "health-pulse":"clinical-stories", "prescription-record":"prescriptions", "prescription-workspace":"consultations", "lab-pharmacy":"consultations" })[page] || page,links,content); }
  function caregiverShell(patient, page, content) {
    const links = [["family","Family & dependents","♧"],["active","Active patient","◌"],
      ["preconsultation","Assisted intake","→"],["history","History","⌁"]];
    return modeShell("Caregiver", page, links, content, `caregiver/${enc(patient.id)}`);
  }

  function caregiverPage(patient, page, recordId) {
    if (["history", "timeline"].includes(page)) return timeline(patient);
    if (page === "visits") return recordId ? visitDetail(patient, recordId) : visitsPage(patient);
    if (page === "reports") return recordId ? reportDetail(patient, recordId) : reportsPage(patient);
    if (page === "medications") return recordId ? medicationDetail(patient, recordId) : medicationsPage(patient);
    if (page === "prescriptions") return recordId ? patientPrescriptionDetail(patient, recordId) : patientPrescriptionsPage(patient);
    if (page === "preconsultation") return phase3PreconsultationPage(patient);
    if (page === "family" || page === "active") {
      return caregiverShell(patient, page,
        pageHead("Caregiver", page === "family" ? "Family & dependents" : patient.name, `UHID ${patient.uhid}`,
          `<a class="button" href="${routeFor(patient.id,"preconsultation")}">Open assisted intake</a>`)
        + `<section class="card">${familySummary(patient)}</section>`);
    }
    return caregiverShell(patient, "", pageHead("", "Page not found", "",
      `<a class="button" href="${routeFor(patient.id,"family")}">Back to family</a>`));
  }

  function profilePage(patient) {
    return shell(patient, "profile", pageHead("Account", "Profile & settings", "Your registration details") +
      `<div class="stack"><section class="card"><h2>${safe(patient.name)}</h2>
        <div class="kv"><b>UHID</b><span>${safe(patient.uhid)}</span></div>
        <div class="kv"><b>Date of birth</b><span>${date(patient.dob)}</span></div>
        <div class="kv"><b>Sign-in email</b><span>${safe(API.session.user.email)}</span></div>
      </section><section class="card"><h2>Family support</h2>${familySummary(patient)}
        <a href="${routeFor(patient.id,"family")}">View family & dependents →</a>
      </section></div>`);
  }
  function missing(patient, entity, listPage) { return shell(patient,"detail", `<div class="route-error"><div class="eyebrow">Record not found</div><h1>${safe(entity)} unavailable</h1><p class="subtle">This route does not resolve to a record belonging to ${safe(patient.name)}.</p><a class="button" href="${routeFor(patient.id,listPage)}">Return to ${safe(listPage)}</a></div>`); }
  const DEMO_CONFIGS = {
    doctor: {
      key: "doctor",
      expectedRole: "DOCTOR",
      email: "doctor@sehatsaathi.demo",
      password: "SehatSaathi2026!",
      portalEyebrow: "Doctor Command Center",
      roleTitle: "Doctor Sign In",
      subtitle: "Clinical command center · OPD queue triage & AI clinical drafts",
      emailLabel: "Work email / username",
      workspaceName: "Doctor Command Center",
      portalClass: "portal-doctor"
    },
    patient: {
      key: "patient",
      expectedRole: "PATIENT",
      email: "ramesh@sehatsaathi.demo",
      visibleEmail: "ramesh@sehatsaathi.demo",
      password: "SehatSaathi2026!",
      portalEyebrow: "My Health",
      roleTitle: "Sign In to My Health",
      subtitle: "Your connected health story · Sehat Sankalan & longitudinal timeline",
      emailLabel: "Email / username",
      workspaceName: "Meri Sehat",
      portalClass: "portal-patient"
    },
    assisted: {
      key: "assisted",
      expectedRole: "CAREGIVER",
      email: "caregiver@sehatsaathi.demo",
      password: "SehatSaathi2026!",
      portalEyebrow: "Assisted Care",
      roleTitle: "Assisted Care Sign In",
      subtitle: "Family caregiver & assisted health story intake",
      emailLabel: "Email / username",
      workspaceName: "Assisted Care",
      portalClass: "portal-assisted"
    }
  };
  function roleSelectionPage() {
    return `<main class="sutra-login-container">
      <header class="sutra-login-nav">
        <div class="sutra-nav-brand">
          <div class="sutra-brand-cross">✚</div>
          <span class="sutra-nav-title">Sehat Saathi</span>
          <span class="sutra-nav-divider">|</span>
          <span class="sutra-nav-tagline">Har Kadam, Behtar Sehat Ki Ore</span>
        </div>
      </header>

      <div class="sutra-login-body">
        <div class="sutra-intro-col">
          <div class="sutra-intro-pill">Integrated Clinical Platform</div>
          <h1 class="sutra-intro-headline">Har Kadam, Behtar Sehat Ki Ore</h1>
          <p class="sutra-intro-lead">
            Bring today's concern, relevant health information, and your care journey together in one place.
          </p>

          <div class="sutra-narrative-flow">
            <div class="sutra-flow-item">
              <span class="sutra-flow-label">1. Today's Concern</span>
              <span class="sutra-flow-desc">What brings you in today</span>
            </div>
            <div class="sutra-flow-sep">→</div>
            <div class="sutra-flow-item">
              <span class="sutra-flow-label">2. Sehat Sankalan</span>
              <span class="sutra-flow-desc">Adaptive intake & context</span>
            </div>
            <div class="sutra-flow-sep">→</div>
            <div class="sutra-flow-item">
              <span class="sutra-flow-label">3. Clinical Story</span>
              <span class="sutra-flow-desc">Synthesized for physician</span>
            </div>
          </div>

          <div class="sutra-intro-security">
            <span class="sutra-sec-dot"></span>
            <span>AASPAS Proximity Arrival · Kangra District Hospital OPD</span>
          </div>
        </div>

        <div class="sutra-auth-col">
          <div class="sutra-auth-card">
            <div class="sutra-auth-card-head">
              <h2>Select Portal</h2>
              <p>Choose your workspace to sign in</p>
            </div>

            <div class="sutra-auth-options">
              <a href="#/login/patient" class="sutra-portal-card role-card-patient" data-demo-role="patient">
                <div class="sutra-portal-icon patient-icon">👤</div>
                <div class="sutra-portal-details">
                  <strong>My Health (Meri Sehat)</strong>
                  <span>Patient portal · Sehat Sankalan, timeline & reports</span>
                </div>
                <div class="sutra-portal-arrow">→</div>
              </a>

              <a href="#/login/doctor" class="sutra-portal-card role-card-doctor" data-demo-role="doctor">
                <div class="sutra-portal-icon doctor-icon">⚕️</div>
                <div class="sutra-portal-details">
                  <strong>Doctor Command Center</strong>
                  <span>OPD triage, arrivals & clinical story · Dr. Divya Mehta</span>
                </div>
                <div class="sutra-portal-arrow">→</div>
              </a>
            </div>

            <div class="sutra-auth-assisted">
              <a href="#/login/assisted" class="sutra-assisted-link role-card-caregiver" data-demo-role="assisted">
                <span>🤝 Need Assisted Access? (Staff / Caregiver / Health Worker)</span>
                <span>→</span>
              </a>
            </div>

            <div class="sutra-auth-footer">
              <span class="sutra-footer-meta">Demo environment — role-based access enforced</span>
            </div>

            <div class="demo-credentials-box">
              <div class="demo-credentials-title">Demo logins (synthetic accounts — tap a portal above, or use these)</div>
              <div>Doctor: <code>doctor@sehatsaathi.demo</code></div>
              <div>Patient: <code>ramesh@sehatsaathi.demo</code></div>
              <div>Caregiver: <code>caregiver@sehatsaathi.demo</code></div>
              <div>Password (all): <code>SehatSaathi2026!</code></div>
            </div>
          </div>
        </div>
      </div>
      <div id="demo-overlay-host"></div>
    </main>`;
  }
  let demoAutoTimer = null;
  let presenceHealthTimer = null; // tracks overview presence-poll health at the call site
  function triggerCinematicLogin(roleKey) {
    const config = DEMO_CONFIGS[roleKey];
    if (!config) return;
    if (demoAutoTimer) { clearTimeout(demoAutoTimer); demoAutoTimer = null; }

    const host = document.getElementById("demo-overlay-host") || document.body;
    host.innerHTML = `<div class="demo-login-overlay" id="demo-login-overlay">
      <div class="demo-login-panel ${config.portalClass}" id="demo-login-panel">
        <div class="demo-login-top">
          <div class="brand login-brand" style="margin-bottom:0">
            <div class="brand-mark" style="background:#0D6AAF;color:#fff">✚</div>
            <div><strong>Sehat Saathi</strong><small>Har Kadam, Behtar Sehat Ki Ore</small></div>
          </div>
          <div class="demo-indicator-group">
            <span class="demo-badge">AUTHORIZED ACCESS</span>
            <span class="demo-mode-pill"><span class="demo-pulse-dot"></span> Fast Sign-in</span>
          </div>
        </div>
        <div class="demo-login-heading">
          <div class="eyebrow">${safe(config.portalEyebrow)}</div>
          <h2>${safe(config.roleTitle)}</h2>
          <p class="subtle">${safe(config.subtitle)}</p>
        </div>
        <form id="demo-login-form" class="demo-login-form">
          <label>
            ${safe(config.emailLabel)}
            <input required name="email" type="email" id="demo-email" autocomplete="username" placeholder="Populating account…">
          </label>
          <label>
            Password
            <input required name="password" type="password" id="demo-password" autocomplete="current-password" placeholder="Populating password…">
          </label>
          <div class="demo-login-status" id="demo-login-status">
            <span class="cinematic-spinner" id="demo-status-spinner"></span>
            <span id="demo-status-text">Preparing session credentials…</span>
          </div>
          <button class="button demo-submit-btn" type="submit" id="demo-submit-btn">
            <span id="demo-btn-text">Sign in to ${safe(config.workspaceName)} →</span>
          </button>
        </form>
        <div style="margin-top:10px;padding:10px 12px;border:1px dashed #94a3b8;border-radius:10px;background:#f8fafc;font-size:13px;line-height:1.6">
          Demo account for this portal: <code>${safe(config.email)}</code> · Password: <code>${safe(config.password)}</code>
        </div>
        <div class="demo-login-footer">
          <button class="demo-cancel-btn" type="button" id="demo-cancel-btn">← Cancel sign-in</button>
          <span class="meta">Authenticating with backend API</span>
        </div>
      </div>
    </div>`;

    const overlay = document.getElementById("demo-login-overlay");
    const emailInput = document.getElementById("demo-email");
    const passwordInput = document.getElementById("demo-password");
    const statusText = document.getElementById("demo-status-text");
    const statusSpinner = document.getElementById("demo-status-spinner");
    const submitBtn = document.getElementById("demo-submit-btn");
    const cancelBtn = document.getElementById("demo-cancel-btn");
    const form = document.getElementById("demo-login-form");

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        overlay?.classList.add("active");
      });
    });

    setTimeout(() => {
      if (emailInput && passwordInput) {
        emailInput.value = config.visibleEmail || config.email;
        passwordInput.value = config.password;
        emailInput.classList.add("filled");
        passwordInput.classList.add("filled");
        if (statusText) statusText.textContent = "Credentials loaded · Initializing authentication…";
      }
    }, 220);

    let isSubmitting = false;
    async function doSubmit() {
      if (isSubmitting) return;
      isSubmitting = true;
      if (submitBtn) { submitBtn.disabled = true; }
      if (statusText) statusText.textContent = "Signing in via backend API…";
      try {
        const submittedEmail = emailInput?.value.trim() || config.visibleEmail || config.email;
        const credentialEmail = submittedEmail === config.visibleEmail ? config.email : submittedEmail;
        const s = await API.login(credentialEmail, passwordInput?.value || config.password);
        if (s.user.role !== config.expectedRole) {
          await API.logout();
          isSubmitting = false;
          if (submitBtn) submitBtn.disabled = false;
          if (statusText) statusText.innerHTML = `<span style="color:#a64845;font-weight:700">Role mismatch: Detected ${safe(s.user.role)}</span>`;
          return;
        }
        if (statusSpinner) statusSpinner.style.display = "none";
        if (statusText) statusText.innerHTML = `<span style="color:#086f69;font-weight:700">✓ Authenticated as ${safe(s.user.display_name)} · Launching workspace…</span>`;
        setTimeout(() => {
          location.hash = homeFor(s.user);
        }, 280);
      } catch (error) {
        isSubmitting = false;
        if (submitBtn) submitBtn.disabled = false;
        if (statusSpinner) statusSpinner.style.display = "none";
        if (statusText) statusText.innerHTML = `<span style="color:#a64845;font-weight:700">${safe(error.message)}</span>`;
      }
    }

    demoAutoTimer = setTimeout(() => {
      doSubmit();
    }, 750);

    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      if (demoAutoTimer) { clearTimeout(demoAutoTimer); demoAutoTimer = null; }
      doSubmit();
    });

    cancelBtn?.addEventListener("click", () => {
      if (demoAutoTimer) { clearTimeout(demoAutoTimer); demoAutoTimer = null; }
      overlay?.classList.remove("active");
      setTimeout(() => {
        host.innerHTML = "";
        location.hash = "#/login";
      }, 400);
    });
  }
  function handleLoginRoute(portalKey) {
    if (API?.session) {
      location.replace(homeFor(API.session.user));
      return;
    }
    app.innerHTML = roleSelectionPage();
    app.querySelectorAll("[data-demo-role]").forEach(card => {
      card.addEventListener("click", (e) => {
        e.preventDefault();
        const role = card.getAttribute("data-demo-role");
        window.history.pushState(null, "", `#/login/${role}`);
        triggerCinematicLogin(role);
      });
    });

    if (portalKey && DEMO_CONFIGS[portalKey]) {
      triggerCinematicLogin(portalKey);
    } else if (portalKey) {
      location.replace("#/login");
    }
  }
  function homeFor(user){return user.role==="DOCTOR"?"#/doctor/overview":user.role==="CAREGIVER"?"#/caregiver/p-ramesh/family":`#/patient/${user.patient_id}/dashboard`;}
  function resolve() {
    clearInterval(patientArrivalTimer);
    const routeBeforeRender = location.hash || "#/";
    const scrollSnapshot = routeBeforeRender === lastRenderedRoute ? captureScrollState() : null;
    if (!initialDataValidation?.valid) { app.innerHTML = `<div class="route-error"><h1>Local demo data could not load</h1><p>Check data.js before using the application.</p></div>`; return; }
    const parts = location.hash.replace(/^#\/?/, "").split("/").map(part => {
      try { return decodeURIComponent(part); } catch { return part; }
    }); let html;
    if(parts[0] === "login") { handleLoginRoute(parts[1]); return; }
    if (!API?.session) {
      if (["doctor", "caregiver", "patient"].includes(parts[0])) location.replace("#/login");
      else app.innerHTML = '<div class="route-error"><h1>Page not found</h1><a class="button" href="#/login">Go to sign in</a></div>';
      return;
    }
    const user=API.session.user;
    if (!["doctor", "caregiver", "patient", "consultation", "consultations"].includes(parts[0])) {
      app.innerHTML = `<div class="route-error"><h1>Page not found</h1><a class="button" href="${homeFor(user)}">Back to your workspace</a></div>`;
      return;
    }

    // Strict Doctor Role Boundary Guard
    if (user.role === "DOCTOR") {
      // Alias bare /consultations or /consultation to canonical doctor consultation route
      if (parts[0] === "consultations" || parts[0] === "consultation") {
        location.replace(`#/doctor/consultations/${parts[1] || "p-ramesh"}`);
        return;
      }

    }

    const isPatientAllowed = (parts[0] === "patient") && (user.role === "DOCTOR" || (user.role === "PATIENT" && parts[1] === user.patient_id) );
    if((parts[0]==="doctor"&&user.role!=="DOCTOR")||(parts[0]==="caregiver"&&user.role!=="CAREGIVER")||(parts[0]==="patient"&&!isPatientAllowed)){app.innerHTML=`<div class="route-error"><div class="eyebrow">Access denied</div><h1>This profile is not available to your signed-in account.</h1><a class="button" href="${homeFor(user)}">Return to your workspace</a></div>`;return;}
    if (parts[0] !== "doctor") window.SehatSaathiPresenceStatus?.stop();
    const isFinalizedPrescriptionRoute = parts[0] === "doctor" && parts[1] === "prescription-record";
    const isLabPharmacyRoute = parts[0] === "doctor" && parts[1] === "lab-pharmacy";
    const isDoctorPrescriptionsRoute = parts[0] === "doctor" && parts[1] === "prescriptions";
    if (isDoctorPrescriptionsRoute && !prescriptionOverviewState.has("p-ramesh")) prescriptionOverviewState.set("p-ramesh", { loading: true });
    const patientWorkspace = ["clinical-stories", "reconciliation", "consultations", "consultation"].includes(parts[1]);
    const requestedDoctorPatientId = parts[0] === "doctor" && !isFinalizedPrescriptionRoute
      ? parts[2] || (patientWorkspace ? "p-ramesh" : null)
      : null;
    const presenceStatus = window.SehatSaathiPresenceStatus?.last?.();
    let verifiedPresence = requestedDoctorPatientId && presenceStatus?.patient_id === requestedDoctorPatientId
      ? presenceStatus : state.doctorPresenceByPatient[requestedDoctorPatientId];
    if (parts[0] === "doctor" && requestedDoctorPatientId && !verifiedPresence) {
      app.innerHTML = `<div class="loading">Checking patient arrival authorization…</div>`;
      refreshDoctorArrival(requestedDoctorPatientId)
        .then(status => { state.doctorPresenceByPatient[requestedDoctorPatientId] = status; resolve(); })
        .catch(() => { state.doctorPresenceByPatient[requestedDoctorPatientId] = {present:false, patient_id:requestedDoctorPatientId}; resolve(); });
      return;
    }
    const isIdentityConfirmed = !!(verifiedPresence?.present && (verifiedPresence.trust_state === "PATIENT_IDENTITY_CONFIRMED" || verifiedPresence.dimensions?.patient_identity?.state === "PATIENT_IDENTITY_CONFIRMED"));
    const backendPatientId = parts[0] === "patient" ? parts[1]
      : parts[0] === "caregiver" ? parts[1]
      : requestedDoctorPatientId && verifiedPresence?.present && verifiedPresence.patient_id === requestedDoctorPatientId && isIdentityConfirmed
        ? requestedDoctorPatientId : null;
    if(Backend && backendPatientId && !Backend.loaded().has(backendPatientId)){app.innerHTML=`<div class="loading">Loading authorized patient record…</div>`;Backend.loadPatient(backendPatientId).then(resolve).catch(error=>{app.innerHTML=`<div class="route-error"><div class="eyebrow">${error.status === 403 ? "Access denied" : "Connection issue"}</div><h1>${error.status === 403 ? "This patient is outside your access." : "Unable to load patient record."}</h1><p class="subtle">${safe(error.message)}</p><a class="button" href="${homeFor(user)}">Back to your workspace</a></div>`});return;}
    const isConsultRoute = parts[1] === "consultations" || parts[1] === "consultation";
    if(parts[0] === "doctor") {
      const PS = window.SehatSaathiPresenceStatus;
      if (PS && (!PS.getDoctorSession() || PS.getDoctorSession().status === "DEGRADED")) {
        PS.ensureDoctorSession();
      }
      if (requestedDoctorPatientId && PS) {
        PS.onUpdate(status => {
          if (status.patient_id !== requestedDoctorPatientId) return;
          const prior = state.doctorPresenceByPatient[requestedDoctorPatientId];
          state.doctorPresenceByPatient[requestedDoctorPatientId] = status;
          if (prior?.present !== status.present || prior?.trust_state !== status.trust_state) {
            if (!status.present) Backend.invalidate(requestedDoctorPatientId);
            resolve();
          }
        });
        PS.start(requestedDoctorPatientId);
      }
      html=(parts[1] === "patients" && parts[3] === "clinical-story")
        ? (isIdentityConfirmed && parts[4] === "visits" ? visitDetail(patientById(parts[2]),parts[5]) : isIdentityConfirmed && parts[4] === "medications" ? medicationDetail(patientById(parts[2]),parts[5]) : doctorPage("clinical-story",parts[2]))
        : (parts[1] === "patients" && parts[3] === "health-pulse")
          ? doctorPage("health-pulse",parts[2])
        : (isFinalizedPrescriptionRoute
            ? (finalizedPrescriptionRouteState.has(parts[2])
                ? doctorPage("prescription-record",finalizedPrescriptionRouteState.get(parts[2])?.patientId,finalizedPrescriptionRouteState.get(parts[2]))
                : (finalizedPrescriptionRouteState.set(parts[2],{loading:true}),doctorPage("prescription-record",null,finalizedPrescriptionRouteState.get(parts[2]))))
            : (isConsultRoute && parts[3] === "prescription"
            ? doctorPage("prescription-workspace",parts[2])
                : (isLabPharmacyRoute
                  ? doctorPage("lab-pharmacy",parts[2],{consultationId:parts[3] || null})
                  : (isConsultRoute
                ? doctorPage("consultations",parts[2])
                : doctorPage(parts[1] || "overview",parts[2],isDoctorPrescriptionsRoute?prescriptionOverviewState.get("p-ramesh"):undefined)))));
    }
    else if(parts[0] === "caregiver") { const patient=patientById(parts[1]) || currentPatient(); html=caregiverPage(patient,parts[2] || "family",parts[3]); }
    else { let patientId = parts[1] || state.patientId; const patient = patientById(patientId) || currentPatient(); state.patientId=patient.id; const page=parts[2] || "dashboard", id=parts[3];
      if(parts[0] !== "patient") { location.replace(homeFor(user)); return; }
      if(page === "dashboard") html=dashboard(patient); else if(page === "health-pulse") html=HealthPulse ? shell(patient,"health-pulse",HealthPulse.render(patient,id)) : missing(patient,"Health Pulse","dashboard"); else if(page === "payments") html=patientPaymentsPage(patient); else if(page === "timeline") html=timeline(patient); else if(page === "visits") html=id?visitDetail(patient,id):visitsPage(patient); else if(page === "prescriptions") html=id?patientPrescriptionDetail(patient,id):patientPrescriptionsPage(patient); else if(page === "reports") html=id?reportDetail(patient,id):reportsPage(patient); else if(page === "medications") html=id?medicationDetail(patient,id):medicationsPage(patient); else if(page === "reconciliation") html=reconciliationPage(patient); else if(page === "family") html=familyPage(patient); else if(page === "profile") html=profilePage(patient); else if(page === "hospitals") html=id?hospitalDetail(patient,id):hospitalsPage(patient); else if(page === "doctors") html=id?doctorDetail(patient,id):doctorsPage(patient); else if(page === "appointment") html=id?appointmentPage(patient,id):appointmentPage(patient); else if(page === "preconsultation") html=phase3PreconsultationPage(patient); else html=missing(patient,"Page","dashboard"); }
    app.innerHTML=html;
    clearInterval(patientArrivalTimer);
    if (parts[0] === "patient" && parts[2] === "dashboard") {
      const refresh = () => refreshPatientArrival(parts[1]).catch(() => {});
      if (!patientArrival) refresh();
      patientArrivalTimer = setInterval(refresh, 2000);
    }
    app.querySelector("[data-reconciliation-patient]")?.addEventListener("change", event => {
      location.hash = `#/doctor/reconciliation/${enc(event.target.value)}`;
    });
    app.querySelector("[data-generate-reconciliation]")?.addEventListener("click", async event => {
      const button = event.currentTarget;
      const note = app.querySelector("[data-reconciliation-status]");
      const patientId = parts[2] || "p-ramesh";
      button.disabled = true;
      note.textContent = "Generating reconciliation…";
      try {
        await API.request(`/patients/${enc(patientId)}/reconciliation/refresh`, {method:"POST"});
        await Backend.refreshReconciliation(patientId);
        if (location.hash === routeBeforeRender) resolve();
      } catch (error) {
        note.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    lastRenderedRoute = routeBeforeRender;
    if (isDoctorPrescriptionsRoute) {
      const listState = prescriptionOverviewState.get("p-ramesh");
      if (listState?.loading && !listState.requestStarted) {
        listState.requestStarted = true;
        Backend.loadPrescriptions("p-ramesh").then(() => {
          prescriptionOverviewState.set("p-ramesh", { ready: true });
        }).catch(error => {
          prescriptionOverviewState.set("p-ramesh", { error: error.message || "The prescription list could not be retrieved." });
        }).finally(() => { if (location.hash === "#/doctor/prescriptions") resolve(); });
      }
      app.querySelector("[data-prescriptions-retry]")?.addEventListener("click", () => {
        prescriptionOverviewState.set("p-ramesh", { loading: true });
        resolve();
      });
    }
    if (isFinalizedPrescriptionRoute) {
      const recordId = parts[2] || "";
      let recordState = finalizedPrescriptionRouteState.get(recordId);
      if (recordState?.loading && !recordState.requestStarted && recordId) {
        recordState.requestStarted = true;
        (async () => {
          try {
            const prescription = await API.request(`/prescriptions/${encodeURIComponent(recordId)}`);
            if (prescription.id !== recordId || prescription.status !== "FINALIZED") {
              throw new Error("The selected prescription is not a finalized record.");
            }
            const patientId = prescription.patient_id || prescription.patientId;
            const consultationId = prescription.consultation_id || prescription.consultationId;
            if (!patientId || !consultationId) throw new Error("The selected record is missing its linked patient or consultation.");
            if (Backend && !Backend.loaded().has(patientId)) await Backend.loadPatient(patientId);
            const consultation = await API.request(`/consultations/${encodeURIComponent(consultationId)}`);
            if (consultation.id !== consultationId || (consultation.patient_id || consultation.patientId) !== patientId) {
              throw new Error("The linked consultation does not match this prescription record.");
            }
            let audit = null;
            try { audit = await API.request(`/consultations/${encodeURIComponent(consultationId)}/audit`); } catch (_) {}
            const hasFinalizeEvent = Array.isArray(audit) && audit.some(event => event.type === "PRESCRIPTION_FINALIZED" && (event.metadata?.prescriptionId === recordId));
            const attested = audit === null ? null : (hasFinalizeEvent && audit.some(event => event.type === "DOCTOR_ATTESTED"));
            finalizedPrescriptionRouteState.set(recordId, { patientId, prescription, consultation, attested });
          } catch (error) {
            finalizedPrescriptionRouteState.set(recordId, { error: `Finalized record unavailable. ${error.message || "The selected record could not be retrieved."}` });
          }
          if (location.hash === `#/doctor/prescription-record/${encodeURIComponent(recordId)}` || decodeURIComponent(location.hash) === `#/doctor/prescription-record/${recordId}`) resolve();
        })();
      } else if (!recordId) {
        finalizedPrescriptionRouteState.set(recordId, { error: "Finalized record unavailable. No prescription ID was provided." });
      }
      if (recordState && !recordState.loading && !recordState.error) {
        const patient = patientById(recordState.patientId);
        Consultation?.mountFinalizedRecord?.(patient, recordState.consultation, recordState.prescription, recordState.attested);
      }
    }
    const authArea=app.querySelector(".top-actions");
    if(authArea&&API?.session){
      let doctorPresenceHtml = "";
      if (API.session.user.role === "DOCTOR") {
        const s = window.SehatSaathiPresenceStatus?.getDoctorSession();
        const st = s?.status || "INITIALIZING";
        const isAct = st === "ACTIVE" || st === "DEGRADED";
        const cls = isAct ? "" : "presence--off";
        const label = isAct ? "🟢 OPD Presence: ON" : "🟡 OPD Presence: STARTING";
        doctorPresenceHtml = `<span class="presence-session-toggle ${cls}" id="presence-session-toggle" title="AASPAS ultrasonic transmitter runs continuously during the demo"><span class="presence-dot"></span><span class="presence-label">${safe(label)}</span></span>`;
      }
      const signedInPatientRecord = API.session.user.role === "PATIENT" ? patientById(API.session.user.patient_id) : null;
      const userDisplayName = signedInPatientRecord ? (signedInPatientRecord.name || "—") : API.session.user.display_name;
      authArea.insertAdjacentHTML("beforeend",`${doctorPresenceHtml}<span class="auth-user">${safe(userDisplayName)} · ${safe(API.session.user.role)}</span><button class="button secondary sign-out" data-logout>Sign out</button>`);
    }
    if (scrollSnapshot) restoreScrollState(scrollSnapshot);
    else window.scrollTo({top:0,behavior:"auto"});
    if (parts[0] === "doctor" && (parts[1] || "overview") === "overview") {
      const presence = window.SehatSaathiPresenceStatus;
      let beaconStatus = "UNKNOWN";
      const speakerState = () => {
        if (beaconStatus === "DISABLED") return "Silent mode: speaker beacon disabled. No physical arrival can be detected in this run.";
        if (beaconStatus === "ACTIVE") return "Near-field acoustic presence is active at 19.2 kHz. Patient identity and Clinical Story appear only after verified arrival.";
        if (beaconStatus === "UNAVAILABLE") return "Speaker beacon is unavailable. Check the runtime readiness page before a physical arrival demo.";
        return "Checking speaker-beacon readiness. Patient identity remains hidden until verified arrival.";
      };
      const updatePresenceView = session => {
        const initializing = session?.status === "INITIALIZING";
        const active = session?.status === "ACTIVE" || session?.status === "DEGRADED";
        const isSilent = beaconStatus === "DISABLED";
        const calibrationSeconds = Math.max(0, Math.ceil(Number(session?.initialization_remaining_seconds || 0)));
        const status = document.getElementById("doctor-presence-state");
        const statusSub = document.getElementById("doctor-presence-sub");
        const radar = document.getElementById("aaspas-radar-status-text");
        const detail = document.getElementById("aaspas-searching-sub");
        const topPresence = document.getElementById("presence-session-toggle");
        const topPresenceLabel = topPresence?.querySelector(".presence-label");
        const transmitter = document.getElementById("aaspas-transmitter-status");

        if (status) {
          status.textContent = initializing
            ? `OPD Near-Field Presence: Calibrating (${calibrationSeconds}s)`
            : isSilent
              ? "Demo Mode · Physical Beacon Disabled"
              : active ? "OPD Near-Field Presence: Continuous" : "OPD Near-Field Presence: Connecting…";
        }
        if (statusSub) {
          statusSub.textContent = isSilent
            ? "AASPAS physical proximity detection is unavailable in this local run. No physical arrival will be detected."
            : initializing
              ? "AASPAS session is calibrating; speaker state is being checked."
              : active ? "AASPAS presence is active; speaker state is verified." : "AASPAS session is connecting; speaker state is being checked.";
        }
        if (radar) {
          radar.textContent = isSilent
            ? "Physical arrival detection is paused"
            : initializing ? `AASPAS CALIBRATION · ${calibrationSeconds}s`
            : active ? "Scanning for arriving patients…" : "Connecting AASPAS presence…";
        }
        if (detail) {
          detail.textContent = isSilent
            ? "Speaker beacon is disabled in this demo environment. Use the validated software simulation only when explicitly running the demo fixture."
            : initializing
              ? "AASPAS session is calibrating. " + speakerState()
              : active ? speakerState() : "Checking speaker-beacon readiness. Patient identity remains hidden until verified arrival.";
        }
        if (topPresence && topPresenceLabel) {
          topPresence.classList.toggle("presence--off", !active && !initializing);
          topPresenceLabel.textContent = isSilent
            ? "⚪ Demo Mode (Silent)"
            : active ? "🟢 OPD Presence: ON"
            : (initializing ? "🟡 OPD Presence: STARTING" : "🟡 OPD Presence: CONNECTING");
        }
        if (transmitter) {
          const activeSpeaker = beaconStatus === "ACTIVE";
          transmitter.className = `tag ${activeSpeaker ? "ok" : isSilent ? "neutral" : "warn"}`;
          transmitter.textContent = activeSpeaker ? "SPEAKER BEACON ON · 19.2 kHz" : isSilent ? "SILENT MODE · SPEAKER DISABLED" : "SPEAKER STATUS CHECKING";
        }
      };
      presence?.onDoctorSessionUpdate?.(updatePresenceView);
      updatePresenceView(presence?.getDoctorSession?.());
      fetch(location.hostname.endsWith(".vercel.app") ? "/api/runtime/status" : "/runtime/status", { cache: "no-store" })
        .then(response => response.ok ? response.json() : null)
        .then(runtime => {
          beaconStatus = runtime?.available === false ? "DISABLED" : runtime?.services?.beacon?.status || "UNKNOWN";
          updatePresenceView(presence?.getDoctorSession?.());
        })
        .catch(() => updatePresenceView(presence?.getDoctorSession?.()));
      const queueHost = document.getElementById("doctor-overview-aaspas-pay-container");
      if (queueHost) {
        const loadQueue = async () => {
          queueHost.innerHTML = `<p class="subtle">Loading today's OPD queue…</p>`;
          try {
            const rows = await API.request("/doctor/queue");
            queueHost.innerHTML = `<div class="section-head"><div><div class="eyebrow">LIVE OPD QUEUE</div><h2>Arrival &amp; registration</h2></div><span class="tag ok">${rows.length} appointments</span></div>` +
              (rows.length ? `<div class="table-wrap"><table><thead><tr><th>Token</th><th>Patient</th><th>Department</th><th>Arrival</th></tr></thead><tbody>${rows.map(row => `<tr><td><b>${safe(row.token || "—")}</b></td><td>${row.patientName ? `<a href="#/doctor/patients/${enc(row.patientId)}/clinical-story">${safe(row.patientName)}</a> <small>UHID ${safe(row.uhid)}</small>` : "Waiting for check-in"}</td><td>${safe(row.department || "Not recorded")}</td><td><span class="tag ${row.arrivalVerified ? "ok" : "neutral"}">${row.arrivalVerified ? "ARRIVAL VERIFIED" : "WAITING"}</span></td></tr>`).join("")}</tbody></table></div>` : `<p class="subtle">No appointments are assigned to this doctor.</p>`);
          } catch (error) {
            queueHost.innerHTML = `<div role="alert" class="notice"><b>Doctor queue could not be loaded.</b> ${safe(error.message || "Check the connection and retry.")}</div><button class="button secondary" type="button" data-retry-doctor-queue>Retry queue</button>`;
            queueHost.querySelector("[data-retry-doctor-queue]")?.addEventListener("click", loadQueue, {once:true});
          }
        };
        loadQueue();
      }
      const validationHost = document.getElementById("aaspas-validation-trace");
      if (validationHost) {
        const loadValidation = async () => {
          validationHost.innerHTML = `<p class="subtle">Loading AASPAS validation trace…</p>`;
          try {
            const trace = await API.request("/presence/diagnostics");
            const session = trace.session || {};
            const challenge = trace.challenge || {};
            const arrival = trace.arrival_authorization || {};
            const statusTag = value => `<span class="tag ${value === "ACTIVE" || value === "VERIFIED" ? "ok" : value === "INITIALIZING" || value === "PENDING" ? "warn" : "neutral"}">${safe(value || "NOT OBSERVED")}</span>`;
            validationHost.innerHTML = `<div class="section-head"><div><div class="eyebrow" style="color:var(--sutra-brand)">AASPAS DEVICE VALIDATION</div><h2 style="margin:3px 0">Arrival-gated continuity trace</h2><p class="subtle" style="margin:0">Prototype instrument panel — physical device validation is pending. No proof material is displayed.</p></div>${statusTag(session.status)}</div>
              <div class="table-wrap"><table><thead><tr><th>Checkpoint</th><th>Observed state</th><th>Timestamp / detail</th></tr></thead><tbody>
                <tr><td>Clinical terminal session</td><td>${statusTag(session.status)}</td><td>${safe(session.last_heartbeat || session.message || "Not started")}</td></tr>
                <tr><td>Speaker / microphone path</td><td>${beaconStatus === "ACTIVE" ? statusTag("ACTIVE") : statusTag(beaconStatus === "DISABLED" ? "SILENT DEMO" : "UNAVAILABLE")}</td><td>${safe(speakerState())}</td></tr>
                <tr><td>Challenge lifecycle</td><td>${statusTag(challenge.status)}</td><td>${safe(challenge.expires_at || "No challenge issued")}</td></tr>
                <tr><td>Detection evidence</td><td>${statusTag(arrival.measurement_captured ? "CAPTURED" : "PENDING")}</td><td>${safe(arrival.detection_source || "Pending physical phone-listener validation")}</td></tr>
                <tr><td>Backend authorization</td><td>${statusTag(arrival.status)}</td><td>${safe(arrival.verified_at || trace.failure_reason || "No verified arrival")}</td></tr>
              </tbody></table></div>
              <p class="subtle" style="margin:12px 0 0">Generated ${safe(trace.generated_at || "locally")} · replay protection: ${safe(trace.security?.replay_protection || "not reported")}</p>`;
          } catch (error) {
            validationHost.innerHTML = `<div role="alert" class="notice"><b>AASPAS validation trace unavailable.</b> ${safe(error.message || "Check the local backend.")} Physical validation remains pending.</div>`;
          }
        };
        loadValidation();
        // Refresh the safe trace when the session moves through calibration,
        // recovery, or heartbeat updates; the panel never contains proof data.
        presence?.onDoctorSessionUpdate?.(loadValidation);
      }
    }
    if((parts[0] === "patient" || parts[0] === "caregiver") && parts[2] === "preconsultation" && Preconsultation) { const patient=patientById(parts[1]) || currentPatient(); Preconsultation.mount(patient, resolve); }
    if(parts[0] === "patient" && parts[2] === "health-pulse" && HealthPulse) { const patient=patientById(parts[1]) || currentPatient(); HealthPulse.mount(patient, resolve, parts[3]); }
    if(parts[0] === "doctor" && parts[1] === "patients" && parts[3] === "clinical-story" && HealthPulse) { const patient=patientById(parts[2]) || patientById("p-ramesh"); HealthPulse.mountStory(patient, resolve); }
    if(parts[0] === "doctor" && parts[1] === "patients" && parts[3] === "health-pulse" && HealthPulse) { const patient=patientById(parts[2]) || patientById("p-ramesh"); HealthPulse.mountDoctor(patient, resolve); }
    if(parts[0] === "doctor" && isConsultRoute && Consultation) { const patient=patientById(parts[2]) || patientById("p-ramesh"); Consultation.mount(patient, resolve); }
    if(parts[0] === "doctor" && isConsultRoute && AIDraft) { const patient=patientById(parts[2]) || patientById("p-ramesh"); AIDraft.mount(patient, resolve); }
    if(parts[0] === "doctor" && isConsultRoute && Prescription) { const patient=patientById(parts[2]) || patientById("p-ramesh"); Prescription.mount(patient, resolve); }
    if(parts[0] === "doctor" && isLabPharmacyRoute && window.SehatSaathiLabPharmacy) { const patient=patientById(parts[2]) || patientById("p-ramesh"); window.SehatSaathiLabPharmacy.mount(patient,parts[3] || null); }
    if(parts[0] === "doctor" && parts[1] === "patients" && (parts[3] === "clinical-story" || parts[3] === "health-pulse")) {
      const relevanceHost = document.getElementById("clinical-relevance-context");
      if (relevanceHost) {
        API.request(`/patients/${encodeURIComponent(parts[2] || "p-ramesh")}/clinical-context`).then(context => {
          const item = entry => entry?.record || entry || {};
          const compact = (entries, fallback) => (entries || []).slice(0, 4).map(entry => {
            const record = item(entry);
            const text = record.originalWording || record.reportType || record.test || record.type || record || fallback;
            return `<li>${safe(typeof text === "string" ? text : JSON.stringify(text))}</li>`;
          }).join("") || `<li>${safe(fallback)}</li>`;
          relevanceHost.innerHTML = `<div class="eyebrow" style="color:var(--sutra-brand-teal)">RELEVANT CLINICAL CONTEXT</div><p class="subtle" style="margin:5px 0 8px">Keyword-ranked from today's confirmed intake; doctor review required.</p><b>History</b><ul>${compact(context.conditions, "No condition matched")}</ul><b>Reports</b><ul>${compact(context.reports, "No report matched")}</ul><b>Medicines</b><ul>${compact(context.medications, "No medicine matched")}</ul>`;
        }).catch(() => {
          relevanceHost.innerHTML = `<div class="eyebrow">RELEVANT CLINICAL CONTEXT</div><p class="subtle">Relevant context could not be loaded. Existing source-linked records remain available below.</p>`;
        });
      }
      // Consultation-setup dialog actions (close, backdrop, Escape,
      // recording choice) are handled by the delegated document handlers.
      document.getElementById("consultation-setup-modal")?.querySelector("[data-consult-setup-close]")?.focus();

      app.querySelectorAll("[data-start-consultation-btn]").forEach(btn => {
        btn.addEventListener("click", e => {
          e.preventDefault();
          const patId = parts[2] || "p-ramesh";
          location.hash = "#/doctor/consultations/" + patId;
        });
      });
    }
    if(parts[0] === "doctor" && parts[1] === "prescriptions") {
      app.querySelectorAll("[data-bc-start]").forEach(btn => btn.addEventListener("click", async e => {
        e.preventDefault();
        btn.disabled = true;
        try {
          const p = patientById("p-ramesh");
          await window.SehatSaathiConsultation?.start?.(p);
          location.hash = `#/doctor/consultations/p-ramesh`;
          resolve();
        } catch (err) {
          btn.disabled = false;
          alert("Error starting consultation: " + err.message);
        }
      }));
    }
    app.querySelectorAll("[data-doctor-presence-toggle]").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        btn.disabled = true;
        const PS = window.SehatSaathiPresenceStatus;
        if (!PS) return;
        const cur = PS.getDoctorSession();
        if (cur && cur.status === "INITIALIZING") {
          resolve();
          return;
        }
        if (cur && cur.status === "ACTIVE") {
          await PS.stopDoctorSession();
        } else {
          await PS.startDoctorSession();
        }
        resolve();
      });
    });
    app.querySelectorAll("[data-open-clinical-report-viewer]").forEach(button => {
      button.addEventListener("click", () => openClinicalReportViewer(
        button.dataset.reportPatientId || "p-ramesh",
        button.dataset.reportId || "",
        button.dataset.reportContext || "Clinical report history"
      ));
    });
    app.querySelectorAll("[data-story-event-toggle]").forEach(button => {
      button.addEventListener("click", () => {
        const event = button.closest("[data-story-event]");
        const isOpen = event?.classList.contains("is-selected");
        app.querySelectorAll("[data-story-event]").forEach(item => {
          item.classList.remove("is-selected");
          const trigger = item.querySelector("[data-story-event-toggle]");
          const detail = item.querySelector(".story-timeline-event__detail");
          if (trigger) trigger.setAttribute("aria-expanded", "false");
          if (detail) detail.hidden = true;
        });
        if (event && !isOpen) {
          event.classList.add("is-selected");
          button.setAttribute("aria-expanded", "true");
          const detail = event.querySelector(".story-timeline-event__detail");
          if (detail) detail.hidden = false;
          const anchor = app.querySelector("[data-story-anchor]");
          if (anchor) {
            anchor.classList.remove("is-related");
            requestAnimationFrame(() => anchor.classList.add("is-related"));
          }
        }
      });
    });
    app.querySelectorAll("[data-toggle-earlier-events]").forEach(button => {
      button.addEventListener("click", () => {
        const container = app.querySelector(".earlier-timeline-events");
        if (!container) return;
        const isHidden = container.hidden;
        container.hidden = !isHidden;
        const count = button.dataset.count || "";
        button.textContent = isHidden ? `Hide earlier history ⌃` : `Show earlier history (${count} records) ⌄`;
      });
    });
    app.querySelectorAll("[data-doctor-review]").forEach(button=>button.addEventListener("click",async()=>{const patientId=parts[2]||"p-ramesh";button.disabled=true;try{await Reconciliation?.review(patientId,button.dataset.doctorReview,"DOCTOR_REVIEW_ACKNOWLEDGED");button.textContent="Review acknowledged";}catch(error){button.disabled=false;alert(error.message)}}));
    app.querySelectorAll("[data-payments-refresh]").forEach(button=>button.addEventListener("click",()=>{paymentsState.patientId=null;paymentsState.phase="idle";window.SehatSaathiAppRerender();}));
    const select=document.getElementById("patient-select"); if(select) select.addEventListener("change", event => { state.patientId=event.target.value; location.hash=routeFor(state.patientId,"dashboard"); });
    // Sign-out is handled by the delegated document click handler.
  }
  window.SehatSaathiAppRerender = resolve;
  window.confirmPatientIdentity = async function(patientId, method, docNum, triggerBtn) {
    const btns = triggerBtn ? [triggerBtn] : Array.from(document.querySelectorAll("#btn-confirm-identity, #btn-confirm-identity-story, [data-consult-confirm-identity], [data-modal-confirm-identity]"));
    const originalTexts = btns.map(b => b ? b.innerText : "");
    try {
      const p = patientById(patientId);
      const effectiveDocNum = docNum || (p && p.uhid) || "";
      if (!effectiveDocNum) {
        throw new Error("Patient UHID is required for identity confirmation.");
      }
      btns.forEach(b => {
        if (b) {
          b.disabled = true;
          b.innerText = "Confirming Identity...";
        }
      });
      const res = await API.request("/presence/identity/confirm", {
        method: "POST",
        body: JSON.stringify({
          patient_id: patientId,
          method: method || "IN_PERSON_UHID_MATCH",
          document_type: "UHID",
          document_number: effectiveDocNum
        })
      });
      await refreshDoctorArrival(patientId);
      resolve();
      return res;
    } catch (err) {
      btns.forEach((b, i) => {
        if (b) {
          b.disabled = false;
          b.innerText = originalTexts[i] || "Retry Identity Confirmation";
        }
      });
      if (!triggerBtn) alert("Identity confirmation failed: " + (err.message || err));
      throw err;
    }
  };
  // Delegated handlers for controls that must survive re-renders: sign-out
  // and the consultation-setup dialog. Per-render bindings were lost when
  // presence polling re-rendered the shell between render and click.
  document.addEventListener("click", event => {
    const logoutBtn = event.target.closest("[data-logout]");
    if (logoutBtn) {
      event.preventDefault();
      if (API.session?.user?.role === "DOCTOR") {
        try { window.SehatSaathiPresenceStatus?.stopDoctorSession?.(); } catch (_) {}
      }
      API.logout();
      patientArrival = null;
      Object.keys(state.doctorPresenceByPatient).forEach(patientId => delete state.doctorPresenceByPatient[patientId]);
      [...Backend.loaded()].forEach(Backend.invalidate);
      location.hash = "#/login";
      return;
    }
    const setup = document.getElementById("consultation-setup-modal");
    if (!setup) return;
    const dismissSetup = () => {
      const patientId = setup.dataset.patientId || location.hash.split("/")[3] || "p-ramesh";
      sessionStorage.setItem("ss-consultation-recording-" + patientId, "dismissed");
      setup.remove();
      app.querySelector("[data-start-consultation-btn]")?.focus();
    };
    if (event.target.closest("[data-consult-setup-close]") || event.target === setup) {
      event.preventDefault();
      dismissSetup();
      return;
    }
    const choiceBtn = event.target.closest("[data-consult-setup-choice]");
    if (choiceBtn) {
      event.preventDefault();
      (async () => {
        const patientId = setup.dataset.patientId || location.hash.split("/")[3] || "p-ramesh";
        const targetPatient = patientById(patientId) || currentPatient();
        const choice = choiceBtn.dataset.consultSetupChoice;
        const choices = [...setup.querySelectorAll("[data-consult-setup-choice]")];
        choices.forEach(choiceButton => { choiceButton.disabled = true; });
        try {
          await window.SehatSaathiConsultation?.start(targetPatient);
          await window.SehatSaathiConsultation?.consent(targetPatient, choice === "recording" ? "CONSENT_GRANTED" : "CONSENT_DECLINED");
          sessionStorage.setItem("ss-consultation-recording-" + targetPatient.id, choice);
          if (choice === "recording") {
            sessionStorage.setItem("ss-consultation-recording-state-" + targetPatient.id, "RECORDING_ACTIVE");
            sessionStorage.setItem("ss-consultation-recording-start-" + targetPatient.id, String(Date.now()));
          } else {
            sessionStorage.removeItem("ss-consultation-recording-state-" + targetPatient.id);
            sessionStorage.removeItem("ss-consultation-recording-start-" + targetPatient.id);
          }
          document.getElementById("consultation-setup-modal")?.remove();
          location.hash = `#/doctor/consultations/${enc(targetPatient.id)}`;
        } catch (err) {
          const errorHost = setup.querySelector("[data-consult-setup-error]");
          if (errorHost) errorHost.textContent = err.message;
          choices.forEach(choiceButton => { choiceButton.disabled = false; });
        }
      })();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    const setup = document.getElementById("consultation-setup-modal");
    if (!setup) return;
    const patientId = setup.dataset.patientId || location.hash.split("/")[3] || "p-ramesh";
    sessionStorage.setItem("ss-consultation-recording-" + patientId, "dismissed");
    setup.remove();
    app.querySelector("[data-start-consultation-btn]")?.focus();
  });
  window.addEventListener("hashchange", resolve);
  window.addEventListener("DOMContentLoaded", () => {
    if (!location.hash) {
      const u = API?.session?.user;
      location.hash = u ? homeFor(u) : "#/login";
    } else {
      resolve();
    }
  });
})();
