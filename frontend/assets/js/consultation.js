/* Sehat Saathi: Continuous Doctor Consultation Workspace (Sections A through M)
   One unified clinical workflow connecting Clinical Brief, Consent,
   Conversation Audio Recording & Gemini STT Transcription, Document OCR,
   Structured Notes, AI Clinical Draft, Doctor-Reviewed Summary, Assessment,
   Medicines, Investigations, Instructions, Prescription Finalization,
   and Patient Longitudinal Timeline Integration.
   Backend SQLite is authoritative; AI never diagnoses or prescribes. */
(() => {
  "use strict";

  const API = window.SehatSaathiAPI;
  const D = () => window.SehatSaathiData;
  const AIDraft = () => window.SehatSaathiAIDraft;
  const Prescription = () => window.SehatSaathiPrescription;
  const Consultation = () => window.SehatSaathiConsultation;

  const recordLabel = value => String(value || "Not recorded").replaceAll("_", " ").toLowerCase().replace(/^./, c => c.toUpperCase());
  const esc = v => String(v ?? "").replace(/[&<>"]/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  }[c]));

  // Local component caches
  const summaryDrafts = {}; // patientId -> { summary, historyPoints: [...], doctorObservations, confirmedAt, confirmedBy, status }
  const notesDrafts = {};    // patientId -> { chiefConcern, historyNotes, relevantFindings, additionalObservations }
  const recordingState = {}; // patientId -> { mediaRecorder, stream, chunks, blob, audioUrl, seconds, timerId, isRecording, isTranscribing, transcript, sttError, micError }
  const ocrState = {};       // patientId -> { file, previewUrl, scanning, result, error }
  const demoSampleByPatient = {};
  const consultStartErrors = {}; // patientId -> last consultation-start failure message (e.g. arrival gate)

  // The typed clinical summary must survive rerenders AND page reloads
  // (e.g. a hard refresh) before it is confirmed to the backend; keeping it
  // only in summaryDrafts lost the doctor's text and finalize then failed
  // with "Enter a doctor-reviewed clinical summary" (live bug, 16 Dec 2026).
  const summaryDraftStorageKey = (patientId, consultationId) =>
    `ss-summary-draft-${patientId}-${consultationId || "active"}`;
  function persistSummaryDraft(patientId, consultationId) {
    try {
      const draft = summaryDrafts[patientId];
      if (!draft) return;
      sessionStorage.setItem(summaryDraftStorageKey(patientId, consultationId), JSON.stringify({
        summary: draft.summary || "",
        doctorObservations: draft.doctorObservations || ""
      }));
    } catch (_) {}
  }
  function readPersistedSummaryDraft(patientId, consultationId) {
    try {
      const raw = sessionStorage.getItem(summaryDraftStorageKey(patientId, consultationId));
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function clearPersistedSummaryDraft(patientId, consultationId) {
    try { sessionStorage.removeItem(summaryDraftStorageKey(patientId, consultationId)); } catch (_) {}
  }
  // Pull the current textarea values into the draft (and storage) so no
  // rerender/reload/finalize path can act on stale or empty state.
  function syncSummaryDraftFromDom(patientId, consultationId) {
    const textField = document.getElementById("rx-summary-text");
    const obsField = document.getElementById("rx-summary-obs");
    if (!textField && !obsField) return summaryDrafts[patientId];
    summaryDrafts[patientId] = summaryDrafts[patientId] || { historyPoints: [], status: "DRAFT" };
    if (textField) summaryDrafts[patientId].summary = textField.value;
    if (obsField) summaryDrafts[patientId].doctorObservations = obsField.value;
    persistSummaryDraft(patientId, consultationId);
    return summaryDrafts[patientId];
  }
  let consultationDemoShortcutHandler = null;
  const presenceStateCache = {}; // patientId -> statusObj

  async function getPresenceStatus(patientId) {
    try {
      const res = await API.request(`/presence/status?patient_id=${encodeURIComponent(patientId)}`);
      presenceStateCache[patientId] = res;
      return res;
    } catch (_) {
      return null;
    }
  }

  function readPresenceStatusSync(patientId) {
    const PS = window.SehatSaathiPresenceStatus;
    const last = PS ? PS.last() : null;
    if (last && (last.patient_id === patientId || (!last.patient_id && patientId === "p-ramesh"))) {
      presenceStateCache[patientId] = last;
      return last;
    }
    return presenceStateCache[patientId] || null;
  }

  function focusConsultationArea(stepKey, root = document.getElementById("main-content")) {
    const targets = {
      history: "#consult-patient-context .patient-chart-disclosure",
      consultation: "#section-consultation",
      summary: "#section-doctor-summary",
      assessment: "#section-clinical-assessment",
      prescription: "#section-prescription",
      followup: "#section-followup",
      review: "#section-review"
    };
    const target = root?.querySelector(targets[stepKey] || "");
    if (!target) return false;
    const disclosure = target.closest("details");
    if (disclosure) disclosure.open = true;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }

  function renderPatientContextRail(patient, pre, recon, vitals, reports, token) {
    const allergies = (patient.allergies || []).map(item => typeof item === "string" ? item : item.name || item.wording || "Allergy record");
    const hasKnownAllergy = allergies.some(item => !/^no known|^none reported/i.test(item));
    const meds = (D()?.medicationAssertions || []).filter(item => item.patientId === patient.id && ["CURRENT", "NEEDS_VERIFICATION", "PATIENT_REPORTED"].includes(item.status));
    const currentMedsByIdentity = new Map();
    // Identity + strength key: "Metformin" (dose 500 mg) and
    // "Metformin 500 mg" are the same recorded medicine, listed once.
    const medKey = item => {
      const strengthOf = text => {
        const match = String(text || "").toLowerCase().match(/(\d+(?:\.\d+)?)\s*(mcg|mg|g|ml|iu|units?)\b/);
        return match ? `${match[1]}${match[2]}` : "";
      };
      const base = String(item.canonicalName || item.originalWording || item.id || "")
        .toLowerCase()
        .replace(/(\d+(?:\.\d+)?)\s*(mcg|mg|g|ml|iu|units?)\b/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
      return `${base}|${strengthOf(item.dose) || strengthOf(item.strength) || strengthOf(item.originalWording)}`;
    };
    meds.filter(item => item.status === "CURRENT").forEach(item => {
      const key = medKey(item);
      if (!currentMedsByIdentity.has(key)) currentMedsByIdentity.set(key, []);
      currentMedsByIdentity.get(key).push(item);
    });
    const currentMeds = [...currentMedsByIdentity.values()];
    const recentVitals = [...vitals].sort((a, b) => String(b.date || "").localeCompare(String(a.date || ""))).slice(0, 4);
    return `
      <div class="context-rail-head"><span class="eyebrow">Patient chart</span></div>
      <h2>${esc(patient.name)}</h2>
      <p class="subtle">${esc(patient.displayAge ?? patient.age ?? "Age not recorded")} · ${esc(patient.gender || "Gender not recorded")}</p>
      <p class="context-identity">UHID ${esc(patient.uhid || "Not recorded")} · Token ${esc(token || "Not recorded")}</p>
      <div class="context-alert ${hasKnownAllergy ? "has-alert" : ""}">
        <b>⚠ Allergies</b>
        <span>${allergies.length ? esc(allergies.join(", ")) : "Not recorded · confirm with patient"}</span>
        <small>${allergies.length ? esc((patient.allergies || []).map(item => typeof item === "string" ? "STATUS NOT RECORDED" : item.status || "STATUS NOT RECORDED").join(", ")) : "No allergy record does not establish NKDA"}</small>
      </div>
      <div class="context-rail-block"><b>Conditions on file</b>${(patient.chronicConditions || []).length ? `<ul>${patient.chronicConditions.map(item => `<li>${esc(item)}</li>`).join("")}</ul>` : `<p class="subtle">Not recorded</p>`}</div>
      <div class="context-rail-block"><b>Current medicines</b>${currentMeds.length ? `<ul>${currentMeds.slice(0, 4).map(group => `<li>${esc(group[0].originalWording || group[0].canonicalName || "Medicine not identified")} <small>${esc([...new Set(group.map(item => recordLabel(item.verificationStatus || item.status || "Status not recorded")))].join(" · "))}</small></li>`).join("")}</ul>` : `<p class="subtle">Not recorded</p>`}</div>
      <div class="context-rail-block"><b>Recent vitals</b>${recentVitals.length ? `<ul>${recentVitals.map(item => `<li>${esc(item.type || "Vital")}: <b>${esc(item.value ?? "Not recorded")} ${esc(item.unit || "")}</b><small>${esc(item.status || "Source not recorded")} · ${esc(item.date || "Date not recorded")}</small></li>`).join("")}</ul>` : `<p class="subtle">Not recorded</p>`}</div>
      <a class="context-full-history" href="#/doctor/patients/${esc(patient.id)}/clinical-story">View full clinical story →</a>
    `;
  }

  function renderDraftPrescriptionPreview(patient, c, rxRecord, rxDraft, summaryData, isCompleted) {
    const items = (rxRecord?.items || []).map(item => ({ ...item, ...(rxDraft?.medicationEdits?.[item.id] || {}) }));
    const assessments = rxDraft?.assessment || [];
    const investigations = rxDraft?.investigations || [];
    const doctor = D()?.doctors?.find(item => item.id === c?.doctorId);
    const appointment = D()?.appointments?.find(item => item.patientId === patient.id);
    return `<section class="consult-prescription-preview">
      <div class="preview-heading"><span class="eyebrow">SEHAT SAATHI · OPD PRESCRIPTION</span><span class="tag ${isCompleted ? "ok" : "warn"}">${isCompleted ? "FINALIZED" : "DRAFT · REVIEW PENDING"}</span><button type="button" class="button secondary small" data-expand-prescription-preview aria-expanded="false">Expand preview</button></div>
      <div class="rx-preview-doctor"><b>${esc(doctor?.name || "Attending clinician")}</b><small>${esc(doctor?.specialty || "Clinical details appear on the finalized record")}</small></div>
      <div class="rx-preview-patient"><b>${esc(patient.name)}</b><small>UHID ${esc(patient.uhid || "Not recorded")} · Token ${esc(appointment?.token || "Not recorded")}</small><small>Visit ${esc(c?.id || "Not recorded")} · ${esc(appointment?.date || "Date not recorded")}</small></div>
      ${summaryData?.summary ? `<div class="rx-preview-section"><b>Clinical summary</b><p>${esc(summaryData.summary)}</p></div>` : ""}
      <div class="rx-preview-section"><b>Clinical assessment</b>${assessments.length ? `<ol>${assessments.map(item => `<li>${esc(item.title || item.name || item)}</li>`).join("")}</ol>` : `<p class="subtle">Not documented</p>`}</div>
      <div class="rx-preview-section"><b>Medicines · ${items.length}</b>${items.length ? `<ol>${items.map(item => `<li><strong>${esc(item.medicine || "Medicine")} ${esc(item.strength || "")}</strong><small>${esc(item.dose || "Dose not recorded")} · ${esc(item.frequency || "Frequency not recorded")} · ${esc(item.duration || "Duration not recorded")}</small><small>${esc(item.route || "Route not recorded")} · ${esc(item.instructions || "Instructions not recorded")}</small></li>`).join("")}</ol>` : `<p class="subtle">No medicines added</p>`}</div>
      <div class="rx-preview-section"><b>Investigations</b>${investigations.length ? `<ul>${investigations.map(item => `<li>${esc(item.name || item.title || item)}</li>`).join("")}</ul>` : `<p class="subtle">None ordered</p>`}</div>
      <div class="rx-preview-section"><b>Advice</b><p>${esc(rxDraft?.instructions || "Not recorded")}</p></div>
      <div class="rx-preview-footer">${isCompleted ? "Doctor-attested finalized record" : "Clinical review and doctor attestation required"}</div>
    </section>`;
  }

  async function saveConsultationDraft(patient) {
    const pId = patient.id;
    const notes = {
      chief_concern: document.getElementById("rx-note-concern")?.value || "",
      history_notes: document.getElementById("rx-note-history")?.value || "",
      relevant_findings: document.getElementById("rx-note-findings")?.value || "",
      additional_observations: document.getElementById("rx-note-observations")?.value || ""
    };
    notesDrafts[pId] = {
      chiefConcern: notes.chief_concern,
      historyNotes: notes.history_notes,
      relevantFindings: notes.relevant_findings,
      additionalObservations: notes.additional_observations
    };
    const notesText = Object.values(notes).filter(Boolean).join("\n");
    if (Consultation()?.notes) await Consultation().notes(patient, notesText, notes);

    // "Save draft" must also capture the typed clinical summary.
    syncSummaryDraftFromDom(pId, getActiveConsultation(pId)?.id);

    const draft = Prescription()?.getDraft(pId);
    if (draft) {
      draft.instructions = document.getElementById("rx-instructions-input")?.value || draft.instructions || "";
      await Prescription()?.saveDraft(patient);
    }
    return true;
  }

  
  function setPrefillMode(patientId, mode) {
    sessionStorage.setItem("ss-consultation-prefill-" + patientId, mode);
    const pre = getPreconsultation(patientId);
    if (mode === "blank") {
      notesDrafts[patientId] = {
        chiefConcern: "",
        historyNotes: "",
        relevantFindings: "",
        additionalObservations: "",
        prefilled: false,
        source: ""
      };
      summaryDrafts[patientId] = {
        summary: "",
        historyPoints: [],
        doctorObservations: "",
        status: "DRAFT"
      };
      if (demoSampleByPatient[patientId]) {
        demoSampleByPatient[patientId].filled = false;
        demoSampleByPatient[patientId].autoSaved = false;
      }
      const rxDraft = Prescription()?.getDraft(patientId);
      if (rxDraft) rxDraft.assessment = [];
      if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
    } else {
      // Populate strictly from the recorded doctor-patient consultation conversation
      const sample = window.SehatSaathiDemoConsultationSample;
      if (sample && patientId === sample.patientId) {
        notesDrafts[patientId] = {
          chiefConcern: sample.notes.chiefConcern,
          historyNotes: sample.notes.historyNotes,
          relevantFindings: sample.notes.relevantFindings,
          additionalObservations: sample.notes.additionalObservations,
          prefilled: true,
          source: "From consultation recording"
        };
        summaryDrafts[patientId] = {
          summary: sample.summaryDraft,
          historyPoints: sample.historyPoints.map(p => ({ ...p })),
          doctorObservations: sample.doctorObservationsDraft,
          status: "DRAFT",
          demoOnly: true
        };
        demoSampleByPatient[patientId] = { filled: true, label: sample.label, transcript: sample.transcript, autoSaved: true };
        const prescriptionModule = Prescription();
        if (prescriptionModule) {
          if (!prescriptionModule.localDrafts[patientId]) {
            prescriptionModule.localDrafts[patientId] = {
              assessment: [], investigations: [], pendingMed: {}, pendingAssessment: { title: "", notes: "" }, instructions: ""
            };
          }
          prescriptionModule.localDrafts[patientId].assessment = sample.assessmentDraft.map(item => ({ ...item }));
          prescriptionModule.localDrafts[patientId].investigations = sample.investigationsDraft.map(item => ({ ...item }));
          prescriptionModule.localDrafts[patientId].instructions = sample.instructionsDraft;
        }

        (async () => {
          try {
            if (prescriptionModule) {
              const noteText = Object.values(sample.notes).join("\n");
              const consultation = getActiveConsultation(patientId);
              if (consultation) {
                await Consultation()?.notes({ id: patientId }, noteText, { ...sample.notes, synthetic_demo: true, source: "From consultation recording" });
                for (const item of sample.medicineDraft || []) {
                  await (prescriptionModule.upsertPrefilledItem || prescriptionModule.addPrefilledItem)?.({ id: patientId }, item, item.provenance);
                }
                await prescriptionModule.saveDraft({ id: patientId });
              }
            }
          } catch (_) {}
          if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
        })();
      } else {
        notesDrafts[patientId] = {
          chiefConcern: pre?.concern || "",
          historyNotes: pre?.concern ? "Patient reports: " + pre.concern : "",
          relevantFindings: "",
          additionalObservations: "",
          prefilled: true,
          source: "Patient pre-consultation"
        };
        summaryDrafts[patientId] = { summary: "", historyPoints: [], doctorObservations: "", status: "DRAFT" };
        if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
      }
    }
  }

  async function applyDemoConsultationSample(patient, root) {
    const sample = window.SehatSaathiDemoConsultationSample;
    if (!sample || patient.id !== sample.patientId) return false;
    const prescriptionModule = Prescription();
    if (!prescriptionModule) return false;
    const consultation = getActiveConsultation(patient.id);
    if (!consultation || consultation.status === "COMPLETED") return false;
    if (consultation.confirmedClinicalSummary || summaryDrafts[patient.id]?.status === "CONFIRMED") {
      alert("This consultation already has a saved doctor review. Start a new draft before loading a demo sample.");
      return false;
    }

    const existingNotes = {
      chiefConcern: document.getElementById("rx-note-concern")?.value || "",
      historyNotes: document.getElementById("rx-note-history")?.value || "",
      relevantFindings: document.getElementById("rx-note-findings")?.value || "",
      additionalObservations: document.getElementById("rx-note-observations")?.value || ""
    };
    const pre = getPreconsultation(patient.id);
    const currentSummary = document.getElementById("rx-summary-text")?.value || "";
    const currentObservations = document.getElementById("rx-summary-obs")?.value || "";
    const currentInstructions = document.getElementById("rx-instructions-input")?.value || "";
    const prescriptionDraft = prescriptionModule.getDraft(patient.id) || {};
    const pendingMedHasInput = Object.entries(prescriptionDraft.pendingMed || {}).some(([key, value]) => {
      if (key === "route" && value === "Oral") return false;
      return !!String(value || "").trim();
    });
    const notesContainDraft = Object.entries(existingNotes).some(([key, value]) => {
      if (key === "chiefConcern" && value.trim() === String(pre?.concern || "").trim()) return false;
      return !!value.trim();
    });
    const pendingAssessmentHasInput = Object.values(prescriptionDraft.pendingAssessment || {}).some(value => !!String(value || "").trim());
    // Ctrl+A is the single-action demo fill. It deliberately replaces the
    // draft without a browser confirmation so the OPD workflow stays fast.
    // Nothing is finalized here; final clinical authorization still happens
    // only in Review & Attest.
    demoSampleByPatient[patient.id] = { filled: true, label: sample.label, transcript: sample.transcript, autoSaved: true };
    notesDrafts[patient.id] = { ...sample.notes };
    summaryDrafts[patient.id] = {
      summary: sample.summaryDraft,
      historyPoints: sample.historyPoints.map(point => ({ ...point })),
      doctorObservations: sample.doctorObservationsDraft,
      status: "DRAFT",
      confirmedAt: null,
      confirmedBy: null,
      demoOnly: true
    };

    if (!prescriptionModule.localDrafts[patient.id]) {
      prescriptionModule.localDrafts[patient.id] = {
        assessment: [], investigations: [], pendingMed: {}, pendingAssessment: { title: "", notes: "" }, instructions: ""
      };
    }
    prescriptionModule.localDrafts[patient.id].assessment = sample.assessmentDraft.map(item => ({ ...item }));
    prescriptionModule.localDrafts[patient.id].investigations = sample.investigationsDraft.map(item => ({ ...item }));
    prescriptionModule.localDrafts[patient.id].instructions = sample.instructionsDraft;

    // Persist only draft-stage content through the normal consultation and
    // prescription APIs. No clinical summary is confirmed and no record is
    // finalized by the shortcut.
    try {
      if (consultation.consent === "CONSENT_PENDING") {
        await Consultation()?.consent(patient, "CONSENT_DECLINED");
      }
      const noteText = Object.values(sample.notes).join("\n");
      await Consultation()?.notes(patient, noteText, { ...sample.notes, synthetic_demo: true });
      for (const item of sample.medicineDraft || []) {
        await (prescriptionModule.upsertPrefilledItem || prescriptionModule.addPrefilledItem)?.(patient, item, item.provenance);
      }
      await prescriptionModule.saveDraft(patient);
    } catch (error) {
      alert(`Demo draft was prepared locally, but could not be saved to the backend: ${error.message}`);
    }

    focusConsultationArea("consultation", root);
    return true;
  }

  function prepareConsultationWorkspace(root, patient, c, pInfo, pre, recon, vitals, reports, rxRecord) {
    const shell = root.querySelector(".continuous-consultation:not(.rx-finalized-view)");
    if (!shell || shell.dataset.workspacePrepared === "true" || c.status === "COMPLETED") return;
    const header = shell.querySelector(".consult-top-header");
    const actionBar = shell.querySelector(".consult-actions-bar:not(.finalized-bar)");
    const modal = shell.querySelector("#continuous-finalize-modal");
    const parts = {
      history: shell.querySelector("#section-history"),
      consultation: shell.querySelector("#section-consultation"),
      ai: shell.querySelector("#section-ai-draft"),
      summary: shell.querySelector("#section-doctor-summary"),
      assessment: shell.querySelector("#section-clinical-assessment"),
      prescription: shell.querySelector("#section-prescription"),
      investigations: shell.querySelector("#section-investigations"),
      advice: shell.querySelector("#section-followup"),
      review: shell.querySelector("#section-review")
    };
    if (!header || Object.values(parts).some(part => !part)) return;

    const workspace = document.createElement("div");
    workspace.className = "doctor-consult-workspace";
    const patientRail = document.createElement("aside");
    patientRail.className = "doctor-patient-rail";
    patientRail.id = "consult-patient-context";
    const patientDetails = document.createElement("details");
    patientDetails.className = "patient-chart-disclosure";
    patientDetails.open = window.innerWidth > 1180;
    const chartPatient = { ...patient, displayAge: pInfo.displayAge ?? pInfo.age ?? patient.displayAge ?? patient.age };
    patientDetails.innerHTML = `<summary>Patient chart · ${esc(patient.name)} · ${esc(patient.uhid || "UHID not recorded")}</summary><div class="patient-chart-content">${renderPatientContextRail(chartPatient, pre, recon, vitals, reports, D()?.appointments?.find(item => item.patientId === patient.id)?.token)}</div>`;
    patientRail.appendChild(patientDetails);

    const mainColumn = document.createElement("article");
    mainColumn.setAttribute("role", "region");
    mainColumn.setAttribute("aria-label", "Today’s consultation");
    mainColumn.className = "doctor-main-column";
    const todayConcern = notesDrafts[patient.id]?.chiefConcern || pre?.concern || D()?.appointments?.find(a => a.patientId === patient.id)?.reason || "Concern not recorded";
    const concernSource = demoSampleByPatient[patient.id]?.filled ? "PATIENT-REPORTED DRAFT" : pre?.concern ? "PATIENT REPORTED" : todayConcern === "Concern not recorded" ? "NOT RECORDED" : "VISIT REASON";
    const visitIntro = document.createElement("div");
    visitIntro.className = "clinical-visit-intro";
    visitIntro.innerHTML = `<div class="eyebrow">TODAY’S VISIT</div><div class="clinical-concern-line"><b>Chief concern</b><span>${esc(todayConcern)}</span><small>${concernSource}</small></div>`;

    const assignedAppointment = D()?.appointments?.find(item => item.patientId === patient.id);
    const attendingClinician = D()?.doctors?.find(item => item.id === (c.doctorId || assignedAppointment?.doctorId));
    const clinicianLine = document.createElement("div");
    clinicianLine.className = "clinical-attending-line";
    clinicianLine.innerHTML = `<span>Attending clinician</span><b>${esc(attendingClinician?.name || "Doctor not recorded")}</b>${attendingClinician?.specialty ? `<small>${esc(attendingClinician.specialty)}</small>` : ""}`;
    header.querySelector(".consult-title-row > div")?.appendChild(clinicianLine);

    // Flatten the existing renderer fragments into one clinical document. The
    // IDs/forms remain intact so all existing component mounts keep working.
    [parts.consultation, parts.summary, parts.assessment, parts.prescription, parts.investigations, parts.advice, parts.review]
      .forEach(section => {
        section.classList.remove("consult-section-card", "brief-card", "review-section");
        section.classList.add("clinical-document-section");
      });
    parts.history.classList.remove("consult-section-card", "brief-card");
    parts.history.removeAttribute("style");
    parts.prescription.querySelector("[data-rx-add-med-form]")?.classList.remove("clinical-rx-form-card");
    const summaryNotice = parts.summary.querySelector(".doctor-summary-section > div[style], .section-title-wrap + div[style]");
    if (summaryNotice) {
      summaryNotice.removeAttribute("style");
      summaryNotice.classList.add("clinical-summary-hint");
    }

    mainColumn.classList.add("clinical-document");
    mainColumn.append(visitIntro, parts.consultation, parts.summary, parts.assessment, parts.prescription, parts.investigations, parts.advice);

    const aiDisclosure = document.createElement("details");
    aiDisclosure.className = "clinical-utility-disclosure";
    aiDisclosure.innerHTML = "<summary>AI-organized context · review-only draft</summary>";
    aiDisclosure.appendChild(parts.ai);

    const provenanceBox = parts.summary.querySelector(".provenance-points-box");
    if (provenanceBox) {
      const provenanceDisclosure = document.createElement("details");
      provenanceDisclosure.className = "doctor-provenance-disclosure";
      provenanceDisclosure.innerHTML = "<summary>History points &amp; sources · optional detail</summary>";
      provenanceBox.replaceWith(provenanceDisclosure);
      provenanceDisclosure.appendChild(provenanceBox);
    }

    const snapshotDisclosure = document.createElement("details");
    snapshotDisclosure.className = "clinical-utility-disclosure";
    snapshotDisclosure.innerHTML = "<summary>Additional chart detail</summary>";
    snapshotDisclosure.appendChild(parts.history);
    patientRail.appendChild(snapshotDisclosure);

    const utilityRail = document.createElement("aside");
    utilityRail.className = "doctor-utility-rail";
    const unresolvedAssertions = (D()?.medicationAssertions || []).filter(item => item.patientId === patient.id && (item.status === "NEEDS_VERIFICATION" || recon.some(entry => entry.reviewRequired && (entry.assertionIds || []).includes(item.id))));
    if (unresolvedAssertions.length) {
      const historyAlert = document.createElement("div");
      historyAlert.className = "clinical-inline-alert";
      historyAlert.innerHTML = `<b>⚠ Relevant medication history</b><span>${esc(unresolvedAssertions[0].originalWording || "Medicine identity requires review")}</span><a href="#/doctor/patients/${esc(patient.id)}/clinical-story">Review history →</a>`;
      parts.prescription.querySelector(".section-title-wrap")?.insertAdjacentElement("afterend", historyAlert);
    }
    const preview = document.createElement("div");
    preview.className = "doctor-preview-content";
    preview.innerHTML = renderDraftPrescriptionPreview(patient, c, rxRecord, Prescription()?.getDraft(patient.id), summaryDrafts[patient.id] || {}, c.status === "COMPLETED");
    const rightDisclosure = document.createElement("details");
    rightDisclosure.className = "clinical-utility-disclosure prescription-preview-disclosure";
    rightDisclosure.open = false;
    rightDisclosure.innerHTML = "<summary>Prescription preview</summary>";
    rightDisclosure.append(preview);
    utilityRail.append(rightDisclosure, aiDisclosure);

    const reviewDisclosure = document.createElement("details");
    reviewDisclosure.className = "clinical-utility-disclosure doctor-review-detail";
    reviewDisclosure.innerHTML = "<summary>Final review checklist</summary>";
    reviewDisclosure.appendChild(parts.review);
    mainColumn.append(reviewDisclosure);
    workspace.append(patientRail, mainColumn, utilityRail);
    header.insertAdjacentElement("afterend", workspace);

    if (actionBar) {
      const save = actionBar.querySelector("[data-save-consultation-draft]");
      const finalize = actionBar.querySelector("[data-trigger-continuous-finalize]");
      if (save) save.textContent = "Save draft";
      if (finalize) finalize.textContent = "Review & attest →";
      if (!actionBar.querySelector("[data-workspace-save-status]")) {
        const status = document.createElement("span");
        status.className = "doctor-save-status";
        status.dataset.workspaceSaveStatus = "true";
        status.setAttribute("aria-live", "polite");
        save?.insertAdjacentElement("afterend", status);
      }
      shell.appendChild(actionBar);
    }
    if (modal) shell.appendChild(modal);
    shell.dataset.workspacePrepared = "true";

    const drawerBreakpoint = window.matchMedia("(max-width: 1180px)");
    const syncDrawerState = event => {
      patientDetails.open = !event.matches;
    };
    drawerBreakpoint.addEventListener?.("change", syncDrawerState);
  }

  function getActiveConsultation(patientId) {
    return Consultation()?.get(patientId) || null;
  }

  function getPatient(patientId) {
    const raw = D()?.patients?.find(p => p.id === patientId) || {
      id: patientId, name: "Patient", uhid: "10482", dob: "1968-06-14", gender: "Male"
    };
    const helper = window.SehatSutraData?.getDisplayPatient || window.SehatSaathiData?.getDisplayPatient;
    return helper ? helper(raw) : raw;
  }

  function getPreconsultation(patientId) {
    return D()?.preConsultations?.find(p => p.patientId === patientId) || null;
  }

  function getReconciliation(patientId) {
    return window.SehatSaathiReconciliation?.results(patientId) || [];
  }

  function getVitals(patientId) {
    return (D()?.vitals || []).filter(v => v.patientId === patientId);
  }

  function getReports(patientId) {
    return (D()?.reports || []).filter(r => r.patientId === patientId);
  }

  function getPastVisits(patientId) {
    return (D()?.visits || []).filter(v => v.patientId === patientId);
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    try {
      return new Intl.DateTimeFormat("en-IN", {
        day: "numeric", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata"
      }).format(new Date(/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(isoStr) || !isoStr.includes("T") ? isoStr : isoStr + "Z"));
    } catch {
      return isoStr;
    }
  }

  function formatDate(isoStr) {
    if (!isoStr) return "";
    try {
      const d = new Date(String(isoStr).includes("T") ? isoStr : `${isoStr}T12:00:00`);
      return new Intl.DateTimeFormat("en-IN", {
        day: "numeric", month: "short", year: "numeric"
      }).format(d);
    } catch {
      return isoStr;
    }
  }

  function formatSeconds(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  // Clinical synthesis must be authored by the doctor. Intake facts remain
  // visible in the source clinical story but are not converted into findings,
  // observations, or a diagnosis by the client.
  function buildSehatSankalanDraft(patientId) {
    return {
      summary: "",
      historyPoints: [],
      doctorObservations: "",
      confirmedAt: null,
      confirmedBy: null,
      status: "DRAFT"
    };
  }

  // Hydrate local state for consultation
  function hydrateConsultation(patient, c) {
    if (!c) return;
    const pId = patient.id;

    // Hydrate structured notes
    const prefillChoice = sessionStorage.getItem("ss-consultation-prefill-" + pId) || "prefill";
    if (!notesDrafts[pId]) {
      const sn = c.structuredNotes || {};
      const pre = getPreconsultation(pId);
      if (prefillChoice === "blank") {
        notesDrafts[pId] = {
          chiefConcern: sn.chief_concern || "",
          historyNotes: sn.history_notes || "",
          relevantFindings: sn.relevant_findings || "",
          additionalObservations: sn.additional_observations || "",
          prefilled: false,
          source: ""
        };
      } else {
        notesDrafts[pId] = {
          chiefConcern: sn.chief_concern || pre?.concern || "",
          historyNotes: sn.history_notes || (pre?.concern ? "Patient reports: " + pre.concern : ""),
          relevantFindings: sn.relevant_findings || "",
          additionalObservations: sn.additional_observations || "",
          prefilled: true,
          source: "Patient pre-consultation"
        };
      }
    }

    // Hydrate doctor-reviewed clinical summary
    if (!summaryDrafts[pId]) {
      const cs = c.confirmedClinicalSummary;
      if (cs) {
        summaryDrafts[pId] = {
          summary: cs.summary || "",
          historyPoints: Array.isArray(cs.history_points) ? cs.history_points : [],
          doctorObservations: cs.doctor_observations || "",
          confirmedAt: cs.confirmed_at || null,
          confirmedBy: cs.confirmed_by || null,
          status: cs.status || "CONFIRMED"
        };
      } else {
        summaryDrafts[pId] = buildSehatSankalanDraft(pId);
        // Restore text typed before a reload/rerender wiped memory state.
        const persisted = readPersistedSummaryDraft(pId, c.id);
        if (persisted) {
          summaryDrafts[pId].summary = persisted.summary || "";
          summaryDrafts[pId].doctorObservations = persisted.doctorObservations || "";
        }
      }
    } else if (!summaryDrafts[pId].summary && !c.confirmedClinicalSummary) {
      const persisted = readPersistedSummaryDraft(pId, c.id);
      if (persisted?.summary) {
        summaryDrafts[pId].summary = persisted.summary;
        if (!summaryDrafts[pId].doctorObservations) {
          summaryDrafts[pId].doctorObservations = persisted.doctorObservations || "";
        }
      }
    }

    // Hydrate audio recording & transcript state
    if (!recordingState[pId]) {
      const rt = c.recordingTranscript || {};
      recordingState[pId] = {
        mediaRecorder: null,
        stream: null,
        chunks: [],
        blob: null,
        audioUrl: null,
        seconds: rt.audio_duration_seconds ? Math.round(rt.audio_duration_seconds) : 0,
        timerId: null,
        isRecording: false,
        isTranscribing: false,
        transcript: rt.transcript || "",
        sttError: null,
        micError: null
      };
    }

    // Hydrate OCR state
    if (!ocrState[pId]) {
      ocrState[pId] = {
        file: null,
        previewUrl: null,
        scanning: false,
        result: null,
        error: null
      };
    }
  }

  // Render the central continuous workflow
  function render(patient) {
    let c = getActiveConsultation(patient.id);
    if (!c) {
      const presence = readPresenceStatusSync(patient.id);
      if (presence?.present && presence.trust_state !== "PATIENT_IDENTITY_CONFIRMED") {
        return `<section class="card consult-start">
          <h1>Confirm patient identity</h1>
          <p>Verify ${esc(patient.name)}’s UHID in person before starting the consultation.</p>
          <button class="button" data-start-confirm-identity>Confirm UHID ${esc(patient.uhid)}</button>
          <p role="alert" data-start-identity-error></p>
        </section>`;
      }
      const startError = consultStartErrors[patient.id];
      if (startError) {
        // The backend gates consultation start on verified arrival + identity
        // confirmation. Say so plainly instead of loading forever.
        return `<section class="card consult-start">
          <div class="eyebrow">Consultation workspace</div>
          <h1>Verified arrival required</h1>
          <p class="subtle">${esc(startError)}</p>
          <p class="subtle">To open this workspace: 1) On the Overview, run “Demo check-in (simulated)”. 2) Confirm the patient identity (UHID). 3) Come back here — the consultation will start.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
            <a class="button" href="#/doctor/overview">Go to Overview — Demo check-in →</a>
            <button class="button secondary" type="button" data-consult-start-retry>Try again</button>
          </div>
        </section>`;
      }
      setTimeout(async () => {
        try {
          const recChoice = sessionStorage.getItem("ss-consultation-recording-" + patient.id) || "without-recording";
          await Consultation()?.start(patient);
          await Consultation()?.consent(patient, recChoice === "recording" ? "CONSENT_GRANTED" : "CONSENT_DECLINED");
          delete consultStartErrors[patient.id];
          if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
        } catch (err) {
          consultStartErrors[patient.id] = err?.message || "The consultation could not be started.";
          if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
        }
      }, 0);
      return `<div class="loading">Preparing consultation workspace…</div>`;
    }
    delete consultStartErrors[patient.id];

    hydrateConsultation(patient, c);

    // Lazy load prescription and AI draft if needed
    // Lazy load prescription and AI draft if needed (ensuring consultation ID match)
    const rx = Prescription()?.get(patient.id);
    const rxConsultId = rx?.consultation_id || rx?.consultationId;
    if (!rx || (c && rxConsultId && rxConsultId !== c.id)) {
      setTimeout(async () => {
        try {
          await Prescription()?.load(patient);
          if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
        } catch (_) {}
      }, 0);
    }

    const ai = AIDraft()?.get(patient.id);
    if (ai === undefined || (ai && ai.consultation_id && c && ai.consultation_id !== c.id)) {
      setTimeout(async () => {
        try {
          await AIDraft()?.load(patient, window.SehatSaathiAppRerender);
        } catch (_) {}
      }, 0);
    }

    const isCompleted = c.status === "COMPLETED";
    const rxRecord = rx || {};
    const isRxFinalized = rxRecord.status === "FINALIZED";
    const pInfo = getPatient(patient.id);
    const pre = getPreconsultation(patient.id);
    const appointmentToken = D()?.appointments?.find(item => item.patientId === patient.id)?.token || "Not recorded";
    const recon = getReconciliation(patient.id);
    const vitals = getVitals(patient.id);
    const reports = getReports(patient.id);
    const pastVisits = getPastVisits(patient.id);
    const notesData = notesDrafts[patient.id] || {};
    const summaryData = summaryDrafts[patient.id] || {};
    const rec = recordingState[patient.id] || {};
    const ocr = ocrState[patient.id] || {};
    const rxDraft = Prescription()?.getDraft(patient.id) || {
      assessment: rxRecord.clinical_assessment || rxRecord.clinicalAssessment || [],
      investigations: rxRecord.investigations || [],
      instructions: rxRecord.doctor_instructions || rxRecord.doctorInstructions || "",
      pendingMed: {}
    };
    const medicationEdits = rxDraft.medicationEdits || {};
    const displayRxItems = (rxRecord.items || []).map(item => ({ ...item, ...(medicationEdits[item.id] || {}) }));
    const hasPrefilledMedication = displayRxItems.some(item => (Prescription()?.medicationMeta(patient.id, item)?.labels || []).length);
    const hasUnreviewedPrefill = !!Prescription()?.hasUnreviewedPrefilledMedication(patient.id);
    const pendingAssessmentDraft = rxDraft.pendingAssessment || {};
    const assessments = rxDraft.assessment || [];
    const hasAssessment = assessments.length > 0;
    const hasConfirmedSummary = (summaryData.status === "CONFIRMED" || !!c.confirmedClinicalSummary);
    const isReadyToFinalize = hasAssessment && hasConfirmedSummary;
    const presence = readPresenceStatusSync(patient.id);
    const isDevicePresent = !!(presence && presence.present);
    const isIdentityConfirmed = !!(presence && (presence.trust_state === "PATIENT_IDENTITY_CONFIRMED" || presence.dimensions?.patient_identity?.state === "PATIENT_IDENTITY_CONFIRMED"));
    const steps = [
      ["Review story", true],
      ["Identity assurance", isIdentityConfirmed],
      ["Document assessment", hasAssessment],
      ["Doctor attestation", isCompleted]
    ];
    const currentStep = steps.findIndex(([, complete]) => !complete);
    const consultationProgress = `<nav class="consultation-progress" aria-label="Consultation progress">${steps.map(([label, complete], index) =>
      `<span class="${complete ? "is-complete" : index === currentStep ? "is-current" : ""}" ${index === currentStep ? 'aria-current="step"' : ""}>${complete ? "✓" : index === currentStep ? "●" : "○"} ${label}</span>`
    ).join("")}</nav>`;

    // Detect recording status from session state
    const isRecordingMode = (sessionStorage.getItem("ss-consultation-recording-" + patient.id) === "recording");
    const recordingSessionState = sessionStorage.getItem("ss-consultation-recording-state-" + patient.id);
    const isRecordingActive = isRecordingMode && recordingSessionState === "RECORDING_ACTIVE";
    const isRecordingEnded = isRecordingMode && recordingSessionState === "RECORDING_ENDED";

    // Find previous doctor consultation with confirmed summary
    const prevConsultVisit = pastVisits.find(v => v.clinicalSummaryAvailable || (v.summary && v.summary.status === "CONFIRMED") || v.confirmedClinicalSummary);

    // If fully finalized and completed, render official locked medical document
    if (isCompleted && isRxFinalized) {
      return renderFinalizedContinuousView(patient, pInfo, c, rxRecord, summaryData);
    }

    return `
      <div class="continuous-consultation">
        <!-- ========================================== -->
        <!-- SECTION A: PATIENT / VISIT HEADER          -->
        <!-- ========================================== -->
        <header class="consult-top-header">
          <div class="consult-crumbs">
            <a href="#/doctor/overview">Doctor Command Center</a> /
            <a href="#/doctor/queue">OPD Queue</a> /
            <span>${esc(pInfo.name)}</span>
          </div>
          <div class="consult-title-row">
            <div>
              <div class="eyebrow" style="color:var(--teal-deep)">OPD CONSULTATION</div>
              <h1 class="consult-patient-name">${esc(pInfo.name)}</h1>
              <p class="subtle">${esc(pInfo.displayAge ?? pInfo.age ?? "—")} Y / ${esc(pInfo.gender || "Patient")} · UHID ${esc(pInfo.uhid)} · Token ${esc(appointmentToken)}</p>
            </div>
            <div class="consult-badges">
              <span class="tag ${isCompleted ? 'neutral' : 'ok'}">${isCompleted ? 'Completed' : 'In progress'}</span>
              ${summaryData.status === "CONFIRMED" ? '<span class="tag ok">Doctor review saved</span>' : ''}
              ${isIdentityConfirmed ? '<span class="tag ok">Identity Confirmed ✓</span>' : '<span class="tag warn">Identity Check Required ⚠️</span>'}
              ${isRecordingMode && !isCompleted ? '<span class="tag" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca;font-size:11px">● Demo consultation</span>' : ''}
            </div>
          </div>
        </header>
        ${consultationProgress}

        ${!isIdentityConfirmed ? `
          <section class="consult-identity-banner warn" style="background:#fffbeb;border:1.5px solid #f59e0b;border-left:5px solid #d97706;padding:12px 18px;border-radius:8px;margin:0 0 16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
            <div style="display:flex;align-items:center;gap:12px">
              <span style="font-size:20px;line-height:1">⚠️</span>
              <div>
                <div style="display:flex;align-items:center;gap:8px">
                  <strong style="color:#b45309;font-size:13.5px">PATIENT PHYSICAL IDENTITY CHECK REQUIRED</strong>
                  <span class="tag warn" style="font-size:11px;font-weight:750">${isDevicePresent ? "Acoustic Arrival Verified · Identity Unconfirmed" : "Acoustic Check-In Pending"}</span>
                </div>
                <div style="color:#78350f;font-size:12.5px;margin-top:2px">
                  Independent patient physical identity assurance must be confirmed in person (via registered UHID: <b>${esc(pInfo.uhid)}</b>) before finalizing and sealing protected clinical records.
                </div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
              <button type="button" class="button" data-consult-confirm-identity style="background:#047857;border-color:#059669;color:#fff;font-size:13px;padding:8px 16px;border-radius:6px;cursor:pointer;font-weight:700">
                ✓ Confirm Patient Identity (UHID: ${esc(pInfo.uhid)})
              </button>
            </div>
          </section>
        ` : `
          <section class="consult-identity-banner ok" style="background:#f0fdf4;border:1px solid #86efac;border-left:5px solid #16a34a;padding:8px 16px;border-radius:8px;margin:0 0 16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#16a34a"></span>
              <span style="color:#15803d;font-weight:750;font-size:12.5px">PATIENT PHYSICAL IDENTITY CONFIRMED</span>
              <span class="tag ok" style="font-size:11px">In-Person UHID Match: ${esc(pInfo.uhid)}</span>
            </div>
            <span class="subtle" style="font-size:11.5px;color:#166534">Doctor-confirmed identity · Prescription finalization unlocked</span>
          </section>
        `}

        ${isRecordingActive && !isCompleted ? `
          <section class="consult-recording-active-banner" role="region" aria-label="Recording active banner" style="background:#fef2f2;border:1px solid #fca5a5;border-left:5px solid #dc2626;padding:12px 18px;border-radius:8px;margin:0 0 16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
            <div style="display:flex;align-items:center;gap:12px">
              <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,0.25)"></span>
              <div>
                <div style="display:flex;align-items:center;gap:8px">
                  <strong style="color:#b91c1c;font-size:13px;letter-spacing:0.04em">🔴 RECORDING ACTIVE</strong>
                  <span class="recording-live-timer" id="consult-banner-timer" style="font-variant-numeric:tabular-nums;font-weight:700;color:#991b1b;background:#fee2e2;padding:2px 8px;border-radius:4px;font-size:12px">${formatSeconds(rec?.seconds || 0)}</span>
                </div>
                <div style="color:#7f1d1d;font-size:13px;margin-top:2px">Consultation recording is on · Doctor–patient conversation</div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
              <button type="button" class="button" data-stop-and-prefill-consultation style="background:#dc2626;border-color:#b91c1c;color:#fff;font-size:13px;padding:8px 16px;border-radius:6px;cursor:pointer">
                ⏹ Stop recording &amp; end consultation
              </button>
            </div>
          </section>
        ` : ""}

        ${demoSampleByPatient[patient.id]?.autoSaved ? `
          <section class="notice" role="status" style="margin:0 0 16px;border-left:4px solid #0d6aaf;background:#eff8ff;color:#123654;padding:14px 18px;border-radius:0 8px 8px 0">
            <b>✓ Consultation notes pre-filled from recorded doctor–patient conversation.</b>
            <span style="display:block;margin-top:4px">Draft documentation prepared from consultation recording. Doctor review and clinical interpretation required before completion.</span>
            <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
              <span class="tag neutral" style="font-size:11px;font-weight:600">From consultation recording</span>
              <span class="tag warn" style="font-size:11px;font-weight:600">Conversation-derived · Doctor review required</span>
            </div>
          </section>
        ` : ""}


        <!-- ========================================== -->
        <section class="consult-section-card brief-card" id="section-history" style="border-left:4px solid var(--sutra-brand)">
          <div class="section-title-wrap">
            <div>
              <div class="eyebrow" style="color:var(--sutra-brand)">PATIENT-CONFIRMED INFORMATION</div>
              <h2>Today's Starting Point</h2>
              <p class="subtle">Confirmed patient-reported intake · Not a clinical assessment.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <a href="#/doctor/patients/${esc(patient.id)}/clinical-story" class="button secondary small" style="font-size:12px;padding:5px 12px">View Clinical Story →</a>
              <a href="#/doctor/patients/${esc(patient.id)}/health-pulse" class="button secondary small" style="font-size:12px;padding:5px 12px">View Health Telemetry →</a>
            </div>
          </div>
          <div class="patient-confirmed-card" style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:14px 18px;margin-bottom:16px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <span class="eyebrow" style="color:#166534">CHIEF CONCERN</span>
              <span class="tag ok" style="font-size:11px">Patient-confirmed · Pre-consultation</span>
            </div>
            <div style="font-size:16px;font-weight:700;color:var(--sutra-navy);line-height:1.4">“${esc(pre?.concern || "No confirmed pre-consultation record")}”</div>
            <small class="subtle" style="display:block;margin-top:4px">Source: Patient pre-consultation · Confirmed in Sehat Sankalan</small>
          </div>

          <div style="margin-top:16px;padding-top:14px;border-top:1px solid #e2ece9">
            <div class="eyebrow" style="color:#086f69">SYSTEM-STRUCTURED INFORMATION</div>
            <h3 style="font-size:15px;margin:3px 0 10px;color:var(--sutra-navy)">Existing longitudinal records &amp; vitals</h3>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px">
              <div>
                <h4>Conditions on file</h4>
                ${(patient.chronicConditions||[]).length ? patient.chronicConditions.map(x=>`<div class="list-row"><b>${esc(x)}</b><span class="tag neutral">System structured</span></div>`).join("") : `<p class="subtle">No chronic condition recorded.</p>`}
                <h4>Allergies</h4>
                ${(patient.allergies||[]).length ? patient.allergies.map(x=>`<div class="list-row"><b>${esc(typeof x === "string" ? x : x.name || "Allergy record")}</b><span class="tag neutral">System structured</span></div>`).join("") : `<p class="subtle">No allergy record on file.</p>`}
              </div>
              <div>
                <h4>Medicines on record</h4>
                ${[...new Map((D()?.medicationAssertions||[]).filter(m=>m.patientId===patient.id && ["CURRENT","NEEDS_VERIFICATION","PATIENT_REPORTED"].includes(m.status)).map(m=>[(m.canonicalName || m.originalWording).toLowerCase(),m])).values()].map(m=>`<div class="list-row"><span><b>${esc(m.originalWording||m.canonicalName||"Medicine")}</b><small class="meta">${esc(recordLabel(m.verificationStatus||m.status))}</small></span><span class="tag neutral">System structured</span></div>`).join("")||`<p class="subtle">No current medicine recorded.</p>`}
                <h4>Recent vitals &amp; reports</h4>
                ${vitals.slice(0,2).map(v=>`<div class="list-row"><span>${esc(v.type)}: <b>${esc(v.value)} ${esc(v.unit||"")}</b></span><span class="tag neutral">System structured</span></div>`).join("")}
                ${reports.slice(0,2).map(r=>`<div class="list-row"><span>${esc(r.observations?.[0]?.test||r.reportType)}</span><span class="tag neutral">System structured</span></div>`).join("")}
              </div>
            </div>
          </div>
        </section>
        <!-- SECTION C: CONSULTATION ENCOUNTER & VOICE  -->
        <!-- ========================================== -->
        <section class="consult-section-card" id="section-consultation">
          <div class="section-title-wrap">
            <div>
              <div class="eyebrow" style="color:var(--sutra-brand)">DOCTOR ASSESSMENT</div>
              <h2>Doctor notes</h2>
              <p class="subtle">Doctor-authored clinical notes · Not an automated diagnosis.</p>
            </div>
            <span class="tag warn" style="font-size:11px;font-weight:750">Doctor review required</span>
          </div>
            <p class="subtle">Capture the patient story and your examination findings.</p>
          </div>

          <details class="consult-recording-disclosure">
            <summary>Optional: Record a real consultation</summary>

          <!-- Consent Gate -->
          <div class="consult-consent-block">
            ${c.consent === "CONSENT_PENDING" && !isCompleted ? `
              <div class="consent-interactive-box">
                <div class="consent-info">
                  <strong>Patient Recording Preference Gate</strong>
                  <p>Recording starts only after consent and a doctor presses Start. The doctor must stop it and choose Transcribe. Audio is sent to the configured transcription provider; the transcript is saved to this consultation, while the app keeps raw audio only in browser memory. Provider processing may be external. You can decline and continue with manual notes.</p>
                </div>
                <div class="consent-btn-group">
                  <button type="button" class="button" data-bc-consent="CONSENT_GRANTED">🎙️ Patient Consents to Voice Recording</button>
                  <button type="button" class="button secondary" data-bc-consent="CONSENT_DECLINED">📝 Continue Without Recording</button>
                </div>
              </div>
            ` : c.consent === "CONSENT_GRANTED" ? `
              <div class="consent-status-box granted">
                <span class="consent-icon">🎙️</span>
                <div>
                  <b>Recording consent granted:</b> Patient consented to consultation audio recording. Real-time audio capture and speech-to-text transcription enabled.
                </div>
              </div>
            ` : `
              <div class="consent-status-box declined">
                <span class="consent-icon">📝</span>
                <div>
                  <b>Continuing without recording:</b> Patient declined audio recording. Doctor-authored clinical notes mode active.
                </div>
              </div>
            `}
          </div>

          <!-- Audio Recording Panel (if CONSENT_GRANTED) -->
          ${c.consent === "CONSENT_GRANTED" ? renderVoiceRecordingPanel(patient, c, rec, isCompleted) : ""}
          </details>

          <details class="doctor-secondary-detail doctor-ocr-detail">
            <summary>Add a report or attachment</summary>
            ${renderConsultationOCRPanel(patient, ocr, isCompleted)}
          </details>

          <!-- Focused note entry; less-used fields stay out of the primary path. -->
          <div class="structured-notes-grid" style="margin-top:16px">
            <div class="form-group">
              <label class="clinical-label" for="rx-note-history">Symptoms &amp; relevant history ${notesData.prefilled ? `<span class="tag neutral" style="font-size:10px;margin-left:6px">${demoSampleByPatient[patient.id]?.filled ? 'Conversation-derived · Demo' : 'Source: Patient pre-consultation'}</span>` : ''}</label>
              <textarea id="rx-note-history" class="clinical-textarea text-input" rows="3" ${isCompleted ? 'readonly' : ''} placeholder="When it started, what makes it better or worse, and key history...">${esc(notesData.historyNotes)}</textarea>
            </div>

            <details class="doctor-extra-notes">
              <summary>More clinical details</summary>
              <div class="form-group">
                <label class="clinical-label" for="rx-note-concern">Chief concern discussed ${notesData.prefilled ? `<span class="tag ${demoSampleByPatient[patient.id]?.filled ? 'neutral' : 'ok'}" style="font-size:10px;margin-left:6px">${demoSampleByPatient[patient.id]?.filled ? 'From consultation recording' : 'Patient-confirmed · Pre-consultation'}</span>` : ''}</label>
                <input id="rx-note-concern" class="clinical-input text-input" value="${esc(notesData.chiefConcern)}" ${isCompleted ? 'readonly' : ''} placeholder="Chief concern as discussed in OPD...">
              </div>
              <div class="form-group">
                <label class="clinical-label" for="rx-note-findings">Examination findings</label>
                <textarea id="rx-note-findings" class="clinical-textarea text-input" rows="2" ${isCompleted ? 'readonly' : ''} placeholder="Add findings from today’s examination...">${esc(notesData.relevantFindings)}</textarea>
              </div>
              <div class="form-group">
                <label class="clinical-label" for="rx-note-observations">Other notes</label>
                <textarea id="rx-note-observations" class="clinical-textarea text-input" rows="2" ${isCompleted ? 'readonly' : ''} placeholder="Anything else to remember for this visit...">${esc(notesData.additionalObservations)}</textarea>
              </div>
            </details>
          </div>
        </section>

        <!-- ========================================== -->
        <!-- SECTION D: AI CLINICAL DRAFT               -->
        <!-- ========================================== -->
        <section class="consult-section-card ai-draft-section" id="section-ai-draft">
          <div class="section-title-wrap">
            <div class="eyebrow">OPTIONAL · AI DRAFT</div>
            <h2>AI-organized context</h2>
            <p class="subtle">AI organizes available information. The doctor makes every clinical decision.</p>
          </div>

          ${renderAIDraftBlock(patient, ai, isCompleted)}
        </section>

        <!-- ========================================== -->
        <!-- SECTION E: DOCTOR-REVIEWED CLINICAL SUMMARY-->
        <!-- ========================================== -->
        <!-- ========================================== -->
        <!-- SECTION E: CLINICAL VALIDATION & SUMMARY   -->
        <!-- ========================================== -->
        <section class="consult-section-card doctor-summary-section" id="section-doctor-summary">
          <div class="section-title-wrap">
            <div class="eyebrow">DOCTOR REVIEW</div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2>Clinical summary</h2>
              <span class="tag warn" style="font-size:11px;font-weight:750">DOCTOR REVIEW REQUIRED</span>
            </div>
            <p class="subtle">Review the source story, then document and confirm your own clinical synthesis before finalization.</p>
          </div>

          <div style="background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; padding:12px 14px; margin-bottom:16px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px">
            <div style="font-size:12.5px; color:#0369a1; line-height:1.5">
              <b>Review before saving:</b> Edit this summary to match today’s encounter. Add an assessment before completing the visit.
            </div>
            <div>
              <span id="summary-badge-indicator" class="tag ${hasConfirmedSummary && hasAssessment ? 'ok' : 'warn'}" style="font-size:11px; font-weight:750">
                ${hasConfirmedSummary && hasAssessment ? '✓ DOCTOR REVIEW SAVED' : (!hasAssessment ? '⚠️ CLINICAL ASSESSMENT REQUIRED' : 'REVIEWABLE DRAFT (UNSAVED)')}
              </span>
            </div>
          </div>

          <div class="doctor-summary-editor">
            <div class="form-group">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <label class="clinical-label" for="rx-summary-text">Summary for the medical record</label>
                ${!isCompleted ? `
                  <button type="button" class="button secondary small" data-adopt-ai-draft title="Copy synthesized points from AI draft above">
                    📋 Adopt from AI Draft
                  </button>
                ` : ''}
              </div>
              <textarea id="rx-summary-text" class="clinical-textarea text-input" rows="4" ${isCompleted ? 'readonly' : ''} placeholder="Summarize the story and what you assessed. Review before saving...">${esc(summaryData.summary)}</textarea>
              <div id="summary-save-error" class="field-validation" role="alert" aria-live="polite" style="display:none;color:#991b1b;font-size:13px;font-weight:650;margin-top:6px"></div>
            </div>

            <!-- Factual History Points with Provenance -->
            <div class="provenance-points-box">
              <div class="provenance-title">
                <b>Validated Clinical History Points & Provenance</b>
                <span class="subtle">Clear data origin preserved for medical transparency</span>
              </div>
              <div class="provenance-list" id="provenance-points-list">
                ${(summaryData.historyPoints || []).map((pt, idx) => `
                  <div class="provenance-item">
                    <span class="provenance-tag ${getProvenanceClass(pt.provenance)}">${esc(pt.provenance)}</span>
                    <span class="provenance-text">${esc(pt.text)}</span>
                    ${!isCompleted ? `<button type="button" class="icon-btn remove-btn" data-remove-point="${idx}" title="Remove point">✕</button>` : ''}
                  </div>
                `).join("")}
              </div>

              ${!isCompleted ? `
                <form class="add-point-form" data-add-provenance-form>
                  <select name="provenance" class="clinical-select text-input">
                    <option value="DOCTOR_AUTHORED">DOCTOR_AUTHORED</option>
                    <option value="DOCTOR_REVIEWED">DOCTOR_REVIEWED</option>
                    <option value="PATIENT_REPORTED">PATIENT_REPORTED</option>
                    <option value="EXISTING_RECORD">EXISTING_RECORD</option>
                    <option value="AI_DRAFT">AI_DRAFT</option>
                  </select>
                  <input name="text" required placeholder="Add specific validated clinical observation..." class="clinical-input text-input">
                  <button type="submit" class="button secondary small">+ Add Point</button>
                </form>
              ` : ''}
            </div>

            <div class="form-group" style="margin-top:14px">
              <label class="clinical-label" for="rx-summary-obs">Doctor Clinical Observations & Rationale</label>
              <textarea id="rx-summary-obs" class="clinical-textarea text-input" rows="3" ${isCompleted ? 'readonly' : ''} placeholder="Doctor's clinical rationale for follow-up and management plan...">${esc(summaryData.doctorObservations)}</textarea>
            </div>

            <!-- Auto-saved clinical review status -->
            ${!isCompleted ? `
              <div class="summary-actions" style="margin-top:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
                <span id="summary-status-msg" class="action-feedback">
                  ${hasConfirmedSummary && hasAssessment
                    ? `<span class="tag ok" style="font-size:12px;font-weight:750">✓ Doctor review saved</span>`
                    : (!hasAssessment
                      ? `<span class="tag warn" style="font-size:12px;font-weight:700">⚠️ Clinical Assessment missing — required before final attestation</span>`
                      : `<span class="tag neutral" style="font-size:12px">Draft auto-saved · final attestation will confirm this summary</span>`)}
                </span>
              </div>
              <div id="summary-inline-error" class="alert-box" style="display:none; background:#fef2f2; border:1.5px solid #ef4444; color:#991b1b; padding:10px 14px; border-radius:6px; font-size:13px; font-weight:600; margin-top:12px;"></div>
            ` : `
              <div style="margin-top:12px">
                <span class="tag ok">✓ Confirmed clinical summary sealed in permanent medical record</span>
              </div>
            `}
          </div>
        </section>

        <!-- ========================================== -->
        <!-- SECTION F: CLINICAL ASSESSMENT             -->
        <!-- ========================================== -->
        <section class="consult-section-card" id="section-clinical-assessment">
          <div class="section-title-wrap">
            <div class="eyebrow" style="color:var(--sutra-brand)">DOCTOR ASSESSMENT</div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2>Assessment</h2>
              <span class="tag warn" style="font-size:11px;font-weight:750">REQUIRED BEFORE COMPLETION</span>
            </div>
            <p class="subtle">Enter the problems you assessed. Required before completion; AI suggestions never become diagnoses automatically.</p>
          </div>

          <!-- Clear Inline Validation Message next to Clinical Assessment Field -->
          <div id="assessment-inline-validation" class="clinical-inline-validation" style="margin:12px 0;">
            ${!hasAssessment ? `
              <div class="alert-box" style="background:#fff7ed; border:1.5px solid #f97316; color:#9a3412; padding:10px 14px; border-radius:6px; font-size:13px; font-weight:600; display:flex; align-items:center; gap:8px;">
                <span style="font-size:16px">⚠️</span>
                <span><b>Clinical Assessment Required:</b> At least one clinical diagnosis or problem is mandatory before saving doctor review and finalization. Select a condition above or enter below.</span>
              </div>
            ` : `
              <div style="background:#f0fdf4; border:1.5px solid #22c55e; color:#15803d; padding:8px 12px; border-radius:6px; font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:8px;">
                <span style="font-size:15px">✓</span>
                <span><b>Clinical Assessment Documented:</b> ${assessments.length} condition(s) recorded and ready for attestation.</span>
              </div>
            `}
          </div>

          ${!isCompleted ? `
            <!-- Quick Assessment Chips -->
            <div class="rx-quick-chips">
              <span class="quick-label">Common assessments:</span>
              ${(Prescription()?.QUICK_ASSESSMENTS || []).map((item, idx) => `
                <button type="button" class="chip-btn" data-rx-add-chip-assessment="${idx}">
                  + ${esc((item?.title || "").split("—")[0].trim())}
                </button>
              `).join("")}
            </div>
          ` : ''}

          <!-- Active Assessment List -->
          <div class="rx-assessment-list">
            ${assessments.length ? assessments.map((item, idx) => `
              <div class="rx-list-item">
                <div class="rx-item-bullet">🩺</div>
                <div class="rx-item-body">
                  <b>${esc(item.title || "Clinical problem")}</b>
                  ${item.notes ? `<div class="meta">${esc(item.notes)}</div>` : ""}
                </div>
                ${!isCompleted ? `<button type="button" class="icon-btn remove-btn" data-rx-remove-assessment="${idx}" title="Remove assessment">✕</button>` : ''}
              </div>
            `).join("") : `<p class="subtle empty-state">No clinical assessment added yet. Choose a condition above or enter below.</p>`}
          </div>

          ${!isCompleted ? `
            <!-- Add Custom Assessment Form -->
            <form class="rx-inline-form" data-rx-add-assessment-form>
              <input id="rx-assessment-title-input" name="title" value="${esc(pendingAssessmentDraft.title || "")}" required placeholder="Diagnosis / Condition * (e.g., Type 2 Diabetes Mellitus — uncontrolled)" class="clinical-input flex-grow">
              <input name="notes" value="${esc(pendingAssessmentDraft.notes || "")}" placeholder="Clinical staging / notes (optional)" class="clinical-input flex-grow">
              <button type="submit" class="button secondary small">+ Add Assessment</button>
            </form>
          ` : ''}
        </section>

        <!-- ========================================== -->
        <!-- SECTION G: MEDICINES (PRESCRIPTION)        -->
        <!-- ========================================== -->
        <section class="consult-section-card" id="section-prescription">
          <div class="section-title-wrap">
            <div class="eyebrow">MEDICINES</div>
            <h2>Medication orders</h2>
            <p class="subtle">Doctor-authored medication orders. Review and save your clinical decisions.</p>
          </div>

          ${hasPrefilledMedication ? `<p class="subtle" style="margin:0 0 10px"><span class="tag neutral">Prefilled from consultation</span> <b>Doctor review required.</b> These are editable draft rows, not authorized prescriptions.</p>` : ''}
          ${hasUnreviewedPrefill ? `<div class="clinical-inline-alert" id="rx-prefill-review-status"><b>Medication check required</b><span>Review the prefilled medicine details before attestation. No separate save is needed.</span></div>` : ''}

          ${!isCompleted ? `
            <!-- Quick Medicine Prefill Chips -->
            <div class="rx-quick-chips">
              <span class="quick-label">Quick prefill:</span>
              ${(Prescription()?.QUICK_MEDICINES || []).map((m, idx) => `
                <button type="button" class="chip-btn" data-rx-prefill-med="${idx}">${esc(m.label)}</button>
              `).join("")}
            </div>
          ` : ''}

          <!-- Prescribed Medicines Table -->
          <div class="table-wrap rx-items-table-wrap">
            <table class="rx-table">
              <thead>
                <tr>
                  <th>Medicine & Strength</th>
                  <th>Dose</th>
                  <th>Frequency</th>
                  <th>Route</th>
                  <th>Duration</th>
                  <th>Instructions</th>
                  <th>Qty</th>
                  ${!isCompleted ? '<th>Action</th>' : ''}
                </tr>
              </thead>
              <tbody>
                ${displayRxItems.length ? displayRxItems.map(item => {
                  const medMeta = Prescription()?.medicationMeta(patient.id, item) || {};
                  const provenance = (medMeta.labels || []).join(" · ") || "Source not recorded";
                  return `
                  <tr>
                    <td><input class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="medicine" required aria-label="Medicine" value="${esc(item.medicine || "")}" ${isCompleted ? "readonly" : ""}><input class="rx-row-edit rx-row-subfield" form="rx-edit-${esc(item.id)}" name="strength" aria-label="Strength" value="${esc(item.strength || "")}" placeholder="Strength" ${isCompleted ? "readonly" : ""}><small class="meta">${esc(provenance)}${medMeta.doctorEdited ? " · Doctor-edited" : ""}${medMeta.labels?.length && !medMeta.doctorReviewed ? " · Check before attestation" : medMeta.doctorReviewed ? " · Doctor-reviewed" : ""}</small></td>
                    <td><input class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="dose" aria-label="Dose" value="${esc(item.dose || "")}" ${isCompleted ? "readonly" : ""}></td>
                    <td><input class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="frequency" aria-label="Frequency" value="${esc(item.frequency || "")}" ${isCompleted ? "readonly" : ""}></td>
                    <td><select class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="route" aria-label="Route" ${isCompleted ? "disabled" : ""}>
                      ${!['Oral','Sublingual','Subcutaneous','Inhalation','Topical','Intramuscular','Intravenous'].includes(item.route || "") ? `<option value="${esc(item.route || "Not recorded")}" selected>${esc(item.route || "Not recorded")}</option>` : ""}
                      ${['Oral','Sublingual','Subcutaneous','Inhalation','Topical','Intramuscular','Intravenous'].map(route => `<option value="${route}" ${item.route === route ? "selected" : ""}>${route}</option>`).join("")}
                    </select></td>
                    <td><input class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="duration" aria-label="Duration" value="${esc(item.duration || "")}" ${isCompleted ? "readonly" : ""}></td>
                    <td><input class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="instructions" aria-label="Instructions" value="${esc(item.instructions || "")}" ${isCompleted ? "readonly" : ""}></td>
                    <td><input class="rx-row-edit" form="rx-edit-${esc(item.id)}" name="quantity" aria-label="Quantity" value="${esc(item.quantity || "")}" ${isCompleted ? "readonly" : ""}></td>
                    ${!isCompleted ? `<td><form id="rx-edit-${esc(item.id)}" data-rx-edit-item="${esc(item.id)}"><button type="submit" class="button secondary small">Apply edit</button></form><button type="button" class="icon-btn remove-btn" data-rx-remove-item="${esc(item.id)}" title="Remove medicine">✕</button></td>` : ''}
                  </tr>
                `}).join("") : `
                  <tr>
                    <td colspan="${!isCompleted ? 8 : 7}" class="empty-state">No medications prescribed yet. Enter medicine below.</td>
                  </tr>
                `}
              </tbody>
            </table>
          </div>

          ${!isCompleted ? `
            <!-- Add Medication Form -->
            <form class="rx-med-form clinical-rx-form-card" data-rx-add-med-form>
              <div class="clinical-rx-form-title">➕ Prescribe Medication</div>
              <div class="clinical-rx-grid">
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-medicine">Medicine Name *</label>
                  <input id="rx-input-medicine" class="clinical-input" name="medicine" list="rx-medicine-suggestions" required placeholder="Search medicine or type name">
                  <datalist id="rx-medicine-suggestions">${(Prescription()?.QUICK_MEDICINES || []).map(item => `<option value="${esc(item.medicine)}">${esc(item.strength || "")}</option>`).join("")}</datalist>
                </div>
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-strength">Strength / Formulation</label>
                  <input id="rx-input-strength" class="clinical-input" name="strength" placeholder="e.g. 500 mg">
                </div>
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-dose">Dose</label>
                  <input id="rx-input-dose" class="clinical-input" name="dose" value="" placeholder="1 tablet">
                </div>
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-route">Route</label>
                  <select id="rx-input-route" class="clinical-select" name="route">
                    <option value="Oral">Oral</option>
                    <option value="Sublingual">Sublingual</option>
                    <option value="Subcutaneous">Subcutaneous</option>
                    <option value="Inhalation">Inhalation</option>
                    <option value="Topical">Topical</option>
                  </select>
                </div>
              </div>
              <div class="clinical-rx-grid-secondary">
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-frequency">Frequency</label>
                  <input id="rx-input-frequency" class="clinical-input" name="frequency" value="" placeholder="e.g. Twice daily">
                </div>
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-duration">Duration</label>
                  <input id="rx-input-duration" class="clinical-input" name="duration" value="" placeholder="e.g. 30 days">
                </div>
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-quantity">Quantity</label>
                  <input id="rx-input-quantity" class="clinical-input" name="quantity" value="" placeholder="e.g. 60 tablets">
                </div>
                <div class="form-group">
                  <label class="clinical-label" for="rx-input-instructions">Special Instructions</label>
                  <input id="rx-input-instructions" class="clinical-input" name="instructions" value="" placeholder="e.g. After meals">
                </div>
              </div>
              <div class="clinical-rx-submit-wrap">
                <button type="submit" class="button" disabled>+ Add Prescription Item</button>
              </div>
            </form>
          ` : ''}
        </section>

        <!-- ========================================== -->
        <!-- SECTION H: INVESTIGATIONS / LAB TESTS      -->
        <!-- ========================================== -->
        <section class="consult-section-card" id="section-investigations">
          <div class="section-title-wrap">
            <div class="eyebrow">TESTS</div>
            <h2>Investigations</h2>
            <p class="subtle">Doctor-authored diagnostic orders. AI does not order tests autonomously.</p>
          </div>

          ${!isCompleted ? `
            <!-- Quick Lab Chips -->
            <div class="rx-quick-chips">
              <span class="quick-label">Quick lab orders:</span>
              ${(Prescription()?.QUICK_INVESTIGATIONS || []).map((item, idx) => `
                <button type="button" class="chip-btn" data-rx-add-chip-inv="${idx}">
                  + ${esc((item?.name || "").split("(")[0].trim())}
                </button>
              `).join("")}
            </div>
          ` : ''}

          <!-- Ordered Investigations List -->
          <div class="rx-inv-list">
            ${(rxDraft.investigations || []).length ? (rxDraft.investigations || []).map((item, idx) => `
              <div class="rx-list-item">
                <div class="rx-item-bullet">🧪</div>
                <div class="rx-item-body">
                  <b>${esc(item.name || "Diagnostic test")}</b>
                  ${item.notes ? `<div class="meta">${esc(item.notes)}</div>` : ""}
                </div>
                ${!isCompleted ? `<button type="button" class="icon-btn remove-btn" data-rx-remove-inv="${idx}" title="Remove investigation">✕</button>` : ''}
              </div>
            `).join("") : `<p class="subtle empty-state">No investigations ordered. Select a test above or enter below.</p>`}
          </div>

          ${!isCompleted ? `
            <!-- Add Custom Investigation Form -->
            <form class="rx-inline-form" data-rx-add-inv-form>
              <input name="name" required placeholder="Test Name (e.g., HbA1c, Fasting Blood Sugar, Lipid Profile)" class="clinical-input flex-grow">
              <input name="notes" placeholder="Clinical indication / reason (optional)" class="clinical-input flex-grow">
              <button type="submit" class="button secondary small">+ Add Lab Order</button>
            </form>
          ` : ''}
        </section>

        <!-- ========================================== -->
        <!-- SECTION I: DOCTOR INSTRUCTIONS             -->
        <!-- ========================================== -->
        <section class="consult-section-card" id="section-followup">
          <div class="section-title-wrap">
            <div class="eyebrow">PATIENT GUIDANCE</div>
            <h2>Advice &amp; follow-up</h2>
            <p class="subtle">Record the instructions, follow-up and precautions you have discussed with the patient.</p>
          </div>

          <div class="form-group">
            <label class="clinical-label" for="rx-instructions-input">Clinical Advice, Lifestyle Precautions & Follow-up Instructions</label>
            <textarea id="rx-instructions-input" class="clinical-textarea text-input" rows="7" ${isCompleted ? 'readonly' : ''} placeholder="Doctor instructions, dietary advice, monitoring schedule, follow-up timeline...">${esc(rxDraft.instructions)}</textarea>
          </div>
        </section>

        <!-- ========================================== -->
        <!-- SECTION J: FINAL REVIEW & SYNTHESIS        -->
        <!-- ========================================== -->
        <section class="consult-section-card review-section" id="section-review">
          <div class="section-title-wrap">
            <div class="eyebrow" style="color:var(--sutra-brand)">DOCTOR ATTESTATION</div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2>Doctor review &amp; attestation</h2>
              <span class="tag ${isCompleted ? 'ok' : 'neutral'}" style="font-size:11px;font-weight:750">${isCompleted ? 'Doctor attested' : 'Doctor attestation required'}</span>
            </div>
            <p class="subtle">Confirm that clinical assessment, medicines, investigations, and instructions are accurate before finalization.</p>
          </div>

          <div class="final-review-grid">
            <div class="review-box" style="${!hasAssessment ? 'border:1.5px solid #ef4444; background:#fef2f2;' : ''}">
              <div class="review-label" style="display:flex; justify-content:space-between; align-items:center">
                <span>CLINICAL ASSESSMENT</span>
                <span class="tag ${hasAssessment ? 'ok' : 'warn'}" style="font-size:10px; font-weight:750">${hasAssessment ? 'DOCUMENTED ✓' : 'MANDATORY'}</span>
              </div>
              <div class="review-val">
                ${hasAssessment ? (assessments).map((a, i) => `<div>${i + 1}. <b>${esc(a.title)}</b></div>`).join("") : '<span class="tag warn" style="font-size:12px; font-weight:750; color:#991b1b; background:#fee2e2; border:1px solid #fca5a5; display:inline-block; margin-top:4px">⚠️ Clinical Assessment missing — required before finalization</span>'}
              </div>
            </div>

            <div class="review-box">
              <div class="review-label" style="display:flex; justify-content:space-between; align-items:center">
                <span>PRESCRIBED MEDICINES</span>
                <span class="subtle" style="font-size:10px">OPTIONAL</span>
              </div>
              <div class="review-val">
                ${displayRxItems.length ? displayRxItems.map((m, i) => `<div>${i + 1}. <b>${esc(m.medicine)}</b> ${esc(m.strength || "")} (${esc(m.frequency)})</div>`).join("") : '<span class="subtle">No medicines added (optional)</span>'}
              </div>
            </div>

            <div class="review-box">
              <div class="review-label" style="display:flex; justify-content:space-between; align-items:center">
                <span>DIAGNOSTIC ORDERS</span>
                <span class="subtle" style="font-size:10px">OPTIONAL</span>
              </div>
              <div class="review-val">
                ${(rxDraft.investigations || []).length ? (rxDraft.investigations || []).map((inv, i) => `<div>${i + 1}. ${esc(inv.name)}</div>`).join("") : '<span class="subtle">No tests ordered (optional)</span>'}
              </div>
            </div>

            <div class="review-box">
              <div class="review-label" style="display:flex; justify-content:space-between; align-items:center">
                <span>DOCTOR-REVIEWED SUMMARY</span>
                <span class="tag ${hasConfirmedSummary ? 'ok' : 'warn'}" style="font-size:10px; font-weight:750">${hasConfirmedSummary ? 'SAVED ✓' : 'AUTO-SAVED DRAFT'}</span>
              </div>
              <div class="review-val">
                ${hasConfirmedSummary ? `<span class="tag ok" style="font-size:11px; font-weight:750">✓ Saved in SQLite</span>` : `<span class="tag neutral" style="font-size:11px">AUTO-SAVED DRAFT</span>`}
              </div>
            </div>

            <div class="review-box" style="${!isIdentityConfirmed ? 'border:1.5px solid #ef4444; background:#fef2f2;' : ''}">
              <div class="review-label" style="display:flex; justify-content:space-between; align-items:center">
                <span>IDENTITY ASSURANCE</span>
                <span class="tag ${isIdentityConfirmed ? 'ok' : 'warn'}" style="font-size:10px; font-weight:750">${isIdentityConfirmed ? 'CONFIRMED ✓' : 'REQUIRED'}</span>
              </div>
              <div class="review-val">
                ${isIdentityConfirmed ? `<span class="tag ok" style="font-size:11px; font-weight:750">✓ UHID ${esc(pInfo.uhid)} verified</span>` : `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px"><span class="tag warn" style="font-size:11px; font-weight:750">⚠️ In-person check required</span><button type="button" class="button small" data-consult-confirm-identity style="background:#047857;color:#fff;font-size:11px;padding:3px 8px;border-radius:4px;border:none;cursor:pointer">Confirm UHID</button></div>`}
              </div>
            </div>
          </div>

          <div class="review-attestation-notice">
            <span class="notice-icon">✓</span>
            <div>
              <b>Doctor review required:</b> Review the summary and orders, then explicitly attest in the finalization dialog. This record remains a draft until approved.
            </div>
          </div>
        </section>

        <!-- ========================================== -->
        <!-- SECTION K: FINALIZE CONSULTATION & RX      -->
        <!-- ========================================== -->
        ${!isCompleted ? `
          <section class="consult-actions-bar" style="gap:14px">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px">
              <div class="actions-summary-info">
                <b>${demoSampleByPatient[patient.id]?.autoSaved ? "Auto-saved consultation draft" : "Consultation draft"}</b>
                <span>${assessments.length} assessment(s) · ${(rxRecord.items || []).length} medicine(s) · ${(rxDraft.investigations || []).length} test(s)</span>
                <span id="finalize-review-status-pill" class="tag ${hasAssessment ? 'ok' : 'warn'}" style="margin-left:8px; font-size:11px; font-weight:750">${hasAssessment ? 'Ready for review' : 'Assessment required'}</span>
              </div>
              <div class="actions-btn-cluster">
                <button type="button" class="button primary finalize-btn" data-trigger-continuous-finalize>
                  Review &amp; attest →
                </button>
              </div>
            </div>
          </section>
        ` : `
          <section class="consult-actions-bar finalized-bar">
            <span class="tag ok">✓ CONSULTATION COMPLETED & PRESCRIPTION SEALED</span>
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
              <a class="button primary" href="#/doctor/lab-pharmacy/${esc(patient.id)}/${esc(c.id)}">Proceed to Lab &amp; Pharmacist →</a>
              <a class="button" href="#/doctor/records/${esc(pInfo.id)}/timeline">View in Patient Timeline →</a>
              <button type="button" class="button secondary" data-bc-start>Start New Consultation for Today's OPD →</button>
            </div>
          </section>
        `}

        <!-- Finalize Confirmation Modal -->
        <div class="modal-overlay" id="continuous-finalize-modal" style="display:none">
          <div class="modal-card">
            <div class="modal-header">
              <h3>Clinical review</h3>
              <button type="button" class="icon-btn" data-modal-close>✕</button>
            </div>
            <div class="modal-body">
              <p>Review the visit record for <b>${esc(pInfo.name)}</b> (UHID: ${esc(pInfo.uhid)}) before authorizing finalization.</p>
              <div class="modal-checklist">
                <div>
                  ${hasAssessment ? `
                    <span style="color:var(--ok, #16a34a); font-weight:700">✓ <b>Clinical Assessment:</b> ${assessments.length} condition(s) documented</span>
                  ` : `
                    <span style="color:#ef4444; font-weight:700">❌ <b>Clinical Assessment:</b> Missing (MANDATORY before finalization)</span>
                  `}
                </div>
                <div>
                  ${hasConfirmedSummary ? `
                    <span style="color:var(--ok, #16a34a); font-weight:700">✓ <b>Doctor-Reviewed Clinical Summary:</b> Saved &amp; confirmed in backend SQLite</span>
                  ` : `
                    <span style="color:var(--warn, #d97706); font-weight:700">✓ <b>Clinical Summary:</b> Auto-saved draft</span>
                    <span class="subtle" style="display:block;font-size:12px;margin-top:2px">Your explicit attestation will confirm it before the medical record is sealed.</span>
                  `}
                </div>
                <div id="modal-checklist-identity-item">
                  ${isIdentityConfirmed ? `
                    <span style="color:var(--ok, #16a34a); font-weight:700">✓ <b>Patient Physical Identity Assurance:</b> Confirmed via UHID (${esc(pInfo.uhid)})</span>
                  ` : `
                    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:8px 10px;margin:3px 0">
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                        <div>
                          <span style="color:#b45309; font-weight:700">⚠️ <b>Patient Physical Identity Assurance:</b> In-person check required</span>
                          <div class="subtle" style="font-size:11.5px;margin-top:2px">Independent in-person verification required before sealing medical record.</div>
                        </div>
                        <button type="button" class="button small" data-modal-confirm-identity style="background:#047857;color:#fff;font-size:11.5px;padding:5px 12px;border-radius:5px;border:none;cursor:pointer;font-weight:700">
                          Confirm Identity (UHID: ${esc(pInfo.uhid)})
                        </button>
                      </div>
                    </div>
                  `}
                </div>
                <div>✓ <b>Prescription:</b> ${(rxRecord.items || []).length ? `${(rxRecord.items || []).length} medicine(s) ordered` : 'No medicines prescribed (optional)'}</div>
                <div>✓ <b>Investigations:</b> ${(rxDraft.investigations || []).length ? `${(rxDraft.investigations || []).length} test(s) requested` : 'No tests ordered (optional)'}</div>
                <div>✓ <b>Advice:</b> ${rxDraft.instructions ? "Doctor instructions recorded" : "No advice recorded"}</div>
              </div>
              <p class="modal-warning">
                <strong>After finalization:</strong> This prescription is locked as part of the patient’s clinical record.
              </p>
              <div class="attending-attestation-card">
                <div class="eyebrow">ATTENDING PHYSICIAN</div>
                <b>${esc((D()?.doctors || []).find(item => item.id === (c.doctorId || D()?.appointments?.find(appt => appt.patientId === patient.id)?.doctorId))?.name || "Doctor not recorded")}</b>
                <span>${esc((D()?.doctors || []).find(item => item.id === (c.doctorId || D()?.appointments?.find(appt => appt.patientId === patient.id)?.doctorId))?.specialty || "Specialty not recorded")}</span>
                <span>Registration number: Not recorded in this prototype</span>
                <span>Prescription ID: ${esc(rxRecord.id || "Assigned at finalization")}</span>
                <span>Attestation state: <b data-attestation-state>Pending your confirmation</b></span>
              </div>
              <label class="doctor-attestation-copy"><input type="checkbox" data-explicit-attestation> I have reviewed the patient context, doctor-authored assessment, and every order. I authorize this record to be finalized under my account.</label>
            </div>
            <div class="modal-footer">
              <button type="button" class="button secondary" data-modal-close>Cancel</button>
              ${isReadyToFinalize ? `
                <button type="button" class="button primary" data-modal-confirm-continuous>Authorize &amp; finalize</button>
              ` : (hasAssessment ? `
                <button type="button" class="button primary" data-modal-save-and-finalize style="font-weight:750">Authorize &amp; finalize</button>
              ` : `
                <button type="button" class="button primary" disabled style="opacity:0.5; cursor:not-allowed;" title="Clinical Assessment is mandatory">Assessment Required to Finalize</button>
              `)}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // Voice recording & transcription block
  function renderVoiceRecordingPanel(patient, c, rec, isCompleted) {
    const isRecording = !!rec?.isRecording;
    const hasAudio = !!rec?.audioUrl;
    const hasTranscript = !!rec?.transcript;
    const isTranscribing = !!rec?.isTranscribing;
    const timeStr = formatSeconds(rec?.seconds || 0);

    return `
      <div class="voice-recording-panel">
        <div class="voice-panel-head">
          <div class="voice-panel-title">
            <span>🎙️</span>
            <b>Consultation Audio Recording & Transcription</b>
          </div>
          <div class="voice-rec-badge ${isRecording ? 'recording' : 'idle'}">
            ${isRecording ? '<span class="rec-pulse-dot"></span> LIVE RECORDING' : hasAudio ? 'AUDIO READY' : 'READY TO RECORD'}
          </div>
        </div>

        ${rec?.micError ? `
          <div class="service-unavailable-box">
            <span class="service-icon">⚠️</span>
            <div>
              <strong>Microphone Notice:</strong> ${esc(rec.micError)}<br>
              <span class="subtle">Doctor may continue directly with manual Structured Conversation Notes below.</span>
            </div>
          </div>
        ` : ''}

        ${!isCompleted ? `
          <div class="voice-controls">
            ${!isRecording ? `
              <button type="button" class="record-btn" data-start-recording>
                🔴 Start Consultation Recording
              </button>
            ` : `
              <button type="button" class="record-btn recording" data-stop-recording>
                ⏹ Stop Recording
              </button>
            `}
            <span class="timer-display" id="rec-timer-display">${esc(timeStr)}</span>
            ${hasAudio && !isRecording ? `
              <button type="button" class="button secondary small" data-transcribe-recording ${isTranscribing ? 'disabled' : ''}>
                ${isTranscribing ? '⏳ Transcribing with Gemini...' : '✨ Transcribe Audio (Gemini STT)'}
              </button>
            ` : ''}
          </div>
        ` : ''}

        ${hasAudio ? `
          <div class="audio-playback-wrap">
            <audio controls src="${esc(rec.audioUrl)}"></audio>
            <span class="subtle">Recorded consultation audio · ${esc(timeStr)} duration</span>
          </div>
        ` : ''}

        ${rec?.sttError ? `
          <div class="service-unavailable-box">
            <span class="service-icon">⚠️</span>
            <div>
              <strong>Voice Transcription Notice:</strong> ${esc(rec.sttError)}<br>
              <span class="subtle">Doctor can document conversation details directly in Structured Notes below.</span>
            </div>
          </div>
        ` : ''}

        ${hasTranscript ? `
          <div class="transcript-section-wrap">
            <div class="transcript-head">
              <span class="transcript-label">Consultation transcript · Doctor review required</span>
              ${!isCompleted ? `
                <button type="button" class="button secondary small" data-adopt-transcript>
                  Prepare Structured Note Excerpts
                </button>
              ` : ''}
            </div>
            <textarea class="transcript-textarea clinical-textarea" id="consult-transcript-box" rows="5" ${isCompleted ? 'readonly' : ''}>${esc(rec.transcript)}</textarea>
            <div class="transcript-actions">
              <span class="subtle">Speech-to-text powered by Gemini Multimodal Audio · Preserved in consultation audit record</span>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  // Consultation Document OCR Scanner
  function renderConsultationOCRPanel(patient, ocr, isCompleted) {
    const result = ocr?.result;
    const scanning = !!ocr?.scanning;
    const error = ocr?.error;

    return `
      <div class="ocr-workspace-panel">
        <div class="section-head" style="margin-bottom:10px">
          <div>
            <div class="eyebrow">Medical Document OCR Extraction</div>
            <h3 style="font-size:15px;margin:0">Scan Medical Document / Report / Previous Prescription</h3>
          </div>
          ${result ? '<span class="tag ok">OCR EXTRACTED</span>' : ''}
        </div>

        ${!isCompleted ? `
          <div class="ocr-drop-area" data-consult-ocr-trigger>
            <span class="ocr-prompt-icon">📄</span>
            <div><strong>Upload or Drop Medical Document / Prescription</strong></div>
            <p class="subtle" style="margin:4px 0 0">Accepts image files (JPEG, PNG, WebP) or PDF · Extracted using Gemini Multimodal OCR</p>
            <input type="file" id="consult-ocr-file" accept="image/*,application/pdf" style="display:none">
          </div>
        ` : ''}

        ${scanning ? `
          <div class="loading" style="margin-top:10px">
            ⏳ Analyzing document with Gemini Multimodal OCR...
          </div>
        ` : ''}

        ${error ? `
          <div class="service-unavailable-box" style="margin-top:10px">
            <span class="service-icon">⚠️</span>
            <div>
              <strong>OCR Analysis Notice:</strong> ${esc(error)}<br>
              <span class="subtle">Doctor can manually transcribe relevant test findings or history into the fields below.</span>
            </div>
          </div>
        ` : ''}

        ${result ? `
          <div class="ocr-results-card">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <b>Extracted Document: ${esc(recordLabel(result.document_type || "Medical Document"))}</b>
              <span class="subtle">Model: ${esc(result.model || "Gemini 2.5 Flash")}</span>
            </div>
            
            ${result.raw_text ? `
              <div style="margin:8px 0;max-height:120px;overflow-y:auto;background:#fff;padding:10px;border-radius:6px;font-size:12px;border:1px solid #dcebe8">
                <b>Raw Text Preview:</b><br>
                <pre style="margin:4px 0;white-space:pre-wrap;font-family:inherit;color:#284d54">${esc(result.raw_text.slice(0, 500))}${result.raw_text.length > 500 ? '...' : ''}</pre>
              </div>
            ` : ''}

            ${(() => {
              const obs = (result.extracted_values && result.extracted_values.length) ? result.extracted_values : (result.structured_data?.observations || []);
              if (!obs.length) return "";
              return `
                <table class="ocr-extracted-table">
                  <thead>
                    <tr>
                      <th>Test / Parameter</th>
                      <th>Value</th>
                      <th>Reference Range</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${obs.map(o => `
                      <tr>
                        <td><b>${esc(o.name || o.test || "Observation")}</b></td>
                        <td>${esc(o.value || "—")} ${esc(o.unit || "")}</td>
                        <td>${esc(o.reference_range || o.referenceRange || "—")}</td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              `;
            })()}

            ${(() => {
              const summary = result.clinical_summary || result.structured_data?.summary || "";
              if (!summary) return "";
              return `<p class="subtle" style="margin:6px 0"><b>Document Summary:</b> ${esc(summary)}</p>`;
            })()}

            ${!isCompleted ? `
              <div class="ocr-actions">
                <button type="button" class="button secondary small" data-adopt-ocr>
                  📋 Adopt OCR Findings into Relevant Findings
                </button>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  // Helper to render AI Draft section
  function renderAIDraftBlock(patient, ai, isCompleted) {
    if (ai === undefined) {
      return `<div class="loading">Loading AI clinical draft from backend...</div>`;
    }
    if (ai && ai.error) {
      return `
        <div class="ai-error-box">
          <p class="login-error">Unable to load AI draft: ${esc(ai.error)}</p>
          ${!isCompleted ? `<button type="button" class="button secondary small" data-bai-generate>Retry AI Draft</button>` : ''}
        </div>
      `;
    }
    if (!ai) {
      return `
        <div class="ai-generate-card">
          <p class="subtle">No AI draft generated yet. The draft organizes patient-reported symptoms, medication reconciliation, vitals, and reports into a validated 8-section context structure.</p>
          ${!isCompleted ? `<button type="button" class="button" data-bai-generate>Generate AI Clinical Draft</button>` : ''}
        </div>
      `;
    }
    if (ai.status === "DISMISSED") {
      return `<div class="ai-dismissed-box"><b>AI draft dismissed.</b> Stored in backend audit logs.</div>`;
    }

    const sections = (ai.original_content && ai.original_content.sections) || [];
    const sectionsHtml = sections.map(sec => {
      const items = (sec.items || []).map(it => {
        const isUnresolved = it.source_type === "UNRESOLVED";
        return `
          <div class="draft-item ${isUnresolved ? 'draft-item--unresolved' : ''}">
            <p class="draft-item-text">${isUnresolved ? '⚠ ' : ''}${esc(it.text)}</p>
            <div class="draft-item-meta">
              <span class="draft-source-type ${getProvenanceClass(it.source_type)}">${esc(it.source_type)}</span>
              ${it.source_id ? `<span class="draft-source-id">${esc(it.source_id)}</span>` : ''}
            </div>
          </div>
        `;
      }).join("");

      return `
        <div class="draft-section">
          <h4 class="draft-section-title">${esc(sec.title)}</h4>
          <div class="draft-section-items">${items || '<p class="draft-empty-section">Not documented.</p>'}</div>
        </div>
      `;
    }).join("");

    const isOfflineLocal = (ai.provider === 'local' || ai.model === 'deterministic-local-v1');
    return `
      <div class="ai-draft-card-inner">
        <div class="ai-draft-meta-bar">
          ${isOfflineLocal ? `
            <span class="tag warn">OFFLINE DEMO DRAFT</span>
            <span class="subtle">Offline demo mode — deterministic template, not a live model</span>
          ` : `
            <span class="tag warn">AI-GENERATED DRAFT (REVIEW ONLY)</span>
            <span class="subtle">Provider: ${esc(ai.provider || 'gemini')} · Model: ${esc(ai.model || 'gemini-flash-lite')} · Version: ${esc(ai.prompt_version || 'v2')}</span>
          `}
          ${!isCompleted ? `
            <div style="display:flex;gap:6px">
              <button type="button" class="button secondary small" data-bai-generate>Regenerate</button>
              <button type="button" class="button secondary small" data-bai-dismiss>Dismiss</button>
            </div>
          ` : ''}
        </div>
        <p class="subtle" style="margin:4px 0 0;font-size:12px">⚠️ Review-only draft. AI never autonomously diagnoses or prescribes; doctor clinical judgment is authoritative.</p>
        <div class="draft-sections" style="margin-top:12px">
          ${sectionsHtml}
        </div>
      </div>
    `;
  }

  // Render finalized prescription view
  function renderFinalizedContinuousView(patient, pInfo, c, rx, summaryData, options = {}) {
    const items = rx.items || [];
    const assessments = Prescription()?.normalizeAssessments(rx.clinical_assessment || rx.clinicalAssessment) || [];
    const investigations = Prescription()?.normalizeInvestigations(rx.investigations) || [];
    const instructions = rx.doctor_instructions || rx.doctorInstructions || "";
    const finalizedTime = formatTime(rx.finalized_at || rx.finalizedAt || rx.created_at);
    const consultationStatus = String(c.status || "Status not recorded").replaceAll("_", " ");
    const opdToken = options.readOnlyRecord ? "Not recorded" : "GM-18";
    const attendingDoctorId = c.doctor_id || c.doctorId || rx.doctor_id || rx.doctorId;
    const attendingDoctor = (D()?.doctors || []).find(item => item.id === attendingDoctorId);
    const attestationStatus = options.attested === true
      ? "DOCTOR ATTESTATION RECORDED"
      : options.attested === false ? "ATTESTATION EVENT NOT RECORDED" : "ATTESTATION STATUS UNAVAILABLE";

    return `
      <div class="continuous-consultation rx-finalized-view">
        <header class="consult-top-header">
          <div class="consult-crumbs">
            <a href="#/doctor/overview">Doctor Command Center</a> /
            <a href="#/doctor/prescriptions">Prescriptions Overview</a> /
            <span>${esc(pInfo.name)} (Finalized)</span>
          </div>
          <div class="consult-title-row">
            <div>
              <div class="eyebrow" style="color:var(--teal-deep)">Outpatient Medical Record Sealed</div>
              <h1 class="consult-patient-name">${esc(pInfo.name)}</h1>
              <p class="subtle">Consultation ${esc(consultationStatus)} · UHID ${esc(pInfo.uhid)}</p>
            </div>
            <div class="consult-badges">
              <span class="tag ${c.status === "COMPLETED" ? "ok" : "neutral"}">${esc(consultationStatus)}</span>
              <span class="tag ok">✓ FINALIZED · READ ONLY</span>
              <span class="tag ${options.attested === true ? "ok" : "warn"}">${esc(attestationStatus)}</span>
            </div>
          </div>
        </header>

        <div class="rx-print-actions" style="margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <div style="display:flex;gap:10px;align-items:center">
            <button type="button" class="button" data-rx-print>🖨️ Print / Save PDF</button>
            <a class="button secondary" href="#/doctor/prescriptions">← All Prescriptions</a>
          </div>
          <div style="display:flex;gap:10px;align-items:center">
            <a class="button secondary" href="#/doctor/overview">Doctor Overview</a>
            ${options.readOnlyRecord ? `<a class="button" href="#/doctor/lab-pharmacy/${esc(patient.id)}/${esc(c.id)}">Proceed to Lab &amp; Pharmacist →</a>` : ""}
            ${options.readOnlyRecord ? "" : `<button type="button" class="button" data-bc-start>Start New Consultation for Today's OPD →</button>`}
          </div>
        </div>

        ${options.readOnlyRecord ? "" : `<section class="card" style="margin:0 0 16px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;border-left:4px solid #0284c7"><div><div class="eyebrow" style="color:#0369a1">CONSULTATION SAVED</div><p class="subtle" style="margin:4px 0 0">Doctor review and attestation are complete. Orders are ready for lab and pharmacist processing.</p></div><a class="button primary" href="#/doctor/lab-pharmacy/${esc(patient.id)}/${esc(c.id)}">Proceed to Lab &amp; Pharmacist →</a></section>`}

        <!-- Official Printable Document -->
        <article class="rx-document">
          <header class="rx-doc-header">
            <div class="rx-hospital-brand">
              <div class="hospital-seal">🏥</div>
              <div>
                <div class="hospital-name">CIVIL HOSPITAL KANGRA</div>
                <div class="hospital-dept">Department of General Medicine · Outpatient Department</div>
                <div class="hospital-sub">Government of Himachal Pradesh Health Services · Kangra (H.P.)</div>
              </div>
            </div>
            <div class="rx-doc-stamp">
              <div class="rx-stamp-tag">SEALED MEDICAL RECORD</div>
              <div class="rx-stamp-meta">Date: ${esc(finalizedTime)}</div>
              <div class="rx-stamp-id">Rx ID: ${esc(rx.id)}</div>
            </div>
          </header>

          <div class="rx-doc-divider"></div>

          <div class="rx-doc-meta-grid">
            <div class="rx-doc-col">
              <div class="doc-label">CONSULTANT PHYSICIAN</div>
              <div class="doc-val"><b>${esc(attendingDoctor?.name || "Doctor not recorded")}</b>, ${esc(attendingDoctor?.specialty || "Specialty not recorded")}</div>
              <div class="doc-sub">Registration No: Not recorded in this prototype</div>
            </div>
            <div class="rx-doc-col">
              <div class="doc-label">PATIENT DETAILS</div>
              <div class="doc-val"><b>${esc(pInfo.name)}</b> (${esc(pInfo.displayAge ?? pInfo.age ?? "—")} Y / ${esc(pInfo.gender || "Patient")})</div>
              <div class="doc-sub">UHID: ${esc(pInfo.uhid)} · OPD Token: ${esc(opdToken)}</div>
            </div>
          </div>

          <div class="rx-doc-divider"></div>

          <!-- Confirmed Clinical Summary -->
          ${summaryData.summary ? `
            <div class="rx-doc-section">
              <h3 class="rx-doc-sec-title">CLINICAL SUMMARY & HISTORY (DOCTOR CONFIRMED)</h3>
              <p class="rx-doc-summary-p">${esc(summaryData.summary)}</p>
            </div>
          ` : ''}

          <!-- 1. Clinical Assessment -->
          <div class="rx-doc-section">
            <h3 class="rx-doc-sec-title">1. CLINICAL ASSESSMENT & DIAGNOSES</h3>
            <div class="rx-doc-assessment-list">
              ${assessments.length ? assessments.map((it, idx) => `
                <div class="rx-doc-row">
                  <b>${idx + 1}. ${esc(it.title)}</b>
                  ${it.notes ? `<span class="doc-note">— ${esc(it.notes)}</span>` : ''}
                </div>
              `).join("") : '<p class="subtle">No clinical assessment recorded.</p>'}
            </div>
          </div>

          <!-- 2. Prescribed Medications -->
          <div class="rx-doc-section">
            <h3 class="rx-doc-sec-title">2. PRESCRIBED MEDICATIONS (Rx)</h3>
            <table class="rx-doc-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Medicine & Strength</th>
                  <th>Dose</th>
                  <th>Frequency</th>
                  <th>Route</th>
                  <th>Duration</th>
                  <th>Instructions</th>
                  <th>Qty</th>
                </tr>
              </thead>
              <tbody>
                ${items.length ? items.map((it, idx) => `
                  <tr>
                    <td>${idx + 1}</td>
                    <td><b>${esc(it.medicine)}</b> ${it.strength ? `${esc(it.strength)}` : ''}</td>
                    <td>${esc(it.dose || "1 tab")}</td>
                    <td><b>${esc(it.frequency || "Daily")}</b></td>
                    <td>${esc(it.route || "Oral")}</td>
                    <td>${esc(it.duration || "30 days")}</td>
                    <td>${esc(it.instructions || "After meals")}</td>
                    <td>${esc(it.quantity || "—")}</td>
                  </tr>
                `).join("") : `
                  <tr><td colspan="8" class="subtle">No medications prescribed.</td></tr>
                `}
              </tbody>
            </table>
          </div>

          <!-- 3. Investigations Ordered -->
          <div class="rx-doc-section">
            <h3 class="rx-doc-sec-title">3. LABORATORY & DIAGNOSTIC ORDERS</h3>
            <div class="rx-doc-inv-list">
              ${investigations.length ? investigations.map((it, idx) => `
                <div class="rx-doc-row">
                  <b>${idx + 1}. ${esc(it.name)}</b>
                  ${it.notes ? `<span class="doc-note">(${esc(it.notes)})</span>` : ''}
                </div>
              `).join("") : `<p class="subtle">No investigations recorded.</p>`}
            </div>
          </div>

          <!-- 4. Doctor Instructions -->
          <div class="rx-doc-section">
            <h3 class="rx-doc-sec-title">4. DOCTOR INSTRUCTIONS & PATIENT ADVICE</h3>
            ${instructions ? `<div class="rx-doc-instructions">${esc(instructions)}</div>` : `<p class="subtle">No advice or instructions recorded.</p>`}
          </div>

          <footer class="rx-doc-footer">
            <div class="rx-footer-note">
              <small>Prescription status: ${esc(recordLabel(rx.status))}. ${options.attested === true ? "Doctor attestation is present in the consultation audit." : options.attested === false ? "No doctor attestation event is recorded in the consultation audit." : "Attestation audit status is unavailable."} Clinical content is read-only.</small>
            </div>
            <div class="rx-signature-block">
              <div class="signature-stamp">✓ CLINICALLY VERIFIED</div>
              <div class="sig-name">${esc(attendingDoctor?.name || "Doctor not recorded")}</div>
              <div class="sig-title">${esc(attendingDoctor?.specialty || "Specialty not recorded")}</div>
              <div class="sig-reg">Registration number not recorded</div>
            </div>
          </footer>
        </article>

        ${options.readOnlyRecord ? "" : `<div style="margin-top:20px;display:flex;justify-content:flex-end"><a class="button" href="#/doctor/records/${esc(pInfo.id)}/timeline">View in Patient Timeline →</a></div>`}
      </div>
    `;
  }

  function renderFinalizedRecord(patient, c, rx, attested) {
    if (!patient || !c || !rx || rx.status !== "FINALIZED" || (rx.patient_id || rx.patientId) !== patient.id || (rx.consultation_id || rx.consultationId) !== c.id) {
      return `<section class="card"><div class="eyebrow">Finalized prescription</div><h1>Finalized record unavailable</h1><p class="subtle">The selected finalized prescription could not be matched to its patient and consultation.</p><a class="button secondary" href="#/doctor/prescriptions">← Prescriptions</a></section>`;
    }
    const pInfo = getPatient(patient.id);
    const summary = c.confirmedClinicalSummary;
    const summaryData = typeof summary === "string" ? { summary } : (summary || {});
    return renderFinalizedContinuousView(patient, pInfo, c, rx, summaryData, { readOnlyRecord: true, attested });
  }

  function mountFinalizedRecord(patient, c, rx, attested) {
    const root = document.getElementById("main-content");
    if (!root || !patient || !c || !rx || rx.status !== "FINALIZED") return;
    root.querySelector("[data-rx-print]")?.addEventListener("click", () => window.print());

    // Payment is intentionally not mounted in clinical documentation or on the sealed record.
  }

  function getProvenanceClass(prov) {
    if (/PATIENT/.test(prov)) return "source-patient-reported";
    if (/EXISTING/.test(prov)) return "source-existing-record";
    if (/DOCTOR/.test(prov)) return "source-doctor-authored";
    if (/AI/.test(prov)) return "source-ai-draft";
    return "source-unresolved";
  }

  // Mount click & form handlers
  function mount(patient, rerender) {
    const root = document.getElementById("main-content");
    if (!root) return;
    const pId = patient.id;
    const pInfo = getPatient(pId);

    root.querySelector("[data-start-confirm-identity]")?.addEventListener("click", async event => {
      try {
        delete consultStartErrors[patient.id];
        await window.confirmPatientIdentity(patient.id, "IN_PERSON_UHID_MATCH", patient.uhid, event.currentTarget);
      } catch (error) {
        root.querySelector("[data-start-identity-error]").textContent = error.message;
      }
    });

    root.querySelector("[data-consult-start-retry]")?.addEventListener("click", () => {
      delete consultStartErrors[pId];
      rerender();
    });

    // Single owner of [data-bc-start] across the consultation workflow.
    // Immediately debounces and prevents race-condition multi-POST requests.
    let startingConsultation = false;
    async function onStartConsultation(e) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const btn = e.currentTarget;
      if (startingConsultation || (btn && btn.disabled)) return;
      startingConsultation = true;
      if (btn) {
        btn.disabled = true;
        btn.style.opacity = "0.5";
        btn.style.cursor = "not-allowed";
        btn.dataset.loading = "true";
      }
      try {
        await Consultation()?.start(patient);
        await Consultation()?.consent(patient, btn.dataset.consultationMode === "recording" ? "CONSENT_GRANTED" : "CONSENT_DECLINED");
        // Clear all module-level per-patient caches
        delete notesDrafts[patient.id];
        delete summaryDrafts[patient.id];
        delete recordingState[patient.id];
        delete ocrState[patient.id];
        Prescription()?.reset?.(patient.id);
        AIDraft()?.reset?.(patient.id);
        await Prescription()?.load(patient);
        await applyDemoConsultationSample(patient, root);
        try { sessionStorage.removeItem(`ss-consultation-mode-choice-${patient.id}`); } catch (_) {}
        rerender();
      } catch (err) {
        startingConsultation = false;
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = "";
          btn.style.cursor = "";
          delete btn.dataset.loading;
        }
        alert("Error starting consultation: " + err.message);
      }
    }

    root.querySelectorAll("[data-bc-start]").forEach(btn => {
      if (btn.dataset.bcBound) return;
      btn.dataset.bcBound = "true";
      btn.addEventListener("click", onStartConsultation, { once: true });
    });

    const c = getActiveConsultation(pId);
    if (!c) {
      return;
    }

    if (c.status === "COMPLETED" || root.querySelector(".rx-finalized-view")) {
      root.querySelector("[data-rx-print]")?.addEventListener("click", () => window.print());
      return;
    }

    prepareConsultationWorkspace(
      root,
      patient,
      c,
      getPatient(pId),
      getPreconsultation(pId),
      getReconciliation(pId),
      getVitals(pId),
      getReports(pId),
      Prescription()?.get(pId) || {}
    );

    // Call sub-component mounts to wire assessment, medicines, investigations, and AI draft
    Prescription()?.mount(patient, rerender);
    AIDraft()?.mount(patient, rerender);

    // Stop recording and show prefill documentation choice
    root.querySelectorAll("[data-stop-and-prefill-consultation]").forEach(btn => {
      btn.addEventListener("click", () => {
        sessionStorage.setItem("ss-consultation-recording-state-" + pId, "RECORDING_ENDED");
        const rec = recordingState[pId];
        if (rec) {
          if (rec.mediaRecorder && rec.mediaRecorder.state !== "inactive") {
            try { rec.mediaRecorder.stop(); } catch (_) {}
          }
          if (rec.stream) {
            rec.stream.getTracks().forEach(t => t.stop());
            rec.stream = null;
          }
          rec.isRecording = false;
          const startTime = Number(sessionStorage.getItem("ss-consultation-recording-start-" + pId));
          if (startTime) {
            rec.seconds = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
          }
          if (!rec.transcript && window.SehatSaathiDemoConsultationSample?.transcript) {
            rec.transcript = window.SehatSaathiDemoConsultationSample.transcript;
          }
        }
        rerender();
        window.SehatSaathiShowPrefillModal(patient);
      });
    });

    // Real elapsed recording timer sync
    const recordingStateVal = sessionStorage.getItem("ss-consultation-recording-state-" + pId);
    if (sessionStorage.getItem("ss-consultation-recording-" + pId) === "recording" && recordingStateVal === "RECORDING_ACTIVE") {
      const recStart = Number(sessionStorage.getItem("ss-consultation-recording-start-" + pId)) || Date.now();
      const updateBannerTimer = () => {
        const elapsed = Math.max(0, Math.floor((Date.now() - recStart) / 1000));
        const timerEl = document.getElementById("consult-banner-timer");
        if (timerEl) timerEl.textContent = formatSeconds(elapsed);
        const panelTimer = document.getElementById("rec-timer-display");
        if (panelTimer) panelTimer.textContent = formatSeconds(elapsed);
      };
      updateBannerTimer();
      const bannerInterval = setInterval(updateBannerTimer, 1000);
      // Clean up interval if element unmounts
      const observer = new MutationObserver(() => {
        if (!document.getElementById("consult-banner-timer")) {
          clearInterval(bannerInterval);
          observer.disconnect();
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }

    root.querySelector("[data-fill-demo-conversation]")?.addEventListener("click", async () => {
      if (await applyDemoConsultationSample(patient, root)) rerender();
    });
    if (consultationDemoShortcutHandler) document.removeEventListener("keydown", consultationDemoShortcutHandler);
    consultationDemoShortcutHandler = async event => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || String(event.key).toLowerCase() !== "a") return;
      if (!location.hash.includes(`/doctor/consultations/${patient.id}`)) return;
      event.preventDefault();
      if (await applyDemoConsultationSample(patient, root)) rerender();
    };
    document.addEventListener("keydown", consultationDemoShortcutHandler);
    root.querySelectorAll("#rx-note-concern, #rx-note-history, #rx-note-findings, #rx-note-observations").forEach(field => {
      field.addEventListener("input", () => {
        notesDrafts[pId] = {
          chiefConcern: document.getElementById("rx-note-concern")?.value || "",
          historyNotes: document.getElementById("rx-note-history")?.value || "",
          relevantFindings: document.getElementById("rx-note-findings")?.value || "",
          additionalObservations: document.getElementById("rx-note-observations")?.value || ""
        };
      });
    });
    root.querySelector("#demo-consult-transcript")?.addEventListener("input", event => {
      if (demoSampleByPatient[pId]) demoSampleByPatient[pId].transcript = event.target.value;
    });

    // Print
    root.querySelector("[data-rx-print]")?.addEventListener("click", () => {
      window.print();
    });

    // Payment starts only from the Lab & Pharmacist bill review route.

    // Consent buttons
    root.querySelectorAll("[data-bc-consent]").forEach(btn => {
      btn.addEventListener("click", async () => {
        try {
          await Consultation()?.consent(patient, btn.getAttribute("data-bc-consent"));
          rerender();
        } catch (err) {
          alert("Error: " + err.message);
        }
      });
    });

    // Start Audio Recording
    root.querySelector("[data-start-recording]")?.addEventListener("click", async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        recordingState[pId].micError = "Audio recording is not supported in this browser environment.";
        rerender();
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const rec = recordingState[pId];
        rec.stream = stream;
        rec.chunks = [];
        rec.micError = null;
        rec.sttError = null;

        const mediaRecorder = new MediaRecorder(stream);
        rec.mediaRecorder = mediaRecorder;

        mediaRecorder.ondataavailable = e => {
          if (e.data && e.data.size > 0) rec.chunks.push(e.data);
        };

        mediaRecorder.onstop = () => {
          const blob = new Blob(rec.chunks, { type: mediaRecorder.mimeType || "audio/webm" });
          rec.blob = blob;
          if (rec.audioUrl) URL.revokeObjectURL(rec.audioUrl);
          rec.audioUrl = URL.createObjectURL(blob);
          rerender();
        };

        mediaRecorder.start(250);
        rec.isRecording = true;
        rec.seconds = 0;
        clearInterval(rec.timerId);
        rec.timerId = setInterval(() => {
          rec.seconds++;
          const timerEl = document.getElementById("rec-timer-display");
          if (timerEl) timerEl.textContent = formatSeconds(rec.seconds);
        }, 1000);

        rerender();
      } catch (err) {
        recordingState[pId].micError = err.name === "NotAllowedError"
          ? "Microphone access was denied. Please allow microphone permissions in browser settings."
          : ("Microphone error: " + (err.message || "Device unavailable"));
        rerender();
      }
    });

    // Stop Audio Recording
    root.querySelector("[data-stop-recording]")?.addEventListener("click", () => {
      const rec = recordingState[pId];
      if (rec.mediaRecorder && rec.mediaRecorder.state !== "inactive") {
        rec.mediaRecorder.stop();
      }
      if (rec.stream) {
        rec.stream.getTracks().forEach(t => t.stop());
        rec.stream = null;
      }
      clearInterval(rec.timerId);
      rec.isRecording = false;
    });

    // Transcribe Audio Recording
    root.querySelector("[data-transcribe-recording]")?.addEventListener("click", async () => {
      const rec = recordingState[pId];
      if (!rec.blob) return;

      rec.isTranscribing = true;
      rec.sttError = null;
      rerender();

      try {
        const reader = new FileReader();
        reader.onloadend = async () => {
          try {
            const base64 = reader.result.split(",")[1];
            const mimeType = (rec.blob.type || "audio/webm").split(";")[0];
            console.log("[Consultation STT] Calling /api/ai/transcribe, payload length:", base64.length);
            const res = await API.request("/ai/transcribe", {
              method: "POST",
              body: JSON.stringify({
                audio_base64: base64,
                mime_type: mimeType,
                language: "en-IN",
                consultation_id: c.id
              })
            });

            const transcriptText = (res.transcript && res.transcript.trim()) ? res.transcript : "[Consultation Audio: Audio processed — no distinct speech transcribed]";
            console.log("[Consultation STT] Success, transcript text:", transcriptText);
            rec.transcript = transcriptText;
            rec.isTranscribing = false;

            // Automatically persist transcript to backend SQLite consultation
            await API.request(`/consultations/${c.id}/transcript`, {
              method: "POST",
              body: JSON.stringify({
                transcript: transcriptText,
                audio_duration_seconds: rec.seconds,
                recording_format: mimeType
              })
            });

            // Prepare reversible, source-labelled excerpts and refresh the
            // source-aware AI draft automatically. Nothing is attested or
            // turned into an order; the doctor still reviews and saves notes.
            prepareTranscriptNotes(transcriptText, c.id, pId);
            await AIDraft()?.generate(patient);

            rerender();
          } catch (apiErr) {
            console.warn("[Consultation STT] Transcription failed:", apiErr.message);
            rec.isTranscribing = false;
            rec.sttError = apiErr.message || "Failed to transcribe audio.";
            rerender();
          }
        };
        reader.readAsDataURL(rec.blob);
      } catch (err) {
        rec.isTranscribing = false;
        rec.sttError = err.message || "Error reading audio file.";
        rerender();
      }
    });

    // Copy transcript excerpts into editable draft fields with provenance.
    function prepareTranscriptNotes(transcriptText, consultationId, patientId) {
      if (!transcriptText || !window.SehatSutraTranscriptNotes) return;
      const grouped=window.SehatSutraTranscriptNotes.group(transcriptText,consultationId);
      const quote=keys=>keys.filter(k=>grouped.sections[k].length).map(k=>`${grouped.labels[k]} — transcript excerpts; doctor review required [${consultationId}]:\n${grouped.sections[k].map(x=>x.text).join("\n")}`).join("\n\n");
      const fields={"rx-note-concern":["concern"],"rx-note-history":["history","past","medicines","allergies"],"rx-note-findings":["exam"],"rx-note-observations":["assessment","plan","other"]};
      for(const [id,keys] of Object.entries(fields)) {
        const el=document.getElementById(id),value=quote(keys);
        if(el&&value&&!el.value.includes(value))el.value=[el.value.trim(),value].filter(Boolean).join("\n\n");
      }
      notesDrafts[patientId]={chiefConcern:document.getElementById("rx-note-concern")?.value||"",historyNotes:document.getElementById("rx-note-history")?.value||"",relevantFindings:document.getElementById("rx-note-findings")?.value||"",additionalObservations:document.getElementById("rx-note-observations")?.value||""};
      const message=document.getElementById("notes-status-msg");
      if(message)message.textContent="Transcript excerpts placed in editable draft fields with source links. Review, edit and save; orders remain doctor-authored.";
    }

    // The button remains available to re-apply the transcript after edits.
    root.querySelector("[data-adopt-transcript]")?.addEventListener("click", () => {
      const transcriptBox = document.getElementById("consult-transcript-box");
      const transcriptText = transcriptBox?.value || recordingState[pId]?.transcript || "";
      prepareTranscriptNotes(transcriptText, c.id, pId);
    });

    // Consultation Document OCR Scanner Trigger
    root.querySelector("[data-consult-ocr-trigger]")?.addEventListener("click", () => {
      document.getElementById("consult-ocr-file")?.click();
    });

    // File Input change for Consultation OCR
    root.querySelector("#consult-ocr-file")?.addEventListener("change", e => {
      const file = e.target.files?.[0];
      if (!file) return;

      const ocr = ocrState[pId];
      ocr.file = file;
      ocr.scanning = true;
      ocr.error = null;
      rerender();

      const reader = new FileReader();
      reader.onloadend = async () => {
        try {
          const base64 = reader.result.split(",")[1];
          const mimeType = file.type || "image/jpeg";
          const res = await API.request("/ai/ocr", {
            method: "POST",
            body: JSON.stringify({
              image_base64: base64,
              mime_type: mimeType
            })
          });
          ocr.result = res;
          ocr.scanning = false;
          rerender();
        } catch (err) {
          ocr.scanning = false;
          ocr.error = err.status === 503 ? "OCR unavailable. Enter the report details manually in Clinical Findings." : "Could not read this document. You can enter the details manually.";
          rerender();
        }
      };
      reader.readAsDataURL(file);
    });

    // Adopt OCR Findings into Relevant Physical Findings
    root.querySelector("[data-adopt-ocr]")?.addEventListener("click", () => {
      const ocrRes = ocrState[pId]?.result;
      if (!ocrRes) return;

      let snippet = "";
      const obs = (ocrRes.extracted_values && ocrRes.extracted_values.length) ? ocrRes.extracted_values : (ocrRes.structured_data?.observations || []);
      const summary = ocrRes.clinical_summary || ocrRes.structured_data?.summary || "";
      if (obs.length) {
        snippet = obs.map(o => `${o.name || o.test || "Test"}: ${o.value} ${o.unit || ""}`).join(", ");
      } else if (summary) {
        snippet = summary;
      } else if (ocrRes.raw_text) {
        snippet = ocrRes.raw_text.slice(0, 150).replace(/\n/g, " ");
      }

      const findingsEl = document.getElementById("rx-note-findings");
      if (findingsEl) {
        const existing = findingsEl.value.trim();
        findingsEl.value = existing ? `${existing} · [OCR: ${snippet}]` : `[OCR ${ocrRes.document_type || "Report"}]: ${snippet}`;
        if (notesDrafts[pId]) notesDrafts[pId].relevantFindings = findingsEl.value;
      }
    });

    // Save Structured Notes
    root.querySelector("[data-save-structured-notes]")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const concern = document.getElementById("rx-note-concern")?.value || "";
      const history = document.getElementById("rx-note-history")?.value || "";
      const findings = document.getElementById("rx-note-findings")?.value || "";
      const obs = document.getElementById("rx-note-observations")?.value || "";

      notesDrafts[pId] = { chiefConcern: concern, historyNotes: history, relevantFindings: findings, additionalObservations: obs };

      try {
        await Consultation()?.notes(patient, `${concern}\n${history}\n${findings}\n${obs}`, {
          chief_concern: concern, history_notes: history, relevant_findings: findings, additional_observations: obs
        });
        const msg = document.getElementById("notes-status-msg");
        if (msg) msg.textContent = "✓ Notes saved to backend record";
        setTimeout(() => { if (msg) msg.textContent = ""; }, 3000);
      } catch (err) {
        alert("Error saving notes: " + err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Adopt AI draft into clinical summary
    root.querySelector("[data-adopt-ai-draft]")?.addEventListener("click", () => {
      const ai = AIDraft()?.get(pId);
      if (!ai || !ai.original_content) {
        alert("Please generate the AI draft first.");
        return;
      }
      const sections = ai.original_content.sections || [];
      const lines = sections.map(s => `${s.title}: ${(s.items || []).map(i => i.text).join("; ")}`).join("\n\n");
      const textarea = document.getElementById("rx-summary-text");
      if (textarea) {
        textarea.value = lines;
        if (summaryDrafts[pId]) summaryDrafts[pId].summary = lines;
      }
    });

    // Add Provenance Point Form
    root.querySelector("[data-add-provenance-form]")?.addEventListener("submit", e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = Object.fromEntries(new FormData(form));
      if (!data.text) return;
      summaryDrafts[pId] = summaryDrafts[pId] || { historyPoints: [] };
      summaryDrafts[pId].historyPoints = summaryDrafts[pId].historyPoints || [];
      summaryDrafts[pId].historyPoints.push({
        text: data.text.trim(),
        provenance: data.provenance || "DOCTOR_AUTHORED",
        sourceId: c.id
      });
      form.reset();
      rerender();
    });

    // Remove Provenance Point
    root.addEventListener("click", e => {
      const b = e.target.closest("[data-remove-point]");
      if (!b) return;
      const idx = parseInt(b.getAttribute("data-remove-point"), 10);
      if (summaryDrafts[pId] && summaryDrafts[pId].historyPoints) {
        summaryDrafts[pId].historyPoints.splice(idx, 1);
        rerender();
      }
    });

    // Input sync for clinical summary text and observations. Create the
    // draft if missing (never drop typed text) and persist it so a reload
    // or rerender cannot lose it before finalization.
    root.querySelector("#rx-summary-text")?.addEventListener("input", e => {
      summaryDrafts[pId] = summaryDrafts[pId] || { historyPoints: [], status: "DRAFT" };
      summaryDrafts[pId].summary = e.target.value;
      persistSummaryDraft(pId, c.id);
    });
    root.querySelector("#rx-summary-obs")?.addEventListener("input", e => {
      summaryDrafts[pId] = summaryDrafts[pId] || { historyPoints: [], status: "DRAFT" };
      summaryDrafts[pId].doctorObservations = e.target.value;
      persistSummaryDraft(pId, c.id);
    });

    // Save Clinical Summary to Backend & Longitudinal History
    root.querySelector("[data-save-clinical-summary]")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      const draft = Prescription()?.getDraft(pId) || { assessment: [] };
      const currentAssessments = draft.assessment || [];

      // 1. Mandatory check: Clinical Assessment is explicitly required before saving/attesting doctor review!
      if (!currentAssessments.length) {
        focusConsultationArea("assessment", root);
        const inlineVal = document.getElementById("assessment-inline-validation");
        if (inlineVal) {
          inlineVal.innerHTML = `
            <div class="alert-box" style="background:#fef2f2; border:2px solid #ef4444; color:#991b1b; padding:12px 14px; border-radius:6px; font-size:13.5px; font-weight:700; display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px">❌</span>
              <span><b>Clinical Assessment Mandatory:</b> You must document at least one clinical diagnosis or problem before saving doctor review and attestation.</span>
            </div>
          `;
        }
        const sumErr = document.getElementById("summary-inline-error");
        if (sumErr) {
          sumErr.style.display = "block";
          sumErr.innerHTML = `❌ <b>Assessment missing:</b> Add at least one doctor-entered problem before saving the clinical summary.`;
        }
        const assessSection = document.getElementById("section-clinical-assessment") || document.getElementById("rx-assessment-title-input");
        assessSection?.scrollIntoView({ behavior: "smooth", block: "center" });
        document.getElementById("rx-assessment-title-input")?.focus();
        return;
      }

      syncSummaryDraftFromDom(pId, c.id);
      const summaryText = summaryDrafts[pId]?.summary || readPersistedSummaryDraft(pId, c.id)?.summary || "";
      const obs = summaryDrafts[pId]?.doctorObservations || "";
      const summaryError = document.getElementById("summary-save-error");
      if (!summaryText.trim()) {
        if (summaryError) {
          summaryError.textContent = "Add a short doctor-reviewed clinical summary before saving. The patient story and AI draft are suggestions; confirm the wording yourself.";
          summaryError.style.display = "block";
        }
        const summaryField = document.getElementById("rx-summary-text");
        summaryField?.setAttribute("aria-invalid", "true");
        summaryField?.focus();
        return;
      }
      if (summaryError) summaryError.style.display = "none";
      document.getElementById("rx-summary-text")?.removeAttribute("aria-invalid");
      btn.disabled = true;

      summaryDrafts[pId] = summaryDrafts[pId] || {};
      summaryDrafts[pId].summary = summaryText;
      summaryDrafts[pId].doctorObservations = obs;

      try {
        await Consultation()?.confirmSummary(patient, {
          summary: summaryText,
          history_points: summaryDrafts[pId].historyPoints || [],
          doctor_observations: obs
        });
        await Prescription()?.saveDraft(patient);

        summaryDrafts[pId].status = "CONFIRMED";
        clearPersistedSummaryDraft(pId, c.id);
        if (c) c.confirmedClinicalSummary = { summary: summaryText, status: "CONFIRMED" };
        rerender();
      } catch (err) {
        if (summaryError) {
          summaryError.textContent = `Could not save doctor review: ${err.message}`;
          summaryError.style.display = "block";
        }
      } finally {
        btn.disabled = false;
      }
    });

    // Finalize Modal Triggers
    const modal = document.getElementById("continuous-finalize-modal");
    const attestationInput = root.querySelector("[data-explicit-attestation]");
    const syncAttestationState = () => {
      const accepted = !!attestationInput?.checked;
      const stateLabel = root.querySelector("[data-attestation-state]");
      if (stateLabel) stateLabel.textContent = accepted ? "Confirmed for this finalization" : "Pending your confirmation";
      root.querySelectorAll("[data-modal-confirm-continuous], [data-modal-save-and-finalize]").forEach(button => {
        button.disabled = !accepted;
        button.setAttribute("aria-disabled", String(!accepted));
      });
    };
    attestationInput?.addEventListener("change", syncAttestationState);
    syncAttestationState();
    root.querySelector("[data-expand-prescription-preview]")?.addEventListener("click", event => {
      const disclosure = event.currentTarget.closest(".prescription-preview-disclosure");
      if (!disclosure) return;
      const expanded = disclosure.classList.toggle("is-expanded");
      event.currentTarget.setAttribute("aria-expanded", String(expanded));
      event.currentTarget.textContent = expanded ? "Close expanded preview" : "Expand preview";
      disclosure.open = true;
    });
    root.querySelector("[data-trigger-continuous-finalize]")?.addEventListener("click", () => {
      syncSummaryDraftFromDom(pId, c.id);
      const draft = Prescription()?.getDraft(pId) || { assessment: [] };
      const currentAssessments = draft.assessment || [];
      if (!currentAssessments.length) {
        focusConsultationArea("assessment", root);
        const inlineVal = document.getElementById("assessment-inline-validation");
        if (inlineVal) {
          inlineVal.innerHTML = `
            <div class="alert-box" style="background:#fef2f2; border:2px solid #ef4444; color:#991b1b; padding:12px 14px; border-radius:6px; font-size:13.5px; font-weight:700; display:flex; align-items:center; gap:8px;">
              <span style="font-size:18px">❌</span>
              <span><b>Clinical Assessment Mandatory:</b> You must document at least one clinical diagnosis or problem before finalization.</span>
            </div>
          `;
          inlineVal.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        return;
      }
      if (attestationInput) attestationInput.checked = false;
      syncAttestationState();
      if (modal) modal.style.display = "flex";
    });

    root.querySelectorAll("[data-modal-close]").forEach(b => {
      b.addEventListener("click", () => {
        if (modal) modal.style.display = "none";
      });
    });

    // Wire in-person patient identity confirmation buttons
    root.querySelectorAll("[data-consult-confirm-identity], [data-modal-confirm-identity]").forEach(btn => {
      btn.addEventListener("click", async e => {
        e.preventDefault();
        const b = e.currentTarget;
        b.disabled = true;
        const origText = b.textContent;
        b.textContent = "Confirming Identity...";
        try {
          syncSummaryDraftFromDom(pId, c.id);
          await window.confirmPatientIdentity(patient.id, "IN_PERSON_UHID_MATCH", pInfo.uhid, b);
          rerender();
          const activeModal = document.getElementById("continuous-finalize-modal");
          if (activeModal && b.hasAttribute("data-modal-confirm-identity")) {
            activeModal.style.display = "flex";
          }
        } catch (err) {
          b.disabled = false;
          b.textContent = origText || "Retry Identity Confirmation";
          alert("Identity confirmation failed: " + err.message);
        }
      });
    });

    // Fresh presence status sync on mount
    getPresenceStatus(pId).then(st => {
      if (st) {
        const isNowConfirmed = (st.trust_state === "PATIENT_IDENTITY_CONFIRMED" || st.dimensions?.patient_identity?.state === "PATIENT_IDENTITY_CONFIRMED");
        const banner = root.querySelector(".consult-identity-banner");
        if (banner) {
          const wasConfirmed = banner.classList.contains("ok");
          if (isNowConfirmed !== wasConfirmed) {
            rerender();
          }
        }
      }
    });

    // Save Doctor Review & Finalize (One-Click Safe Flow)
    root.querySelector("[data-modal-save-and-finalize]")?.addEventListener("click", async () => {
      if (!attestationInput?.checked) return;
      const draft = Prescription()?.getDraft(pId) || { assessment: [] };
      if (!draft.assessment || !draft.assessment.length) {
        alert("Add at least one doctor-entered assessment before completing this visit.");
        if (modal) modal.style.display = "none";
        focusConsultationArea("assessment", root);
        document.getElementById("section-clinical-assessment")?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      // Capture whatever is currently typed before reading the draft, so
      // finalize never sends an empty summary the doctor actually wrote.
      syncSummaryDraftFromDom(pId, c.id);
      const summaryText = summaryDrafts[pId]?.summary || readPersistedSummaryDraft(pId, c.id)?.summary || "";
      const obs = summaryDrafts[pId]?.doctorObservations || "";
      if (!summaryText.trim()) {
        if (modal) modal.style.display = "none";
        focusConsultationArea("summary", root);
        const summaryError = document.getElementById("summary-save-error");
        if (summaryError) {
          summaryError.textContent = "Add a short doctor-reviewed clinical summary before saving. The patient story and AI draft are suggestions; confirm the wording yourself.";
          summaryError.style.display = "block";
        }
        const summaryField = document.getElementById("rx-summary-text");
        summaryField?.setAttribute("aria-invalid", "true");
        summaryField?.focus();
        return;
      }
      if (modal) modal.style.display = "none";
      try {
        // 1. Save doctor-reviewed clinical summary to backend SQLite first
        await Consultation()?.confirmSummary(patient, {
          summary: summaryText,
          history_points: summaryDrafts[pId]?.historyPoints || [],
          doctor_observations: obs
        });
        summaryDrafts[pId] = summaryDrafts[pId] || {};
        summaryDrafts[pId].status = "CONFIRMED";
        clearPersistedSummaryDraft(pId, c.id);
        if (c) c.confirmedClinicalSummary = { summary: summaryText, status: "CONFIRMED" };

        // 2. Save draft instructions from textarea
        const instr = document.getElementById("rx-instructions-input")?.value || "";
        if (draft) draft.instructions = instr;
        await Prescription()?.saveDraft(patient, { markPrefillsReviewed: true });

        // 3. Atomically finalize encounter
        const active = getActiveConsultation(patient.id);
        await API.request(`/consultations/${active.id}/finalize`, {
          method: "POST", body: JSON.stringify({attested:true})
        });
        await Consultation()?.refresh(patient);
        await Prescription()?.load(patient);
        window.SehatSaathiBackend?.invalidate(patient.id);

        rerender();
      } catch (err) {
        if (err.message && err.message.includes("Independent patient identity assurance required")) {
          const doConfirm = confirm(`Patient Physical Identity Check Required:\n\nIndependent in-person patient physical identity assurance must be confirmed via registered UHID (${pInfo.uhid || "10482"}) before finalizing and sealing protected clinical records.\n\nClick OK to confirm patient physical identity in person now and finalize.`);
          if (doConfirm) {
            try {
              await window.confirmPatientIdentity(patient.id, "IN_PERSON_UHID_MATCH", pInfo.uhid, null);
              const active = getActiveConsultation(patient.id);
              await API.request(`/consultations/${active.id}/finalize`, {
                method: "POST", body: JSON.stringify({attested:true})
              });
              await Consultation()?.refresh(patient);
              await Prescription()?.load(patient);
              window.SehatSaathiBackend?.invalidate(patient.id);
              rerender();
              return;
            } catch (cErr) {
              alert("Identity confirmation error: " + cErr.message);
            }
          }
        } else {
          alert("Error finalizing: " + err.message);
        }
      }
    });

    // Confirm Continuous Finalize
    root.querySelector("[data-modal-confirm-continuous]")?.addEventListener("click", async () => {
      if (!attestationInput?.checked) return;
      const draft = Prescription()?.getDraft(pId) || { assessment: [] };
      if (!draft.assessment || !draft.assessment.length) {
        alert("Add at least one doctor-entered assessment before completing this visit.");
        if (modal) modal.style.display = "none";
        focusConsultationArea("assessment", root);
        document.getElementById("section-clinical-assessment")?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      if (modal) modal.style.display = "none";
      try {
        // 1. Save draft instructions from textarea
        const instr = document.getElementById("rx-instructions-input")?.value || "";
        if (draft) draft.instructions = instr;

        // 2. Save draft to backend
        await Prescription()?.saveDraft(patient, { markPrefillsReviewed: true });

        // Atomically seal orders and consultation after explicit confirmation.
        const active = getActiveConsultation(patient.id);
        await API.request(`/consultations/${active.id}/finalize`, {
          method: "POST", body: JSON.stringify({attested:true})
        });
        await Consultation()?.refresh(patient);
        await Prescription()?.load(patient);
        window.SehatSaathiBackend?.invalidate(patient.id);

        rerender();
      } catch (err) {
        if (err.message && (err.message.includes("Save a doctor-reviewed clinical summary") || err.message.includes("clinical summary"))) {
          focusConsultationArea("summary", root);
          const summaryError = document.getElementById("summary-inline-error");
          if (summaryError) {
            summaryError.style.display = "block";
            summaryError.innerHTML = "⚠️ <b>Please save the doctor-reviewed summary before completing this visit.</b>";
            summaryError.scrollIntoView({ behavior: "smooth", block: "center" });
          } else {
            alert("Please save the doctor-reviewed clinical summary before finalizing.");
          }
        } else if (err.message && err.message.includes("Independent patient identity assurance required")) {
          const doConfirm = confirm(`Patient Physical Identity Check Required:\n\nIndependent in-person patient physical identity assurance must be confirmed via registered UHID (${pInfo.uhid || "10482"}) before finalizing and sealing protected clinical records.\n\nClick OK to confirm patient physical identity in person now and finalize.`);
          if (doConfirm) {
            try {
              await window.confirmPatientIdentity(patient.id, "IN_PERSON_UHID_MATCH", pInfo.uhid, null);
              const active = getActiveConsultation(patient.id);
              await API.request(`/consultations/${active.id}/finalize`, {
                method: "POST", body: JSON.stringify({attested:true})
              });
              await Consultation()?.refresh(patient);
              await Prescription()?.load(patient);
              window.SehatSaathiBackend?.invalidate(patient.id);
              rerender();
              return;
            } catch (cErr) {
              alert("Identity confirmation error: " + cErr.message);
            }
          }
        } else {
          alert("Error finalizing: " + err.message);
        }
      }
    });

    // Save Consultation Draft
    root.querySelector("[data-save-consultation-draft]")?.addEventListener("click", async () => {
      const saveStatus = root.querySelector("[data-workspace-save-status]");
      const saveButton = root.querySelector("[data-save-consultation-draft]");
      try {
        if (saveButton) saveButton.disabled = true;
        if (saveStatus) saveStatus.textContent = "Saving draft…";
        await saveConsultationDraft(patient);
        if (saveStatus) saveStatus.textContent = "Draft saved";
        setTimeout(() => { if (saveStatus) saveStatus.textContent = ""; }, 3500);
      } catch (err) {
        if (saveStatus) saveStatus.textContent = `Could not save: ${err.message}`;
        else alert("Error saving draft: " + err.message);
      } finally {
        if (saveButton) saveButton.disabled = false;
      }
    });
  }

  window.SehatSaathiContinuousConsultation = Object.freeze({
    render,
    mount,
    renderFinalizedRecord,
    mountFinalizedRecord,
    setPrefillMode
  });

  // Ensure window.SehatSaathiConsultation uses this continuous renderer
  if (window.SehatSaathiConsultation) {
    window.SehatSaathiConsultation.render = render;
    window.SehatSaathiConsultation.mount = mount;
    window.SehatSaathiConsultation.renderFinalizedRecord = renderFinalizedRecord;
    window.SehatSaathiConsultation.mountFinalizedRecord = mountFinalizedRecord;
    window.SehatSaathiConsultation.setPrefillMode = setPrefillMode;
  }
})();

