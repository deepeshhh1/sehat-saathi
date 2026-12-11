/*
 * Sehat Saathi demo domain data — deliberately synthetic and stored locally.
 * This is a client-side prototype; no real patient data, AI service, OCR,
 * speech-to-text, ABDM connection, or external clinical knowledge base is used.
 */
(function () {
  "use strict";

  const DEMO = "SYNTHETIC / DEMO DATA";
  const _now = new Date();
  const today = `${_now.getFullYear()}-${String(_now.getMonth()+1).padStart(2,"0")}-${String(_now.getDate()).padStart(2,"0")}`;

  const hospitals = [
    ["h-kangra", "Kangra District Hospital", "Kangra, Himachal Pradesh", ["General Medicine", "Paediatrics", "Obstetrics & Gynaecology", "Cardiology"]],
    ["h-02", "Tanda Medical College & Hospital", "Tanda, Himachal Pradesh", ["General Medicine", "Endocrinology", "Neurology", "Orthopaedics"]],
    ["h-03", "Palampur Civil Hospital", "Palampur, Himachal Pradesh", ["General Medicine", "Dermatology", "ENT", "Paediatrics"]],
    ["h-04", "Mandi Regional Hospital", "Mandi, Himachal Pradesh", ["General Medicine", "Cardiology", "Psychiatry", "Surgery"]],
    ["h-05", "Shimla Integrated Care Centre", "Shimla, Himachal Pradesh", ["General Medicine", "Pulmonology", "Ophthalmology", "Geriatrics"]],
    ["h-06", "Una Community Health Centre", "Una, Himachal Pradesh", ["General Medicine", "Paediatrics", "Women’s Health"]],
    ["h-07", "Bilaspur District Hospital", "Bilaspur, Himachal Pradesh", ["General Medicine", "Nephrology", "Orthopaedics"]],
    ["h-08", "Kullu Valley Hospital", "Kullu, Himachal Pradesh", ["General Medicine", "Emergency", "Dermatology"]],
    ["h-09", "Hamirpur Family Care Hospital", "Hamirpur, Himachal Pradesh", ["General Medicine", "Paediatrics", "Endocrinology"]]
  ].map(([id, name, location, departments], index) => ({
    id, name, location, departments, services: ["OPD", "Laboratory", "Pharmacy", "Document upload"],
    opd: { hours: "09:00–14:00", tokenNote: "OPD tokens issued at hospital registration counter." },
    demoLabel: DEMO, sortOrder: index + 1
  }));

  const doctors = [
    ["d-divya", "Dr. Divya Mehta", "General Medicine", "h-kangra", 11], ["d-02", "Dr. Arjun Sood", "Endocrinology", "h-02", 14],
    ["d-03", "Dr. Neha Rana", "Cardiology", "h-kangra", 9], ["d-04", "Dr. Kabir Verma", "Paediatrics", "h-03", 8],
    ["d-05", "Dr. Meera Kapoor", "Geriatrics", "h-05", 16], ["d-06", "Dr. Rohan Thakur", "Neurology", "h-02", 12],
    ["d-07", "Dr. Isha Sharma", "Dermatology", "h-03", 7], ["d-08", "Dr. Aman Bhatia", "Pulmonology", "h-05", 10],
    ["d-09", "Dr. Kavya Joshi", "Obstetrics & Gynaecology", "h-kangra", 13], ["d-10", "Dr. Vikram Nanda", "Orthopaedics", "h-07", 15],
    ["d-11", "Dr. Pooja Chauhan", "ENT", "h-03", 9], ["d-12", "Dr. Nitin Mahajan", "Nephrology", "h-07", 12],
    ["d-13", "Dr. Sanya Malik", "Psychiatry", "h-04", 8], ["d-14", "Dr. Harish Negi", "Emergency", "h-08", 17],
    ["d-15", "Dr. Aditi Saini", "Ophthalmology", "h-05", 11], ["d-16", "Dr. Karan Puri", "Surgery", "h-04", 14],
    ["d-17", "Dr. Ritu Arora", "Women’s Health", "h-06", 10], ["d-18", "Dr. Sameer Lal", "General Medicine", "h-09", 6]
  ].map(([id, name, specialty, hospitalId, experienceYears]) => ({
    id, name, specialty, hospitalId, experienceYears,
    opd: { days: "Mon–Sat", hours: "09:30–13:30", availability: "Synthetic schedule" }, demoLabel: DEMO
  }));

  const patientSeeds = [
    ["p-ramesh", "Ramesh Chandra", "2006-03-12", "male", "Dharamshala", ["Type 2 diabetes", "Hypertension"]],
    ["p-sunita", "Sunita Devi", "1984-08-23", "female", "Kangra", []], ["p-mohit", "Mohit Thakur", "1995-01-14", "male", "Palampur", []],
    ["p-anita", "Anita Kumari", "1976-06-02", "female", "Mandi", ["Hypothyroidism"]], ["p-dev", "Dev Raj", "1957-12-19", "male", "Shimla", ["Hypertension"]],
    ["p-rekha", "Rekha Sharma", "1991-10-12", "female", "Una", []], ["p-harish", "Harish Verma", "1971-02-07", "male", "Bilaspur", ["Type 2 diabetes"]],
    ["p-kiran", "Kiran Bala", "1963-11-26", "female", "Kullu", ["Osteoarthritis"]], ["p-aman", "Aman Sood", "2002-03-20", "male", "Hamirpur", []],
    ["p-pushpa", "Pushpa Devi", "1949-05-16", "female", "Mandi", ["Hypertension"]], ["p-nikhil", "Nikhil Rana", "1987-09-09", "male", "Kangra", []],
    ["p-isha", "Isha Kapoor", "2015-07-30", "female", "Palampur", []], ["p-ravi", "Ravi Kumar", "1980-01-22", "male", "Una", ["Asthma"]],
    ["p-sarla", "Sarla Devi", "1955-04-05", "female", "Bilaspur", ["Type 2 diabetes", "Hypertension"]], ["p-tanuj", "Tanuj Sharma", "1998-12-03", "male", "Shimla", []],
    ["p-geeta", "Geeta Thakur", "1973-08-28", "female", "Kullu", ["Hypothyroidism"]], ["p-vikash", "Vikash Singh", "1966-02-15", "male", "Hamirpur", ["Hypertension"]],
    ["p-aarti", "Aarti Rana", "1993-11-17", "female", "Dharamshala", []], ["p-lalita", "Lalita Kumari", "1960-09-01", "female", "Mandi", ["Osteoarthritis"]],
    ["p-sanjay", "Sanjay Verma", "1978-07-24", "male", "Una", ["Type 2 diabetes"]], ["p-muskan", "Muskan Bhatia", "2011-05-09", "female", "Kangra", []],
    ["p-om", "Om Prakash", "1947-03-31", "male", "Palampur", ["Hypertension"]], ["p-preeti", "Preeti Sood", "1989-06-18", "female", "Shimla", []],
    ["p-rajat", "Rajat Mehta", "2000-10-08", "male", "Bilaspur", []]
  ];
  const patients = patientSeeds.map(([id, name, dob, gender, location, conditions], index) => ({
    id, name, dob, gender, location, uhid: String(10482 + index), chronicConditions: conditions,
    allergies: id === "p-ramesh" ? [{ wording: "No known allergies reported", status: "PATIENT_REPORTED", sourceId: "src-ramesh-intake" }] : [],
    accessMode: ["self", "self", "self", "self", "caregiver", "assisted"][index % 6], demoLabel: DEMO
  }));

  const caregivers = [
    { id: "c-suresh", name: "Tirthraj", relationship: "Father", patientIds: ["p-ramesh"], access: "caregiver" },
    { id: "c-pooja", name: "Pooja Kapoor", relationship: "Mother", patientIds: ["p-isha"], access: "guardian" },
    { id: "c-raghav", name: "Raghav Sharma", relationship: "Grandson", patientIds: ["p-pushpa", "p-lalita"], access: "caregiver" }
  ].map(item => ({ ...item, demoLabel: DEMO }));

  const sources = [
    { id: "src-ramesh-2022-diabetes", type: "LAB_REPORT", title: "Baseline diabetic workup", sourceDate: "2022-08-18", patientId: "p-ramesh", originalWording: "HbA1c 8.2 %; Fasting glucose 164 mg/dL", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" },
    { id: "src-ramesh-2023-bp", type: "HOME_VITAL", title: "Hypertension review log", sourceDate: "2023-05-09", patientId: "p-ramesh", originalWording: "Blood pressure 152/94 mmHg", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" },
    { id: "src-ramesh-2024-renal", type: "LAB_REPORT", title: "Renal Function Panel", sourceDate: "2024-02-21", patientId: "p-ramesh", originalWording: "Creatinine 1.4 mg/dL; eGFR 61 mL/min/1.73m²; Urine ACR 110 mg/g", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" },
    { id: "src-ramesh-2025-renal", type: "LAB_REPORT", title: "CKD monitoring panel", sourceDate: "2025-01-14", patientId: "p-ramesh", originalWording: "Creatinine 1.6 mg/dL; eGFR 54 mL/min/1.73m²; Urine ACR 145 mg/g", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" },
    { id: "src-ramesh-rx-2026-06", type: "PRESCRIPTION", title: "General Medicine prescription", sourceDate: "2026-06-12", patientId: "p-ramesh", originalWording: "Metformin 500 mg twice daily; Amlodipine 5 mg every morning", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" },
    { id: "src-ramesh-report-2026-09", type: "LAB_REPORT", title: "Glycaemic monitoring report", sourceDate: "2026-09-11", patientId: "p-ramesh", originalWording: "HbA1c 7.4 %", extractionStatus: "EXTRACTED", verificationStatus: "NEEDS_VERIFICATION" },
    { id: "src-ramesh-labs-2026-06", type: "LAB_REPORT", title: "Renal and lipid panel", sourceDate: "2026-06-04", patientId: "p-ramesh", originalWording: "Laboratory results retained in original synthetic report", extractionStatus: "EXTRACTED", verificationStatus: "NEEDS_VERIFICATION" },
    { id: "src-ramesh-ecg-2026-03", type: "INVESTIGATION_REPORT", title: "ECG report", sourceDate: "2026-03-21", patientId: "p-ramesh", originalWording: "Original synthetic ECG report available", extractionStatus: "NOT_EXTRACTED", verificationStatus: "NEEDS_VERIFICATION" },
    { id: "src-ramesh-intake", type: "PATIENT_INPUT", title: "Pre-consultation statement", sourceDate: today, patientId: "p-ramesh", originalWording: "Dizziness after lunch for 3 days. Taking Guggulu tablets from local shop.", extractionStatus: "PATIENT_REPORTED", verificationStatus: "PATIENT_CONFIRMED" },
    { id: "src-ramesh-a1c", type: "LAB_REPORT", title: "Kangra District Hospital Lab Report", sourceDate: "2026-08-28", patientId: "p-ramesh", originalWording: "HbA1c 7.4 %", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" },
    { id: "src-ramesh-vitals", type: "HOME_VITAL", title: "Home BP and glucose log", sourceDate: "2026-09-17", patientId: "p-ramesh", originalWording: "BP 138/86 mmHg; fasting glucose 142 mg/dL", extractionStatus: "PATIENT_REPORTED", verificationStatus: "UNVERIFIED" }
  ];

  const reports = [
    { id: "r-ramesh-2022-diabetes", patientId: "p-ramesh", sourceId: "src-ramesh-2022-diabetes", reportType: "Laboratory", facility: "Kangra District Hospital Lab", reportId: "SYN-CHK-220818-011", date: "2022-08-18", observations: [{ test: "HbA1c", value: "8.2", unit: "%", referenceRange: "4.0–5.6", indication: "ABNORMAL_FLAG_FROM_SOURCE", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" }], originalAvailable: true, demoLabel: DEMO },
    { id: "r-ramesh-2024-renal", patientId: "p-ramesh", sourceId: "src-ramesh-2024-renal", reportType: "Renal Function Panel", facility: "Kangra District Hospital Lab", reportId: "SYN-CHK-240221-014", date: "2024-02-21", observations: [{ test: "Serum creatinine", value: "1.4", unit: "mg/dL", referenceRange: "0.7–1.3", indication: "ABNORMAL_FLAG_FROM_SOURCE", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" }, { test: "eGFR", value: "61", unit: "mL/min/1.73m²", referenceRange: ">90", indication: "ABNORMAL_FLAG_FROM_SOURCE", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" }], originalAvailable: true, demoLabel: DEMO },
    { id: "r-ramesh-2025-renal", patientId: "p-ramesh", sourceId: "src-ramesh-2025-renal", reportType: "Renal Function Panel", facility: "Kangra District Hospital Lab", reportId: "SYN-CHK-250114-018", date: "2025-01-14", observations: [{ test: "Serum creatinine", value: "1.6", unit: "mg/dL", referenceRange: "0.7–1.3", indication: "ABNORMAL_FLAG_FROM_SOURCE", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" }, { test: "eGFR", value: "54", unit: "mL/min/1.73m²", referenceRange: ">90", indication: "ABNORMAL_FLAG_FROM_SOURCE", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" }], originalAvailable: true, demoLabel: DEMO },
    { id: "r-ramesh-a1c", patientId: "p-ramesh", sourceId: "src-ramesh-a1c", reportType: "Laboratory", facility: "Kangra District Hospital Lab", reportId: "SYN-KDH-260828-021", date: "2026-08-28", observations: [{ test: "HbA1c", value: "7.4", unit: "%", referenceRange: "4.0–5.6", indication: "ABNORMAL_FLAG_FROM_SOURCE", extractionStatus: "EXTRACTED", verificationStatus: "NEEDS_VERIFICATION" }], originalAvailable: true, demoLabel: DEMO },
    { id: "r-ramesh-renal", patientId: "p-ramesh", sourceId: "src-ramesh-labs-2026-06", reportType: "Laboratory", facility: "Kangra District Hospital Lab", reportId: "SYN-KDH-260828-022", date: "2026-08-28", observations: [{ test: "Serum creatinine", value: "0.9", unit: "mg/dL", referenceRange: "0.7–1.3", indication: "NORMAL_FLAG_FROM_SOURCE", extractionStatus: "VERIFIED", verificationStatus: "DOCTOR_VERIFIED" }], originalAvailable: true, demoLabel: DEMO },
    { id: "r-ramesh-lipids", patientId: "p-ramesh", sourceId: "src-ramesh-labs-2026-06", reportType: "Laboratory", facility: "Kangra District Hospital Lab", reportId: "SYN-KDH-260828-023", date: "2026-08-28", observations: [{ test: "LDL cholesterol", value: "118", unit: "mg/dL", referenceRange: "Source range retained in original", indication: "UNKNOWN", extractionStatus: "EXTRACTED", verificationStatus: "NEEDS_VERIFICATION" }], originalAvailable: true, demoLabel: DEMO },
    { id: "r-ramesh-ecg", patientId: "p-ramesh", sourceId: "src-ramesh-ecg-2026-03", reportType: "Investigation", facility: "Kangra District Hospital", reportId: "SYN-CHK-260612-053", date: "2026-06-12", observations: [{ test: "ECG", value: "Normal tracing on file", unit: "", referenceRange: "Normal sinus rhythm", indication: "NORMAL_FLAG_FROM_SOURCE", extractionStatus: "EXTRACTED", verificationStatus: "NEEDS_VERIFICATION" }], originalAvailable: true, demoLabel: DEMO }
  ];
  const genericReportTests = ["Complete blood count", "Blood glucose", "Thyroid profile", "Lipid profile", "Urine routine", "Chest X-ray"];
  patients.filter(p => p.id !== "p-ramesh").forEach((patient, patientIndex) => {
    for (let n = 0; n < 2; n += 1) {
      const test = genericReportTests[(patientIndex + n) % genericReportTests.length];
      const sourceId = `src-${patient.id}-report-${n + 1}`;
      sources.push({ id: sourceId, type: "LAB_REPORT", title: `${test} report`, sourceDate: `2026-0${(patientIndex % 8) + 1}-${String(10 + n).padStart(2, "0")}`, patientId: patient.id, originalWording: `${test} — synthetic demo record`, extractionStatus: n ? "EXTRACTED" : "VERIFIED", verificationStatus: n ? "NEEDS_VERIFICATION" : "DOCTOR_VERIFIED" });
      reports.push({ id: `r-${patient.id}-${n + 1}`, patientId: patient.id, sourceId, reportType: "Laboratory", facility: hospitals[patientIndex % hospitals.length].name, reportId: `SYN-${patientIndex + 120}-${n + 1}`, date: sources[sources.length - 1].sourceDate, observations: [{ test, value: n ? "See original" : "Recorded", unit: "", referenceRange: "Retained in original source", indication: "UNKNOWN", extractionStatus: n ? "EXTRACTED" : "VERIFIED", verificationStatus: n ? "NEEDS_VERIFICATION" : "DOCTOR_VERIFIED" }], originalAvailable: true, demoLabel: DEMO });
    }
  });

  const visits = [
    { id: "v-ramesh-2022", patientId: "p-ramesh", date: "2022-08-18", hospitalId: "h-kangra", doctorId: "d-divya", reason: "Initial Type 2 diabetes evaluation & metabolic workup", summary: "Patient presented with polyuria and fatigue. Diagnosed with Type 2 Diabetes Mellitus. Started on Metformin 500 mg BD. Baseline HbA1c 8.2%.", confirmedClinicalSummary: "Type 2 diabetes confirmed. Metformin 500 mg BD initiated with dietary counseling.", status: "COMPLETED", sourceIds: ["src-ramesh-2022-diabetes"], demoLabel: DEMO },
    { id: "v-ramesh-2023", patientId: "p-ramesh", date: "2023-05-09", hospitalId: "h-kangra", doctorId: "d-divya", reason: "Hypertension detection & cardiovascular review", summary: "Routine follow-up noted persistent elevated blood pressure (152/94 mmHg). Diagnosed with primary hypertension. Initiated Amlodipine 5 mg OD alongside Metformin.", confirmedClinicalSummary: "Primary hypertension diagnosed. Amlodipine 5 mg OD added to Metformin regimen.", status: "COMPLETED", sourceIds: ["src-ramesh-2023-bp"], demoLabel: DEMO },
    { id: "v-ramesh-2024", patientId: "p-ramesh", date: "2024-02-21", hospitalId: "h-kangra", doctorId: "d-divya", reason: "Renal monitoring & early nephropathy detection", summary: "Annual diabetic microvascular screen revealed microalbuminuria (Urine ACR 110 mg/g) and serum creatinine 1.4 mg/dL (eGFR 61 mL/min). Early CKD Stage 2/3a transition identified. Strict BP control reinforced.", confirmedClinicalSummary: "Diabetic microalbuminuria detected (ACR 110 mg/g, Creatinine 1.4). Renal protection plan reinforced.", status: "COMPLETED", sourceIds: ["src-ramesh-2024-renal"], demoLabel: DEMO },
    { id: "v-ramesh-2025", patientId: "p-ramesh", date: "2025-01-14", hospitalId: "h-kangra", doctorId: "d-divya", reason: "Longitudinal CKD Stage 3a monitoring & medication review", summary: "Creatinine rose to 1.6 mg/dL with eGFR 54 mL/min/1.73m² (CKD Stage 3a). BP controlled at 146/90 mmHg. Glimepiride discontinued to reduce hypoglycemia risk in renal impairment. Maintained on Metformin and Amlodipine.", confirmedClinicalSummary: "CKD Stage 3a confirmed (Creatinine 1.6, eGFR 54). Glimepiride safely discontinued.", status: "COMPLETED", sourceIds: ["src-ramesh-2025-renal"], demoLabel: DEMO },
    { id: "v-ramesh-2026-06", patientId: "p-ramesh", date: "2026-06-12", hospitalId: "h-kangra", doctorId: "d-divya", reason: "Semi-annual diabetic nephropathy & glycemic follow-up", summary: "Stable renal trajectory with creatinine 1.7 mg/dL, eGFR 51 mL/min/1.73m², Urine ACR 162 mg/g. HbA1c improved to 7.4%. Advised continued hydration, low-sodium renal diabetic diet, and avoidance of NSAIDs/unverified herbs.", confirmedClinicalSummary: "Stable renal parameters (eGFR 51, ACR 162). Glycemic control maintained on Metformin and Amlodipine.", status: "COMPLETED", sourceIds: ["src-ramesh-rx-2026-06"], demoLabel: DEMO },
    { id: "v-ramesh-today", patientId: "p-ramesh", date: today, hospitalId: "h-kangra", doctorId: "d-divya", reason: "Dizziness after lunch, fatigue & bilateral leg swelling", summary: "Patient reports 3 days of postprandial dizziness, mild pedal fullness, and unverified herbal use (Guggulu). In-clinic evaluation for potential orthostatic hypotension and glycemic fluctuation.", confirmedClinicalSummary: "Encounter in progress. Pre-consultation intake verified with home vitals.", status: "CONFIRMED", sourceIds: ["src-ramesh-intake", "src-ramesh-vitals"], demoLabel: DEMO }
  ];
  patients.filter(p => p.id !== "p-ramesh").forEach((patient, index) => visits.push({ id: `v-${patient.id}-2026`, patientId: patient.id, date: `2026-0${(index % 8) + 1}-15`, hospitalId: hospitals[index % hospitals.length].id, doctorId: doctors[index % doctors.length].id, reason: index % 3 === 0 ? "Follow-up" : "New concern", status: "COMPLETED", sourceIds: [], demoLabel: DEMO }));

  const medicationAssertions = [
    { id: "ma-ramesh-metformin-rx", patientId: "p-ramesh", canonicalName: "Metformin", originalWording: "Metformin 500 mg", category: "ALLOPATHIC", dose: "500 mg", frequency: "Twice daily", duration: "Continue", status: "CURRENT", sourceId: "src-ramesh-rx-2026-06", assertedAt: "2026-06-12", recognitionConfidence: 1, verificationStatus: "DOCTOR_VERIFIED" },
    { id: "ma-ramesh-metformin-now", patientId: "p-ramesh", canonicalName: "Metformin", originalWording: "Metformin 500 mg", category: "ALLOPATHIC", dose: "500 mg", frequency: "After breakfast and dinner", duration: "Currently taking", status: "CURRENT", sourceId: "src-ramesh-intake", assertedAt: today, recognitionConfidence: 1, verificationStatus: "PATIENT_CONFIRMED" },
    { id: "ma-ramesh-amlodipine-rx", patientId: "p-ramesh", canonicalName: "Amlodipine", originalWording: "Amlodipine 5 mg", category: "ALLOPATHIC", dose: "5 mg", frequency: "Every morning", duration: "Continue", status: "CURRENT", sourceId: "src-ramesh-rx-2026-06", assertedAt: "2026-06-12", recognitionConfidence: 1, verificationStatus: "DOCTOR_VERIFIED" },
    { id: "ma-ramesh-amlodipine-now", patientId: "p-ramesh", canonicalName: "Amlodipine", originalWording: "Amlodipine 5 mg", category: "ALLOPATHIC", dose: "5 mg", frequency: "Every morning", duration: "Currently taking", status: "CURRENT", sourceId: "src-ramesh-intake", assertedAt: today, recognitionConfidence: 1, verificationStatus: "PATIENT_CONFIRMED" },
    { id: "ma-ramesh-guggulu", patientId: "p-ramesh", canonicalName: null, originalWording: "Guggulu tablets from a local shop; strip name unclear", category: "AYUSH_HERBAL", dose: "UNKNOWN", frequency: "UNKNOWN", duration: "Started about 2 weeks ago", status: "NEEDS_VERIFICATION", sourceId: "src-ramesh-intake", assertedAt: today, recognitionConfidence: 0, verificationStatus: "NEEDS_VERIFICATION" },
    { id: "ma-ramesh-glimepiride-old", patientId: "p-ramesh", canonicalName: "Glimepiride", originalWording: "Glimepiride 1 mg", category: "ALLOPATHIC", dose: "1 mg", frequency: "Once daily", duration: "Historical prescription", status: "STOPPED", sourceId: "src-ramesh-rx-2026-06", assertedAt: "2025-12-08", recognitionConfidence: 1, verificationStatus: "DOCTOR_VERIFIED" }
  ];

  const reconciliations = [
    { id: "rec-ramesh-metformin", patientId: "p-ramesh", medicationKey: "metformin", state: "MATCHES_RECORD", reviewRequired: false, assertionIds: ["ma-ramesh-metformin-rx", "ma-ramesh-metformin-now"], explanation: "Prescription and patient-reported use align by normalized identity and stated use.", evidenceStrength: "MULTI_SOURCE", recognitionConfidence: 1 },
    { id: "rec-ramesh-amlodipine", patientId: "p-ramesh", medicationKey: "amlodipine", state: "MATCHES_RECORD", reviewRequired: false, assertionIds: ["ma-ramesh-amlodipine-rx", "ma-ramesh-amlodipine-now"], explanation: "Prescription and patient-reported use align by normalized identity and stated use.", evidenceStrength: "MULTI_SOURCE", recognitionConfidence: 1 },
    { id: "rec-ramesh-guggulu", patientId: "p-ramesh", medicationKey: "unknown-guggulu", state: "UNRESOLVED_IDENTITY", reviewRequired: true, assertionIds: ["ma-ramesh-guggulu"], explanation: "Original wording is preserved. No normalized identity or evidence lookup is attached until verified.", evidenceStrength: "PATIENT_REPORTED", recognitionConfidence: 0 }
  ];

  const vitals = [
    { id: "vt-ramesh-2023-bp", patientId: "p-ramesh", date: "2023-05-09", type: "Clinic Blood pressure", value: "152/94", unit: "mmHg", sourceId: "src-ramesh-2023-bp", status: "DOCTOR_VERIFIED" },
    { id: "vt-ramesh-2025-bp", patientId: "p-ramesh", date: "2025-01-14", type: "Average recorded BP", value: "146/90", unit: "mmHg", sourceId: "src-ramesh-2025-renal", status: "DOCTOR_VERIFIED" },
    { id: "vt-ramesh-1", patientId: "p-ramesh", date: "2026-09-17", type: "Home Blood pressure", value: "138/86", unit: "mmHg", sourceId: "src-ramesh-vitals", status: "PATIENT_REPORTED" },
    { id: "vt-ramesh-2", patientId: "p-ramesh", date: "2026-09-17", type: "Home Fasting glucose", value: "142", unit: "mg/dL", sourceId: "src-ramesh-vitals", status: "PATIENT_REPORTED" },
    { id: "vt-ramesh-clinic", patientId: "p-ramesh", date: today, type: "Clinic Blood pressure", value: "148/92", unit: "mmHg", sourceId: "src-ramesh-intake", status: "DOCTOR_VERIFIED" },
    { id: "vt-ramesh-3", patientId: "p-ramesh", date: "2026-06-12", type: "Weight", value: "72", unit: "kg", sourceId: "src-ramesh-rx-2026-06", status: "RECORDED_AT_VISIT" }
  ];
  const appointments = [
    { id: "a-dev-today", patientId: "p-dev", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "09:30", token: "GM-14", status: "COMPLETED", reason: "Hypertension regular follow-up · BP stable", preStatus: "COMPLETED", arrivalStatus: "COMPLETED", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-kiran-today", patientId: "p-kiran", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "09:45", token: "GM-15", status: "COMPLETED", reason: "Joint pain follow-up · osteoarthritis", preStatus: "COMPLETED", arrivalStatus: "COMPLETED", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-pushpa-today", patientId: "p-pushpa", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "10:00", token: "GM-16", status: "CHECKED_IN", reason: "Fatigue and BP monitoring · assisted by grandson", preStatus: "PATIENT_CONFIRMED", arrivalStatus: "WAITING", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-harish-today", patientId: "p-harish", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "10:15", token: "GM-17", status: "CHECKED_IN", reason: "Diabetes fasting check and foot exam", preStatus: "PATIENT_CONFIRMED", arrivalStatus: "WAITING", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-ramesh-today", patientId: "p-ramesh", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "10:30", token: "GM-18", status: "CHECKED_IN", reason: "Dizziness after lunch · diabetes and BP follow-up", preStatus: "PATIENT_CONFIRMED", arrivalStatus: "WAITING", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-sunita-today", patientId: "p-sunita", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "10:45", token: "GM-19", status: "SCHEDULED", reason: "Persistent headache for 4 days", preStatus: "NEEDS_VERIFICATION", arrivalStatus: "AWAITING_ARRIVAL", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-mohit-today", patientId: "p-mohit", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "11:00", token: "GM-20", status: "SCHEDULED", reason: "Post-fever weakness and appetite loss", preStatus: "PATIENT_CONFIRMED", arrivalStatus: "AWAITING_ARRIVAL", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-anita-today", patientId: "p-anita", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "11:15", token: "GM-21", status: "SCHEDULED", reason: "Thyroid follow-up and weight management", preStatus: "AWAITING_INTAKE", arrivalStatus: "NOT_ARRIVED", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-rekha-today", patientId: "p-rekha", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "11:30", token: "GM-22", status: "SCHEDULED", reason: "Seasonal allergies and dry cough", preStatus: "AWAITING_INTAKE", arrivalStatus: "NOT_ARRIVED", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-nikhil-today", patientId: "p-nikhil", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "11:45", token: "GM-23", status: "SCHEDULED", reason: "Gastric discomfort after meals", preStatus: "NEEDS_VERIFICATION", arrivalStatus: "NOT_ARRIVED", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-sarla-today", patientId: "p-sarla", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "12:00", token: "GM-24", status: "SCHEDULED", reason: "Diabetes review and routine blood work review", preStatus: "AWAITING_INTAKE", arrivalStatus: "NOT_ARRIVED", isLiveAvailability: false, demoLabel: DEMO },
    { id: "a-ravi-today", patientId: "p-ravi", hospitalId: "h-kangra", doctorId: "d-divya", department: "General Medicine", date: today, time: "12:15", token: "GM-25", status: "SCHEDULED", reason: "Asthma inhaler refill and chest tightness", preStatus: "AWAITING_INTAKE", arrivalStatus: "NOT_ARRIVED", isLiveAvailability: false, demoLabel: DEMO }
  ];
  const preConsultations = [{ id: "pc-ramesh-today", patientId: "p-ramesh", appointmentId: "a-ramesh-today", status: "PATIENT_CONFIRMED", concern: "Dizziness after lunch for the last 3 days. Here for diabetes and BP follow-up.", confirmedAt: "2026-09-19T09:08:00+05:30", sourceIds: ["src-ramesh-intake", "src-ramesh-vitals"], demoLabel: DEMO }];
  const prescriptions = [{ id: "pr-ramesh-2026-06", patientId: "p-ramesh", visitId: "v-ramesh-2026-06", date: "2026-06-12", status: "FINALIZED", medicationAssertionIds: ["ma-ramesh-metformin-rx", "ma-ramesh-amlodipine-rx"], sourceId: "src-ramesh-rx-2026-06", demoLabel: DEMO }];
  const auditEvents = [{ id: "au-001", at: "2026-09-19T09:08:00+05:30", actorRole: "PATIENT_ASSISTED", action: "PRE_CONSULTATION_CONFIRMED", patientId: "p-ramesh", sourceIds: ["src-ramesh-intake"] }, { id: "au-002", at: "2026-09-19T09:09:00+05:30", actorRole: "SYSTEM", action: "DRAFT_STRUCTURED", patientId: "p-ramesh", sourceIds: ["src-ramesh-intake", "src-ramesh-rx-2026-06"] }];

  function validateDemoData() {
    const minimums = { patients: 20, doctors: 15, hospitals: 8, reports: 50 };
    const counts = { patients: patients.length, doctors: doctors.length, hospitals: hospitals.length, reports: reports.length };
    const errors = Object.keys(minimums).filter(key => counts[key] < minimums[key]).map(key => `${key} requires ${minimums[key]}, found ${counts[key]}`);
    const hero = patients.find(patient => patient.id === "p-ramesh");
    if (!hero || !visits.some(visit => visit.patientId === hero.id) || !preConsultations.some(item => item.patientId === hero.id) || !reconciliations.some(item => item.patientId === hero.id)) errors.push("Hero patient journey is incomplete");
    const sourceIds = new Set(sources.map(source => source.id));
    if (reports.some(report => !sourceIds.has(report.sourceId)) || medicationAssertions.some(assertion => !sourceIds.has(assertion.sourceId))) errors.push("A report or medication assertion is missing its source provenance");
    if (medicationAssertions.some(item => item.canonicalName === null && item.verificationStatus !== "NEEDS_VERIFICATION")) errors.push("Unknown medication identity is not protected");
    return { valid: errors.length === 0, counts, errors };
  }

  const BRAND = Object.freeze({
    appName: "SEHAT SAATHI",
    tagline: "Connecting the Complete Health Story",
    subBrand: "AASPAS",
    arrivalInnovation: "AASPAS CHECK-IN",
    arrivalInnovationSubtitle: "Scanless Patient Arrival",
    arrivalInnovationBadge: "No QR · No Card · No Touch",
    intakeName: "SEHAT SANKALAN",
    intakeSubtitle: "Building your health story",
    intakeHeroGreeting: "Doctor se milne se pehle, aapki sehat ki zaroori baat ek jagah.",
    patientPortalName: "MERI SEHAT",
    timelineName: "SEHAT TIMELINE",
    reportsName: "REPORTS",
    medicationsName: "MEDICINES"
  });

  const patientPresentation = Object.freeze({
    "p-ramesh": Object.freeze({ name: "Ramesh Chandra", age: 20, dob: "2006-03-12", uhid: "10482", token: "GM-18" })
  });

  function getPatientPresentation(patientId) {
    return patientPresentation[patientId] || null;
  }

  function getDisplayPatient(patient) {
    if (!patient) return null;
    const presentation = getPatientPresentation(patient.id);
    if (presentation) return { ...patient, ...presentation, displayAge: presentation.age };
    const calculatedAge = patient.dob ? Math.floor((new Date() - new Date(patient.dob)) / 31557600000) : "—";
    return { ...patient, displayAge: calculatedAge, age: calculatedAge, token: "—" };
  }

  function getDisplayName(patientId) {
    const presentation = getPatientPresentation(patientId);
    if (presentation) return presentation.name;
    const p = patients.find(x => x.id === patientId);
    return p ? p.name : (patientId || "Unknown");
  }

  function getDisplayReportTitle(report) {
    if (!report) return "Clinical report";
    const suppliedTitle = report.displayTitle || report.title;
    if (suppliedTitle) return suppliedTitle;
    const reportType = String(report.reportType || "");
    if (reportType && !/^(laboratory|document|investigation)$/i.test(reportType)) return reportType;
    return report.observations?.[0]?.test || reportType || "Clinical report";
  }

  function getDisplayVisitTitle(visit) {
    if (!visit) return "Clinical visit";
    return visit.displayTitle || visit.reason || "General Medicine visit";
  }

  const exportObj = Object.freeze({
    meta: Object.freeze({ appName: "SEHAT SAATHI", tagline: "Connecting the Complete Health Story", team: "Medicoders", dataClassification: DEMO, offline: true, abdm: { status: "NOT_CONNECTED", label: "Future adapter only" }, ai: { status: "ACTIVE", label: "Gemini AI: Clinical Drafts, Multimodal OCR, Consultation Audio Transcription" } }),
    brand: BRAND,
    enums: Object.freeze({ medicationStatus: ["CURRENT", "STOPPED", "HISTORICAL", "UNKNOWN", "NEEDS_VERIFICATION"], verificationStatus: ["UNVERIFIED", "PATIENT_CONFIRMED", "DOCTOR_VERIFIED", "NEEDS_VERIFICATION"], sourceTypes: ["PRESCRIPTION", "LAB_REPORT", "PATIENT_INPUT", "HOME_VITAL"] }),
    hospitals, doctors, patients, caregivers, sources, reports, visits, medicationAssertions, reconciliations, vitals, appointments, preConsultations, prescriptions, auditEvents,
    getPatientPresentation,
    getDisplayPatient,
    getDisplayName,
    getDisplayReportTitle,
    getDisplayVisitTitle,
    validate: validateDemoData
  });

  window.SehatSaathiData = exportObj;
  window.SehatSutraData = exportObj;
}());
