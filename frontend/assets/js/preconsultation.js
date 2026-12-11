/**
 * Sehat Saathi — Adaptive Conversational Pre-Consultation
 * 
 * Calm, context-aware healthcare intake conversation.
 * Presents one question at a time, supports MCQ cards, inline 'Other',
 * voice speech-to-text with preview, OCR document scanning,
 * contradiction handling, timeline memory, and structured doctor review.
 */
(() => {
  "use strict";

  // v2 intentionally starts a fresh browser-side demo state after the
  // deterministic reset path was introduced.
  const STORE = "sehat-saathi-preconsultation-conv-v2";
  const now = () => new Date().toISOString();
  const esc = value => String(value ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const data = () => window.SehatSaathiData;
  const api = () => window.SehatSaathiAPI;

  // In-memory conversation state keyed by patientId
  const conversationState = {};
  let goldenDemoShortcutHandler = null;

  function startTokenFor(patientId) {
    const parts = location.hash.replace(/^#\//, "").split("/");
    return parts[0] === "patient" && parts[1] === patientId && parts[2] === "preconsultation" && /^start-/.test(parts[3] || "") ? parts[3] : null;
  }

  function hasStructuredContext(patient) {
    const records = data() || {};
    return Boolean(
      (patient.chronicConditions || []).length ||
      (patient.allergies || []).length ||
      (records.medicationAssertions || []).some(item => item.patientId === patient.id) ||
      (records.reports || []).some(item => item.patientId === patient.id)
    );
  }

  function emptyConversation(startToken = null) {
    return {
      conversation_id: null, status: "NOT_STARTED", confirmedAt: null, turns: [], current_question: null,
      summary: {}, modeSelected: false, modePrefilled: false, startToken,
      otherMode: false, otherInputText: "", otherExpanded: false, voiceActive: false, voiceTranscript: "",
      ocrModal: null, assistanceModal: false, isSending: false, error: "",
      syncStatus: navigator.onLine ? "NETWORK_AVAILABLE" : "NETWORK_LOST", pendingSync: false
    };
  }

  const adapters = Object.freeze({
    questionGeneration: { provider: "adaptive-clinical-planner", active: true, note: "Adaptive clinical reasoning engine based on chronic records and patient complaints." },
    speechToText: { provider: "web-speech-and-backend", active: true, note: "Speech-to-text uses Web Speech API with patient transcript verification." },
    ocr: { provider: "gemini-multimodal", active: true, note: "Medical documents and prescriptions analyzed via backend OCR service." },
    structuredExtraction: { provider: "clinical-summary-assembler", active: true, note: "Structured patient intake summary assembled for the clinical command center." },
    summarisation: { provider: "deterministic-clinical-summary", active: true, note: "Patient intake summary formatted for doctor clinical story." }
  });

  function getLocalStore() {
    try {
      return JSON.parse(localStorage.getItem(STORE)) || { conversations: {} };
    } catch {
      return { conversations: {} };
    }
  }

  function saveLocalStore(store) {
    try {
      localStorage.setItem(STORE, JSON.stringify(store));
    } catch {}
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    try {
      const d = new Date(/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(isoStr) || !isoStr.includes("T") ? isoStr : isoStr + "Z");
      return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
    } catch {
      return "";
    }
  }

  function formatDate(isoStr) {
    if (!isoStr) return "";
    try {
      const d = new Date(/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(isoStr) || !isoStr.includes("T") ? isoStr : isoStr + "Z");
      return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
    } catch {
      return isoStr;
    }
  }

  function isOtherTrigger(text) {
    if (!text) return false;
    const norm = String(text).trim().toLowerCase().replace(/\s+/g, " ");
    return norm === "other"
      || norm === "other / write your answer"
      || norm === "other/write your answer"
      || norm === "write your answer"
      || norm === "write your answer..."
      || norm === "other / write answer"
      || norm.startsWith("other /")
      || norm.startsWith("other/")
      || norm.startsWith("write your answer");
  }

  // Pre-seed or read active conversation
  function getActiveConversation(patient) {
    const freshStartToken = startTokenFor(patient.id);
    if (freshStartToken && !data()?.preConsultations?.some(record => record.patientId === patient.id && ["CONFIRMED", "PATIENT_CONFIRMED"].includes(record.status)) && conversationState[patient.id]?.startToken !== freshStartToken) {
      conversationState[patient.id] = emptyConversation(freshStartToken);
    }
    if (!conversationState[patient.id]) {
      const local = getLocalStore().conversations[patient.id];
      const backendPre = data()?.preConsultations?.find(p => p.patientId === patient.id);

      if (local && local.conversation_id && !backendPre) {
        conversationState[patient.id] = { ...local, otherMode: false, otherInputText: "", otherExpanded: false, voiceActive: false, ocrModal: null, assistanceModal: false, isSending: false, error: "" };
      } else if (backendPre && ["CONFIRMED", "PATIENT_CONFIRMED"].includes(backendPre.status)) {
        const payload = backendPre.payload || backendPre.summary || {};
        const summary = payload.confirmedSummary || payload.summary || (payload.reason ? payload : {});
        conversationState[patient.id] = {
          conversation_id: payload.conversation_id || `conv-${patient.id}-confirmed`,
          status: "CONFIRMED",
          confirmedAt: backendPre.confirmedAt || now(),
          turns: payload.turns || payload.conversation || [
            { id: "t-init", role: "assistant", text: "Namaste! What brings you to Sehat Saathi today?", timestamp: backendPre.confirmedAt },
            ...(backendPre.concern ? [{ id: "t-ans", role: "user", text: backendPre.concern, timestamp: backendPre.confirmedAt }] : [])
          ],
          current_question: null,
          summary: summary,
          otherMode: false,
          otherInputText: "",
          otherExpanded: false,
          voiceActive: false,
          voiceTranscript: "",
          ocrModal: null,
          assistanceModal: false,
          isSending: false,
          error: ""
        };
      } else conversationState[patient.id] = emptyConversation();
    }
    return conversationState[patient.id];
  }

  function persistLocal(patientId) {
    const s = conversationState[patientId];
    if (!s) return;
    const store = getLocalStore();
    store.conversations[patientId] = {
      conversation_id: s.conversation_id,
      status: s.status,
      confirmedAt: s.confirmedAt,
      turns: s.turns,
      current_question: s.current_question,
      summary: s.summary,
      modeSelected: s.modeSelected,
      modePrefilled: s.modePrefilled,
      startToken: s.startToken,
      syncStatus: s.syncStatus,
      pendingSync: !!s.pendingSync
    };
    saveLocalStore(store);
  }

  // --- Fallback local question planner matching backend planner ---
  function localPlanNext(patient, turns) {
    const userTurns = turns.filter(t => (t.role === "user" || t.role === "patient") && !isOtherTrigger(t.text));
    if (!userTurns.length) {
      return {
        next_q: {
          question_id: "chief_concern",
          topic: "chief_concern",
          question_text: `Namaste, ${patient.name?.split(" ")[0] || "ji"}. Aaj aap kis takleef ya wajah se doctor ko dikhana chahte hain?`,
          response_type: "choice",
          options: [
            "Lunch ke baad chakkar aa rahe hain, 3 din se",
            "Pet mein dard ho raha hai",
            "Khaasi aur gale mein kharash",
            "Blood pressure ya diabetes ka routine checkup",
            "Other / Write your answer"
          ],
          allow_other: true,
          allow_voice: true
        },
        summary: {},
        status: "IN_PROGRESS"
      };
    }

    const firstAns = (userTurns[0].text || "").toLowerCase();
    const answeredQids = new Set(userTurns.map(t => t.question_id).filter(Boolean));

    // Dizziness path
    if (/chakkar|dizz|lightheaded|sir ghum/.test(firstAns)) {
      if (!answeredQids.has("dizziness_pattern")) {
        return {
          next_q: {
            question_id: "dizziness_pattern",
            topic: "pattern",
            question_text: "Ye takleef kin waqt ya kin paristhitiyon mein zyada hoti hai?",
            response_type: "choice",
            options: [
              "Sirf lunch ke baad",
              "Khana khane ke baad aur khade hone par",
              "Subah uthne par zyada hote hain",
              "Din bhar kabhi bhi ho jate hain",
              "Not sure",
              "Other / Write your answer"
            ],
            allow_other: true,
            allow_voice: true
          },
          summary: { reason: userTurns[0].text, symptoms: {} },
          status: "IN_PROGRESS"
        };
      }

      if (!answeredQids.has("dizziness_associated")) {
        return {
          next_q: {
            question_id: "dizziness_associated",
            topic: "associated_symptoms",
            question_text: "Jab chakkar aate hain, to kya saath mein kamzori, pasina ya ghabrahat jaisa kuch lagta hai?",
            response_type: "choice",
            options: [
              "Kamzori aur thoda pasina lagta hai",
              "Matli / Ulti jaisa lagna",
              "Ghabrahat aur dil ki dhadkan tez",
              "Kuch aur nahi hota",
              "Other / Write your answer"
            ],
            allow_other: true,
            allow_voice: true
          },
          summary: { reason: userTurns[0].text, symptoms: {} },
          status: "IN_PROGRESS"
        };
      }

      if (!answeredQids.has("chronic_med_check")) {
        return {
          next_q: {
            question_id: "chronic_med_check",
            topic: "chronic_medications",
            question_text: `Aapke health record mein long-term conditions darj hain. Kya aap unke liye regular dawaiyan le rahe hain?`,
            response_type: "choice",
            options: [
              "Haan, regular dawaiyan le raha hoon",
              "Dawai ka samay badal gaya hai",
              "Kuch khuraken chhoot gayi hain",
              "Not sure",
              "Other / Write your answer"
            ],
            allow_other: true,
            allow_voice: true
          },
          summary: { reason: userTurns[0].text, symptoms: {} },
          status: "IN_PROGRESS"
        };
      }

      if (!answeredQids.has("new_medications")) {
        return {
          next_q: {
            question_id: "new_medications",
            topic: "new_medications",
            question_text: "Kya aapne pichhle kuch dino mein koi nayi dawai, gharelu nuskha ya ayurvedic/ayush product shuru kiya hai?",
            response_type: "choice",
            options: [
              "Guggulu tablet li thi",
              "Nahi, koi nayi dawai nahi li",
              "Khaasi/Sardard ki OTC dawai",
              "Other / Write your answer"
            ],
            allow_other: true,
            allow_voice: true
          },
          summary: { reason: userTurns[0].text, symptoms: {} },
          status: "IN_PROGRESS"
        };
      }
    }

    // Pain path
    if (/dard|pain|pet/.test(firstAns)) {
      if (!answeredQids.has("pain_nature")) {
        return {
          next_q: {
            question_id: "pain_nature",
            topic: "pain_nature",
            question_text: "Ye dard kaisa mehsoos hota hai aur kis jagah par zyada hai?",
            response_type: "choice",
            options: [
              "Halka aur lagatar dard",
              "Tez marod / Cramping",
              "Jalan jaisa mehsoos hota hai",
              "Khana khane ke baad badh jata hai",
              "Other / Write your answer"
            ],
            allow_other: true,
            allow_voice: true
          },
          summary: { reason: userTurns[0].text, symptoms: {} },
          status: "IN_PROGRESS"
        };
      }
    }

    // Final summary
    const allText = userTurns.map(t => t.text || "").join(" ");
    const hasGuggulu = /guggulu/i.test(allText);
    const summary = {
      reason: userTurns[0]?.text || "Consultation intake",
      concern: userTurns[0]?.text || "Consultation intake",
      symptoms: {
        onset: /3 din|3 days/i.test(allText) ? "3 days" : "Recent onset",
        frequency: ["Post-prandial / After lunch"],
        mealRelation: "Yes",
        previousEpisode: "Not recorded",
        associated: /pasina|kamzori/i.test(allText) ? "Weakness, mild sweating" : "None reported"
      },
      chronicConditions: patient.chronicConditions || ["Type 2 Diabetes", "Hypertension"],
      allergies: { known: patient.allergies || [], reported: "None new reported" },
      addedMedicines: hasGuggulu ? [{
        id: "local-med-guggulu",
        originalWording: "Guggulu tablets from a local shop; strip name unclear",
        canonicalName: null,
        category: "AYUSH_HERBAL",
        dose: "UNKNOWN",
        frequency: "UNKNOWN",
        duration: "Reported this visit",
        status: "NEEDS_VERIFICATION",
        sourceType: "PATIENT_REPORTED",
        extractionStatus: "PATIENT_REPORTED",
        verificationStatus: "NEEDS_VERIFICATION",
        recognitionConfidence: 0
      }] : [],
      unresolved: hasGuggulu ? [{
        originalWording: "Guggulu tablets from a local shop; strip name unclear",
        status: "NEEDS_VERIFICATION",
        source: "PATIENT_REPORTED"
      }] : []
    };

    return { next_q: null, summary, status: "READY_FOR_REVIEW" };
  }

  // --- Render Functions ---

  function renderHeader(patient, s) {
    let stageLabel = "Understanding your concern";
    let currentStep = 1;
    let totalSteps = 4;

    if (s.status === "CONFIRMED") {
      stageLabel = "Confirmed for doctor review";
      currentStep = 4;
    } else if (s.status === "READY_FOR_REVIEW") {
      stageLabel = "Review your health story";
      currentStep = 4;
    } else if (s.turns.length > 4) {
      stageLabel = "Medicines & history check";
      currentStep = 3;
    } else if (s.turns.length > 2) {
      stageLabel = "Symptom timeline & context";
      currentStep = 2;
    }

    const progressPct = Math.round((currentStep / totalSteps) * 100);
    const storyFragments = (s.turns || []).filter(turn => turn.role === "user" && turn.text).slice(-2).map(turn => String(turn.text).trim()).filter(Boolean);

    return `
      <header class="preconsult-top-bar story-capture-header">
        <div>
          <div class="preconsult-breadcrumbs">
            <a href="#/${api()?.session?.user?.role === "CAREGIVER" ? "caregiver" : "patient"}/${patient.id}/${api()?.session?.user?.role === "CAREGIVER" ? "active" : "dashboard"}" class="preconsult-back-link">← Meri Sehat</a>
            <span class="preconsult-sep">/</span>
            <span class="preconsult-brand">SEHAT SAATHI · SEHAT SANKALAN</span>
          </div>
          <div class="story-capture-kicker"><span></span> STORY CAPTURE</div>
          <h1 class="preconsult-title">Tell the doctor what happened</h1>
          <p class="story-capture-lead">One detail at a time. Your words stay visible before anything is shared for clinical review.</p>
          <div style="display:flex;align-items:center;gap:12px;margin-top:6px;flex-wrap:wrap">
            <div class="preconsult-stage-badge">
              <span class="preconsult-dot"></span>
              <span>Step ${currentStep} of ${totalSteps} · ${esc(stageLabel)}</span>
            </div>
            <div class="story-capture-progress" aria-label="Story capture progress">
              <div style="width:70px;height:6px;background:var(--line,#e1e8ed);border-radius:3px;overflow:hidden">
                <div style="width:${progressPct}%;height:100%;background:var(--teal,#0d6aaf);border-radius:3px;transition:width 0.3s ease"></div>
              </div>
              <span style="font-size:11px;font-weight:700;color:var(--muted,#667987)">${progressPct}% complete</span>
            </div>
          </div>
          <div class="story-capture-preview" aria-live="polite">
            <span class="story-capture-preview__label">YOUR STORY SO FAR</span>
            <span class="story-capture-preview__text">${storyFragments.length ? esc(storyFragments.join(" · ")) : "We’ll build this together, one detail at a time."}</span>
          </div>
        </div>
        <div class="preconsult-header-actions" style="display:flex;align-items:center;gap:12px">
          <div class="preconsult-visit-badge" style="font-size:12.5px;color:var(--ink,#193246);font-weight:600;background:var(--mint,#eef6fc);padding:6px 12px;border-radius:20px;border:1px solid var(--line,#e1e8ed)">
            Today's Visit: General Medicine · Token GM-18
          </div>
          <button type="button" class="button assistance-trigger-btn" id="btn-call-assistance">
            ☎ Call for Assistance
          </button>
        </div>
      </header>
    `;
  }

  function renderTurns(patient, turns) {
    if (!turns || !turns.length) {
      return `
        <div class="preconsult-loading-box">
          <div class="spinner-small"></div>
          <p>Connecting with Sehat Saathi healthcare assistant...</p>
        </div>
      `;
    }

    const dispHelper = window.SehatSutraData?.getDisplayPatient || window.SehatSaathiData?.getDisplayPatient;
    const pDisplay = dispHelper ? dispHelper(patient) : patient;

    return turns.map((t, idx) => {
      const isAssistant = t.role === "assistant";
      if (isAssistant) {
        return `
          <div class="chat-turn assistant-turn" id="turn-${t.id || idx}">
            <div class="chat-avatar assistant-avatar" title="Sehat Saathi AI Assistant">✚</div>
            <div class="chat-bubble assistant-bubble">
              <div class="chat-sender-name">Sehat Saathi</div>
              <div class="chat-text">${esc(String(t.text || "").replace(/^(Namaste[,\s]+)[^,.]+?(?= ji[,.]|[,.])/i, "Namaste, " + (pDisplay.name || "").split(" ")[0]))}</div>
              <div class="chat-meta">${formatTime(t.timestamp)}</div>
            </div>
          </div>
        `;
      } else {
        const isDoc = !!t.document_data;
        return `
          <div class="chat-turn user-turn" id="turn-${t.id || idx}">
            <div class="chat-bubble user-bubble">
              <div class="chat-sender-name">${esc(pDisplay.name)}</div>
              <div class="chat-text">${esc(t.text)}</div>
              ${isDoc ? `
                <div class="chat-doc-pill">
                  <span class="doc-icon">📄</span>
                  <div>
                    <b>${esc(t.document_data.title || "Uploaded Document")}</b>
                    <small>${esc((t.document_data.sourceType || "Medical record").replaceAll("_", " ").toLowerCase())} · ${t.document_data.ocrExtracted ? "OCR Analyzed ✓" : "Recorded"}</small>
                  </div>
                </div>
              ` : ""}
              <div class="chat-meta">${formatTime(t.timestamp)}</div>
            </div>
            <div class="chat-avatar user-avatar" title="${esc(pDisplay.name)}">${esc((pDisplay.name || "D")[0])}</div>
          </div>
        `;
      }
    }).join("");
  }

  function renderChoiceGrid(q, s) {
    const opts = q.options || [];
    const isOtherActive = !!s.otherMode;

    return `
      <div class="choice-cards-container">
        <div class="choice-cards-hint">Choose an option below, or write your own answer:</div>
        ${q.suggested_option ? `<div class="subtle" style="margin:0 0 10px;font-size:12px">Previously recorded status suggests “${esc(q.suggested_option)}”. Please confirm or change it.</div>` : ""}
        <div class="choice-cards-grid">
          ${opts.map(opt => {
            const isOther = isOtherTrigger(opt);
            const activeCls = isOther && isOtherActive ? "choice-card--selected-other" : "";
            const otherCls = isOther ? "choice-card--other" : "";
            const icon = isOther ? "✍️" : "●";
            return `
              <button type="button" 
                      class="choice-card ${otherCls} ${activeCls}" 
                      data-choice-val="${esc(opt)}" 
                      data-is-other="${isOther ? 'true' : 'false'}" 
                      ${s.isSending ? "disabled" : ""}>
                <span class="choice-card-bullet">${icon}</span>
                <span class="choice-card-text">${esc(opt)}</span>
              </button>
            `;
          }).join("")}
        </div>
        ${q.allow_other && !opts.some(isOtherTrigger) ? `
          <div class="other-action-wrap">
            <button type="button" class="other-toggle-link" id="btn-toggle-other" data-is-other="true">
              ✍️ Other / Write your answer
            </button>
          </div>
        ` : ""}
        <div class="inline-other-panel ${isOtherActive ? 'is-active' : ''}" 
             id="inline-other-panel" 
             style="${isOtherActive ? 'display:block' : 'display:none'}">
          <div class="other-input-group">
            <label class="other-input-label" for="other-input-text">
              <b>Write your answer:</b>
              <span class="subtle">Describe your symptoms or reason in your own words</span>
            </label>
            <textarea id="other-input-text" 
                      class="other-textarea" 
                      placeholder="Write your answer..." 
                      rows="3">${esc(s.otherInputText || "")}</textarea>
            <div class="inline-other-buttons">
              <button type="button" class="button secondary voice-btn-inline" id="btn-voice-other">🎙️ Speak answer</button>
              <button type="button" class="button secondary" id="btn-cancel-other">Cancel</button>
              <button type="button" class="button submit-other-btn" id="btn-submit-other" ${s.isSending ? "disabled" : ""}>Send →</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderTextInput(q, s) {
    return `
      <div class="text-input-container">
        <label class="text-input-label" for="free-text-input">Type your response:</label>
        <textarea id="free-text-input" class="text-input-field" placeholder="Type your answer here in your own words..." rows="3"></textarea>
        <div class="text-input-actions">
          <button type="button" class="button secondary" id="btn-voice-text">🎙️ Speak your answer</button>
          <button type="button" class="button" id="btn-submit-text" ${s.isSending ? "disabled" : ""}>Send answer →</button>
        </div>
      </div>
    `;
  }

  function renderBottomToolbar(patient, s) {
    return `
      <div class="preconsult-bottom-toolbar">
        <button type="button" class="toolbar-btn" id="btn-speak-global" title="Speak your response using microphone">
          🎙️ Speak your answer
        </button>
        <button type="button" class="toolbar-btn" id="btn-scan-doc" title="Upload a medicine strip, prescription, or lab report">
          📷 Scan / Upload
        </button>
        <input type="file" id="hidden-file-input" accept="image/*,.pdf" style="display:none">
        <button type="button" class="toolbar-btn subtle-reset-btn" id="btn-reset-conversation" title="Clear current conversation and start over">
          🔄 Reset conversation
        </button>
      </div>
    `;
  }

  function renderReviewCard(patient, s) {
    const summary = s.summary || {};
    const symptoms = summary.symptoms || {};
    const symptomText = Array.isArray(symptoms) ? symptoms.join(" · ") : symptoms.associated || summary.symptom_details || "";
    const timingText = summary.timing || (Array.isArray(symptoms) ? "See patient-provided conversation" : symptoms.onset) || summary.symptom_timing || "";
    const chronic = patient.chronicConditions || [];
    const allergies = patient.allergies || [];
    const meds = (data()?.medicationAssertions || []).filter(m => m.patientId === patient.id && ["CURRENT", "NEEDS_VERIFICATION", "PATIENT_REPORTED"].includes(m.status));
    const reports = (data()?.reports || []).filter(r => r.patientId === patient.id);
    const field = (label, key, value) => `<div class="review-item"><span class="review-label">${label} <span class="tag" style="font-size:10px">PATIENT REPORTED</span></span><textarea class="text-input-field" data-review-field="${key}" rows="2">${esc(value || "")}</textarea><small class="subtle">Editable before you share it.</small></div>`;
    const recorded = (label, key, value) => `<div class="review-item"><span class="review-label">${label} <span class="tag" style="font-size:10px">PREVIOUSLY RECORDED</span></span><textarea class="text-input-field" data-recorded-context="${key}" rows="2">${esc(s.summary?.recordedContext?.[key] ?? value ?? "")}</textarea><small class="subtle">Previously recorded · editable for this pre-consultation summary.</small></div>`;
    return `
      <section class="review-sheet-card" id="preconsult-review-sheet">
        <div class="review-header"><div class="eyebrow">SEHAT SANKALAN · REVIEW</div><h2>Aapki Sehat Taiyaar Hai</h2><p class="subtle">Check the details below and confirm what you would like to share with your doctor.</p></div>
        <div class="review-grid">
          ${field("Today's concern", "concern", summary.concern || summary.reason)}
          ${field("Symptoms", "symptom_details", symptomText)}
          ${field("Timing and triggers", "symptom_timing", timingText)}
          ${recorded("Conditions", "conditions", chronic.join(", "))}
          ${recorded("Medicines", "medicines", [...new Set(meds.map(m => m.originalWording || m.canonicalName).filter(Boolean))].join(" · "))}
          ${recorded("Allergies", "allergies", allergies.map(a => typeof a === "string" ? a : a.name || a.wording).filter(Boolean).join(", "))}
          ${recorded("Relevant history and reports", "history", [...new Set(reports.map(r => r.reportType || r.title).filter(Boolean))].join(" · "))}
          ${meds.some(m => m.status === "NEEDS_VERIFICATION") ? `<div class="review-item"><span class="review-label">Needs review <span class="tag warn" style="font-size:10px">PATIENT REPORTED</span></span><p style="margin:6px 0 0"><b>Guggulu</b> · identity / strength not verified. Your doctor will review it.</p></div>` : ""}
        </div>
        <div class="review-confirmation-box"><label class="confirm-checkbox-label"><input type="checkbox" id="confirm-intake-checkbox" ${s.isSending ? "disabled" : ""}><span>I reviewed this summary and confirm it for my doctor.</span></label></div>
        <div class="review-actions-bar"><button type="button" class="button secondary" id="btn-back-to-chat">Back to conversation</button><button type="button" class="button primary-confirm-btn" id="btn-submit-intake" ${s.isSending ? "disabled" : ""}>Confirm &amp; Share with Doctor →</button></div>
      </section>`;
  }

  function renderSyncState(s) {
    const online = navigator.onLine;
    const status = !online ? "NETWORK LOST" : s.pendingSync ? "WAITING TO SYNC" : s.syncStatus === "SYNC_COMPLETE" ? "SYNC COMPLETE" : "NETWORK AVAILABLE";
    const tone = !online || s.pendingSync ? "#b45309" : "#15803d";
    const detail = !online
      ? "Draft saved locally. Connection is required before you can confirm and share it with the doctor."
      : s.pendingSync
        ? "Connection restored. Your locally saved draft is waiting for your explicit confirmation to sync."
        : s.syncStatus === "SYNC_COMPLETE" ? "Confirmed information is saved to the local demo service." : "You can continue. Draft changes are saved locally as you answer.";
    return `<div class="preconsult-sync-state" role="status" style="margin:0 0 14px;padding:9px 12px;border:1px solid ${tone};border-radius:8px;background:${tone === "#15803d" ? "#f0fdf4" : "#fff7ed"};color:${tone};font-size:12.5px"><b>${status}</b><span style="color:#475569"> · ${esc(detail)}</span></div>`;
  }

  function renderConfirmedView(patient, s) {
    const summary = s.summary || {};
    const currentMeds = [...new Set((data()?.medicationAssertions || []).filter(m => m.patientId === patient.id && ["CURRENT", "NEEDS_VERIFICATION"].includes(m.status)).map(m => m.originalWording || m.canonicalName).filter(Boolean))];
    const reports = (data()?.reports || []).filter(r => r.patientId === patient.id);
    const allergies = (patient.allergies || []).map(a => typeof a === "string" ? a : a.name || a.wording).filter(Boolean);
    return `
      <div class="confirmed-intake-card">
        <div class="confirmed-badge-row">
          <span class="tag ok" style="font-size:13px;padding:6px 14px;font-weight:750">✓ PRE-CONSULTATION COMPLETE</span>
        </div>
        <h2>Ready for doctor review</h2>
        <p class="subtle">Confirmed on ${formatDate(s.confirmedAt)} at ${formatTime(s.confirmedAt)}. This is patient-provided pre-consultation information for your doctor to review; it is not a diagnosis, prescription, or clinical assessment.</p>

        <div class="confirmed-summary-box">
          ${s.error ? `<p role="alert">${esc(s.error)}</p>` : ""}
          <b>Confirmed Today's Concern:</b> <span class="tag ok" style="font-size:10px">PATIENT CONFIRMED</span>
          <p style="font-size:16px;color:var(--teal-deep,#0d6aaf);font-weight:700;margin:6px 0 14px">
            ${esc(summary.concern || summary.reason || "Not recorded")}
          </p>
          <div class="kv"><b>Symptom Onset:</b><span>${esc(summary.symptoms?.onset || "Not recorded")}</span></div>
          <div class="kv"><b>Pattern:</b><span>${esc((Array.isArray(summary.symptoms?.frequency) ? summary.symptoms.frequency : summary.symptoms?.frequency ? [summary.symptoms.frequency] : []).join(", ") || "Not recorded")}</span></div>
          <div class="kv"><b>Associated Signs:</b><span>${esc(summary.symptoms?.associated || "Not recorded")}</span></div>
          <div class="kv"><b>Current Medications:</b><span>${esc(currentMeds.join(" · ") || "Not recorded")}</span></div>
          ${summary.addedMedicines?.length ? `
            <div class="kv"><b>Reported Product:</b><span>${esc(summary.addedMedicines.map(m => m.originalWording).join("; "))} (Preserved for Doctor Attention · Needs Verification)</span></div>
          ` : `
            <div class="kv"><b>Reported Product:</b><span>Not recorded</span></div>
          `}
          <div class="kv"><b>Allergies:</b><span>${esc(allergies.join(", ") || "No allergy record on file · confirm with doctor")}</span></div>
          <div class="kv"><b>Reports:</b><span>${esc([...new Set(reports.map(r => r.reportType || r.title).filter(Boolean))].join(" · ") || "No reports recorded")}</span></div>
        </div>

        <div class="confirmed-actions" style="margin-top:20px">
          <button type="button" class="button" id="btn-edit-confirmed-intake">Edit intake</button>
          <button type="button" class="button secondary" id="btn-new-intake-draft">Restart intake</button>
          <a href="#/${api()?.session?.user?.role === "CAREGIVER" ? "caregiver" : "patient"}/${patient.id}/${api()?.session?.user?.role === "CAREGIVER" ? "active" : "dashboard"}" class="button secondary">Return to Meri Sehat Dashboard</a>
        </div>
      </div>
    `;
  }

  function renderAssistanceModal(patient) {
    return `
      <div class="modal-backdrop" id="assistance-modal-backdrop">
        <div class="assistance-modal-card">
          <div class="modal-header">
            <h3>Kangra District Hospital · OPD Helpdesk</h3>
            <button type="button" class="modal-close-btn" id="btn-close-assistance">✕</button>
          </div>
          <div class="modal-body">
            <p>If you need help answering questions or completing this intake, please contact the hospital OPD desk:</p>
            <div class="contact-box">
              <div class="contact-line"><b>OPD Registration Desk:</b> Room 12, Ground Floor</div>
              <div class="contact-line"><b>Telephone:</b> +91 1892 222100</div>
              <div class="contact-line"><b>OPD Hours:</b> Monday – Saturday, 08:30 AM – 04:00 PM</div>
            </div>
            <p class="subtle" style="margin-top:12px">A hospital healthcare assistant or registered caregiver can also complete the assisted intake on your behalf.</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="button secondary" id="btn-close-assistance-footer">Close</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderVoiceModal(s) {
    return `
      <div class="modal-backdrop" id="voice-modal-backdrop">
        <div class="voice-modal-card">
          <div class="voice-modal-header">
            <div class="voice-pulsing-badge">
              <span class="pulsing-mic-icon">🎙️</span>
              <span>${s.voiceActive ? "Listening… Speak now" : "Review your speech"}</span>
            </div>
            <button type="button" class="modal-close-btn" id="btn-close-voice">✕</button>
          </div>
          <div class="voice-modal-body">
            <p class="subtle">Speak in Hindi, English, or your comfortable language.</p>
            <div class="voice-transcript-box">
              <textarea id="voice-transcript-editor" class="voice-textarea" rows="4" placeholder="Your spoken words will appear here...">${esc(s.voiceTranscript)}</textarea>
            </div>
          </div>
          <div class="voice-modal-footer">
            <button type="button" class="button secondary" id="btn-re-record-voice">🎙️ Re-record</button>
            <button type="button" class="button" id="btn-confirm-voice-send" ${!s.voiceTranscript ? "disabled" : ""}>Send answer →</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderOcrModal(patient, ocr) {
    return `
      <div class="modal-backdrop" id="ocr-modal-backdrop">
        <div class="ocr-modal-card">
          <div class="modal-header">
            <h3>${ocr.ocrExtracted ? "Review scanned document" : "Enter document details"}</h3>
            <button type="button" class="modal-close-btn" id="btn-close-ocr">✕</button>
          </div>
          <div class="modal-body">
            <p class="subtle">${ocr.ocrExtracted ? "Review the extracted details before adding them to your story." : "OCR unavailable. Enter the document details manually."}</p>
            <div class="ocr-details-box">
              <label>Document Title / Description
                <input id="ocr-doc-title" class="clinical-input" value="${esc(ocr.title || 'Medical Document')}">
              </label>
              ${ocr.ocrExtracted ? `
                <div class="ocr-meta-grid">
                  <div><b>Type:</b> ${esc((ocr.sourceType || "Document").replaceAll("_", " ").toLowerCase())}</div>
                  <div><b>Document date:</b> ${ocr.date ? formatDate(ocr.date) : "Not recorded"}</div>
                </div>
              ` : ""}
              <label>Relevant document details
                <textarea id="ocr-doc-summary" class="clinical-input" rows="4">${esc(ocr.clinicalSummary || ocr.rawText || "")}</textarea>
              </label>
              ${ocr.unresolvedMed ? `
                <div class="ocr-warn-box">
                  ⚠ <b>Product Alert:</b> <i>${esc(ocr.unresolvedMed.originalWording)}</i> detected. Unverified product identity is preserved for doctor attention.
                </div>
              ` : ""}
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="button secondary" id="btn-cancel-ocr">Cancel</button>
            <button type="button" class="button" id="btn-confirm-ocr-attach">Confirm & Attach to Conversation</button>
          </div>
        </div>
      </div>
    `;
  }

  function render(patient) {
    const s = getActiveConversation(patient);

    let mainContentHtml = "";
    if (s.status === "CONFIRMED") {
      mainContentHtml = renderConfirmedView(patient, s);
    } else if (s.status === "READY_FOR_REVIEW") {
      mainContentHtml = renderReviewCard(patient, s);
    } else {
      const q = s.current_question;
      let inputAreaHtml = "";
      if (q) {
        if (q.response_type === "choice" || q.response_type === "multi" || (q.options && q.options.length)) {
          inputAreaHtml = renderChoiceGrid(q, s);
        } else {
          inputAreaHtml = renderTextInput(q, s);
        }
      }

      mainContentHtml = `
        ${(!s.modeSelected && (!s.turns || s.turns.length <= 1) && hasStructuredContext(patient)) ? `
          <section class="card preconsult-mode-choice-card" style="border: 2px solid var(--teal); border-radius: 12px; padding: 20px; margin-bottom: 20px; background: var(--paper)">
            <div class="eyebrow" style="color:var(--teal-deep); font-weight:800; margin-bottom:6px">SEHAT SANKALAN</div>
            <h2 style="margin:0 0 8px; font-size:20px; font-weight:750">Some details are already available from your health record.</h2>
            <p style="margin:0 0 16px; font-size:13.5px; color:var(--muted)">You can include those details in your review after the short questions. They remain clearly labeled and editable.</p>
            <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap:14px">
              <div style="border:1.5px solid #0284c7; background:#f0f9ff; border-radius:10px; padding:16px; display:flex; flex-direction:column; justify-content:space-between">
                <div>
                  <div style="display:inline-block;background:#0284c7;color:#fff;font-size:11px;font-weight:800;padding:2px 8px;border-radius:4px;margin-bottom:8px">RECOMMENDED</div>
                  <h3 style="margin:0 0 6px;font-size:15px;font-weight:750;color:#0369a1">Continue with pre-filled questionnaire</h3>
                  <p style="margin:0 0 12px;font-size:12.5px;color:#334155;line-height:1.4">Previously recorded conditions, medicines, allergies, and reports will be included for your review.</p>
                </div>
                <button type="button" class="button primary small" id="btn-preconsult-prefill" style="width:100%; font-weight:750">
                  Continue with pre-filled questionnaire →
                </button>
              </div>
              <div style="border:1.5px solid #e2e8f0;background:#fff;border-radius:10px;padding:16px;display:flex;flex-direction:column;justify-content:space-between"><div><b>Start from the beginning</b><p class="subtle">Answer the same short questions without adding existing record details.</p></div><button type="button" class="button secondary small" id="btn-preconsult-fresh">Start from the beginning</button></div>
            </div>
          </section>
        ` : (s.modeDemo ? `
          <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:12.5px;color:#9a3412;display:flex;justify-content:space-between;align-items:center">
            <span><b>PREFILLED DEMO</b> · Synthetic patient answers are loaded for review and can be edited before sharing.</span>
          </div>
        ` : s.modePrefilled ? `
          <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:12.5px;color:#166534;display:flex;justify-content:space-between;align-items:center">
          <span>✓ Pre-filled from existing patient information · all answers remain editable before sharing.</span>
            <button type="button" id="btn-reset-to-fresh" style="background:none; border:none; color:#0284c7; cursor:pointer; font-size:12px; font-weight:700">Switch to fresh intake</button>
          </div>
        ` : "")}
        <div class="preconsult-chat-stream" id="chat-stream">
          ${renderTurns(patient, s.turns)}
          ${s.isSending ? `
            <div class="chat-turn assistant-turn">
              <div class="chat-avatar assistant-avatar">✚</div>
              <div class="chat-bubble assistant-bubble typing-bubble">
                <span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>
                <span style="font-size:12px;color:#55787f;margin-left:6px">Sehat Saathi is listening…</span>
              </div>
            </div>
          ` : ""}
        </div>
        <div class="preconsult-active-zone" id="active-question-zone">
          ${inputAreaHtml}
          ${renderBottomToolbar(patient, s)}
        </div>
      `;
    }

    return `
      <div class="preconsult-page-wrapper">
        ${renderHeader(patient, s)}
        ${s.error ? `<div class="preconsult-error-banner">⚠ ${esc(s.error)}</div>` : ""}
        <div class="preconsult-body">
          ${renderSyncState(s)}
          ${mainContentHtml}
        </div>
        ${s.assistanceModal ? renderAssistanceModal(patient) : ""}
        ${s.voiceActive || s.voiceTranscript ? renderVoiceModal(s) : ""}
        ${s.ocrModal ? renderOcrModal(patient, s.ocrModal) : ""}
      </div>
    `;
  }

  // --- Mount and Event Handling ---

  async function mount(patient, rerender) {
    const root = document.getElementById("main-content");
    if (!root) return;

    let s = getActiveConversation(patient);
    // Prototype-level connectivity feedback only: drafts remain in this
    // browser until an explicit patient confirmation reaches the backend.
    if (!s.networkListenerBound) {
      s.networkListenerBound = true;
      window.addEventListener("offline", () => {
        const current = conversationState[patient.id];
        if (!current) return;
        current.syncStatus = "NETWORK_LOST";
        current.pendingSync = current.status !== "CONFIRMED";
        persistLocal(patient.id);
        rerender();
      });
      window.addEventListener("online", () => {
        const current = conversationState[patient.id];
        if (!current) return;
        current.syncStatus = current.pendingSync ? "WAITING_TO_SYNC" : "NETWORK_AVAILABLE";
        persistLocal(patient.id);
        rerender();
      });
    }

    // Initial check: if NOT_STARTED, initialize with backend
    if (s.status === "NOT_STARTED") {
      try {
        const client = api();
        if (client) {
          // Check if active conversation exists on backend
          const activeRes = await client.request("/preconsultation/active", { method: "GET" });
          if (activeRes && (activeRes.conversation_id || activeRes.status === "CONFIRMED") && activeRes.status !== "NOT_STARTED") {
            s.conversation_id = activeRes.conversation_id;
            s.status = activeRes.status;
            s.turns = activeRes.turns || [];
            s.current_question = activeRes.current_question;
            s.summary = activeRes.summary || {};
            s.confirmedAt = activeRes.confirmedAt;
            s.modeDemo = !!activeRes.synthetic_demo;
            s.modePrefilled = activeRes.questionnaire_mode === "PREFILLED" || activeRes.questionnaire_mode === "PREFILLED_DEMO";
            s.modeSelected = !!activeRes.questionnaire_mode;
            persistLocal(patient.id);
            rerender();
            return;
          }

          // Otherwise start a new conversation
          const startRes = await client.request("/preconsultation/start", {
            method: "POST",
            body: JSON.stringify({ patient_id: patient.id, mode: s.modePrefilled ? "PREFILLED" : "FRESH" })
          });
          if (startRes && startRes.conversation_id) {
            s.conversation_id = startRes.conversation_id;
            s.status = startRes.status || "IN_PROGRESS";
            s.current_question = startRes.current_question;
            s.turns = startRes.turns || [];
            persistLocal(patient.id);
            rerender();
            return;
          }
        }
      } catch (err) {
        console.warn("Backend preconsultation start failed, using fallback planner:", err);
      }

      // Local fallback initialization
      const plan = localPlanNext(patient, []);
      s.conversation_id = `conv-local-${patient.id}-${Date.now()}`;
      s.status = plan.status;
      s.current_question = plan.next_q;
      s.turns = [{
        id: "t-0",
        role: "assistant",
        question_id: plan.next_q.question_id,
        text: plan.next_q.question_text,
        options: plan.next_q.options || [],
        timestamp: now()
      }];
      persistLocal(patient.id);
      rerender();
      return;
    }

    // Scroll chat stream to bottom
    const streamEl = root.querySelector("#chat-stream");
    if (streamEl) {
      setTimeout(() => {
        streamEl.scrollTop = streamEl.scrollHeight;
      }, 50);
    }

    // Intake Mode Selection Buttons. Both modes use the same backend question
    // engine and MCQ component; only PREFILLED receives historical context.
    async function restartWithMode(prefilled) {
      s.isSending = true;
      s.error = "";
      rerender();
      try {
        const client = api();
        if (!client) throw new Error("Backend unavailable. Please reconnect and try again.");
        const startRes = await client.request("/preconsultation/start", {
          method: "POST",
          body: JSON.stringify({ patient_id: patient.id, mode: prefilled ? "PREFILLED" : "FRESH" })
        });
        s.conversation_id = startRes.conversation_id;
        s.status = startRes.status || "IN_PROGRESS";
        s.current_question = startRes.current_question;
        s.turns = startRes.turns || [];
        s.summary = {};
        s.modeSelected = true;
        s.modePrefilled = prefilled;
      } catch (error) {
        s.error = error.message || "Unable to start the questionnaire.";
      }
      s.isSending = false;
      persistLocal(patient.id);
      rerender();
    }

    async function loadGoldenDemo() {
      if (s.isSending) return;
      s.isSending = true;
      s.error = "";
      rerender();
      try {
        const client = api();
        if (!client) throw new Error("Backend unavailable. Please reconnect and try again.");
        const result = await client.request("/preconsultation/demo", { method: "POST" });
        s.conversation_id = result.conversation_id;
        s.status = result.status || "READY_FOR_REVIEW";
        s.current_question = result.current_question || null;
        s.turns = result.turns || [];
        s.summary = result.summary_so_far || {};
        s.modeSelected = true;
        s.modePrefilled = true;
        s.modeDemo = true;
      } catch (error) {
        s.error = error.message || "Unable to load the pre-filled demonstration intake.";
      }
      s.isSending = false;
      persistLocal(patient.id);
      rerender();
    }

    // Demo convenience is restricted to this route and still persists the
    // ordinary PreConsultation payload before the review/confirm step.
    if (goldenDemoShortcutHandler) document.removeEventListener("keydown", goldenDemoShortcutHandler);
    goldenDemoShortcutHandler = event => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || String(event.key).toLowerCase() !== "s") return;
      if (!location.hash.includes(`/patient/${patient.id}/preconsultation`)) return;
      event.preventDefault();
      loadGoldenDemo();
    };
    document.addEventListener("keydown", goldenDemoShortcutHandler);

    root.querySelector("#btn-preconsult-prefill")?.addEventListener("click", () => restartWithMode(true));

    root.querySelector("#btn-preconsult-fresh")?.addEventListener("click", () => restartWithMode(false));

    root.querySelector("#btn-reset-to-fresh")?.addEventListener("click", () => {
      s.modeSelected = false;
      s.modePrefilled = false;
      persistLocal(patient.id);
      rerender();
    });

    // --- Message Sending Core ---
    async function sendMessage(answerText, optionSelected, source = "choice", docData = null) {
      if (s.isSending) return;
      if (!answerText || isOtherTrigger(answerText)) {
        console.warn("[Preconsultation] Blocked trigger from being sent as answer:", answerText);
        s.isSending = false;
        handleOtherSelection();
        return;
      }
      s.isSending = true;
      s.error = "";
      rerender();

      const qid = s.current_question ? s.current_question.question_id : "general_input";
      const patientTurn = {
        id: `t-${Date.now()}`,
        role: "user",
        question_id: qid,
        text: answerText,
        selected_option: optionSelected,
        source: source,
        document_data: docData,
        timestamp: now()
      };
      s.turns.push(patientTurn);

      // Try sending to backend
      try {
        const client = api();
        if (!client) throw new Error("Backend unavailable. Your draft is saved; reconnect and confirm again.");
        if (client && s.conversation_id && !s.conversation_id.startsWith("conv-local-")) {
          const res = await client.request(`/preconsultation/${s.conversation_id}/message`, {
            method: "POST",
            body: JSON.stringify({
              question_id: qid,
              answer: answerText,
              option_selected: optionSelected,
              source: source,
              document_data: docData
            })
          });

          if (res) {
            s.status = res.status;
            s.summary = res.summary_so_far || s.summary;
            s.current_question = res.next_question;
            s.turns = res.turns || s.turns;
            s.otherMode = false;
            s.otherInputText = "";
            s.otherExpanded = false;
            s.isSending = false;
            persistLocal(patient.id);
            rerender();
            return;
          }
        }
      } catch (err) {
        console.warn("Backend message send failed, using local fallback planner:", err);
        s.pendingSync = true;
        s.syncStatus = navigator.onLine ? "WAITING_TO_SYNC" : "NETWORK_LOST";
      }

      // Fallback local planning
      const plan = localPlanNext(patient, s.turns);
      s.status = plan.status;
      s.summary = plan.summary;
      s.current_question = plan.next_q;
      if (plan.next_q) {
        s.turns.push({
          id: `t-${Date.now()}`,
          role: "assistant",
          question_id: plan.next_q.question_id,
          text: plan.next_q.question_text,
          options: plan.next_q.options || [],
          timestamp: now()
        });
      }
      s.otherMode = false;
      s.otherInputText = "";
      s.otherExpanded = false;
      s.isSending = false;
      if (!s.pendingSync) s.syncStatus = navigator.onLine ? "NETWORK_AVAILABLE" : "NETWORK_LOST";
      persistLocal(patient.id);
      rerender();
    }

    // --- Submit Confirmation Core ---
    async function submitPreconsultation() {
      s.isSending = true;
      s.error = "";
      rerender();

      try {
        const client = api();
        if (client && s.conversation_id && !s.conversation_id.startsWith("conv-local-")) {
          let res;
          try {
            res = await client.request(`/preconsultation/${s.conversation_id}/submit`, {
              method: "POST",
              body: JSON.stringify({ summary: s.summary })
            });
          } catch (submitErr) {
            if (submitErr?.status === 409) {
              const currentConv = await client.request("/preconsultation/active");
              if (currentConv?.conversation_id || currentConv?.status === "CONFIRMED") {
                Object.assign(s, {
                  conversation_id: currentConv.conversation_id, status: currentConv.status,
                  summary: currentConv.summary || {}, turns: currentConv.turns || [],
                  current_question: currentConv.current_question, confirmedAt: currentConv.confirmedAt,
                  isSending: false, error: "The intake changed in another tab. Review the latest version."
                });
                persistLocal(patient.id);
                rerender();
                return;
              } else {
                throw submitErr;
              }
            } else {
              throw submitErr;
            }
          }

          if (res) {
            s.status = "CONFIRMED";
            s.confirmedAt = res.confirmedAt || now();
            s.pendingSync = false;
            s.syncStatus = "SYNC_COMPLETE";
            // Update in-memory data store for doctor overview
            updateGlobalDataStore(patient, s.summary, s.confirmedAt);
            persistLocal(patient.id);
            s.isSending = false;
            rerender();
            return;
          }
        } else {
          // Offline drafts may be synced by this explicit confirmation action.
          await client.request(`/patients/${patient.id}/preconsultation`, {
            method:"PUT", body:JSON.stringify({status:"DRAFT", payload:{...s.summary, reason:s.summary.reason || s.summary.concern, confirmedSummary:s.summary}})
          });
          const res = await client.request(`/patients/${patient.id}/preconsultation/confirm`, {method:"POST"});
          s.status="CONFIRMED";
          s.confirmedAt=res.confirmedAt;
          s.pendingSync = false;
          s.syncStatus = "SYNC_COMPLETE";
          updateGlobalDataStore(patient,s.summary,s.confirmedAt);
          persistLocal(patient.id);
          s.isSending=false;
          rerender();
          return;
        }
      } catch (err) {
        s.error = "Unable to confirm for the doctor. Your draft is saved. " + err.message;
        s.pendingSync = true;
        s.syncStatus = navigator.onLine ? "WAITING_TO_SYNC" : "NETWORK_LOST";
        s.isSending = false;
        persistLocal(patient.id);
        rerender();
        return;
      }
      s.error = "Confirmation was not acknowledged by the backend. Please retry.";
      s.isSending = false;
      rerender();
    }

    function updateGlobalDataStore(patient, summary, confirmedAt) {
      try {
        const list = data().preConsultations;
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].patientId === patient.id) list.splice(i, 1);
        }
        list.push({
          id: `pre-${patient.id}`,
          patientId: patient.id,
          concern: summary.concern || summary.reason || "",
          status: "CONFIRMED",
          summary: { ...summary },
          sourceIds: ["source-intake-confirmed"],
          confirmedAt: confirmedAt
        });
      } catch {}
    }

    // --- Distinct Interaction Handlers ---

    function handleOtherSelection() {
      s.otherMode = true;
      s.error = "";
      rerender();
      setTimeout(() => {
        const textarea = root.querySelector("#other-input-text");
        if (textarea) {
          textarea.focus();
          textarea.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }, 50);
    }

    function handleChoiceSelection(val) {
      if (!val || s.isSending) return;
      if (isOtherTrigger(val)) {
        handleOtherSelection();
        return;
      }
      s.otherMode = false;
      s.otherInputText = "";
      sendMessage(val, val, "choice");
    }

    function submitOtherText() {
      const textarea = root.querySelector("#other-input-text");
      const val = (textarea?.value || s.otherInputText || "").trim();

      // If user taps Other and leaves it empty: do not continue.
      if (!val) {
        if (textarea) {
          textarea.focus();
          textarea.style.borderColor = "#c0392b";
          textarea.setAttribute("placeholder", "Please write your answer before sending...");
        }
        return;
      }

      // Do not treat "Other / Write your answer" as a valid final response value.
      if (isOtherTrigger(val)) {
        if (textarea) {
          textarea.focus();
          textarea.value = "";
          textarea.style.borderColor = "#c0392b";
          textarea.setAttribute("placeholder", "Please describe your specific symptoms in your own words...");
        }
        return;
      }

      s.otherMode = false;
      s.otherInputText = "";
      sendMessage(val, "Other", "text");
    }

    function handleCancelOther() {
      s.otherMode = false;
      s.otherInputText = "";
      rerender();
    }

    // --- DOM Event Listeners ---

    // 1. Choice cards click: separate handleChoiceSelection from handleOtherSelection
    root.querySelectorAll(".choice-card").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const val = btn.dataset.choiceVal;
        const isOther = btn.dataset.isOther === "true" || isOtherTrigger(val);
        if (isOther) {
          handleOtherSelection();
        } else {
          handleChoiceSelection(val);
        }
      });
    });

    // 2. Explicit Other toggle link
    const toggleOtherBtn = root.querySelector("#btn-toggle-other");
    if (toggleOtherBtn) {
      toggleOtherBtn.addEventListener("click", (e) => {
        e.preventDefault();
        handleOtherSelection();
      });
    }

    // 3. Submit Other input: submitOtherText()
    const submitOtherBtn = root.querySelector("#btn-submit-other");
    if (submitOtherBtn) {
      submitOtherBtn.addEventListener("click", (e) => {
        e.preventDefault();
        submitOtherText();
      });
    }

    // 4. Cancel Other input
    const cancelOtherBtn = root.querySelector("#btn-cancel-other");
    if (cancelOtherBtn) {
      cancelOtherBtn.addEventListener("click", (e) => {
        e.preventDefault();
        handleCancelOther();
      });
    }

    // 5. Input listener & keyboard submission for other textarea
    const otherTextarea = root.querySelector("#other-input-text");
    if (otherTextarea) {
      otherTextarea.addEventListener("input", (e) => {
        s.otherInputText = e.target.value;
      });
      otherTextarea.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          submitOtherText();
        }
      });
    }

    // 4. Submit Free Text input
    const submitTextBtn = root.querySelector("#btn-submit-text");
    if (submitTextBtn) {
      submitTextBtn.addEventListener("click", () => {
        const textarea = root.querySelector("#free-text-input");
        const val = textarea?.value?.trim();
        if (val) {
          sendMessage(val, null, "text");
        }
      });
    }

    // 5. Call for Assistance modal
    const callAssistanceBtn = root.querySelector("#btn-call-assistance");
    if (callAssistanceBtn) {
      callAssistanceBtn.addEventListener("click", () => {
        s.assistanceModal = true;
        rerender();
      });
    }

    const closeAssistanceBtn = root.querySelector("#btn-close-assistance");
    if (closeAssistanceBtn) {
      closeAssistanceBtn.addEventListener("click", () => {
        s.assistanceModal = false;
        rerender();
      });
    }

    const closeAssistanceFooter = root.querySelector("#btn-close-assistance-footer");
    if (closeAssistanceFooter) {
      closeAssistanceFooter.addEventListener("click", () => {
        s.assistanceModal = false;
        rerender();
      });
    }

    // 6. Voice recognition setup
    let recognitionInstance = null;
    function startVoiceRecognition() {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        alert("Voice recognition is not supported in this browser. Please type your answer.");
        return;
      }

      s.voiceActive = true;
      s.voiceTranscript = "";
      rerender();

      try {
        const rec = new SpeechRec();
        rec.lang = "en-IN";
        rec.interimResults = true;
        rec.continuous = false;

        rec.onresult = e => {
          let transcript = "";
          for (let i = 0; i < e.results.length; i++) {
            transcript += e.results[i][0].transcript;
          }
          s.voiceTranscript = transcript;
          const editor = document.querySelector("#voice-transcript-editor");
          if (editor) editor.value = transcript;
          const sendBtn = document.querySelector("#btn-confirm-voice-send");
          if (sendBtn) sendBtn.disabled = !transcript.trim();
        };

        rec.onerror = err => {
          console.warn("Speech recognition error:", err);
          s.voiceActive = false;
          const sendBtn = document.querySelector("#btn-confirm-voice-send");
          if (sendBtn) sendBtn.disabled = !s.voiceTranscript.trim();
        };

        rec.onend = () => {
          s.voiceActive = false;
          const sendBtn = document.querySelector("#btn-confirm-voice-send");
          if (sendBtn) sendBtn.disabled = !s.voiceTranscript.trim();
        };

        recognitionInstance = rec;
        rec.start();
      } catch (e) {
        console.error("SpeechRecognition initialization failed:", e);
        s.voiceActive = false;
      }
    }

    const speakGlobalBtn = root.querySelector("#btn-speak-global");
    if (speakGlobalBtn) speakGlobalBtn.addEventListener("click", startVoiceRecognition);

    const voiceOtherBtn = root.querySelector("#btn-voice-other");
    if (voiceOtherBtn) voiceOtherBtn.addEventListener("click", startVoiceRecognition);

    const voiceTextBtn = root.querySelector("#btn-voice-text");
    if (voiceTextBtn) voiceTextBtn.addEventListener("click", startVoiceRecognition);

    const closeVoiceBtn = root.querySelector("#btn-close-voice");
    if (closeVoiceBtn) {
      closeVoiceBtn.addEventListener("click", () => {
        try { recognitionInstance?.stop(); } catch {}
        s.voiceActive = false;
        s.voiceTranscript = "";
        rerender();
      });
    }

    const reRecordVoiceBtn = root.querySelector("#btn-re-record-voice");
    if (reRecordVoiceBtn) {
      reRecordVoiceBtn.addEventListener("click", startVoiceRecognition);
    }

    const confirmVoiceSendBtn = root.querySelector("#btn-confirm-voice-send");
    if (confirmVoiceSendBtn) {
      confirmVoiceSendBtn.addEventListener("click", () => {
        const editor = root.querySelector("#voice-transcript-editor");
        const val = editor?.value?.trim() || s.voiceTranscript.trim();
        try { recognitionInstance?.stop(); } catch {}
        s.voiceActive = false;
        s.voiceTranscript = "";
        if (val) {
          sendMessage(val, null, "voice");
        } else {
          rerender();
        }
      });
    }

    // 7. Scan / Upload (OCR) setup
    const scanDocBtn = root.querySelector("#btn-scan-doc");
    const hiddenFileInput = root.querySelector("#hidden-file-input");
    if (scanDocBtn && hiddenFileInput) {
      scanDocBtn.addEventListener("click", () => {
        hiddenFileInput.click();
      });

      hiddenFileInput.addEventListener("change", async () => {
        const file = hiddenFileInput.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async () => {
          const base64Data = reader.result;
          s.isSending = true;
          rerender();

          try {
            const client = api();
            let ocrRes = null;
            if (client) {
              ocrRes = await client.request("/ai/ocr", {
                method: "POST",
                body: JSON.stringify({
                  image_base64: base64Data,
                  mime_type: file.type || "image/jpeg",
                  patient_id: patient.id
                })
              });
            }

            s.isSending = false;
            const hasGuggulu = (ocrRes?.clinical_summary || ocrRes?.raw_text || file.name || "").toLowerCase().includes("guggulu");

            s.ocrModal = {
              title: ocrRes?.clinical_summary ? `${ocrRes.document_type || "Medical Record"}: ${ocrRes.clinical_summary.slice(0, 50)}` : file.name,
              sourceType: ocrRes?.document_type || "LAB_REPORT",
              date: ocrRes?.document_date || now().split("T")[0],
              confidence: ocrRes?.confidence || "MEDIUM",
              clinicalSummary: ocrRes?.clinical_summary || ocrRes?.raw_text?.slice(0, 150) || "Document scanned.",
              rawText: ocrRes?.raw_text || "",
              ocrExtracted: !!ocrRes,
              unresolvedMed: hasGuggulu ? {
                originalWording: "Guggulu tablets from a local shop; strip name unclear",
                status: "NEEDS_VERIFICATION"
              } : null
            };
            rerender();
          } catch (err) {
            console.warn("OCR request failed, falling back to manual confirmation:", err);
            s.isSending = false;
            s.ocrModal = {
              title: file.name,
              sourceType: "MEDICAL_DOCUMENT",
              date: now().split("T")[0],
              confidence: "LOW",
              clinicalSummary: "",
              rawText: "",
              ocrExtracted: false,
              unresolvedMed: null
            };
            rerender();
          }
        };
        reader.readAsDataURL(file);
      });
    }

    const closeOcrBtn = root.querySelector("#btn-close-ocr");
    const cancelOcrBtn = root.querySelector("#btn-cancel-ocr");
    if (closeOcrBtn) closeOcrBtn.addEventListener("click", () => { s.ocrModal = null; rerender(); });
    if (cancelOcrBtn) cancelOcrBtn.addEventListener("click", () => { s.ocrModal = null; rerender(); });

    root.querySelector("#ocr-doc-summary")?.addEventListener("input", event => event.target.setCustomValidity(""));
    const confirmOcrAttachBtn = root.querySelector("#btn-confirm-ocr-attach");
    if (confirmOcrAttachBtn) {
      confirmOcrAttachBtn.addEventListener("click", () => {
        const titleInput = root.querySelector("#ocr-doc-title");
        const details = root.querySelector("#ocr-doc-summary").value.trim();
        if (!details) {
          root.querySelector("#ocr-doc-summary").setCustomValidity("Enter the relevant document details.");
          root.querySelector("#ocr-doc-summary").reportValidity();
          return;
        }
        const docData = { ...s.ocrModal, title: titleInput?.value?.trim() || s.ocrModal.title, clinicalSummary: details };
        s.ocrModal = null;
        sendMessage(`Attached document: ${docData.title}`, null, "ocr_upload", docData);
      });
    }

    // 8. Review Sheet Actions
    const backToChatBtn = root.querySelector("#btn-back-to-chat");
    if (backToChatBtn) {
      backToChatBtn.addEventListener("click", () => {
        s.status = "IN_PROGRESS";
        s.prefilledQuestionnaire = false;
        rerender();
      });
    }

    const editConcernBtn = root.querySelector("#btn-edit-concern");
    if (editConcernBtn) {
      editConcernBtn.addEventListener("click", () => {
        const currentVal = s.summary.concern || s.summary.reason || "";
        const newVal = prompt("Edit your chief concern for today's visit:", currentVal);
        if (newVal !== null && newVal.trim()) {
          s.summary.concern = newVal.trim();
          s.summary.reason = newVal.trim();
          persistLocal(patient.id);
          rerender();
        }
      });
    }

    const submitIntakeBtn = root.querySelector("#btn-submit-intake");
    if (submitIntakeBtn) {
      submitIntakeBtn.addEventListener("click", () => {
        const check = root.querySelector("#confirm-intake-checkbox");
        if (!check?.checked) {
          alert("Please review the summary and check the confirmation box first.");
          return;
        }
        submitPreconsultation();
      });
    }

    root.querySelectorAll("[data-review-field]").forEach(input => {
      input.addEventListener("input", event => {
        const value = event.target.value;
        const key = event.target.dataset.reviewField;
        s.summary = s.summary || {};
        s.summary.symptoms = Array.isArray(s.summary.symptoms)
          ? {associated: s.summary.symptoms.join(" · ")} : s.summary.symptoms || {};
        if (key === "concern") {
          s.summary.concern = value;
          s.summary.reason = value;
          s.summary.symptoms.primary = value;
        } else if (key === "symptom_details") s.summary.symptoms.associated = value;
        else if (key === "symptom_timing") s.summary.symptoms.onset = value;
        s.summary.questionnaire = {
          ...(s.summary.questionnaire || {}),
          [key]: value
        };
        persistLocal(patient.id);
      });
    });

    root.querySelectorAll("[data-recorded-context]").forEach(input => {
      input.addEventListener("input", event => {
        s.summary = s.summary || {};
        s.summary.recordedContext = {
          ...(s.summary.recordedContext || {}),
          [event.target.dataset.recordedContext]: event.target.value
        };
        s.summary.provenance = {
          ...(s.summary.provenance || {}),
          recordedContext: "PREVIOUSLY_RECORDED_PATIENT_EDITABLE"
        };
        persistLocal(patient.id);
      });
    });

    root.querySelector("#btn-edit-confirmed-intake")?.addEventListener("click", () => {
      s.status = "READY_FOR_REVIEW";
      s.conversation_id = `conv-local-edit-${patient.id}`;
      s.error = "";
      rerender();
    });

    // 9. Reset and New Draft
    async function resetIntake() {
      if (!confirm("Are you sure you want to reset this conversation and start over?")) return;

      try {
        const client = api();
        if (client) {
          const startRes = await client.request("/preconsultation/start", {
            method: "POST",
            body: JSON.stringify({ patient_id: patient.id, restart: true })
          });
          if (startRes && startRes.conversation_id) {
            const records = data()?.preConsultations;
            const index = records?.findIndex(p => p.patientId === patient.id) ?? -1;
            if (index >= 0) records.splice(index, 1);
            conversationState[patient.id] = {
              conversation_id: startRes.conversation_id,
              status: startRes.status || "IN_PROGRESS",
              current_question: startRes.current_question,
              turns: startRes.turns || [],
              summary: {},
              confirmedAt: null,
              shortQuestionnaire: true,
              otherExpanded: false,
              voiceActive: false,
              voiceTranscript: "",
              ocrModal: null,
              assistanceModal: false,
              isSending: false,
              error: ""
            };
            persistLocal(patient.id);
            rerender();
            return;
          }
        }
      } catch (e) {
        s.error = e.message;
      }
      rerender();
    }

    const resetBtn = root.querySelector("#btn-reset-conversation");
    if (resetBtn) resetBtn.addEventListener("click", resetIntake);

    const newDraftBtn = root.querySelector("#btn-new-intake-draft");
    if (newDraftBtn) newDraftBtn.addEventListener("click", resetIntake);

  }

  // Backwards compatibility methods
  function get(patient) {
    const s = getActiveConversation(patient);
    return {
      status: s.status,
      dirty: s.status === "IN_PROGRESS",
      confirmedAt: s.confirmedAt,
      answers: {
        concern: s.summary?.concern || s.summary?.reason || "",
        onset: s.summary?.symptoms?.onset || "",
        frequency: s.summary?.symptoms?.frequency || [],
        meals: s.summary?.symptoms?.mealRelation || "",
        similar: s.summary?.symptoms?.previousEpisode || ""
      },
      addedMeds: s.summary?.addedMedicines || [],
      documents: s.summary?.reports?.added || [],
      confirmedSummary: s.summary
    };
  }

  function reset(patient) {
    delete conversationState[patient.id];
    const store = getLocalStore();
    delete store.conversations[patient.id];
    saveLocalStore(store);
    return get(patient);
  }

  function draftSummary(session, patient) {
    const s = getActiveConversation(patient);
    return s.summary || {};
  }

  function relevantQuestions(session, patient) {
    return [];
  }

  window.SehatSaathiPreconsultation = Object.freeze({
    render,
    mount,
    adapters,
    get,
    reset,
    draftSummary,
    questionsFor: relevantQuestions
  });
})();
