/* Phase 8A: backend-only AI draft adapter. No provider credential reaches the browser. */
(() => {
  "use strict";
  const API=window.SehatSaathiAPI, esc=v=>String(v??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const cache={}, state={};
  const consultation=p=>window.SehatSaathiConsultation?.get(p.id);
  const text=d=>(d.original_content.sections||[]).map(s=>`${s.title}\n${s.items.map(i=>`${i.text}\nSource: ${i.source_type}${i.source_id?` (${i.source_id})`:""}`).join("\n")}`).join("\n\n");
  async function load(patient,rerender){const c=consultation(patient);if(!c){state[patient.id]="AI_EMPTY";cache[patient.id]=null;rerender?.();return null}state[patient.id]="AI_LOADING";cache[patient.id]=undefined;try{cache[patient.id]=await API.request(`/consultations/${c.id}/ai-draft`);state[patient.id]=cache[patient.id]?"AI_READY":"AI_EMPTY"}catch(error){cache[patient.id]={error:error.message};state[patient.id]="AI_FAILED"}rerender?.();return cache[patient.id]}
  async function generate(patient){const c=consultation(patient);state[patient.id]="AI_GENERATING";try{if(!c)throw new Error("Start the consultation before generating a draft.");const response=await API.request("/ai/clinical-draft",{method:"POST",body:JSON.stringify({patient_id:patient.id,consultation_id:c.id})});cache[patient.id]=response.draft;state[patient.id]="AI_READY"}catch(error){state[patient.id]="AI_FAILED";cache[patient.id]={error:error.message}}}
  async function review(patient, reviewed_content){const draft=cache[patient.id];if(!draft?.id)throw new Error("Generate a draft first.");cache[patient.id]=await API.request(`/ai-drafts/${draft.id}/review`,{method:"PATCH",body:JSON.stringify({reviewed_content})});state[patient.id]="AI_READY"}
  async function dismiss(patient){const draft=cache[patient.id];if(!draft?.id)throw new Error("Generate a draft first.");cache[patient.id]=await API.request(`/ai-drafts/${draft.id}/dismiss`,{method:"POST"});state[patient.id]="AI_READY"}
  function renderSections(draft) {
    const sections = (draft.original_content && draft.original_content.sections) || [];
    return sections.map(function(section) {
      const items = (section.items || []).map(function(item) {
        const isUnresolved = item.source_type === 'UNRESOLVED';
        const sourceTypeLower = (item.source_type || '').toLowerCase().replace(/_/g, '-');
        return '<div class="draft-item' + (isUnresolved ? ' draft-item--unresolved' : '') + '">' +
          '<p class="draft-item-text">' + (isUnresolved ? '\u26a0 ' : '') + esc(item.text) + '</p>' +
          '<div class="draft-item-meta">' +
          '<span class="draft-source-type source-' + esc(sourceTypeLower) + '">' + esc(item.source_type || '') + '</span>' +
          (item.source_id ? '<span class="draft-source-id">' + esc(item.source_id) + '</span>' : '') +
          '</div></div>';
      }).join('');
      return '<div class="draft-section">' +
        '<h3 class="draft-section-title">' + esc(section.title) + '</h3>' +
        '<div class="draft-section-items">' + (items || '<p class="draft-empty-section">Not documented.</p>') + '</div>' +
        '</div>';
    }).join('');
  }
  function render(patient) {
    if (!consultation(patient)) return '';
    const draft = cache[patient.id], current = state[patient.id];
    if (current === 'AI_LOADING' || (draft === undefined && !current))
      return '<section class="ai-draft-card"><h2>AI Clinical Draft</h2><p class="subtle">Loading the persisted clinical draft...</p></section>';
    if (current === 'AI_GENERATING')
      return '<section class="ai-draft-card"><h2>AI Clinical Draft</h2><p class="subtle">Generating clinical draft...</p></section>';
    if (draft && draft.error)
      return '<section class="ai-draft-card"><h2>AI Clinical Draft</h2><p class="login-error">Unable to load the backend clinical draft. No draft was fabricated.</p><button class="button secondary" data-bai-generate>Retry</button></section>';
    if (!draft)
      return '<section class="ai-draft-card"><div class="eyebrow">AI Clinical Draft</div><h2>Organize supplied clinical information</h2><p class="subtle">Validated draft from the backend-local provider. No provider key or raw model output is exposed here.</p><button class="button" data-bai-generate>Generate AI Draft</button></section>';
    if (draft.status === 'DISMISSED')
      return '<section class="ai-draft-card dismissed"><b>AI draft dismissed</b><span>The original generated draft remains preserved in backend storage.</span></section>';
    const editing = current === 'EDITING';
    const tagClass = draft.status === 'GENERATED' ? 'warn' : draft.status === 'DOCTOR_REVIEWED' ? 'ok' : 'neutral';
    const reviewedBlock = (draft.status === 'DOCTOR_REVIEWED' && draft.reviewed_content)
      ? '<div class="reviewed-content-block"><div class="eyebrow">Doctor\u2019s reviewed version</div><p>' + esc(draft.reviewed_content) + '</p></div>'
      : '';
    return '<section class="ai-draft-card">' +
      '<div class="section-head"><div>' +
      '<div class="eyebrow">AI Clinical Draft</div>' +
      '<h2>AI-generated clinical draft \u2014 requires doctor review</h2>' +
      '</div><span class="tag ' + tagClass + '">' + esc(draft.status) + '</span></div>' +
      '<p class="draft-meta">' + esc(draft.provider) + ' \u00b7 ' + esc(draft.model) + ' \u00b7 prompt ' + esc(draft.prompt_version) + '</p>' +
      (editing
        ? '<textarea class="ai-text" id="backend-ai-text" rows="20">' + esc(draft.reviewed_content || '') + '</textarea>'
        : '<div class="draft-sections">' + renderSections(draft) + '</div>') +
      reviewedBlock +
      '<p class="source-legend">Source categories: PATIENT_REPORTED \u00b7 EXISTING_RECORD \u00b7 DOCTOR_AUTHORED \u00b7 DERIVED_RECONCILIATION \u00b7 UNRESOLVED</p>' +
      '<div class="draft-actions">' +
      (editing
        ? '<button class="button" data-bai-save>Save Reviewed Draft</button>'
        : '<button class="button secondary" data-bai-edit>Edit \u2022 Mark Reviewed</button>') +
      '<button class="button secondary" data-bai-dismiss>Dismiss</button>' +
      '</div>' +
      (draft.status === 'DOCTOR_REVIEWED' ? '<p class="doctor-reviewed">Doctor-reviewed \u2014 original generated draft remains immutable.</p>' : '') +
      '</section>';
  }
  function mount(patient,rerender){const main=document.getElementById("main-content");if(!main||main.dataset.aiMounted)return;main.dataset.aiMounted="true";if(cache[patient.id]===undefined&&state[patient.id]!=="AI_LOADING")load(patient,rerender);document.getElementById("main-content")?.addEventListener("click",async event=>{const button=event.target.closest("button");if(!button)return;try{if(button.hasAttribute("data-bai-generate")){state[patient.id]="AI_GENERATING";rerender();await generate(patient);rerender()}if(button.hasAttribute("data-bai-edit")){state[patient.id]="EDITING";rerender()}if(button.hasAttribute("data-bai-save")){await review(patient,document.getElementById("backend-ai-text")?.value||"");rerender()}if(button.hasAttribute("data-bai-dismiss")){await dismiss(patient);rerender()}}catch(error){cache[patient.id]={error:error.message};state[patient.id]="AI_FAILED";rerender()}})}
  window.SehatSaathiAIDraft={render,mount,get:id=>cache[id]||null,reset:id=>{delete cache[id];delete state[id];},generate,review,dismiss};
})();
