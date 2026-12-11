/* Local excerpt grouping. No model call, inferred finding, or clinical order. */
(() => {
  const labels = {concern:"Chief concern",history:"History",past:"Past history",medicines:"Medicines",allergies:"Allergies",exam:"Examination / vitals",assessment:"Spoken assessment",plan:"Spoken plan",other:"Other conversation"};
  const rules = [
    ["allergies",/allerg|reaction/i],
    ["medicines",/medicine|medication|tablet|capsule|dawai|metformin|amlodipine|guggulu/i],
    ["past",/past history|previous|diabetes|hypertension|purani|pehle/i],
    ["exam",/exam|blood pressure|\bbp\b|pulse|temperature|oxygen|mmhg/i],
    ["assessment",/assessment|diagnos/i],
    ["plan",/follow.?up|plan|advis|recommend|investigation/i],
    ["concern",/symptom|dizz|chakkar|pain|dard|fever|bukhar|cough|khansi/i],
    ["history",/days|weeks|months|din|hafte|since|after|before|meal|lunch/i]
  ];
  function group(text, sourceId) {
    const sections = Object.fromEntries(Object.keys(labels).map(k=>[k,[]]));
    // Keep exact substrings, including speaker attribution, for source inspection.
    for(const line of String(text||"").match(/[^.!?\n]+[.!?]?/g)||[]) {
      const excerpt=line.trim(); if(!excerpt)continue;
      const key=rules.find(([,pattern])=>pattern.test(excerpt))?.[0]||"other";
      sections[key].push({text:excerpt,sourceId,provenance:"CONSULTATION_TRANSCRIPT",reviewRequired:true});
    }
    return {sections,labels,sourceId,reviewRequired:true};
  }
  window.SehatSutraTranscriptNotes=Object.freeze({group});
})();
