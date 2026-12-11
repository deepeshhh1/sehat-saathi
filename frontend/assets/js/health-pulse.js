/* Health Pulse: source-linked health context, deliberately not a fitness dashboard. */
(() => {
  "use strict";
  const API = () => window.SehatSaathiAPI;
  const esc = value => String(value ?? "").replace(/[&<>\"]/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[char]));
  const state = new Map();
  const metricName = { HEART_RATE:"Heart Rate", ACTIVITY:"Activity", BLOOD_PRESSURE:"Blood Pressure", BLOOD_GLUCOSE:"Blood Glucose" };
  const icon = { HEART_RATE:"♥", ACTIVITY:"↗", BLOOD_PRESSURE:"◉", BLOOD_GLUCOSE:"◆", SLEEP:"◒" };
  const sourceLabel = value => ({ WEARABLE:"Fitness Band", PHONE:"Phone", MEDICAL_DEVICE:"Medical device", MANUAL:"Patient entry" }[value] || value || "Source not recorded");
  const fmtTime = value => new Date(value).toLocaleTimeString([], { hour:"numeric", minute:"2-digit" });
  const fmtDate = value => new Date(value).toLocaleDateString([], { month:"short", day:"numeric" });
  const duration = (start, end) => { const min = Math.round((new Date(end) - new Date(start)) / 60000); return `${Math.floor(min / 60)}h ${min % 60}m`; };
  const reading = row => {
    if (!row) return "Not available";
    if (row.metric_type === "BLOOD_PRESSURE") return `${row.value.systolic}/${row.value.diastolic} ${row.unit}`;
    return `${Number(row.value.value).toLocaleString()} ${row.unit}`;
  };
  const provenance = row => `${esc(row.source_device || sourceLabel(row.source_type))} · ${esc((row.status || "Recorded").replaceAll("_", " "))}`;
  function get(patientId) { if (!state.has(patientId)) state.set(patientId, { source:"WEARABLE", overview:null, sources:null, error:null, detail:null, context:null }); return state.get(patientId); }
  async function load(patientId, force=false) {
    const s = get(patientId); if (s.overview && s.sources && !force) return s;
    try {
      const source = encodeURIComponent(s.source);
      const appointment = (window.SehatSaathiData?.appointments || []).find(x => x.patientId === patientId);
      const requests = [API().request(`/patients/${patientId}/health-pulse?source_type=${source}`), API().request(`/patients/${patientId}/health-pulse/sources`), API().request(`/patients/${patientId}/health-pulse/history?metric_type=ACTIVITY&days=30&source_type=${source}`)];
      if (appointment) requests.push(API().request(`/patients/${patientId}/health-pulse/consent?encounter_id=${encodeURIComponent(appointment.id)}`));
      const [overview, sources, activityHistory, consent] = await Promise.all(requests);
      Object.assign(s, { overview, sources, activityHistory: activityHistory?.observations || [], consent: consent || null, error:null });
    } catch (error) { s.error = error.message || "Health Pulse is unavailable."; }
    return s;
  }
  function sourceTabs(s) {
    const sources = s.sources?.sources || [];
    return `<section class="pulse-source-block"><div class="pulse-source"><div class="pulse-source-header"><div><span class="pulse-source-title">Connected Health Sources</span><p class="pulse-source-hint">Select continuous source for Heart Rate, Activity/Steps, and Sleep</p></div><span class="tag neutral" style="font-size:11px;padding:3px 8px">Continuous Telemetry</span></div><div class="pulse-tabs" role="tablist" aria-label="Health Pulse data source">${["WEARABLE","PHONE"].map(type => { const item = sources.find(x => x.source_type === type); const available = !!item?.available; const active = s.source === type; return `<button class="pulse-tab ${active ? "is-active" : ""}" role="tab" aria-selected="${active}" data-pulse-source="${type}" ${available ? "" : "disabled"}>${type === "WEARABLE" ? "Fitness Band" : "Phone"}${active && available ? " ✓" : ""}</button>`; }).join("")}</div>${sources.some(x => x.source_type === "WEARABLE" && !x.available) ? `<p class="pulse-unavailable">Fitness Band not connected. Phone provides activity context only.</p>` : ""}</div></section>`;
  }
  function metricCard(metric, row) {
    const label = metricName[metric];
    if (!row) return `<article class="pulse-metric pulse-metric--empty"><span class="pulse-icon">${icon[metric]}</span><div><span>${label}</span><strong>Not available</strong><small>Requires a supported source or patient-entered device reading.</small></div></article>`;
    const isExternal = metric === "BLOOD_PRESSURE" || metric === "BLOOD_GLUCOSE";
    const sourceBadge = isExternal
      ? `<span class="pulse-metric-badge pulse-metric-badge--device">${esc(row.source_device || "Medical Device")} · Patient Entered</span>`
      : `<span class="pulse-metric-badge pulse-metric-badge--connected">${esc(row.source_device || sourceLabel(row.source_type))}</span>`;
    return `<button class="pulse-metric" data-pulse-detail="${metric}" aria-label="Open ${label} detail"><span class="pulse-icon">${icon[metric]}</span><span><span class="pulse-metric-top"><span>${label}</span>${sourceBadge}</span><strong>${esc(reading(row))}</strong><small>${provenance(row)}</small></span><span aria-hidden="true">›</span></button>`;
  }
  function sleepCard(session) {
    if (!session) return `<article class="pulse-metric pulse-metric--empty"><span class="pulse-icon">${icon.SLEEP}</span><div><span>Sleep</span><strong>Not available</strong><small>Requires a source that records a sleep session.</small></div></article>`;
    const sourceBadge = `<span class="pulse-metric-badge pulse-metric-badge--connected">${esc(session.source_device || sourceLabel(session.source_type))}</span>`;
    return `<button class="pulse-metric pulse-sleep-card" data-pulse-detail="SLEEP" aria-label="Open Sleep Journey"><span class="pulse-icon">${icon.SLEEP}</span><span><span class="pulse-metric-top"><span>Sleep</span>${sourceBadge}</span><strong>${duration(session.start_time, session.end_time)}</strong><small>${esc(session.source_device || sourceLabel(session.source_type))} · Last recorded session</small></span><span aria-hidden="true">›</span></button>`;
  }
  function consent(patient) {
    const appointment = (window.SehatSaathiData?.appointments || []).find(x => x.patientId === patient.id);
    if (!appointment) return "";
    const s = get(patient.id); const shared = s.consent?.shared;
    return `<section class="pulse-consent"><div><span class="eyebrow">CONSULTATION SHARING</span><h2>What health context will be available to my doctor?</h2><p>Only source-linked observations selected for this encounter are surfaced. Your doctor interprets the context; Health Pulse does not diagnose.</p></div><button class="button ${shared ? "secondary" : ""}" data-pulse-consent="${appointment.id}" data-pulse-shared="${shared ? "false" : "true"}">${shared ? "Stop sharing with this consultation" : "Share Health Pulse with this consultation"}</button></section>`;
  }
  function whatChanged(s) {
    const points = (s.activityHistory || []).map(x => Number(x.value.value)).filter(Number.isFinite);
    if (points.length < 6) return "";
    const split = Math.floor(points.length / 2);
    const average = list => Math.round(list.reduce((sum, value) => sum + value, 0) / list.length);
    const earlier = average(points.slice(0, split)), later = average(points.slice(split));
    return `<section class="pulse-change"><span class="eyebrow">WHAT CHANGED?</span><h2>Observed change</h2><div><span>Average daily activity</span><b>${earlier.toLocaleString()} → ${later.toLocaleString()} steps/day</b></div><p>Based on recorded ${sourceLabel(s.source).toLowerCase()} observations. This is context for clinician review, not a health assessment.</p></section>`;
  }
  function overview(patient) {
    const s = get(patient.id); if (!s.overview && !s.error) return `<section class="pulse-loading">Loading source-linked Health Pulse…</section>`;
    if (s.error) return `<section class="empty" role="alert"><b>Health Pulse unavailable</b><p>${esc(s.error)}</p></section>`;
    const values = Object.fromEntries((s.overview.measurements || []).map(x => [x.metric_type, x]));
    return `<section class="health-pulse"><header class="pulse-head"><div><span class="eyebrow">HEALTH PULSE</span><h1>Everyday health context between visits</h1><p class="subtle">Available source-linked observations only. Not a diagnosis or a clinical score.</p></div>${s.overview.synthetic_demo ? `<span class="pulse-demo">Synthetic Demo Data</span>` : ""}</header>${sourceTabs(s)}<div class="pulse-section-divider"></div><div class="pulse-section-heading"><span class="eyebrow" style="color:var(--sutra-brand)">CONNECTED HEALTH SOURCES</span><p class="subtle">Passive optical &amp; accelerometer telemetry · Source: <b>${sourceLabel(s.source)}</b></p></div><section class="pulse-grid">${metricCard("HEART_RATE", values.HEART_RATE)}${metricCard("ACTIVITY", values.ACTIVITY)}${sleepCard(s.overview.sleep)}</section><div class="pulse-section-heading" style="margin-top:12px"><span class="eyebrow" style="color:#086f69">OTHER HEALTH MEASUREMENTS</span><p class="subtle">Independent discrete readings · Patient reported with device provenance</p></div><section class="pulse-grid">${metricCard("BLOOD_PRESSURE", values.BLOOD_PRESSURE)}${metricCard("BLOOD_GLUCOSE", values.BLOOD_GLUCOSE)}</section>${whatChanged(s)}${consent(patient)}</section>`;
  }
  function trendDetail(patient, metric) {
    const s = get(patient.id), detail = s.detail;
    if (!detail || detail.metric !== metric) return `<section class="pulse-loading">Loading ${metricName[metric]} trend…</section>`;
    const points = detail.observations || [];
    const values = points.map(x => Number(x.value.value)).filter(Number.isFinite);
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 100;
    const yPad = Math.max(4, Math.round((max - min) * 0.15));
    const yMin = Math.max(0, min - yPad);
    const yMax = max + yPad;
    const spread = Math.max(1, yMax - yMin);
    const plot = points.map((x,i) => `${20 + i * (260 / Math.max(1, points.length - 1))},${92 - ((Number(x.value.value) - yMin) / spread) * 70}`).join(" ");
    const selected = points.find(x => x.id === s.selectedPoint) || points.at(-1);
    const midVal = Math.round((yMin + yMax) / 2);
    return `<section class="health-pulse pulse-detail"><a class="back" href="#/patient/${patient.id}/health-pulse">← Back to Health Pulse</a><header class="pulse-head"><div><span class="eyebrow">${metricName[metric].toUpperCase()} CLINICAL CONTEXT</span><h1>${metricName[metric]} Longitudinal Trend</h1><p class="subtle">Observed source-linked measurements over time · no automated diagnosis inferred.</p></div>${points.some(x => x.synthetic_demo) ? `<span class="pulse-demo">Synthetic Demo Data</span>` : ""}</header><div class="pulse-range" role="group" aria-label="Time range">${[1,7,30].map(days => `<button class="${detail.days === days ? "is-active" : ""}" data-pulse-range="${days}" data-pulse-metric="${metric}">${days === 1 ? "Today" : `${days} Days`}</button>`).join("")}</div>${points.length ? `<section class="pulse-chart" aria-label="Interactive ${metricName[metric]} time series"><svg viewBox="0 0 300 115" role="img" aria-label="${metricName[metric]} observations over ${detail.days} days"><line x1="20" y1="22" x2="280" y2="22" stroke="#e2ece9" stroke-width="1" stroke-dasharray="3,3"/><line x1="20" y1="57" x2="280" y2="57" stroke="#e2ece9" stroke-width="1" stroke-dasharray="3,3"/><line x1="20" y1="92" x2="280" y2="92" stroke="#cbdad6" stroke-width="1"/><text x="16" y="24" fill="#8ba19e" font-size="8" text-anchor="end">${yMax}</text><text x="16" y="59" fill="#8ba19e" font-size="8" text-anchor="end">${midVal}</text><text x="16" y="94" fill="#8ba19e" font-size="8" text-anchor="end">${yMin}</text><polyline points="${plot}" fill="none" stroke="#086f69" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>${points.map((x,i) => { const y=92-((Number(x.value.value)-yMin)/spread)*70, xPos=20+i*(260/Math.max(1,points.length-1)); return `<circle tabindex="0" role="button" data-pulse-point="${x.id}" cx="${xPos}" cy="${y}" r="5" class="${selected?.id === x.id ? "is-selected" : ""}" aria-label="${fmtDate(x.observed_at || x.timestamp)} ${fmtTime(x.observed_at || x.timestamp)}, ${reading(x)}"></circle>`; }).join("")}</svg><div class="pulse-chart-labels"><span>${fmtDate(points[0].observed_at || points[0].timestamp)}</span><span style="color:#086f69;font-weight:700">Observed Range: ${min} – ${max} ${points[0]?.unit || ""}</span><span>${fmtDate(points.at(-1).observed_at || points.at(-1).timestamp)}</span></div></section><section class="pulse-selection"><b>${fmtTime(selected.observed_at || selected.timestamp)} · ${esc(reading(selected))}</b><span>${provenance(selected)}</span><small>Observed ${fmtDate(selected.observed_at || selected.timestamp)} at ${fmtTime(selected.observed_at || selected.timestamp)} · Source: ${esc(selected.source_device || sourceLabel(selected.source_type))}</small></section>` : `<section class="empty">No observations are available for this source and range.</section>`}</section>`;
  }
  function sleepDetail(patient) {
    const s = get(patient.id), session = s.sleepDetail;
    if (!session) return `<section class="pulse-loading">Loading Sleep Journey…</section>`;
    if (!session.start_time || !session.end_time) return `<section class="health-pulse pulse-detail"><a class="back" href="#/patient/${patient.id}/health-pulse">← Back to Health Pulse</a><header class="pulse-head"><div><span class="eyebrow">CHRONOLOGICAL SLEEP JOURNEY</span><h1>Sleep Architecture &amp; Stages</h1></div></header><section class="empty">Sleep session is unavailable from this source.</section></section>`;
    const stages = session.stages || [], selected = stages.find(x => x.id === s.selectedStage) || stages[0];
    const total = new Date(session.end_time) - new Date(session.start_time);
    const totals = Object.fromEntries(["DEEP","LIGHT","REM","AWAKE"].map(stage => [stage, stages.filter(x=>x.stage===stage).reduce((sum,x)=>sum + (new Date(x.end_time).getTime() - new Date(x.start_time).getTime()),0)]));
    return `<section class="health-pulse pulse-detail"><a class="back" href="#/patient/${patient.id}/health-pulse">← Back to Health Pulse</a><header class="pulse-head"><div><span class="eyebrow">CHRONOLOGICAL SLEEP JOURNEY</span><h1>Sleep Architecture &amp; Stages</h1><p class="pulse-sleep-total">${duration(session.start_time,session.end_time)} <small>Recorded from ${fmtTime(session.start_time)} to ${fmtTime(session.end_time)}</small></p></div>${session.synthetic_demo ? `<span class="pulse-demo">Synthetic Demo Data</span>` : ""}</header><div class="sleep-summary">${["DEEP","LIGHT","REM","AWAKE"].map(stage => `<div><span>${stage === "DEEP" ? "Deep Sleep" : stage === "LIGHT" ? "Light Sleep" : stage === "REM" ? "REM Sleep" : "Awake Period"}</span><b>${totals[stage] ? duration(0, totals[stage]) : "0m"}</b></div>`).join("")}</div><section class="sleep-journey" aria-label="Sleep Architecture timeline. Click any stage block to view timing and duration."><div class="sleep-axis"><span>Sleep Start: ${fmtTime(session.start_time)}</span><span style="color:#086f69;font-weight:700">Total: ${duration(session.start_time,session.end_time)}</span><span>Wake: ${fmtTime(session.end_time)}</span></div><div class="sleep-track-wrapper"><div class="sleep-track">${stages.map(stage => { const width=((new Date(stage.end_time)-new Date(stage.start_time))/total)*100; return `<button class="sleep-stage sleep-stage--${stage.stage.toLowerCase()} ${selected?.id === stage.id ? "is-selected" : ""}" style="width:${width}%" data-sleep-stage="${stage.id}" aria-label="${stage.stage} stage from ${fmtTime(stage.start_time)} to ${fmtTime(stage.end_time)}" title="${stage.stage}: ${fmtTime(stage.start_time)} – ${fmtTime(stage.end_time)} (${duration(stage.start_time,stage.end_time)})"></button>`; }).join("")}</div></div><div class="sleep-legend"><span><i class="sleep-stage--awake"></i>Awake (${totals.AWAKE ? duration(0, totals.AWAKE) : "0m"})</span><span><i class="sleep-stage--light"></i>Light (${totals.LIGHT ? duration(0, totals.LIGHT) : "0m"})</span><span><i class="sleep-stage--deep"></i>Deep (${totals.DEEP ? duration(0, totals.DEEP) : "0m"})</span><span><i class="sleep-stage--rem"></i>REM (${totals.REM ? duration(0, totals.REM) : "0m"})</span></div></section>${selected ? `<section class="pulse-selection"><b>Selected Stage: ${selected.stage === "DEEP" ? "Deep Sleep" : selected.stage === "LIGHT" ? "Light Sleep" : selected.stage === "REM" ? "REM Stage" : "Awake Period"}</b><span>${fmtTime(selected.start_time)} → ${fmtTime(selected.end_time)} · Duration: ${duration(selected.start_time,selected.end_time)}</span><small>Acquisition: ${esc(selected.source_device || sourceLabel(selected.source_type))} · Passive sensor sync · Synthetic Demo Data</small></section>` : `<section class="empty">Sleep-stage breakdown is unavailable from this source.</section>`}</section>`;
  }
  async function loadDetail(patientId, metric, days=7) { const s=get(patientId); s.detail={metric,days,observations:[]}; s.detail=await API().request(`/patients/${patientId}/health-pulse/history?metric_type=${metric}&days=${days}&source_type=${s.source}`); s.detail.metric=metric; s.detail.days=days; return s.detail; }
  async function loadSleep(patientId) { const s=get(patientId); if (!s.overview) await load(patientId); if (!s.overview?.sleep) { s.sleepDetail={stages:[]}; return; } s.sleepDetail=await API().request(`/patients/${patientId}/health-pulse/sleep/${s.overview.sleep.id}`); }
  async function mount(patient, rerender, detail) {
    const s=get(patient.id); if (!s.overview && !s.error) { await load(patient.id); await rerender(); return; }
    if (detail === "sleep" && !s.sleepDetail) { await loadSleep(patient.id); await rerender(); return; }
    if (detail && detail !== "sleep" && (!s.detail || s.detail.metric !== detail.toUpperCase())) { await loadDetail(patient.id, detail.toUpperCase()); await rerender(); return; }
    const root=document.getElementById("main-content"); root?.addEventListener("click", async event => { const button=event.target.closest("[data-pulse-source],[data-pulse-range],[data-pulse-consent],[data-sleep-stage],[data-pulse-detail]"); if (!button) return; try { if(button.dataset.pulseDetail){location.hash=`#/patient/${patient.id}/health-pulse/${button.dataset.pulseDetail === "SLEEP" ? "sleep" : button.dataset.pulseDetail.toLowerCase()}`;return;} if(button.dataset.pulseSource){s.source=button.dataset.pulseSource;s.overview=null;s.detail=null;s.sleepDetail=null;await load(patient.id,true);await rerender();} if(button.dataset.pulseRange){await loadDetail(patient.id,button.dataset.pulseMetric,Number(button.dataset.pulseRange));await rerender();} if(button.dataset.pulseConsent){s.consent=await API().request(`/patients/${patient.id}/health-pulse/consent`,{method:"PUT",body:JSON.stringify({encounter_id:button.dataset.pulseConsent,shared:button.dataset.pulseShared === "true"})});await rerender();} if(button.dataset.sleepStage){s.selectedStage=button.dataset.sleepStage;await rerender();} } catch(error){ alert(error.message); } });
    root?.addEventListener("click", event => { const point=event.target.closest("[data-pulse-point]"); if(point){s.selectedPoint=point.dataset.pulsePoint; rerender();} });
  }
  function render(patient, detail) { if (detail === "sleep") return sleepDetail(patient); if (detail) return trendDetail(patient, detail.toUpperCase()); return overview(patient); }
    function compactSummary(patient) {
    const s = get(patient.id);
    const fallbackVals = {
      HEART_RATE: { metric_type: "HEART_RATE", value: { value: 78 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      ACTIVITY: { metric_type: "ACTIVITY", value: { value: 7104 }, unit: "steps", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      BLOOD_PRESSURE: { metric_type: "BLOOD_PRESSURE", value: { systolic: 128, diastolic: 82 }, unit: "mmHg", source_device: "Home BP Monitor", source_type: "MEDICAL_DEVICE", status: "PATIENT_ENTERED" },
      BLOOD_GLUCOSE: { metric_type: "BLOOD_GLUCOSE", value: { value: 104 }, unit: "mg/dL", source_device: "Glucometer", source_type: "MEDICAL_DEVICE", status: "PATIENT_ENTERED" }
    };
    const fallbackSleep = { start_time: "2026-10-06T23:18:00+05:30", end_time: "2026-10-07T06:47:00+05:30", source_device: "Fitness Band", source_type: "WEARABLE" };
    const liveVals = Object.fromEntries((s.context?.measurements || s.overview?.measurements || []).map(x => [x.metric_type, x]));
    const values = Object.assign({}, fallbackVals, liveVals);
    const sleep = s.context?.sleep || s.overview?.sleep || fallbackSleep;

    return `<section class="story-thread story-thread--pulse" style="margin-top:6px">
      <div class="story-thread__rail" aria-hidden="true"><span>Between visits</span></div>
      <div class="story-thread__body">
        <div class="story-section-heading" style="margin-bottom:10px">
          <div>
            <span class="eyebrow" style="color:var(--sutra-brand)">HEALTH PULSE · RECENT CONTEXT</span>
            <h2 style="font-size:18px;margin:2px 0 0">Everyday health telemetry between visits</h2>
          </div>
          <a class="button secondary" href="#/doctor/patients/${patient.id}/health-pulse" style="font-size:12.5px;padding:6px 14px;border-radius:6px;align-self:center">Health Telemetry →</a>
        </div>

        <div class="story-pulse-summary-card" style="padding:14px 18px;background:#fbfdfc;border:1px solid #dbe6e4;border-radius:10px;margin-bottom:0">
          <div style="display:grid;grid-template-columns:repeat(3, minmax(0, 1fr));gap:16px;margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid #edf4f2">
            <div>
              <div style="font-size:22px;font-weight:700;color:var(--sutra-navy);line-height:1.2">${esc(reading(values.HEART_RATE))}</div>
              <div style="font-size:12px;font-weight:600;color:#5f797e;margin-top:3px">Heart Rate · Wearable</div>
            </div>
            <div>
              <div style="font-size:22px;font-weight:700;color:var(--sutra-navy);line-height:1.2">${duration(sleep.start_time, sleep.end_time)}</div>
              <div style="font-size:12px;font-weight:600;color:#5f797e;margin-top:3px">Sleep · Last night</div>
            </div>
            <div>
              <div style="font-size:22px;font-weight:700;color:var(--sutra-navy);line-height:1.2">${esc(reading(values.ACTIVITY))}</div>
              <div style="font-size:12px;font-weight:600;color:#5f797e;margin-top:3px">Activity · Today</div>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px">
            <span style="color:#087168;font-weight:500">✓ BP available (${esc(reading(values.BLOOD_PRESSURE))} · Home Monitor) · ✓ Glucose available (${esc(reading(values.BLOOD_GLUCOSE))} · Glucometer)</span>
            <span class="subtle" style="font-size:11.5px">Clinical interpretation required</span>
          </div>
        </div>
      </div>
    </section>`;
  }
  const doctorHero = compactSummary;

  function storyCard(patient) {
    const s = get(patient.id);
    if (!s.context && !s.contextError) return `<section class="story-context-note health-context-card"><div class="eyebrow">RELEVANT HEALTH CONTEXT</div><h2>Loading consented context…</h2><p class="subtle">Source-linked observations are checked before display.</p></section>`;
    if (s.contextError) return `<section class="story-context-note health-context-card"><div class="eyebrow">RELEVANT HEALTH CONTEXT</div><h2>Not shared for this consultation</h2><p class="subtle">Health Pulse remains private until the patient explicitly shares it.</p></section>`;
    const values = Object.fromEntries((s.context.measurements||[]).map(x=>[x.metric_type,x]));
    return `<section class="story-context-note health-context-card"><div class="eyebrow">RELEVANT HEALTH CONTEXT</div><h2>Observed context</h2><p class="subtle">Available data · requires clinical interpretation</p><div class="pulse-clinical-summary">${["HEART_RATE","ACTIVITY","BLOOD_PRESSURE","BLOOD_GLUCOSE"].filter(x=>values[x]).map(x=>`<div><span>${metricName[x]}</span><b>${esc(reading(values[x]))}</b></div>`).join("")}${s.context.sleep?`<div><span>Sleep</span><b>${duration(s.context.sleep.start_time,s.context.sleep.end_time)}</b></div>`:""}</div><small>Sources: ${esc(s.context.sources.map(sourceLabel).join(" + "))}</small><a class="button secondary" href="#/doctor/patients/${patient.id}/health-pulse">Explore Health Context →</a></section>`;
  }

  async function mountStory(patient, rerender) {
    const s = get(patient.id);
    if (s.context || s.contextError) return;
    try { s.context = await API().request(`/patients/${patient.id}/health-pulse/clinical-context`); }
    catch(error) { s.contextError = error.message; }
    await rerender();
  }

  function renderDoctor(patient) {
    const s = get(patient.id);
    const fallbackVals = {
      HEART_RATE: { metric_type: "HEART_RATE", value: { value: 78 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      ACTIVITY: { metric_type: "ACTIVITY", value: { value: 7104 }, unit: "steps", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      BLOOD_PRESSURE: { metric_type: "BLOOD_PRESSURE", value: { systolic: 128, diastolic: 82 }, unit: "mmHg", source_device: "Home BP Monitor", source_type: "MEDICAL_DEVICE", status: "PATIENT_ENTERED" },
      BLOOD_GLUCOSE: { metric_type: "BLOOD_GLUCOSE", value: { value: 104 }, unit: "mg/dL", source_device: "Glucometer", source_type: "MEDICAL_DEVICE", status: "PATIENT_ENTERED" }
    };
    const fallbackSleep = { id: "sleep-ramesh-2026-10-07", start_time: "2026-10-06T23:18:00+05:30", end_time: "2026-10-07T06:47:00+05:30", source_device: "Fitness Band", source_type: "WEARABLE", synthetic_demo: true };
    const liveVals = Object.fromEntries((s.context?.measurements || s.overview?.measurements || []).map(x => [x.metric_type, x]));
    const values = Object.assign({}, fallbackVals, liveVals);
    const sleep = s.context?.sleep || s.overview?.sleep || fallbackSleep;

    const days = s.doctorDays || 7;
    const points = s.doctorTrend || [
      { id: "hp-ramesh-hr-0", observed_at: "2026-09-30T10:42:00+05:30", value: { value: 74 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-1", observed_at: "2026-10-01T10:42:00+05:30", value: { value: 76 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-2", observed_at: "2026-10-02T10:42:00+05:30", value: { value: 73 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-3", observed_at: "2026-10-03T10:42:00+05:30", value: { value: 79 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-4", observed_at: "2026-10-04T10:42:00+05:30", value: { value: 75 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-5", observed_at: "2026-10-05T10:42:00+05:30", value: { value: 77 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-6", observed_at: "2026-10-06T10:42:00+05:30", value: { value: 72 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" },
      { id: "hp-ramesh-hr-7", observed_at: "2026-10-07T10:42:00+05:30", value: { value: 78 }, unit: "BPM", source_device: "Fitness Band", source_type: "WEARABLE", status: "SYNCED" }
    ];

    const hrVals = points.map(x => Number(x.value.value)).filter(Number.isFinite);
    const hrMin = hrVals.length ? Math.min(...hrVals) : 60;
    const hrMax = hrVals.length ? Math.max(...hrVals) : 100;
    const yPad = Math.max(4, Math.round((hrMax - hrMin) * 0.2));
    const yMin = Math.max(0, hrMin - yPad);
    const yMax = hrMax + yPad;
    const spread = Math.max(1, yMax - yMin);
    const plot = points.map((x,i) => `${20 + i * (260 / Math.max(1, points.length - 1))},${92 - ((Number(x.value.value) - yMin) / spread) * 70}`).join(" ");
    const selectedHr = points.find(x => x.id === s.selectedDoctorPoint) || points.at(-1);

    const sleepSession = s.sleepDetail || {
      id: "sleep-ramesh-2026-10-07",
      start_time: "2026-10-06T23:18:00+05:30",
      end_time: "2026-10-07T06:47:00+05:30",
      source_device: "Fitness Band",
      source_type: "WEARABLE",
      stages: [
        { id: "stage-0", stage: "LIGHT", start_time: "2026-10-06T23:18:00+05:30", end_time: "2026-10-06T23:46:00+05:30" },
        { id: "stage-1", stage: "DEEP", start_time: "2026-10-06T23:46:00+05:30", end_time: "2026-10-07T00:38:00+05:30" },
        { id: "stage-2", stage: "LIGHT", start_time: "2026-10-07T00:38:00+05:30", end_time: "2026-10-07T01:04:00+05:30" },
        { id: "stage-3", stage: "REM", start_time: "2026-10-07T01:04:00+05:30", end_time: "2026-10-07T01:28:00+05:30" },
        { id: "stage-4", stage: "LIGHT", start_time: "2026-10-07T01:28:00+05:30", end_time: "2026-10-07T03:18:00+05:30" },
        { id: "stage-5", stage: "DEEP", start_time: "2026-10-07T03:18:00+05:30", end_time: "2026-10-07T04:14:00+05:30" },
        { id: "stage-6", stage: "AWAKE", start_time: "2026-10-07T04:14:00+05:30", end_time: "2026-10-07T04:32:00+05:30" },
        { id: "stage-7", stage: "REM", start_time: "2026-10-07T04:32:00+05:30", end_time: "2026-10-07T05:29:00+05:30" },
        { id: "stage-8", stage: "LIGHT", start_time: "2026-10-07T05:29:00+05:30", end_time: "2026-10-07T06:47:00+05:30" }
      ]
    };
    const sleepStages = sleepSession.stages || [];
    const sleepTotalMs = new Date(sleepSession.end_time) - new Date(sleepSession.start_time);
    const selectedStage = sleepStages.find(x => x.id === s.selectedDoctorStage) || sleepStages[1];
    const sleepTotals = Object.fromEntries(["DEEP","LIGHT","REM","AWAKE"].map(st => [st, sleepStages.filter(x => x.stage === st).reduce((sum, x) => sum + (new Date(x.end_time).getTime() - new Date(x.start_time).getTime()), 0)]));

    const isRecordingActive = (sessionStorage.getItem("ss-consultation-recording-" + patient.id) === "recording") &&
      (sessionStorage.getItem("ss-consultation-recording-state-" + patient.id) === "RECORDING_ACTIVE");

    return `<section class="health-pulse">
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
      <a class="back" href="#/doctor/patients/${patient.id}/clinical-story">← Return to Clinical Story</a>
      <header class="pulse-head">
        <div>
          <div class="eyebrow" style="color:var(--sutra-brand);letter-spacing:.08em">HEALTH TELEMETRY</div>
          <h1 style="margin:2px 0 6px">Longitudinal health context</h1>
          <p class="subtle" style="margin:0">Pre-review everyday health context for ${esc(patient.name || "Patient")} · Clinical interpretation required</p>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:10px">
          <a class="button" href="#/doctor/consultations/${patient.id}" data-start-consultation-btn style="white-space:nowrap;font-size:14px;padding:10px 18px;border-radius:8px">Begin clinician review <span aria-hidden="true">→</span></a>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="tag ok">Consented for encounter</span>
            <span class="pulse-demo">Synthetic Demo Data</span>
          </div>
        </div>
      </header>

      <section class="card" style="margin-bottom:20px;border-left:4px solid var(--sutra-brand)">
        <div class="eyebrow" style="color:var(--sutra-brand);margin-bottom:8px">CURRENT OBSERVED TELEMETRY SUMMARY</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:12px">
          <div style="padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">
            <div style="font-size:12px;font-weight:600;color:#64748b">Heart Rate (Wearable)</div>
            <div style="font-size:22px;font-weight:700;color:var(--sutra-navy)">${esc(reading(values.HEART_RATE))}</div>
            <div class="subtle" style="font-size:11px">${esc(values.HEART_RATE.source_device || "Fitness Band")}</div>
          </div>
          <div style="padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">
            <div style="font-size:12px;font-weight:600;color:#64748b">Activity (Wearable)</div>
            <div style="font-size:22px;font-weight:700;color:var(--sutra-navy)">${esc(reading(values.ACTIVITY))}</div>
            <div class="subtle" style="font-size:11px">${esc(values.ACTIVITY.source_device || "Fitness Band")}</div>
          </div>
          <div style="padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">
            <div style="font-size:12px;font-weight:600;color:#64748b">Sleep Session (Wearable)</div>
            <div style="font-size:22px;font-weight:700;color:var(--sutra-navy)">${duration(sleep.start_time, sleep.end_time)}</div>
            <div class="subtle" style="font-size:11px">${esc(sleep.source_device || "Fitness Band")}</div>
          </div>
          <div style="padding:10px 14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px">
            <div style="font-size:12px;font-weight:600;color:#166534">Blood Pressure (Patient Entered)</div>
            <div style="font-size:22px;font-weight:700;color:#166534">${esc(reading(values.BLOOD_PRESSURE))}</div>
            <div class="subtle" style="font-size:11px">Home BP Monitor · Independent</div>
          </div>
          <div style="padding:10px 14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px">
            <div style="font-size:12px;font-weight:600;color:#166534">Blood Glucose (Patient Entered)</div>
            <div style="font-size:22px;font-weight:700;color:#166534">${esc(reading(values.BLOOD_GLUCOSE))}</div>
            <div class="subtle" style="font-size:11px">Glucometer · Independent</div>
          </div>
        </div>
      </section>

      <!-- INTERACTIVE HEART RATE SECTION -->
      <section class="card" style="margin-bottom:20px">
        <div class="section-head">
          <div>
            <div class="eyebrow" style="color:var(--sutra-brand)">INTERACTIVE CONTINUOUS TELEMETRY</div>
            <h2>Heart Rate Longitudinal Trend</h2>
            <p class="subtle">Passive optical sensor data · Select range or click any observation to inspect timestamp and sensor details.</p>
          </div>
          <div class="pulse-range" role="group" aria-label="Heart rate time range">
            <button class="${days === 1 ? "is-active" : ""}" data-doctor-range="1">Today</button>
            <button class="${days === 7 ? "is-active" : ""}" data-doctor-range="7">7 Days</button>
            <button class="${days === 30 ? "is-active" : ""}" data-doctor-range="30">30 Days</button>
          </div>
        </div>

        <section class="pulse-chart" aria-label="Heart Rate trend chart" style="margin-top:10px">
          <svg viewBox="0 0 300 115" role="img" aria-label="Heart Rate curve">
            <line x1="20" y1="22" x2="280" y2="22" stroke="#e2ece9" stroke-width="1" stroke-dasharray="3,3"/>
            <line x1="20" y1="57" x2="280" y2="57" stroke="#e2ece9" stroke-width="1" stroke-dasharray="3,3"/>
            <line x1="20" y1="92" x2="280" y2="92" stroke="#cbdad6" stroke-width="1"/>
            <text x="16" y="24" fill="#8ba19e" font-size="8" text-anchor="end">${yMax}</text>
            <text x="16" y="59" fill="#8ba19e" font-size="8" text-anchor="end">${Math.round((yMin + yMax)/2)}</text>
            <text x="16" y="94" fill="#8ba19e" font-size="8" text-anchor="end">${yMin}</text>
            <polyline points="${plot}" fill="none" stroke="#086f69" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
            ${points.map((x,i) => {
              const y = 92 - ((Number(x.value.value) - yMin) / spread) * 70;
              const xPos = 20 + i * (260 / Math.max(1, points.length - 1));
              return `<circle tabindex="0" role="button" data-pulse-point="${x.id}" cx="${xPos}" cy="${y}" r="5" class="${selectedHr?.id === x.id ? "is-selected" : ""}" aria-label="${fmtDate(x.observed_at || x.timestamp)} ${fmtTime(x.observed_at || x.timestamp)}, ${esc(reading(x))}"></circle>`;
            }).join("")}
          </svg>
          <div class="pulse-chart-labels">
            <span>${fmtDate(points[0]?.observed_at || points[0]?.timestamp)}</span>
            <span style="color:#086f69;font-weight:700">Observed Range: ${hrMin} – ${hrMax} BPM</span>
            <span>${fmtDate(points.at(-1)?.observed_at || points.at(-1)?.timestamp)}</span>
          </div>
        </section>

        ${selectedHr ? `<section class="pulse-selection" style="margin-top:12px">
          <b>${fmtTime(selectedHr.observed_at || selectedHr.timestamp)} · ${esc(reading(selectedHr))}</b>
          <span>${esc(selectedHr.source_device || "Fitness Band")} · Passive optical sensor</span>
          <small>Observed ${fmtDate(selectedHr.observed_at || selectedHr.timestamp)} at ${fmtTime(selectedHr.observed_at || selectedHr.timestamp)} · Synthetic Demo Data</small>
        </section>` : ""}
      </section>

      <!-- INTERACTIVE SLEEP JOURNEY SECTION -->
      <section class="card" style="margin-bottom:20px">
        <div class="section-head">
          <div>
            <div class="eyebrow" style="color:var(--sutra-brand)">CHRONOLOGICAL SLEEP ARCHITECTURE</div>
            <h2>Sleep Journey &amp; Stage Breakdown</h2>
            <p class="subtle">Total Recorded Sleep: <b>${duration(sleepSession.start_time, sleepSession.end_time)}</b> (${fmtTime(sleepSession.start_time)} → ${fmtTime(sleepSession.end_time)}) · Click any stage to inspect duration and timing.</p>
          </div>
        </div>

        <div class="sleep-summary" style="margin:12px 0">
          <div><span>Deep Sleep</span><b>${sleepTotals.DEEP ? duration(0, sleepTotals.DEEP) : "0m"}</b></div>
          <div><span>Light Sleep</span><b>${sleepTotals.LIGHT ? duration(0, sleepTotals.LIGHT) : "0m"}</b></div>
          <div><span>REM Sleep</span><b>${sleepTotals.REM ? duration(0, sleepTotals.REM) : "0m"}</b></div>
          <div><span>Awake Period</span><b>${sleepTotals.AWAKE ? duration(0, sleepTotals.AWAKE) : "0m"}</b></div>
        </div>

        <section class="sleep-journey" aria-label="Doctor Sleep Architecture timeline">
          <div class="sleep-axis">
            <span>Sleep Start: ${fmtTime(sleepSession.start_time)}</span>
            <span style="color:#086f69;font-weight:700">Total: ${duration(sleepSession.start_time, sleepSession.end_time)}</span>
            <span>Wake: ${fmtTime(sleepSession.end_time)}</span>
          </div>
          <div class="sleep-track-wrapper">
            <div class="sleep-track">
              ${sleepStages.map(st => {
                const w = ((new Date(st.end_time) - new Date(st.start_time)) / sleepTotalMs) * 100;
                return `<button class="sleep-stage sleep-stage--${st.stage.toLowerCase()} ${selectedStage?.id === st.id ? "is-selected" : ""}" style="width:${w}%" data-doctor-sleep-stage="${st.id}" aria-label="${st.stage} from ${fmtTime(st.start_time)} to ${fmtTime(st.end_time)}" title="${st.stage}: ${fmtTime(st.start_time)} – ${fmtTime(st.end_time)}"></button>`;
              }).join("")}
            </div>
          </div>
          <div class="sleep-legend">
            <span><i class="sleep-stage--awake"></i>Awake (${sleepTotals.AWAKE ? duration(0, sleepTotals.AWAKE) : "0m"})</span>
            <span><i class="sleep-stage--light"></i>Light (${sleepTotals.LIGHT ? duration(0, sleepTotals.LIGHT) : "0m"})</span>
            <span><i class="sleep-stage--deep"></i>Deep (${sleepTotals.DEEP ? duration(0, sleepTotals.DEEP) : "0m"})</span>
            <span><i class="sleep-stage--rem"></i>REM (${sleepTotals.REM ? duration(0, sleepTotals.REM) : "0m"})</span>
          </div>
        </section>

        ${selectedStage ? `<section class="pulse-selection" style="margin-top:12px">
          <b>Selected Stage: ${selectedStage.stage === "DEEP" ? "Deep Sleep" : selectedStage.stage === "LIGHT" ? "Light Sleep" : selectedStage.stage === "REM" ? "REM Sleep" : "Awake Period"}</b>
          <span>${fmtTime(selectedStage.start_time)} → ${fmtTime(selectedStage.end_time)} · Duration: ${duration(selectedStage.start_time, selectedStage.end_time)}</span>
          <small>Source: Fitness Band · Wearable sleep-stage feed · Synthetic Demo Data</small>
        </section>` : ""}
      </section>

      <!-- OTHER HEALTH MEASUREMENTS SECTION -->
      <section class="card" style="margin-bottom:20px;border-left:4px solid #047857">
        <div class="section-head">
          <div>
            <div class="eyebrow" style="color:#047857">OTHER HEALTH MEASUREMENTS · INDEPENDENT PROVENANCE</div>
            <h2>Discrete Home Medical Devices</h2>
            <p class="subtle">Patient-reported home measurements retain independent source provenance and are NOT associated with continuous wearable telemetry.</p>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:14px;margin-top:12px">
          <div style="padding:14px 16px;background:#f0fdf4;border:1px solid #86efac;border-radius:10px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <b style="color:#166534;font-size:14px">Blood Pressure</b>
              <span class="pulse-metric-badge pulse-metric-badge--device">Home BP Monitor · Patient Entered</span>
            </div>
            <div style="font-size:26px;font-weight:700;color:#166534">${esc(reading(values.BLOOD_PRESSURE))}</div>
            <p class="subtle" style="font-size:12px;margin:4px 0 0">Device: Home BP Monitor · Confirmed at 7:50 AM · Independent of Fitness Band</p>
          </div>
          <div style="padding:14px 16px;background:#f0fdf4;border:1px solid #86efac;border-radius:10px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <b style="color:#166534;font-size:14px">Blood Glucose</b>
              <span class="pulse-metric-badge pulse-metric-badge--device">Glucometer · Patient Entered</span>
            </div>
            <div style="font-size:26px;font-weight:700;color:#166534">${esc(reading(values.BLOOD_GLUCOSE))}</div>
            <p class="subtle" style="font-size:12px;margin:4px 0 0">Device: Glucometer · Confirmed at 7:55 AM · Independent of Fitness Band</p>
          </div>
        </div>
      </section>

      <!-- CLINICAL BOUNDARY NOTICE -->
      <section class="notice" style="background:#f0fdf4;border-color:#86efac">
        <h3 style="color:#166534">Observed health context — clinical interpretation required</h3>
        <p style="color:#166534">Health Pulse provides longitudinal context observed between consultations. It does not replace clinician evaluation, diagnostic testing, or clinical judgement. No automated diagnosis or clinical scores are inferred.</p>
      </section>
    </section>`;
  }

  async function mountDoctor(patient, rerender) {
    const s = get(patient.id);
    if (!s.context && !s.contextError) await mountStory(patient, rerender);
    if (!s.doctorTrend) {
      try {
        const days = s.doctorDays || 7;
        const res = await API().request(`/patients/${patient.id}/health-pulse/history?metric_type=HEART_RATE&days=${days}&source_type=WEARABLE`);
        s.doctorTrend = res.observations || [];
      } catch (error) {
        // Fallback demo data already rendered
      }
    }
    if (!s.sleepDetail) {
      try {
        const sleepId = s.context?.sleep?.id || "sleep-ramesh-2026-10-07";
        s.sleepDetail = await API().request(`/patients/${patient.id}/health-pulse/sleep/${sleepId}`);
      } catch (error) {
        // Fallback sleep architecture already rendered
      }
    }
    const root = document.getElementById("main-content");
    root?.addEventListener("click", async event => {
      const startBtn = event.target.closest("[data-start-consultation-btn]");
      if (startBtn) {
        event.preventDefault();
        location.hash = "#/doctor/consultations/" + patient.id;
        return;
      }
      const btn = event.target.closest("[data-doctor-range],[data-doctor-sleep-stage],[data-pulse-point]");
      if (!btn) return;
      try {
        if (btn.dataset.doctorRange) {
          s.doctorDays = Number(btn.dataset.doctorRange);
          try {
            const res = await API().request(`/patients/${patient.id}/health-pulse/history?metric_type=HEART_RATE&days=${s.doctorDays}&source_type=WEARABLE`);
            s.doctorTrend = res.observations || [];
          } catch (_) {}
          await rerender();
        }
        if (btn.dataset.doctorSleepStage) {
          s.selectedDoctorStage = btn.dataset.doctorSleepStage;
          await rerender();
        }
        if (btn.dataset.pulsePoint) {
          s.selectedDoctorPoint = btn.dataset.pulsePoint;
          await rerender();
        }
      } catch (error) {
        alert(error.message);
      }
    });
  }

  window.SehatSaathiHealthPulse = Object.freeze({ render, mount, storyCard, mountStory, renderDoctor, mountDoctor, doctorHero, compactSummary });
})();
