/* Complaint-aware ordering of recorded facts. This never infers a diagnosis. */
(() => {
  const rules = [
    [/dizz|chakkar|lighthead|faint|weak|kamzor|sweat/i, /diabet|glucose|sugar|hba1c|hypertens|blood pressure|metformin|glimepiride|amlodipine/i],
    [/chest|breath|saans|palpitat/i, /hypertens|blood pressure|pulse|oxygen|ecg|heart|asthma/i],
    [/abdom|stomach|pet|vomit|nausea|diarr/i, /gastr|liver|renal|kidney|metformin|abdom/i],
    [/headache|sir dard/i, /hypertens|blood pressure|migraine|vision/i],
    [/fever|bukhar|cough|khansi/i, /temperature|blood count|cbc|oxygen|asthma|cough/i]
  ];
  function prioritize(concern, records) {
    const matches = rules.filter(([pattern]) => pattern.test(concern));
    return records.filter(record => matches.some(([, pattern]) => pattern.test(JSON.stringify(record))));
  }
  function medications(records) {
    const seen = new Set();
    return records.filter(m => ["CURRENT", "NEEDS_VERIFICATION"].includes(m.status)).filter(m => {
      const key = [m.canonicalName || m.originalWording, m.dose, m.frequency].join("|").toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
  }
  window.SehatSutraContext = Object.freeze({ prioritize, medications });
})();
