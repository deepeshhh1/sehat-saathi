/* Sehat Saathi: Doctor Prescription & Clinical Assessment Workspace */
(() => {
  "use strict";
  const API = window.SehatSaathiAPI;
  const D = window.SehatSaathiData;

  const esc = v => String(v ?? "").replace(/[&<>"]/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  }[c]));

  // In-memory cache per patient
  const cache = {}; // patientId -> prescription object from backend
  const localDrafts = {}; // patientId -> editable assessment, investigation, instructions, and partial-form drafts
  const state = {}; // patientId -> { loading: bool, saving: bool, finalizing: bool, error: null, showModal: bool, message: null }
  const medicationPrefillInFlight = new Map();
  const medicationMetaCache = {};

  function readMedicationPrefillMeta(prescriptionId) {
    if (medicationMetaCache[prescriptionId]) return medicationMetaCache[prescriptionId];
    try { return JSON.parse(localStorage.getItem(`ss-rx-prefill-${prescriptionId}`) || "{}"); }
    catch { return {}; }
  }

  function writeMedicationPrefillMeta(prescriptionId, value) {
    medicationMetaCache[prescriptionId] = value;
    try { localStorage.setItem(`ss-rx-prefill-${prescriptionId}`, JSON.stringify(value)); }
    catch { /* Backend prescription items remain authoritative if browser storage is unavailable. */ }
  }

  function usableMedicationValue(value) {
    const text = String(value ?? "").trim();
    return text && !/^(unknown|not recorded|currently taking|continue|historical prescription|n\/a)$/i.test(text) ? text : "";
  }

  function medicationIdentity(value) {
    return String(value || "").toLowerCase()
      .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b/gi, " ")
      .replace(/\b(tablet|tablets|tab|tabs|capsule|capsules|cap|caps)\b/gi, " ")
      .replace(/[^a-z0-9]+/g, "").trim();
  }

  function extractNormalizedStrength(item) {
    if (!item) return "";
    for (const field of ["strength", "dose", "medicine"]) {
      const val = String(item[field] || "").trim();
      if (!val) continue;
      const m = val.match(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b/i);
      if (m) return m[0].toLowerCase().replace(/\s+/g, "");
    }
    return "";
  }

  function isMatchingMedicationItem(itemA, itemB) {
    if (!itemA || !itemB) return false;
    const idA = medicationIdentity(itemA.medicine);
    const idB = medicationIdentity(itemB.medicine);
    if (!idA || !idB || idA !== idB) return false;
    const strA = extractNormalizedStrength(itemA);
    const strB = extractNormalizedStrength(itemB);
    if (strA && strB) return strA === strB;
    return true;
  }

  function medicationPrefillCandidates(patient) {
    const candidates = [];
    const pre = D?.preConsultations?.find(item => item.patientId === patient.id && ["CONFIRMED", "PATIENT_CONFIRMED"].includes(String(item.status || "").toUpperCase()));
    const payload = pre?.summary || pre?.payload || {};
    const summary = payload.confirmedSummary || payload.summary || payload;
    const reconciliation = window.SehatSaathiReconciliation?.results(patient.id) || [];
    const add = (item, source, allowString = false) => {
      if (typeof item === "string") {
        if (!allowString || /unclear|unknown|not sure|guggulu|herbal|supplement/i.test(item)) return;
        const wording = item.trim();
        const known = (D?.medicationAssertions || []).find(assertion => assertion.patientId === patient.id && assertion.status === "CURRENT" && assertion.canonicalName && !reconciliation.some(row => row.reviewRequired && (row.assertionIds || []).includes(assertion.id)) && (wording.toLowerCase() === String(assertion.originalWording || "").toLowerCase() || wording.toLowerCase().startsWith(String(assertion.canonicalName).toLowerCase())));
        const strength = wording.match(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b/i)?.[0] || "";
        const medicine = known?.canonicalName || wording.replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b/i, "").replace(/\b(tablet|tablets|capsule|capsules)\b/ig, "").trim();
        if (!medicine) return;
        candidates.push({ medicine, strength: known?.strength || strength, dose: known?.dose || "", frequency: known?.frequency || "", route: known?.route || "", duration: known?.duration || "", instructions: known?.instructions || "", quantity: known?.quantity || "", provenance: { label: source, sourceId: pre?.id || null, doctorEdited: false } });
        return;
      }
      if (!item || typeof item !== "object") return;
      const status = String(item.status || item.verificationStatus || item.verification_status || "").toUpperCase();
      if (["STOPPED", "DISCONTINUED", "HISTORICAL", "NEEDS_VERIFICATION", "UNRESOLVED_IDENTITY", "UNKNOWN"].includes(status)) return;
      const assertionId = item.assertionId || item.assertion_id || item.id;
      if (assertionId && reconciliation.some(row => row.reviewRequired && (row.assertionIds || []).includes(assertionId))) return;
      const canonical = usableMedicationValue(item.canonicalName || item.canonical_name || item.medicine || item.name);
      const wording = usableMedicationValue(item.originalWording || item.original_wording || item.wording);
      const medicine = canonical || (allowString ? wording : "");
      if (!medicine || /unclear|unknown|not sure/i.test(wording || medicine)) return;
      const sourceId = item.sourceId || item.source_id || item.id || pre?.id || null;
      const strength = usableMedicationValue(item.strength || item.formulation);
      const wordingStrength = !strength && wording ? wording.match(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|%)\b/i)?.[0] || "" : "";
      candidates.push({
        medicine, strength: strength || wordingStrength,
        dose: usableMedicationValue(item.dose), frequency: usableMedicationValue(item.frequency),
        route: usableMedicationValue(item.route), duration: usableMedicationValue(item.duration),
        instructions: usableMedicationValue(item.instructions), quantity: usableMedicationValue(item.quantity),
        provenance: { label: source, sourceId, doctorEdited: false }
      });
    };

    // Explicit current-medication fields from a confirmed intake are patient-reported context.
    const intakeMeds = summary.currentMedicines || summary.current_medicines || summary.activeMedications || summary.active_medicines || [];
    if (Array.isArray(intakeMeds)) intakeMeds.forEach(item => add(item, "Consultation questionnaire", true));
    // General medication collections are accepted only when each row explicitly says it is current/active.
    const structuredMeds = summary.medications || summary.medicationAssertions || summary.medication_assertions || [];
    if (Array.isArray(structuredMeds)) structuredMeds.forEach(item => {
      const status = String(item?.status || "").toUpperCase();
      if (["CURRENT", "ACTIVE", "PATIENT_REPORTED", "PATIENT_CONFIRMED"].includes(status)) add(item, "Consultation questionnaire");
    });

    const assertions = (D?.medicationAssertions || []).filter(item => item.patientId === patient.id && item.status === "CURRENT" && item.canonicalName && item.verificationStatus !== "NEEDS_VERIFICATION" && !reconciliation.some(row => row.reviewRequired && (row.assertionIds || []).includes(item.id)));
    assertions.forEach(item => {
      const source = item.sourceType === "PATIENT_REPORTED" || item.verificationStatus === "PATIENT_CONFIRMED"
        ? "Patient reported"
        : item.verificationStatus === "DOCTOR_VERIFIED" || item.sourceType === "PRESCRIPTION"
          ? "Previous verified medication"
          : "Current medication record";
      add(item, source);
    });

    // Merge repeated identities while retaining every known origin and preferring the intake's current details.
    const merged = new Map();
    candidates.forEach(candidate => {
      const key = medicationIdentity(candidate.medicine);
      if (!key) return;
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...candidate, provenance: { ...candidate.provenance, labels: [candidate.provenance.label], sourceIds: candidate.provenance.sourceId ? [candidate.provenance.sourceId] : [] } });
        return;
      }
      ["strength", "dose", "frequency", "route", "duration", "instructions", "quantity"].forEach(field => {
        if (!existing[field] && candidate[field]) existing[field] = candidate[field];
      });
      if (!existing.provenance.labels.includes(candidate.provenance.label)) existing.provenance.labels.push(candidate.provenance.label);
      if (candidate.provenance.sourceId && !existing.provenance.sourceIds.includes(candidate.provenance.sourceId)) existing.provenance.sourceIds.push(candidate.provenance.sourceId);
    });
    return [...merged.values()];
  }

  async function ensureMedicationPrefill(patient, rx) {
    if (!rx || rx.status !== "DRAFT") return rx;
    const meta = readMedicationPrefillMeta(rx.id);
    if (meta.initialized) return rx;
    if (medicationPrefillInFlight.has(rx.id)) return medicationPrefillInFlight.get(rx.id);
    const work = Promise.resolve().then(async () => {
      try {
      const candidates = medicationPrefillCandidates(patient);
      if (!candidates.length) {
        writeMedicationPrefillMeta(rx.id, { ...meta, initialized: true });
        return rx;
      }
      const createdMeta = { ...meta, initialized: false, items: meta.items || {} };
      for (const candidate of candidates) {
        const matching = (rx.items || []).find(item => isMatchingMedicationItem(item, candidate));
        if (matching) {
          if (Object.keys(createdMeta.items).length && !createdMeta.items[matching.id]) createdMeta.items[matching.id] = candidate.provenance;
          continue;
        }
        const created = await API.request(`/prescriptions/${rx.id}/items`, {
          method: "POST",
          body: JSON.stringify({
            medicine: candidate.medicine, strength: candidate.strength, dose: candidate.dose,
            frequency: candidate.frequency, route: candidate.route || "Not recorded", duration: candidate.duration,
            instructions: candidate.instructions, quantity: candidate.quantity
          })
        });
        if (created?.id) createdMeta.items[created.id] = candidate.provenance;
        writeMedicationPrefillMeta(rx.id, createdMeta);
      }
      const consultation = getConsultation(patient.id);
      const refreshed = await API.request(`/consultations/${consultation.id}/prescription`, { method: "POST" });
      createdMeta.initialized = true;
      writeMedicationPrefillMeta(rx.id, createdMeta);
      return refreshed;
      } finally {
        medicationPrefillInFlight.delete(rx.id);
      }
    });
    medicationPrefillInFlight.set(rx.id, work);
    return work;
  }

  function getConsultation(patientId) {
    return window.SehatSaathiConsultation?.get(patientId) || null;
  }

  function getPatient(patientId) {
    const raw = D?.patients?.find(p => p.id === patientId) || { id: patientId, name: "Patient", uhid: "10482", dob: "1968-06-14", gender: "male" };
    const helper = window.SehatSutraData?.getDisplayPatient || window.SehatSaathiData?.getDisplayPatient;
    return helper ? helper(raw) : raw;
  }

  function getUnresolved(patientId) {
    return (window.SehatSaathiReconciliation?.results(patientId) || []).filter(x => x.state === "UNRESOLVED_IDENTITY");
  }

  function getAppointmentToken(patientId) {
    const appt = D?.appointments?.find(a => a.patientId === patientId);
    return appt?.token || "GM-18";
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    try {
      return new Intl.DateTimeFormat("en-IN", {
        day: "numeric", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata"
      }).format(new Date(/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(isoStr) || !isoStr.includes("T") ? isoStr : isoStr + "Z"));
    } catch {
      return "Time not recorded";
    }
  }

  function normalizeAssessments(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(Boolean).map((item, idx) => {
      if (typeof item === "string") return { id: `a-${idx + 1}`, title: item, notes: "" };
      return {
        id: item.id || `a-${idx + 1}`,
        title: item.title || item.name || item.diagnosis || item.condition || "Clinical assessment",
        notes: item.notes || item.staging || item.description || ""
      };
    });
  }

  function normalizeInvestigations(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(Boolean).map((item, idx) => {
      if (typeof item === "string") return { id: `inv-${idx + 1}`, name: item, notes: "" };
      return {
        id: item.id || `inv-${idx + 1}`,
        name: item.name || item.title || item.test || "Diagnostic investigation",
        notes: item.notes || item.indication || ""
      };
    });
  }

  // Load or initialize prescription for consultation
  async function load(patient) {
    const c = getConsultation(patient.id);
    if (!c) return null;
    state[patient.id] = state[patient.id] || {};
    state[patient.id].loading = true;
    try {
      // POST /consultations/{id}/prescription gets or creates
      let rx = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
      const loadedAssessments = normalizeAssessments(rx.clinical_assessment || rx.clinicalAssessment);
      const loadedInvestigations = normalizeInvestigations(rx.investigations);
      if (!localDrafts[patient.id] || rx.status === "FINALIZED") {
        localDrafts[patient.id] = {
          assessment: loadedAssessments,
          investigations: loadedInvestigations,
          instructions: rx.doctor_instructions || "",
          pendingMed: { medicine: "", strength: "", dose: "", frequency: "", route: "Oral", duration: "", instructions: "", quantity: "" },
          pendingAssessment: { title: "", notes: "" }, medicationEdits: {}
        };
      }
      if (rx.status === "DRAFT") rx = await ensureMedicationPrefill(patient, rx);
      cache[patient.id] = rx;
      const demoSample = window.SehatSaathiDemoConsultationSample;
      if (rx.status === "DRAFT" && demoSample?.patientId === patient.id && Array.isArray(demoSample.medicineDraft)) {
        for (const item of demoSample.medicineDraft) {
          await upsertPrefilledItem(patient, item, item.provenance);
        }
        rx = cache[patient.id] || rx;
      }
      state[patient.id].loading = false;
      return rx;
    } catch (err) {
      state[patient.id].loading = false;
      state[patient.id].error = err.message;
      throw err;
    }
  }

  // Save Draft (PUT /prescriptions/{id}/draft)
  async function saveDraft(patient, { markPrefillsReviewed = false } = {}) {
    const rx = cache[patient.id];
    const draft = localDrafts[patient.id];
    if (!rx || rx.status !== "DRAFT" || !draft) return rx;
    state[patient.id].saving = true;
    try {
      const edits = draft.medicationEdits || {};
      for (const itemId of Object.keys(edits)) {
        const item = (rx.items || []).find(entry => String(entry.id) === String(itemId));
        if (!item) continue;
        await updateItem(patient, itemId, { ...item, ...edits[itemId] }, { markReviewed: true });
        delete edits[itemId];
      }
      const provenanceMeta = readMedicationPrefillMeta(rx.id);
      for (const [itemId, origin] of Object.entries(provenanceMeta.items || {})) {
        if (markPrefillsReviewed && !origin.doctorReviewed && (rx.items || []).some(item => String(item.id) === String(itemId))) {
          await updateItem(patient, itemId, (cache[patient.id]?.items || []).find(item => String(item.id) === String(itemId)) || {}, { markReviewed: true });
          markMedicationReviewed(patient.id, itemId);
        }
      }
      const latestRx = cache[patient.id] || rx;
      const updated = await API.request(`/prescriptions/${rx.id}/draft`, {
        method: "PUT",
        body: JSON.stringify({
          clinical_assessment: draft.assessment,
          investigations: draft.investigations,
          doctor_instructions: draft.instructions
        })
      });
      cache[patient.id] = { ...latestRx, ...updated, items: latestRx.items || rx.items || [] };
      state[patient.id].saving = false;
      state[patient.id].message = "Draft saved to backend";
      setTimeout(() => { if (state[patient.id]) state[patient.id].message = null; }, 3000);
      return updated;
    } catch (err) {
      state[patient.id].saving = false;
      state[patient.id].error = err.message;
      throw err;
    }
  }

  // Add Prescription Item (POST /prescriptions/{id}/items)
  async function addItem(patient, itemData) {
    const rx = cache[patient.id];
    if (!rx || rx.status !== "DRAFT") return rx;
    try {
      await API.request(`/prescriptions/${rx.id}/items`, {
        method: "POST",
        body: JSON.stringify(itemData)
      });
      const c = getConsultation(patient.id);
      const updated = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
      cache[patient.id] = updated;
      const created = (updated.items || []).find(item => !(rx.items || []).some(previous => previous.id === item.id) && String(item.medicine || "").trim().toLowerCase() === String(itemData.medicine || "").trim().toLowerCase());
      if (created?.id) {
        const meta = readMedicationPrefillMeta(rx.id);
        meta.items = meta.items || {};
        meta.items[created.id] = { labels: ["Doctor-entered"], sourceIds: [], doctorEdited: false, doctorReviewed: true };
        writeMedicationPrefillMeta(rx.id, meta);
      }
      return updated;
    } catch (err) {
      state[patient.id].error = err.message;
      throw err;
    }
  }

  // Adds an explicitly labelled, review-required medicine row to a draft.
  // It stays editable and cannot pass attestation until the doctor reviews it.
  async function addPrefilledItem(patient, itemData, provenance = {}) {
    let rx = cache[patient.id];
    if (!rx) rx = await load(patient);
    if (!rx || rx.status !== "DRAFT") return rx;
    const existing = (rx.items || []).find(item => isMatchingMedicationItem(item, itemData));
    if (existing) return rx;
    const { provenance: _ignoredProvenance, ...record } = itemData;
    await API.request(`/prescriptions/${rx.id}/items`, {
      method: "POST",
      body: JSON.stringify(record)
    });
    const c = getConsultation(patient.id);
    const updated = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
    cache[patient.id] = updated;
    const created = (updated.items || []).find(item => !(rx.items || []).some(previous => previous.id === item.id) &&
      isMatchingMedicationItem(item, itemData));
    if (created?.id) {
      const meta = readMedicationPrefillMeta(rx.id);
      meta.items = meta.items || {};
      meta.items[created.id] = { ...provenance, labels: provenance.labels || ["Patient reported"], doctorEdited: false, doctorReviewed: false };
      writeMedicationPrefillMeta(rx.id, meta);
    }
    return updated;
  }

  // Refresh an untouched prefilled row when the shipped demo defaults improve.
  // Doctor-reviewed rows are never changed by this helper.
  async function upsertPrefilledItem(patient, itemData, provenance = {}) {
    let rx = cache[patient.id];
    if (!rx) rx = await load(patient);
    if (!rx || rx.status !== "DRAFT") return rx;
    const matching = (rx.items || []).find(item => isMatchingMedicationItem(item, itemData));
    if (!matching) return addPrefilledItem(patient, itemData, provenance);
    const meta = readMedicationPrefillMeta(rx.id);
    const existingMeta = meta.items?.[matching.id];
    if (!existingMeta?.labels?.length) return rx;
    const { provenance: _ignoredProvenance, ...record } = itemData;
    const wasDoctorReviewed = !!existingMeta.doctorReviewed;
    const updatedRecord = wasDoctorReviewed
      ? Object.fromEntries(Object.entries(record).map(([field, value]) => [field,
        (!matching[field] || matching[field] === "Pending review") ? value : matching[field]
      ]))
      : record;
    const hasChange = Object.keys(updatedRecord).some(field => String(matching[field] || "") !== String(updatedRecord[field] || ""));
    if (!hasChange) return rx;
    await API.request(`/prescriptions/${rx.id}/items/${matching.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...matching, ...updatedRecord })
    });
    const c = getConsultation(patient.id);
    const updated = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
    cache[patient.id] = updated;
    meta.items[matching.id] = { ...existingMeta, ...provenance, doctorEdited: existingMeta.doctorEdited || wasDoctorReviewed, doctorReviewed: wasDoctorReviewed };
    writeMedicationPrefillMeta(rx.id, meta);
    return updated;
  }

  // Update an existing prescription line while it is still a draft.
  async function updateItem(patient, itemId, itemData, { markReviewed = true } = {}) {
    const rx = cache[patient.id];
    if (!rx || rx.status !== "DRAFT") return rx;
    await API.request(`/prescriptions/${rx.id}/items/${itemId}`, {
      method: "PUT",
      body: JSON.stringify(itemData)
    });
    const c = getConsultation(patient.id);
    const updated = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
    cache[patient.id] = updated;
    const before = (rx.items || []).find(item => String(item.id) === String(itemId)) || {};
    const edited = ["medicine", "strength", "dose", "frequency", "route", "duration", "instructions", "quantity"].some(key => String(before[key] || "") !== String(itemData[key] || ""));
    if (markReviewed) markMedicationReviewed(patient.id, itemId, edited);
    return updated;
  }

  // Delete Prescription Item (DELETE /prescriptions/{id}/items/{itemId})
  async function deleteItem(patient, itemId) {
    const rx = cache[patient.id];
    if (!rx || rx.status !== "DRAFT") return rx;
    try {
      await API.request(`/prescriptions/${rx.id}/items/${itemId}`, {
        method: "DELETE"
      });
      const c = getConsultation(patient.id);
      const updated = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
      cache[patient.id] = updated;
      const meta = readMedicationPrefillMeta(rx.id);
      if (meta.items) delete meta.items[itemId];
      writeMedicationPrefillMeta(rx.id, meta);
      return updated;
    } catch (err) {
      state[patient.id].error = err.message;
      throw err;
    }
  }

  // Finalize Prescription (POST /prescriptions/{id}/finalize)
  async function finalize(patient) {
    const rx = cache[patient.id];
    const draft = localDrafts[patient.id];
    if (!rx || rx.status !== "DRAFT") return rx;
    state[patient.id].finalizing = true;
    try {
      if (draft) await saveDraft(patient, { markPrefillsReviewed: true });
      await API.request(`/prescriptions/${rx.id}/finalize`, { method: "POST", body:JSON.stringify({attested:true}) });
      const c = getConsultation(patient.id);
      const updated = await API.request(`/consultations/${c.id}/prescription`, { method: "POST" });
      cache[patient.id] = updated;
      const D = window.SehatSaathiData;
      if (D && D.prescriptions) {
        const idx = D.prescriptions.findIndex(x => x.id === updated.id);
        const norm = {
          id: updated.id,
          patientId: updated.patient_id || updated.patientId || patient.id,
          consultationId: updated.consultation_id || updated.consultationId,
          doctorId: updated.doctor_id || updated.doctorId,
          status: updated.status,
          date: (updated.created_at || updated.createdAt || "").slice(0, 10) || "Today",
          createdAt: updated.created_at || updated.createdAt,
          finalizedAt: updated.finalized_at || updated.finalizedAt,
          clinicalAssessment: updated.clinical_assessment || updated.clinicalAssessment || [],
          investigations: updated.investigations || [],
          doctorInstructions: updated.doctor_instructions || updated.doctorInstructions || "",
          visitId: updated.visit_id || updated.visitId || null,
          sourceId: updated.source_id || updated.sourceId || null,
          items: updated.items || []
        };
        if (idx >= 0) D.prescriptions[idx] = norm;
        else D.prescriptions.push(norm);
      }
      state[patient.id].finalizing = false;
      state[patient.id].showModal = false;
      return updated;
    } catch (err) {
      state[patient.id].finalizing = false;
      state[patient.id].error = err.message;
      throw err;
    }
  }

  // Quick chips definitions
  const QUICK_ASSESSMENTS = [
    { title: "Type 2 diabetes mellitus — follow-up", notes: "Glycemic review; HbA1c elevated" },
    { title: "Essential hypertension — follow-up", notes: "Blood pressure monitoring and optimization" },
    { title: "Post-prandial dizziness — under evaluation", notes: "Rule out postprandial hypotension vs hypoglycemia" },
    { title: "Dyslipidemia — screening & review", notes: "Lipid evaluation for cardiovascular risk" }
  ];

  const QUICK_MEDICINES = [
    {
      label: "+ Metformin 500 mg",
      medicine: "Metformin", strength: "500 mg", dose: "1 tablet",
      frequency: "Twice daily after meals", route: "Oral", duration: "30 days",
      instructions: "Take with water after food; do not skip meals", quantity: "60 tablets"
    },
    {
      label: "+ Telmisartan 40 mg",
      medicine: "Telmisartan", strength: "40 mg", dose: "1 tablet",
      frequency: "Once daily morning", route: "Oral", duration: "30 days",
      instructions: "Take in the morning with water; monitor BP", quantity: "30 tablets"
    },
    {
      label: "+ Amlodipine 5 mg",
      medicine: "Amlodipine", strength: "5 mg", dose: "1 tablet",
      frequency: "Once daily morning", route: "Oral", duration: "30 days",
      instructions: "Take in the morning", quantity: "30 tablets"
    },
    {
      label: "+ Atorvastatin 10 mg",
      medicine: "Atorvastatin", strength: "10 mg", dose: "1 tablet",
      frequency: "Once daily bedtime", route: "Oral", duration: "30 days",
      instructions: "Take at bedtime", quantity: "30 tablets"
    }
  ];

  const QUICK_INVESTIGATIONS = [
    { name: "HbA1c (Glycated Hemoglobin)", notes: "Evaluate 3-month glycemic control" },
    { name: "Fasting Blood Sugar (FBS)", notes: "8-hour fasting plasma glucose" },
    { name: "Post-prandial Blood Sugar (PPBS)", notes: "2 hours after breakfast" },
    { name: "Lipid Profile (Complete)", notes: "Total cholesterol, HDL, LDL, Triglycerides" },
    { name: "Serum Creatinine & eGFR", notes: "Renal function check" },
    { name: "Urine Routine & Microalbuminuria", notes: "Early diabetic nephropathy screening" },
    { name: "ECG (12-Lead)", notes: "Baseline cardiac rhythm & ischemic check" }
  ];

  function render(patient) {
    const c = getConsultation(patient.id);
    if (!c) {
      return `<section class="rx-workspace">
        <div class="page-head">
          <div>
            <div class="eyebrow">Doctor Prescription Workspace</div>
            <h1>${esc(patient.name)}</h1>
            <p class="subtle">Start a consultation before opening the prescription workspace.</p>
          </div>
        </div>
        <div class="card empty">
          <p>No active consultation was found for this patient.</p>
          <a class="button" href="#/doctor/consultations/${esc(patient.id)}">Go to Consultation Workspace →</a>
        </div>
      </section>`;
    }

    const rx = cache[patient.id];
    const s = state[patient.id] || {};

    // Invalidate cache if consultation changed
    if (rx && c && (rx.consultation_id || rx.consultationId) && (rx.consultation_id || rx.consultationId) !== c.id) {
      delete cache[patient.id];
      delete localDrafts[patient.id];
    }

    if (!cache[patient.id] && !s.loading) {
      // Trigger lazy load
      setTimeout(async () => {
        try {
          await load(patient);
          if (window.SehatSaathiAppRerender) window.SehatSaathiAppRerender();
          else location.hash = location.hash;
        } catch (e) {
          console.error("Prescription load error:", e);
        }
      }, 0);
      return `<section class="rx-workspace">
        <div class="loading">Loading clinical prescription workspace from backend…</div>
      </section>`;
    }

    if (s.loading) {
      return `<section class="rx-workspace">
        <div class="loading">Loading clinical prescription workspace from backend…</div>
      </section>`;
    }

    const draft = localDrafts[patient.id] || { assessment: [], investigations: [], instructions: "", pendingMed: {}, pendingAssessment: {} };
    const unresolved = getUnresolved(patient.id);
    const isFinalized = rx?.status === "FINALIZED";
    const token = getAppointmentToken(patient.id);
    const pInfo = getPatient(patient.id);

    // Patient Context Header
    const contextHeader = `
      <div class="rx-patient-header">
        <div class="rx-header-crumbs">
          <a href="#/doctor/overview">Doctor Command Center</a> /
          <a href="#/doctor/consultations/${esc(patient.id)}">Consultation</a> /
          <b>Prescription Workspace</b>
        </div>
        <div class="rx-header-main">
          <div class="rx-patient-meta">
            <div class="eyebrow">Kangra District Hospital · OPD General Medicine</div>
            <h1 class="rx-patient-title">${esc(pInfo.name)}</h1>
            <div class="rx-patient-sub">
              <span><b>UHID:</b> ${esc(pInfo.uhid)}</span>
              <span>·</span>
              <span><b>Age/Sex:</b> ${pInfo.dob ? Math.floor((new Date() - new Date(pInfo.dob)) / 31557600000) : 20} Y / ${esc(pInfo.gender || "Male")}</span>
              <span>·</span>
              <span><b>OPD Token:</b> <mark class="token-chip">${esc(token)}</mark></span>
              <span>·</span>
              <span><b>Consultation:</b> <span class="tag ${c.status === "COMPLETED" ? "ok" : "warn"}">${esc(c.status === "IN_PROGRESS" ? "In progress" : c.status.toLowerCase())}</span></span>
            </div>
          </div>
          <div class="rx-header-actions">
            <span class="tag ${isFinalized ? "ok" : "warn"} rx-status-badge">
              ${isFinalized ? "✓ FINALIZED · LOCKED" : "✎ DRAFT · IN PROGRESS"}
            </span>
            <div class="rx-nav-links">
              <a class="button secondary small" href="#/doctor/consultations/${esc(patient.id)}">← Back to Consultation</a>
              <a class="button secondary small" href="#/doctor/patients/${esc(patient.id)}/clinical-story">Clinical Story</a>
            </div>
          </div>
        </div>
      </div>
    `;

    // Unresolved Medication Safety Banner
    const unresolvedAlert = unresolved.length ? `
      <section class="rx-unresolved-callout">
        <div class="rx-callout-icon">⚠️</div>
        <div class="rx-callout-content">
          <div class="rx-callout-title">Medication Reconciliation Safety Alert · Unresolved Product Identity</div>
          <p class="rx-callout-text">
            Patient reported taking: <b>“${esc(unresolved.map(u => u.displayName || u.originalWording).join("; "))}”</b>
          </p>
          <p class="rx-callout-note">
            <strong>Clinical Safety Rule:</strong> AI and clinical decision tools must <u>never</u> convert unverified herbs, local supplements, or unresolved medicines into prescriptions autonomously. This entry is retained solely for doctor evaluation. Verify product composition, dosage, and safety directly with the patient.
          </p>
        </div>
      </section>
    ` : "";

    // If Finalized: render official locked printable medical prescription
    if (isFinalized) {
      return renderFinalizedPrescription(patient, pInfo, rx, token, contextHeader, unresolvedAlert);
    }

    // Otherwise render Doctor Authoring Workspace
    return renderAuthoringWorkspace(patient, pInfo, rx, draft, s, token, contextHeader, unresolvedAlert);
  }

  function renderAuthoringWorkspace(patient, pInfo, rx, draft, s, token, contextHeader, unresolvedAlert) {
    const items = (rx.items || []).map(item => ({ ...item, ...(draft.medicationEdits?.[item.id] || {}) }));
    const hasPrefilledItems = items.some(item => (medicationMeta(patient.id, item).labels || []).length);
    const assessments = normalizeAssessments(draft.assessment || []);
    const investigations = normalizeInvestigations(draft.investigations || []);
    const instructions = draft.instructions || "";
    const pending = draft.pendingMed || {};
    const c = getConsultation(patient.id);
    const hasAssessment = assessments.length > 0;
    const hasConfirmedSummary = !!(c?.confirmedClinicalSummary || c?.confirmed_clinical_summary);
    const isReadyToFinalize = hasAssessment && hasConfirmedSummary;

    return `
      <section class="rx-workspace">
        ${contextHeader}
        ${unresolvedAlert}

        <!-- Doctor Authority Banner -->
        <div class="rx-authority-banner">
          <div class="authority-icon">🩺</div>
          <div>
            <strong>Doctor Clinical Authoring Workspace</strong>
            <p>The doctor is the sole clinical authority for diagnoses, prescriptions, investigations, and patient instructions. AI never diagnoses or prescribes autonomously.</p>
          </div>
        </div>

        ${s.message ? `<div class="rx-toast-msg ok">✓ ${esc(s.message)}</div>` : ""}
        ${s.error ? `<div class="rx-toast-msg error">✕ ${esc(s.error)}</div>` : ""}

        <!-- Section 1: Clinical Assessment -->
        <section class="card rx-card" id="rx-section-clinical-assessment">
          <div class="section-head">
            <div>
              <div class="eyebrow">Section 1 · Diagnostic Formulation</div>
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                <h2>Clinical Assessment &amp; Problem List</h2>
                <span class="tag warn" style="font-size:11px;font-weight:750">MANDATORY FOR FINALIZATION</span>
              </div>
              <p class="subtle">Doctor-authored clinical conclusions and active problems addressed during this visit. Required before finalization.</p>
            </div>
            <span class="tag neutral">DOCTOR AUTHORED</span>
          </div>

          <!-- Clear Inline Validation Message next to Clinical Assessment Field -->
          <div id="rx-assessment-inline-validation" class="clinical-assessment-validation" style="margin:12px 0;">
            ${!hasAssessment ? `
              <div class="alert-box" style="background:#fff7ed; border:1.5px solid #f97316; color:#9a3412; padding:10px 14px; border-radius:6px; font-size:13px; font-weight:600; display:flex; align-items:center; gap:8px;">
                <span style="font-size:16px">⚠️</span>
                <span><b>Clinical Assessment Required:</b> At least one clinical diagnosis or problem is mandatory before finalization. Select a quick condition above or enter below.</span>
              </div>
            ` : `
              <div style="background:#f0fdf4; border:1.5px solid #22c55e; color:#15803d; padding:8px 12px; border-radius:6px; font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:8px;">
                <span style="font-size:15px">✓</span>
                <span><b>Clinical Assessment Documented:</b> ${assessments.length} problem(s) recorded and ready for attestation.</span>
              </div>
            `}
          </div>

          <!-- Quick Assessment Chips -->
          <div class="rx-quick-chips">
            <span class="quick-label">Quick conditions:</span>
            ${QUICK_ASSESSMENTS.map((item, idx) => `
              <button type="button" class="chip-btn" data-rx-add-chip-assessment="${idx}">
                + ${esc((item?.title || "Condition").split("—")[0].trim())}
              </button>
            `).join("")}
          </div>

          <!-- Added Assessments List -->
          <div class="rx-assessment-list">
            ${assessments.length ? assessments.map((item, idx) => `
              <div class="rx-list-item">
                <div class="rx-item-bullet">${idx + 1}</div>
                <div class="rx-item-body">
                  <b>${esc(item.title || "Clinical problem")}</b>
                  ${item.notes ? `<div class="meta">${esc(item.notes)}</div>` : ""}
                </div>
                <button type="button" class="icon-btn remove-btn" data-rx-remove-assessment="${idx}" title="Remove assessment">✕</button>
              </div>
            `).join("") : `<p class="subtle empty-state">No clinical assessments added yet. Click a condition above or type below.</p>`}
          </div>

          <!-- Add Custom Assessment Form -->
          <form class="rx-inline-add-form" data-rx-add-assessment-form>
            <div class="inline-fields">
              <input id="rx-standalone-assessment-title" name="title" required placeholder="Diagnosis / Clinical Problem * (Required - e.g., Type 2 Diabetes Mellitus)" class="flex-grow">
              <input name="notes" placeholder="Clinical notes / staging (optional)" class="flex-grow">
              <button type="submit" class="button secondary small">+ Add Assessment</button>
            </div>
          </form>
        </section>

        <!-- Section 2: Prescribed Medications -->
        <section class="card rx-card">
          <div class="section-head">
            <div>
              <div class="eyebrow">Section 2 · Pharmacotherapy</div>
              <h2>Prescribed Medications (Rx)</h2>
              <p class="subtle">Enter medications prescribed for this patient with strength, dose, route, frequency, and instructions.</p>
            </div>
            <span class="tag neutral">DOCTOR AUTHORED</span>
          </div>

          ${hasPrefilledItems ? `<p class="subtle" style="margin:0 0 10px"><span class="tag neutral">Prefilled from consultation</span> <b>Doctor review required.</b> These remain editable draft context until reviewed and saved.</p>` : ''}

          <!-- Quick Medication Chips -->
          <div class="rx-quick-chips">
            <span class="quick-label">Quick prefill:</span>
            ${QUICK_MEDICINES.map((item, idx) => `
              <button type="button" class="chip-btn" data-rx-prefill-med="${idx}">
                ${esc(item.label)}
              </button>
            `).join("")}
          </div>

          <!-- Prescribed Medications Table -->
          <div class="table-wrap rx-table-wrap">
            <table class="rx-table">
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
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${items.length ? items.map((item, idx) => `
                  <tr>
                    <td><b>${idx + 1}</b></td>
                  <td>
                    <strong>${esc(item.medicine)}</strong>
                    ${item.strength ? `<span class="strength-badge">${esc(item.strength)}</span>` : ""}
                    <small class="meta" style="display:block">${esc((medicationMeta(patient.id, item).labels || []).join(" · ") || "Source not recorded")}${medicationMeta(patient.id, item).doctorEdited ? " · Doctor-edited" : ""}${medicationMeta(patient.id, item).labels?.length && !medicationMeta(patient.id, item).doctorReviewed ? " · Review and save required" : medicationMeta(patient.id, item).doctorReviewed ? " · Doctor-reviewed" : ""}</small>
                    </td>
                    <td>${esc(item.dose || "1 tablet")}</td>
                    <td><span class="freq-badge">${esc(item.frequency || "Daily")}</span></td>
                    <td>${esc(item.route || "Oral")}</td>
                    <td>${esc(item.duration || "30 days")}</td>
                    <td class="meta">${esc(item.instructions || "After food")}</td>
                    <td><b>${esc(item.quantity || "—")}</b></td>
                    <td style="text-align:right">
                      <button type="button" class="icon-btn remove-btn" data-rx-remove-item="${esc(item.id)}" title="Remove medication">✕</button>
                    </td>
                  </tr>
                `).join("") : `
                  <tr>
                    <td colspan="9" class="subtle empty-table-cell">No medications entered. Use the form below or quick prefill chips.</td>
                  </tr>
                `}
              </tbody>
            </table>
          </div>

          <!-- Detailed Medicine Entry Form -->
          <form class="rx-med-form" data-rx-add-med-form>
            <h3>Add a Prescribed Medication</h3>
            <div class="form-row three-col">
              <label>
                Medicine Name *
                <input required name="medicine" id="rx-input-medicine" value="${esc(pending.medicine || "")}" placeholder="e.g., Metformin">
              </label>
              <label>
                Strength / Formulation
                <input name="strength" id="rx-input-strength" value="${esc(pending.strength || "")}" placeholder="e.g., 500 mg">
              </label>
              <label>
                Route
                <select name="route" id="rx-input-route">
                  <option value="Oral" ${pending.route === "Oral" || !pending.route ? "selected" : ""}>Oral</option>
                  <option value="Subcutaneous" ${pending.route === "Subcutaneous" ? "selected" : ""}>Subcutaneous</option>
                  <option value="Topical" ${pending.route === "Topical" ? "selected" : ""}>Topical</option>
                  <option value="Inhalation" ${pending.route === "Inhalation" ? "selected" : ""}>Inhalation</option>
                  <option value="Intramuscular" ${pending.route === "Intramuscular" ? "selected" : ""}>Intramuscular (IM)</option>
                  <option value="Intravenous" ${pending.route === "Intravenous" ? "selected" : ""}>Intravenous (IV)</option>
                </select>
              </label>
            </div>

            <div class="form-row four-col">
              <label>
                Dose
                <input name="dose" id="rx-input-dose" value="${esc(pending.dose || "1 tablet")}" placeholder="e.g., 1 tablet">
              </label>
              <label>
                Frequency
                <input name="frequency" id="rx-input-frequency" value="${esc(pending.frequency || "Twice daily after meals")}" placeholder="e.g., Twice daily after meals">
              </label>
              <label>
                Duration
                <input name="duration" id="rx-input-duration" value="${esc(pending.duration || "30 days")}" placeholder="e.g., 30 days">
              </label>
              <label>
                Quantity
                <input name="quantity" id="rx-input-quantity" value="${esc(pending.quantity || "60 tablets")}" placeholder="e.g., 60 tablets">
              </label>
            </div>

            <div class="form-row single-col">
              <label>
                Special Instructions
                <input name="instructions" id="rx-input-instructions" value="${esc(pending.instructions || "Take with water after meals")}" placeholder="e.g., Take with water after meals; monitor home blood sugar">
              </label>
            </div>

            <div class="form-actions">
              <button type="submit" class="button small" disabled>+ Add Medication to Prescription</button>
            </div>
          </form>
        </section>

        <!-- Section 3: Investigations / Lab Orders -->
        <section class="card rx-card">
          <div class="section-head">
            <div>
              <div class="eyebrow">Section 3 · Diagnostic Orders</div>
              <h2>Investigations & Laboratory Orders</h2>
              <p class="subtle">Tests ordered to monitor diabetes, hypertension, and evaluate reported dizziness.</p>
            </div>
            <span class="tag neutral">DOCTOR AUTHORED</span>
          </div>

          <!-- Quick Investigation Chips -->
          <div class="rx-quick-chips">
            <span class="quick-label">Quick lab orders:</span>
            ${QUICK_INVESTIGATIONS.map((item, idx) => `
              <button type="button" class="chip-btn" data-rx-add-chip-inv="${idx}">
                + ${esc((item?.name || "Test").split("(")[0].trim())}
              </button>
            `).join("")}
          </div>

          <!-- Ordered Investigations List -->
          <div class="rx-inv-list">
            ${investigations.length ? investigations.map((item, idx) => `
              <div class="rx-list-item">
                <div class="rx-item-bullet">🧪</div>
                <div class="rx-item-body">
                  <b>${esc(item.name || "Diagnostic test")}</b>
                  ${item.notes ? `<div class="meta">${esc(item.notes)}</div>` : ""}
                </div>
                <button type="button" class="icon-btn remove-btn" data-rx-remove-inv="${idx}" title="Remove investigation">✕</button>
              </div>
            `).join("") : `<p class="subtle empty-state">No investigations ordered. Click a test above or enter below.</p>`}
          </div>

          <!-- Add Custom Investigation Form -->
          <form class="rx-inline-add-form" data-rx-add-inv-form>
            <div class="inline-fields">
              <input name="name" required placeholder="Test Name (e.g., HbA1c, Serum Creatinine)" class="flex-grow">
              <input name="notes" placeholder="Clinical indication / fasting note" class="flex-grow">
              <button type="submit" class="button secondary small">+ Order Test</button>
            </div>
          </form>
        </section>

        <!-- Section 4: Doctor Instructions & Advice -->
        <section class="card rx-card">
          <div class="section-head">
            <div>
              <div class="eyebrow">Section 4 · Patient Advice</div>
              <h2>Doctor Instructions, Diet & Follow-up</h2>
              <p class="subtle">Author dietary recommendations, lifestyle precautions, follow-up timeline, and emergency red flags.</p>
            </div>
            <span class="tag neutral">DOCTOR AUTHORED</span>
          </div>

          <div class="rx-instructions-editor">
            <label for="rx-instructions-input"><b>Clinical Advice, Lifestyle & Follow-up Instructions</b></label>
            <textarea id="rx-instructions-input" rows="7" class="rx-textarea">${esc(instructions)}</textarea>
          </div>
        </section>

        <!-- Section 5: Review & Finalization -->
        <section class="card rx-review-card">
          <div class="section-head">
            <div>
              <div class="eyebrow">Review & Finalize</div>
              <h2>Prescription Summary</h2>
              <p class="subtle">Review all authored sections before locking this prescription record.</p>
            </div>
          </div>

          <div class="rx-summary-grid">
            <div class="rx-summary-metric" style="${!hasAssessment ? 'border:1.5px solid #ef4444; background:#fef2f2;' : ''}">
              <span class="metric-num">${assessments.length}</span>
              <span class="metric-label">Assessments ${!hasAssessment ? '(MANDATORY)' : '✓'}</span>
            </div>
            <div class="rx-summary-metric">
              <span class="metric-num">${items.length}</span>
              <span class="metric-label">Medicines (Optional)</span>
            </div>
            <div class="rx-summary-metric">
              <span class="metric-num">${investigations.length}</span>
              <span class="metric-label">Lab Orders (Optional)</span>
            </div>
            <div class="rx-summary-metric">
              <span class="metric-num">${instructions ? "✓" : "—"}</span>
              <span class="metric-label">Advice (Optional)</span>
            </div>
          </div>

          <!-- Mandatory Assessment / Final Review Status Box -->
          <div style="margin:16px 0; padding:12px 16px; border-radius:8px; font-size:13.5px; font-weight:700; ${!hasAssessment ? 'background:#fef2f2; border:1.5px solid #ef4444; color:#991b1b;' : (hasConfirmedSummary ? 'background:#f0fdf4; border:1.5px solid #22c55e; color:#15803d;' : 'background:#fff7ed; border:1.5px solid #f97316; color:#9a3412;')}">
            ${!hasAssessment
              ? '⚠️ Clinical Assessment missing — required before finalization. Please add at least one problem in Section 1.'
              : (hasConfirmedSummary
                ? '✓ Doctor review saved & clinical assessment confirmed. Ready to finalize.'
                : '⚠️ Doctor review unsaved — clinical summary will be confirmed upon finalization.')}
          </div>

          <!-- Warning Banner -->
          <div class="rx-finalize-warning">
            <span class="warning-icon">🔒</span>
            <div>
              <strong>Final prescription is authored and confirmed by the doctor.</strong>
              <p>Once finalized, this prescription is locked as an immutable clinical record and cannot be edited. It will be signed with Dr. Divya Mehta's attestation and become available in the patient's portal.</p>
            </div>
          </div>

          <div class="rx-action-bar">
            <button type="button" class="button secondary" data-rx-save-draft ${s.saving ? "disabled" : ""}>
              ${s.saving ? "Saving Draft…" : "💾 Save Draft"}
            </button>
            <button type="button" class="button rx-finalize-btn" data-rx-trigger-finalize ${(!hasAssessment || s.finalizing) ? 'disabled style="opacity:0.5; cursor:not-allowed;" title="Clinical Assessment is required before finalization"' : ''}>
              ${s.finalizing ? "Finalizing…" : "🔒 Finalize Prescription"}
            </button>
          </div>
        </section>

        <!-- Finalize Confirmation Modal -->
        ${s.showModal ? `
          <div class="rx-modal-backdrop">
            <div class="rx-modal-card">
              <div class="rx-modal-head">
                <span class="modal-icon">🔒</span>
                <h2>Finalize and Lock Prescription?</h2>
              </div>
              <p class="rx-modal-body">
                You are about to finalize the prescription for <b>${esc(pInfo.name)}</b> (UHID: ${esc(pInfo.uhid)} · Token: ${esc(token)}).
                <br><br>
                This action will affix your clinical attestation (<b>Dr. Divya Mehta, MD Medicine</b>) and permanently lock this prescription against further modifications.
              </p>

              <div class="rx-modal-checklist" style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:12px 14px; margin:14px 0; font-size:13px">
                <div style="font-size:11px; font-weight:750; color:#475569; text-transform:uppercase; margin-bottom:8px">Clinical Safety Checklist</div>
                <div style="margin-bottom:6px">
                  ${hasAssessment ? `
                    <span style="color:#16a34a; font-weight:700">✓ <b>Clinical Assessment:</b> ${assessments.length} problem(s) documented</span>
                  ` : `
                    <span style="color:#ef4444; font-weight:700">❌ <b>Clinical Assessment:</b> Missing (MANDATORY before finalization)</span>
                  `}
                </div>
                <div style="margin-bottom:6px">✓ <b>Prescriptions:</b> ${items.length ? `${items.length} medication(s) ordered` : 'No medicines prescribed (optional)'}</div>
                <div style="margin-bottom:6px">✓ <b>Investigations:</b> ${investigations.length ? `${investigations.length} diagnostic order(s)` : 'No tests ordered (optional)'}</div>
                <div style="margin-bottom:4px">
                  ${hasConfirmedSummary ? `
                    <span style="color:#16a34a; font-weight:700">✓ Doctor-reviewed clinical summary saved in consultation</span>
                  ` : `
                    <span style="color:#d97706; font-weight:700">⚠️ Clinical summary not yet saved in consultation</span>
                    <div style="font-size:12px; color:#b45309; margin-top:2px">The doctor-reviewed clinical summary will be confirmed upon finalization.</div>
                  `}
                </div>
              </div>

              <div class="rx-modal-actions">
                <button type="button" class="button secondary" data-rx-modal-cancel>Cancel</button>
                ${!hasAssessment ? `
                  <button type="button" class="button rx-finalize-btn" disabled style="opacity:0.5; cursor:not-allowed;" title="Clinical Assessment is mandatory">Assessment Required to Finalize</button>
                ` : (hasConfirmedSummary ? `
                  <button type="button" class="button rx-finalize-btn" data-rx-modal-confirm>Yes, Finalize Prescription</button>
                ` : `
                  <button type="button" class="button rx-finalize-btn" data-rx-modal-save-and-finalize style="font-weight:750">💾 Save Doctor Review &amp; Finalize</button>
                `)}
              </div>
            </div>
          </div>
        ` : ""}
      </section>
    `;
  }

  function renderFinalizedPrescription(patient, pInfo, rx, token, contextHeader, unresolvedAlert) {
    const items = rx.items || [];
    const assessments = normalizeAssessments(rx.clinical_assessment || rx.clinicalAssessment);
    const investigations = normalizeInvestigations(rx.investigations);
    const instructions = rx.doctor_instructions || rx.doctorInstructions || "";
    const finalizedTime = formatTime(rx.finalized_at || rx.finalizedAt || rx.created_at);

    return `
      <section class="rx-workspace rx-finalized-view">
        ${contextHeader}

        <div class="rx-print-actions">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <button type="button" class="button" data-rx-print>🖨️ Print / Save PDF</button>
            <a class="button secondary" href="#/doctor/prescriptions">← Prescriptions Overview</a>
            <a class="button secondary" href="#/doctor/consultations/${esc(patient.id)}">← Return to Consultation</a>
          </div>
          <button type="button" class="button" data-bc-start>Start New Consultation for Today’s OPD →</button>
        </div>

        <section class="card" style="margin:0 0 18px"><div class="eyebrow">CONSULTATION SAVED</div><p class="subtle">Payment is available after lab and pharmacist bill review.</p><a class="button primary" href="#/doctor/lab-pharmacy/${esc(patient.id)}/${esc(rx.consultationId || rx.consultation_id || "")}">Proceed to Lab &amp; Pharmacist →</a></section>

        <!-- Official Printable Prescription Document -->
        <article class="rx-document">
          <!-- Hospital & Department Header -->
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
              <div class="rx-stamp-tag">FINALIZED MEDICAL RECORD</div>
              <div class="rx-stamp-meta">Date: ${esc(finalizedTime)}</div>
              <div class="rx-stamp-id">Rx ID: ${esc(rx.id)}</div>
            </div>
          </header>

          <div class="rx-doc-divider"></div>

          <!-- Doctor & Patient Details Grid -->
          <div class="rx-doc-meta-grid">
            <div class="rx-doc-col">
              <div class="doc-label">CONSULTANT PHYSICIAN</div>
              <div class="doc-val"><b>Dr. Divya Mehta</b>, MD (General Medicine)</div>
              <div class="doc-sub">Registration No: MCI-2014-4821</div>
            </div>
            <div class="rx-doc-col">
              <div class="doc-label">PATIENT DETAILS</div>
              <div class="doc-val"><b>${esc(pInfo.name)}</b> (${pInfo.dob ? Math.floor((new Date() - new Date(pInfo.dob)) / 31557600000) : 20} Y / ${esc(pInfo.gender || "Male")})</div>
              <div class="doc-sub">UHID: ${esc(pInfo.uhid)} · OPD Token: ${esc(token)}</div>
            </div>
          </div>

          <div class="rx-doc-divider"></div>

          <!-- 1. Clinical Assessment / Diagnosis -->
          <div class="rx-doc-section">
            <h3 class="rx-doc-sec-title">1. CLINICAL ASSESSMENT & DIAGNOSIS</h3>
            <div class="rx-doc-assessment-list">
              ${assessments.length ? assessments.map((item, idx) => `
                <div class="rx-doc-row">
                  <b>${idx + 1}. ${esc(item.title || "Clinical assessment")}</b>
                  ${item.notes ? `<span class="doc-note">— ${esc(item.notes)}</span>` : ""}
                </div>
              `).join("") : `<p class="subtle">No clinical assessment documented.</p>`}
            </div>
          </div>

          <!-- 2. Prescribed Medications (Rx) -->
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
                ${items.length ? items.map((item, idx) => `
                  <tr>
                    <td>${idx + 1}</td>
                    <td>
                      <b>${esc(item.medicine)}</b>
                      ${item.strength ? ` ${esc(item.strength)}` : ""}
                    </td>
                    <td>${esc(item.dose || "1 tab")}</td>
                    <td><b>${esc(item.frequency || "Daily")}</b></td>
                    <td>${esc(item.route || "Oral")}</td>
                    <td>${esc(item.duration || "30 days")}</td>
                    <td>${esc(item.instructions || "After meals")}</td>
                    <td>${esc(item.quantity || "—")}</td>
                  </tr>
                `).join("") : `
                  <tr>
                    <td colspan="8" class="subtle">No medications prescribed.</td>
                  </tr>
                `}
              </tbody>
            </table>
          </div>

          <!-- 3. Investigations Ordered -->
          ${investigations.length ? `
            <div class="rx-doc-section">
              <h3 class="rx-doc-sec-title">3. LABORATORY & DIAGNOSTIC ORDERS</h3>
              <div class="rx-doc-inv-list">
                ${investigations.map((item, idx) => `
                  <div class="rx-doc-row">
                    <b>${idx + 1}. ${esc(item.name || "Diagnostic test")}</b>
                    ${item.notes ? `<span class="doc-note">(${esc(item.notes)})</span>` : ""}
                  </div>
                `).join("")}
              </div>
            </div>
          ` : ""}

          <!-- 4. Doctor Instructions & Advice -->
          ${instructions ? `
            <div class="rx-doc-section">
              <h3 class="rx-doc-sec-title">4. DOCTOR INSTRUCTIONS & PATIENT ADVICE</h3>
              <div class="rx-doc-instructions">${esc(instructions)}</div>
            </div>
          ` : ""}

          <!-- Attestation & Signature Block -->
          <footer class="rx-doc-footer">
            <div class="rx-footer-note">
              <small>This electronic prescription is authored, verified, and sealed by the attending doctor at Kangra District Hospital. It is an immutable legal medical document.</small>
            </div>
            <div class="rx-signature-block">
              <div class="signature-stamp">✓ CLINICALLY VERIFIED</div>
              <div class="sig-name">Dr. Divya Mehta</div>
              <div class="sig-title">MD (General Medicine)</div>
              <div class="sig-reg">Reg No: MCI-2014-4821</div>
            </div>
          </footer>
        </article>
      </section>
    `;
  }

  function mount(patient, rerender) {
    const main = document.getElementById("main-content");
    if (main?.dataset.prescriptionMounted === "true") return;
    if (main) main.dataset.prescriptionMounted = "true";
    const root = document.getElementById("main-content");
    if (!root) return;

    // Payment intents are shown only after the Lab & Pharmacist bill review stage.

    // Click handler
    root.addEventListener("click", async e => {
      const b = e.target.closest("button");
      if (!b) return;

      const pId = patient.id;
      const draft = localDrafts[pId];

      // Print
      if (b.hasAttribute("data-rx-print")) {
        window.print();
        return;
      }


      // Quick assessment chip
      if (b.hasAttribute("data-rx-add-chip-assessment")) {
        const idx = parseInt(b.getAttribute("data-rx-add-chip-assessment"), 10);
        const item = QUICK_ASSESSMENTS[idx];
        if (item && item.title && draft) {
          draft.assessment.push({ id: `a-${Date.now()}`, title: item.title, notes: item.notes || "" });
          draft.pendingAssessment = { title: "", notes: "" };
          rerender();
        }
        return;
      }

      // Remove assessment
      if (b.hasAttribute("data-rx-remove-assessment")) {
        const idx = parseInt(b.getAttribute("data-rx-remove-assessment"), 10);
        if (draft) {
          draft.assessment.splice(idx, 1);
          rerender();
        }
        return;
      }

      // Quick medicine prefill
      if (b.hasAttribute("data-rx-prefill-med")) {
        const idx = parseInt(b.getAttribute("data-rx-prefill-med"), 10);
        const med = QUICK_MEDICINES[idx];
        if (med) {
          document.getElementById("rx-input-medicine").value = med.medicine;
          document.getElementById("rx-input-strength").value = med.strength;
          document.getElementById("rx-input-dose").value = med.dose;
          document.getElementById("rx-input-frequency").value = med.frequency;
          document.getElementById("rx-input-route").value = med.route;
          document.getElementById("rx-input-duration").value = med.duration;
          document.getElementById("rx-input-quantity").value = med.quantity;
          document.getElementById("rx-input-instructions").value = med.instructions;
          document.getElementById("rx-input-medicine").dispatchEvent(new Event("input", {bubbles:true}));
          syncPendingMedicineDraft(patient.id);
        }
        return;
      }

      // Remove prescription item
      if (b.hasAttribute("data-rx-remove-item")) {
        const itemId = b.getAttribute("data-rx-remove-item");
        try {
          await deleteItem(patient, itemId);
          delete localDrafts[patient.id]?.medicationEdits?.[itemId];
          rerender();
        } catch (err) {
          alert("Error removing item: " + err.message);
        }
        return;
      }

      // Quick investigation chip
      if (b.hasAttribute("data-rx-add-chip-inv")) {
        const idx = parseInt(b.getAttribute("data-rx-add-chip-inv"), 10);
        const inv = QUICK_INVESTIGATIONS[idx];
        if (inv && inv.name && draft) {
          draft.investigations.push({ id: `inv-${Date.now()}`, name: inv.name, notes: inv.notes || "" });
          rerender();
        }
        return;
      }

      // Remove investigation
      if (b.hasAttribute("data-rx-remove-inv")) {
        const idx = parseInt(b.getAttribute("data-rx-remove-inv"), 10);
        if (draft) {
          draft.investigations.splice(idx, 1);
          rerender();
        }
        return;
      }

      // Save Draft
      if (b.hasAttribute("data-rx-save-draft")) {
        const textEl = document.getElementById("rx-instructions-input");
        if (textEl && draft) draft.instructions = textEl.value;
        try {
          await saveDraft(patient);
          rerender();
        } catch (err) {
          alert("Error saving draft: " + err.message);
        }
        return;
      }

      // Trigger Finalize Modal
      if (b.hasAttribute("data-rx-trigger-finalize")) {
        if (!draft || !draft.assessment || !draft.assessment.length) {
          const inlineVal = document.getElementById("rx-assessment-inline-validation");
          if (inlineVal) {
            inlineVal.scrollIntoView({ behavior: "smooth", block: "center" });
          }
          alert("Clinical Assessment is mandatory before finalization. Please add at least one problem in Section 1.");
          return;
        }
        const textEl = document.getElementById("rx-instructions-input");
        if (textEl && draft) draft.instructions = textEl.value;
        state[pId] = state[pId] || {};
        state[pId].showModal = true;
        rerender();
        return;
      }

      // Modal Cancel
      if (b.hasAttribute("data-rx-modal-cancel")) {
        state[pId] = state[pId] || {};
        state[pId].showModal = false;
        rerender();
        return;
      }

      // Modal Confirm Finalize
      if (b.hasAttribute("data-rx-modal-confirm")) {
        if (!draft || !draft.assessment || !draft.assessment.length) {
          alert("Clinical Assessment is mandatory before finalization. Please add at least one problem in Section 1.");
          state[pId] = state[pId] || {};
          state[pId].showModal = false;
          rerender();
          return;
        }
        try {
          await finalize(patient);
          rerender();
        } catch (err) {
          alert("Error finalizing prescription: " + err.message);
        }
        return;
      }

      // Modal Save Doctor Review & Finalize (One-Click Safe Flow from Prescription Workspace)
      if (b.hasAttribute("data-rx-modal-save-and-finalize")) {
        if (!draft || !draft.assessment || !draft.assessment.length) {
          alert("Clinical Assessment is mandatory before finalization. Please add at least one problem in Section 1.");
          state[pId] = state[pId] || {};
          state[pId].showModal = false;
          rerender();
          return;
        }
        try {
          const c = getConsultation(pId);
          if (c && window.SehatSaathiConsultation?.confirmSummary) {
            const pre = D?.preConsultations?.find(p => p.patientId === pId);
            const concernText = pre?.concern || "Post-prandial dizziness (lunch ke baad sir ghumna) for the last 3 days";
            const pInfo = getPatient(pId);
            const chronicStr = (pInfo?.chronicConditions || []).join(", ") || "Type 2 Diabetes Mellitus, Essential Hypertension";
            await window.SehatSaathiConsultation.confirmSummary(patient, {
              summary: `Doctor-reviewed clinical summary for ${pInfo.name}. Chief concern: ${concernText}. Chronic conditions: ${chronicStr}. Evaluated in OPD with prescribed medications and diagnostic follow-up.`,
              history_points: [
                { text: `Chief Concern: ${concernText}`, provenance: "PATIENT_REPORTED", sourceId: pre?.id || "src-sehat-sankalan" },
                { text: `Chronic Conditions: ${chronicStr}`, provenance: "EXISTING_RECORD", sourceId: "src-ehr-baseline" }
              ],
              doctor_observations: "Patient examined in General Medicine OPD. Prescription orders and diagnostic instructions reviewed and attested."
            });
            await window.SehatSaathiConsultation.refresh(patient);
          }
          await finalize(patient);
          rerender();
        } catch (err) {
          alert("Error finalizing prescription: " + err.message);
        }
        return;
      }
    });

    // Add Custom Assessment Form submit
    root.querySelector("[data-rx-add-assessment-form]")?.addEventListener("submit", e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = Object.fromEntries(new FormData(form));
      const draft = localDrafts[patient.id];
      if (draft && data.title) {
        draft.assessment.push({ id: `a-${Date.now()}`, title: data.title.trim(), notes: data.notes?.trim() || "" });
        draft.pendingAssessment = { title: "", notes: "" };
        form.reset();
        rerender();
      }
    });

    const medForm = root.querySelector("[data-rx-add-med-form]");
    const medicineInput = medForm?.elements.namedItem("medicine");
    const addMedicineButton = medForm?.querySelector('button[type="submit"]');
    const updateMedicineButton = () => {
      if (addMedicineButton) addMedicineButton.disabled = !medicineInput?.value.trim();
    };
    medicineInput?.addEventListener("input", updateMedicineButton);
    updateMedicineButton();

    medForm?.addEventListener("submit", async e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = Object.fromEntries(new FormData(form));
      data.medicine = data.medicine.trim();
      if (!data.medicine) return;
      addMedicineButton.disabled = true;
      try {
        await addItem(patient, data);
        const rxDraft = localDrafts[patient.id];
        if (rxDraft) rxDraft.pendingMed = { medicine: "", strength: "", dose: "", frequency: "", route: "Oral", duration: "", instructions: "", quantity: "" };
        form.reset();
        // Restore default route
        if (document.getElementById("rx-input-route")) document.getElementById("rx-input-route").value = "Oral";
        rerender();
      } catch (err) {
        alert("Error adding medication: " + err.message);
      } finally {
        updateMedicineButton();
      }
    });

    // Add Custom Investigation Form submit
    root.querySelector("[data-rx-add-inv-form]")?.addEventListener("submit", e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = Object.fromEntries(new FormData(form));
      const draft = localDrafts[patient.id];
      if (draft && data.name) {
        draft.investigations.push({ id: `inv-${Date.now()}`, name: data.name.trim(), notes: data.notes?.trim() || "" });
        form.reset();
        rerender();
      }
    });

    // Preserve the in-progress medication form between consultation rerenders.
    const pendingMedicineFields = {
      "rx-input-medicine": "medicine",
      "rx-input-strength": "strength",
      "rx-input-dose": "dose",
      "rx-input-frequency": "frequency",
      "rx-input-route": "route",
      "rx-input-duration": "duration",
      "rx-input-instructions": "instructions",
      "rx-input-quantity": "quantity"
    };
    Object.entries(pendingMedicineFields).forEach(([id, key]) => {
      const field = document.getElementById(id);
      if (!field) return;
      const pending = localDrafts[patient.id]?.pendingMed || {};
      if (Object.prototype.hasOwnProperty.call(pending, key) && pending[key] !== "") field.value = pending[key];
      const sync = () => syncPendingMedicineDraft(patient.id);
      field.addEventListener("input", sync);
      field.addEventListener("change", sync);
    });

    root.addEventListener("submit", async e => {
      const form = e.target.closest("form[data-rx-edit-item]");
      if (!form) return;
      e.preventDefault();
      const itemId = form.dataset.rxEditItem;
      const data = Object.fromEntries(new FormData(form));
      try {
        await updateItem(patient, itemId, data);
        delete localDrafts[patient.id]?.medicationEdits?.[itemId];
        rerender();
      } catch (err) {
        alert("Error updating prescription item: " + err.message);
      }
    });

    const captureRowEdit = event => {
      const form = event.target?.form;
      if (form?.matches("form[data-rx-edit-item]")) captureMedicationEdit(patient.id, form);
    };
    root.addEventListener("input", captureRowEdit);
    root.addEventListener("change", captureRowEdit);

    const assessmentForm = root.querySelector("[data-rx-add-assessment-form]");
    if (assessmentForm) {
      const localDraft = localDrafts[patient.id];
      if (localDraft) {
        const pendingAssessment = localDraft.pendingAssessment || (localDraft.pendingAssessment = { title: "", notes: "" });
        const titleField = assessmentForm.elements.namedItem("title");
        const notesField = assessmentForm.elements.namedItem("notes");
        if (titleField && pendingAssessment.title) titleField.value = pendingAssessment.title;
        if (notesField && pendingAssessment.notes) notesField.value = pendingAssessment.notes;
        const syncAssessment = () => {
          if (!localDrafts[patient.id]) return;
          localDrafts[patient.id].pendingAssessment = {
            title: titleField?.value || "",
            notes: notesField?.value || ""
          };
        };
        titleField?.addEventListener("input", syncAssessment);
        notesField?.addEventListener("input", syncAssessment);
      }
    }

    // Textarea input sync
    const textEl = document.getElementById("rx-instructions-input");
    if (textEl) {
      textEl.addEventListener("input", () => {
        const draft = localDrafts[patient.id];
        if (draft) draft.instructions = textEl.value;
      });
    }
  }

  function markMedicationReviewed(patientId, itemId, doctorEdited = false) {
    const rx = cache[patientId];
    if (!rx?.id) return;
    const meta = readMedicationPrefillMeta(rx.id);
    meta.items = meta.items || {};
    const existing = meta.items[itemId] || { labels: [], sourceIds: [] };
    meta.items[itemId] = { ...existing, doctorEdited: !!existing.doctorEdited || doctorEdited, doctorReviewed: true };
    writeMedicationPrefillMeta(rx.id, meta);
  }

  function captureMedicationEdit(patientId, form) {
    const draft = localDrafts[patientId];
    if (!draft || !form?.dataset?.rxEditItem) return;
    const data = Object.fromEntries(new FormData(form));
    draft.medicationEdits = draft.medicationEdits || {};
    draft.medicationEdits[form.dataset.rxEditItem] = data;
  }

  function medicationMeta(patientId, item) {
    const rxId = cache[patientId]?.id;
    const meta = rxId ? readMedicationPrefillMeta(rxId) : {};
    return meta.items?.[item?.id] || { labels: [], sourceIds: [], doctorEdited: false, doctorReviewed: false };
  }

  function hasUnreviewedPrefilledMedication(patientId) {
    const rx = cache[patientId];
    if (!rx || rx.status !== "DRAFT") return false;
    const meta = readMedicationPrefillMeta(rx.id);
    return Object.values(meta.items || {}).some(item => item.labels?.length && !item.doctorReviewed);
  }

  function syncPendingMedicineDraft(patientId) {
    const draft = localDrafts[patientId];
    if (!draft) return;
    draft.pendingMed = draft.pendingMed || { medicine: "", strength: "", dose: "", frequency: "", route: "Oral", duration: "", instructions: "", quantity: "" };
    const fields = {
      "rx-input-medicine": "medicine",
      "rx-input-strength": "strength",
      "rx-input-dose": "dose",
      "rx-input-frequency": "frequency",
      "rx-input-route": "route",
      "rx-input-duration": "duration",
      "rx-input-instructions": "instructions",
      "rx-input-quantity": "quantity"
    };
    Object.entries(fields).forEach(([id, key]) => {
      const field = document.getElementById(id);
      if (field) draft.pendingMed[key] = field.value;
    });
  }

  window.SehatSaathiPrescription = Object.freeze({
    get: id => cache[id] || null,
    getDraft: id => localDrafts[id] || null,
    reset: id => { delete cache[id]; delete localDrafts[id]; delete state[id]; },
    localDrafts,
    load,
    saveDraft,
    addItem,
    addPrefilledItem,
    upsertPrefilledItem,
    deleteItem,
    finalize,
    render,
    mount,
    QUICK_ASSESSMENTS,
    QUICK_MEDICINES,
    QUICK_INVESTIGATIONS,
    normalizeAssessments,
    normalizeInvestigations,
    medicationMeta,
    hasUnreviewedPrefilledMedication
  });
})();
