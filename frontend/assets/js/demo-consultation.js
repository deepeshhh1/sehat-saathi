/* Synthetic consultation material for the p-ramesh Golden Demo Patient.
   It is deliberately a draft: no diagnosis, prescription, or final order is
   created until a doctor reviews, edits, attests, and finalizes it. */
(() => {
  "use strict";
  const turns = [
    ["Doctor", "Aaj kis baat ki takleef hai?"],
    ["Patient", "Pichhle 5 din se thakan aur dono pairon mein halka swelling hai. Aaj subah se kabhi-kabhi chakkar bhi aa rahe hain."],
    ["Doctor", "Sujan kab zyada hoti hai aur chakkar kis waqt mehsoos hote hain?"],
    ["Patient", "Shaam tak sujan thodi zyada lagti hai. Chakkar zyada tar khade hote waqt mehsoos hota hai."],
    ["Doctor", "Chest discomfort, behoshi, ya severe saans phoolna hua?"],
    ["Patient", "Chest discomfort ya behoshi nahi hui. Kabhi-kabhi halka sa saans phoolta hai, lekin severe nahi."],
    ["Doctor", "Aapki daily medicines aur kidney monitoring ke baare mein bataiye."],
    ["Patient", "Metformin 500 mg do baar aur Amlodipine 5 mg roz leta hoon. Doctor ne kidney tests monitor karne ko kaha tha."],
    ["Doctor", "Koi herbal ya over-the-counter product liya?"],
    ["Patient", "Guggulu tablet li thi, lekin exact brand ya strength pata nahi."],
    ["Doctor", "Guggulu unverified rahega. Main examination aur record review ke baad hi assessment aur plan decide karunga."],
  ];

  window.SehatSaathiDemoConsultationSample = Object.freeze({
    patientId: "p-ramesh",
    label: "Patient-reported draft · doctor review required",
    transcript: turns.map(([speaker, words]) => `${speaker}: ${words}`).join("\n"),
    notes: Object.freeze({
      chiefConcern: "5 days of fatigue with mild bilateral leg swelling and intermittent dizziness since this morning.",
      historyNotes: "Patient reports fatigue and mild bilateral lower-extremity swelling for 5 days, more noticeable by evening; intermittent positional dizziness since this morning. Reports occasional mild breathlessness, and denies chest discomfort or fainting. Longitudinal context includes diabetes, hypertension, and renal monitoring.",
      relevantFindings: "Recorded context available for review: creatinine 1.7 mg/dL, eGFR 51 mL/min/1.73m², urine ACR 162 mg/g, HbA1c 7.4%, and historically elevated BP. No physical examination finding has been recorded in this draft.",
      additionalObservations: "Patient reports current use of Metformin 500 mg twice daily and Amlodipine 5 mg once daily. Guggulu tablet is patient reported; its product identity and strength remain unverified. Doctor review required."
    }),
    summaryDraft: "Patient-reported fatigue with mild bilateral leg swelling for 5 days and intermittent positional dizziness since this morning. Diabetes, hypertension, renal monitoring, recent laboratory context, active medicines, and the unresolved Guggulu report are organized for doctor review. No diagnosis is inferred.",
    doctorObservationsDraft: "Confirm history, perform examination, and replace this review draft with doctor-authored clinical judgment before attestation.",
    historyPoints: Object.freeze([
      Object.freeze({ text: "Fatigue and mild bilateral leg swelling for 5 days; patient reported.", provenance: "PATIENT_REPORTED" }),
      Object.freeze({ text: "Intermittent positional dizziness since this morning; patient reported.", provenance: "PATIENT_REPORTED" }),
      Object.freeze({ text: "Renal monitoring trend: creatinine 1.4 → 1.6 → 1.7 mg/dL and eGFR 61 → 54 → 51.", provenance: "EXISTING_RECORD" }),
      Object.freeze({ text: "Guggulu is patient reported; identity and strength remain unverified.", provenance: "PATIENT_REPORTED" })
    ]),
    assessmentDraft: Object.freeze([{ id: "golden-assessment-1", title: "Fatigue, bilateral leg swelling and intermittent dizziness — doctor assessment required", notes: "Review draft only; evaluate after history, examination and review of longitudinal context." }]),
    investigationsDraft: Object.freeze([
      { id: "golden-investigation-1", name: "CBC", notes: "Review indication before ordering." },
      { id: "golden-investigation-2", name: "Serum creatinine, eGFR and electrolytes", notes: "Review indication before ordering." },
      { id: "golden-investigation-3", name: "Urinalysis / urine albumin-to-creatinine ratio", notes: "Review indication before ordering." }
    ]),
    medicineDraft: Object.freeze([
      { medicine: "Metformin", strength: "500 mg", dose: "1 tablet", frequency: "Twice daily", route: "Oral", duration: "30 days", instructions: "Patient-reported current medicine; verify renal function, dose and adherence before authorizing.", quantity: "60 tablets", provenance: { labels: ["Patient reported"], sourceIds: [], doctorEdited: false, doctorReviewed: false } },
      { medicine: "Amlodipine", strength: "5 mg", dose: "1 tablet", frequency: "Once daily", route: "Oral", duration: "30 days", instructions: "Patient-reported current medicine; review blood pressure and edema before authorizing.", quantity: "30 tablets", provenance: { labels: ["Patient reported"], sourceIds: [], doctorEdited: false, doctorReviewed: false } }
    ]),
    instructionsDraft: "Review and replace this draft with doctor-authored advice after history, examination and medication reconciliation."
  });
})();
