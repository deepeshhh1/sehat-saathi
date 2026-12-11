"""Idempotent synthetic seed for the local Sehat Saathi hackathon database."""
from pathlib import Path
import sys
from datetime import date, datetime, time, timedelta
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sqlalchemy import text
from backend.app.auth import hash_password
from backend.app.database import Base, SessionLocal, engine
from backend.app.models import *

def upsert(db, model, key, **values):
    row=db.get(model,key)
    if not row: row=model(id=key,**values);db.add(row)
    return row
def record(db,model,key,patient_id,payload): return upsert(db,model,key,patient_id=patient_id,payload=payload)
def run(*, reset=False):
    today = date.today()
    def relative(days):
        return (today - timedelta(days=days)).isoformat()

    home_bp = (138, 86)
    home_glucose = 142
    Base.metadata.create_all(bind=engine)
    with engine.begin() as conn:
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS idx_active_consultation_per_patient ON consultations (patient_id) WHERE status = 'IN_PROGRESS';"))
        if reset:
            conn.execute(text("DELETE FROM payment_intents;"))
            conn.execute(text("DELETE FROM consultation_audit_events;"))
            conn.execute(text("DELETE FROM ai_drafts;"))
            conn.execute(text("DELETE FROM prescription_items;"))
            conn.execute(text("DELETE FROM prescriptions;"))
            conn.execute(text("DELETE FROM consultations;"))
            # Arrival gates are intentionally short-lived and must never survive a
            # deterministic demo reset as if a patient had just arrived.
            conn.execute(text("DELETE FROM presence_stages;"))
            conn.execute(text("DELETE FROM presence_verifications;"))
            conn.execute(text("DELETE FROM doctor_presence_sessions;"))
            conn.execute(text("DELETE FROM presence_challenges;"))
            # The Golden Demo Patient is deterministic on every seed run.
            conn.execute(text("DELETE FROM sleep_stages WHERE session_id LIKE 'sleep-ramesh-%';"))
            for table in ("appointments", "visits", "reports", "vitals", "medication_assertions", "medication_reconciliations", "preconsultations", "health_observations", "sleep_sessions", "health_pulse_consents"):
                conn.execute(text(f"DELETE FROM {table} WHERE patient_id = 'p-ramesh';"))
    db=SessionLocal()
    try:
        upsert(db,Hospital,"h-kangra",name="Kangra District Hospital",location="Kangra, Himachal Pradesh")
        upsert(db,Doctor,"d-divya",name="Dr. Divya Mehta",specialty="General Medicine",hospital_id="h-kangra")
        upsert(db,Patient,"p-ramesh",name="Ramesh Chandra",dob="2006-03-12",gender="male",uhid="10482",chronic_conditions=["Type 2 Diabetes Mellitus","Hypertension","Chronic Kidney Disease Stage 3a — synthetic demo record","Historical vitamin B12 deficiency / mild anemia context"],allergies=["No known drug allergies"],presence_secret="sec-ramesh-presence-2026")
        upsert(db,Patient,"p-sunita",name="Sunita Devi",dob="1981-10-08",gender="female",uhid="10483",chronic_conditions=[],allergies=[])
        upsert(db,CaregiverRelationship,"cg-ramesh",caregiver_id="cg-demo",patient_id="p-ramesh",relationship="Father")
        demo_password="SehatSaathi2026!"
        upsert(db,User,"u-doctor",email="doctor@sehatsaathi.demo",password_hash=hash_password(demo_password),role="DOCTOR",display_name="Dr. Divya Mehta",doctor_id="d-divya",patient_id=None,caregiver_id=None,is_active=True)
        upsert(db,User,"u-ramesh",email="ramesh@sehatsaathi.demo",password_hash=hash_password(demo_password),role="PATIENT",display_name="Ramesh Chandra",patient_id="p-ramesh",doctor_id=None,caregiver_id=None,is_active=True)
        upsert(db,User,"u-caregiver",email="caregiver@sehatsaathi.demo",password_hash=hash_password(demo_password),role="CAREGIVER",display_name="Tirthraj",caregiver_id="cg-demo",patient_id=None,doctor_id=None,is_active=True)
        record(db,Appointment,"a-ramesh-today","p-ramesh",{"token":"GM-18","date":relative(0),"time":"10:30 AM","department":"General Medicine","doctorId":"d-divya","hospitalId":"h-kangra","status":"BOOKED","reason":"Synthetic demo: 5 days of fatigue with mild bilateral leg swelling and intermittent dizziness"})
        record(db,Appointment,"a-sunita-today","p-sunita",{"token":"GM-19","date":relative(0),"doctorId":"d-divya","hospitalId":"h-kangra","status":"BOOKED","reason":"Headache"})
        record(db,Visit,"v-ramesh-2022","p-ramesh",{"date":relative(1580),"reason":"Initial Type 2 diabetes evaluation & metabolic workup","summary":"Patient presented with polyuria and fatigue. Diagnosed with Type 2 Diabetes Mellitus. Started on Metformin 500 mg BD. Baseline HbA1c 8.2%.","confirmedClinicalSummary":"Type 2 diabetes confirmed. Metformin 500 mg BD initiated with dietary counseling.","hospitalId":"h-kangra","doctorId":"d-divya","status":"COMPLETED","sourceIds":["src-ramesh-2022-diabetes"]})
        record(db,Visit,"v-ramesh-2023","p-ramesh",{"date":relative(1310),"reason":"Hypertension detection & cardiovascular review","summary":"Routine follow-up noted persistent elevated blood pressure (152/94 mmHg). Diagnosed with primary hypertension. Initiated Amlodipine 5 mg OD alongside Metformin.","confirmedClinicalSummary":"Primary hypertension diagnosed. Amlodipine 5 mg OD added to Metformin regimen.","hospitalId":"h-kangra","doctorId":"d-divya","status":"COMPLETED","sourceIds":["src-ramesh-2023-bp"]})
        record(db,Visit,"v-ramesh-2024","p-ramesh",{"date":relative(1020),"reason":"Renal monitoring & early nephropathy detection","summary":"Annual diabetic microvascular screen revealed microalbuminuria (Urine ACR 110 mg/g) and serum creatinine 1.4 mg/dL (eGFR 61 mL/min). Early CKD Stage 2/3a transition identified. Strict BP control reinforced.","confirmedClinicalSummary":"Diabetic microalbuminuria detected (ACR 110 mg/g, Creatinine 1.4). Renal protection plan reinforced.","hospitalId":"h-kangra","doctorId":"d-divya","status":"COMPLETED","sourceIds":["src-ramesh-2024-renal"]})
        record(db,Visit,"v-ramesh-2025","p-ramesh",{"date":relative(700),"reason":"Longitudinal CKD Stage 3a monitoring & medication review","summary":"Creatinine rose to 1.6 mg/dL with eGFR 54 mL/min/1.73m² (CKD Stage 3a). BP controlled at 146/90 mmHg. Glimepiride discontinued to reduce hypoglycemia risk in renal impairment. Maintained on Metformin and Amlodipine.","confirmedClinicalSummary":"CKD Stage 3a confirmed (Creatinine 1.6, eGFR 54). Glimepiride safely discontinued.","hospitalId":"h-kangra","doctorId":"d-divya","status":"COMPLETED","sourceIds":["src-ramesh-2025-renal"]})
        record(db,Visit,"v-ramesh-2026-06","p-ramesh",{"date":relative(180),"reason":"Semi-annual diabetic nephropathy & glycemic follow-up","summary":"Stable renal trajectory with creatinine 1.7 mg/dL, eGFR 51 mL/min/1.73m², Urine ACR 162 mg/g. HbA1c improved to 7.4%. Advised continued hydration, low-sodium renal diabetic diet, and avoidance of NSAIDs/unverified herbs.","confirmedClinicalSummary":"Stable renal parameters (eGFR 51, ACR 162). Glycemic control maintained on Metformin and Amlodipine.","hospitalId":"h-kangra","doctorId":"d-divya","status":"COMPLETED","sourceIds":["src-ramesh-2026-renal","src-ramesh-2026-diabetes","src-ramesh-2026-urine"]})
        record(db,Visit,"v-ramesh-today","p-ramesh",{"date":relative(0),"reason":"Dizziness after lunch, fatigue & bilateral leg swelling","summary":"Patient reports 3 days of postprandial dizziness, mild pedal fullness, and unverified herbal use (Guggulu). In-clinic evaluation for potential orthostatic hypotension and glycemic fluctuation.","confirmedClinicalSummary":"Encounter in progress. Pre-consultation intake verified with home vitals.","hospitalId":"h-kangra","doctorId":"d-divya","status":"CONFIRMED","sourceIds":["src-ramesh-intake","src-ramesh-vitals"]})
        record(db,Report,"r-ramesh-2022-diabetes","p-ramesh",{"date":relative(1580),"reportType":"Laboratory","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"HbA1c","value":"8.2","unit":"%","verificationStatus":"VERIFIED"},{"test":"Fasting glucose","value":"164","unit":"mg/dL","verificationStatus":"VERIFIED"}],"source":"src-ramesh-2022-diabetes"})
        record(db,Report,"r-ramesh-2024-renal","p-ramesh",{"date":relative(1020),"reportType":"Renal Function Panel","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"Creatinine","value":"1.4","unit":"mg/dL","verificationStatus":"VERIFIED"},{"test":"eGFR","value":"61","unit":"mL/min/1.73m²","verificationStatus":"VERIFIED"},{"test":"Urea","value":"39","unit":"mg/dL","verificationStatus":"VERIFIED"},{"test":"Urine ACR","value":"110","unit":"mg/g","verificationStatus":"VERIFIED"}],"source":"src-ramesh-2024-renal"})
        record(db,Report,"r-ramesh-2025-renal","p-ramesh",{"date":relative(700),"reportType":"Renal Function Panel","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"Creatinine","value":"1.6","unit":"mg/dL","verificationStatus":"VERIFIED"},{"test":"eGFR","value":"54","unit":"mL/min/1.73m²","verificationStatus":"VERIFIED"},{"test":"Urea","value":"44","unit":"mg/dL","verificationStatus":"VERIFIED"},{"test":"Urine ACR","value":"145","unit":"mg/g","verificationStatus":"VERIFIED"}],"source":"src-ramesh-2025-renal"})
        record(db,Report,"r-ramesh-2026-renal","p-ramesh",{"date":relative(180),"reportType":"Renal Function Panel","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"Creatinine","value":"1.7","unit":"mg/dL","verificationStatus":"VERIFIED"},{"test":"eGFR","value":"51","unit":"mL/min/1.73m²","verificationStatus":"VERIFIED"},{"test":"Urea","value":"46","unit":"mg/dL","verificationStatus":"VERIFIED"},{"test":"Potassium","value":"4.9","unit":"mmol/L","verificationStatus":"VERIFIED"},{"test":"Sodium","value":"138","unit":"mmol/L","verificationStatus":"VERIFIED"}],"source":"src-ramesh-2026-renal"})
        record(db,Report,"r-ramesh-2026-diabetes","p-ramesh",{"date":relative(180),"reportType":"Diabetes Panel","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"HbA1c","value":"7.4","unit":"%","verificationStatus":"VERIFIED"},{"test":"Fasting Glucose","value":"138","unit":"mg/dL","verificationStatus":"VERIFIED"}],"source":"src-ramesh-2026-diabetes"})
        record(db,Report,"r-ramesh-2026-urine","p-ramesh",{"date":relative(180),"reportType":"Urine Albumin Report","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"Urine ACR","value":"162","unit":"mg/g","verificationStatus":"NEEDS_CLINICAL_CORRELATION"},{"test":"Protein","value":"1+","unit":"","verificationStatus":"NEEDS_CLINICAL_CORRELATION"}],"source":"src-ramesh-2026-urine"})
        record(db,Report,"r-ramesh-2025-cbc","p-ramesh",{"date":relative(530),"reportType":"CBC / metabolic context","facility":"Synthetic Demo Lab","syntheticDemo":True,"observations":[{"test":"Hemoglobin","value":"11.8","unit":"g/dL","verificationStatus":"VERIFIED"},{"test":"HbA1c","value":"7.8","unit":"%","verificationStatus":"VERIFIED"}],"source":"src-ramesh-2025-cbc"})
        record(db,Vital,"vital-ramesh-2023-bp","p-ramesh",{"date":relative(1310),"type":"Blood pressure","value":"152/94","unit":"mmHg","sourceId":"src-ramesh-2023-bp","status":"VERIFIED"})
        record(db,Vital,"vital-ramesh-2025-bp","p-ramesh",{"date":relative(530),"type":"Average recorded BP","value":"146/90","unit":"mmHg","sourceId":"src-ramesh-2025-cbc","status":"VERIFIED"})
        record(db,Vital,"vital-ramesh-bp","p-ramesh",{"date":relative(1),"type":"Blood pressure","value":f"{home_bp[0]}/{home_bp[1]}","unit":"mmHg","sourceId":"src-ramesh-home-vitals","status":"PATIENT_REPORTED"})
        record(db,Vital,"vital-ramesh-sugar","p-ramesh",{"date":relative(1),"type":"Fasting glucose","value":str(home_glucose),"unit":"mg/dL","sourceId":"src-ramesh-home-vitals","status":"PATIENT_REPORTED"})
        record(db,MedicationAssertion,"ma-ramesh-metformin-rx","p-ramesh",{"originalWording":"Metformin 500 mg","canonicalName":"Metformin","status":"CURRENT","assertedAt":relative(180),"sourceType":"PRESCRIPTION","dose":"500 mg","frequency":"BD"})
        record(db,MedicationAssertion,"ma-ramesh-metformin-reported","p-ramesh",{"originalWording":"Metformin 500 mg","canonicalName":"Metformin","status":"CURRENT","assertedAt":relative(0),"sourceType":"PATIENT_REPORTED","dose":"500 mg","frequency":"BD"})
        record(db,MedicationAssertion,"ma-ramesh-amlodipine","p-ramesh",{"originalWording":"Amlodipine 5 mg","canonicalName":"Amlodipine","status":"CURRENT","assertedAt":relative(0),"sourceType":"PATIENT_REPORTED","dose":"5 mg","frequency":"OD"})
        record(db,MedicationAssertion,"ma-ramesh-guggulu","p-ramesh",{"originalWording":"Guggulu tablets from a local shop; strip name unclear","canonicalName":None,"status":"NEEDS_VERIFICATION","assertedAt":relative(0),"sourceType":"PATIENT_REPORTED"})
        record(db,MedicationAssertion,"ma-ramesh-glimepiride","p-ramesh",{"originalWording":"Glimepiride","canonicalName":"Glimepiride","status":"STOPPED","assertedAt":relative(182),"sourceType":"PRESCRIPTION"})
        record(db,MedicationReconciliation,"rec-ramesh-metformin","p-ramesh",{"displayName":"Metformin","state":"MATCHES_RECORD","reviewRequired":False,"conflictFlags":[]})
        record(db,MedicationReconciliation,"rec-ramesh-amlodipine","p-ramesh",{"displayName":"Amlodipine","state":"MATCHES_RECORD","reviewRequired":False,"conflictFlags":[]})
        record(db,MedicationReconciliation,"rec-ramesh-guggulu","p-ramesh",{"displayName":"Guggulu tablets from a local shop; strip name unclear","state":"UNRESOLVED_IDENTITY","reviewRequired":True,"conflictFlags":["NEEDS_VERIFICATION"],"originalWording":"Guggulu tablets from a local shop; strip name unclear"})
        record(db,MedicationReconciliation,"rec-ramesh-glimepiride","p-ramesh",{"displayName":"Glimepiride","state":"HISTORICAL_NOT_CURRENT","reviewRequired":False,"conflictFlags":[]})
        upsert(db,PreConsultation,"pre-ramesh",patient_id="p-ramesh",payload={"reason":"Dizziness after lunch for the last 3 days. Here for diabetes and BP follow-up.","concern":"Dizziness after lunch for the last 3 days. Here for diabetes and BP follow-up.","symptoms":["Dizziness after lunch","Diabetes and BP follow-up"],"provenance":"PATIENT_REPORTED","sourceIds":["src-ramesh-intake","src-ramesh-vitals"],"synthetic_demo":True},status="CONFIRMED",confirmed_at=datetime.combine(today,time(3,45)))

        # Health Pulse is deterministic synthetic demo data, explicitly marked as such.
        # These observations are source-linked input, never generated clinical conclusions.
        def hp(key, metric, value, unit, at, source, device, method, status, confirmed=False):
            upsert(db, HealthObservation, key, patient_id="p-ramesh", metric_type=metric, value=value, unit=unit,
                   observed_at=at, source_type=source, source_device=device, acquisition_method=method, status=status,
                   sync_timestamp=at if status == "SYNCED" else None, patient_confirmed=confirmed,
                   metadata_json={"demo_label":"Synthetic Demo Data"}, synthetic_demo=True)
        demo_day = datetime.combine(today - timedelta(days=1), time.min)
        for offset, value in enumerate((74, 76, 73, 79, 75, 77, 72, 78)):
            hp(f"hp-ramesh-hr-{offset}", "HEART_RATE", {"value": value}, "BPM", demo_day - timedelta(days=7-offset) + timedelta(hours=10, minutes=42), "WEARABLE", "Fitness Band", "passive optical sensor", "SYNCED")
        for offset, value in enumerate((4820, 5260, 4980, 5715, 5410, 6030, 6140, 7104)):
            hp(f"hp-ramesh-steps-band-{offset}", "ACTIVITY", {"value": value}, "steps", demo_day - timedelta(days=7-offset) + timedelta(hours=20), "WEARABLE", "Fitness Band", "motion sensor", "SYNCED")
        hp("hp-ramesh-steps-phone", "ACTIVITY", {"value": 6842}, "steps", demo_day + timedelta(hours=18), "PHONE", "Phone activity service", "platform activity data", "SYNCED")
        hp("hp-ramesh-bp", "BLOOD_PRESSURE", {"systolic": home_bp[0], "diastolic": home_bp[1]}, "mmHg", demo_day + timedelta(hours=7, minutes=50), "MEDICAL_DEVICE", "Home BP Monitor", "patient-entered from device", "PATIENT_ENTERED", True)
        hp("hp-ramesh-glucose", "BLOOD_GLUCOSE", {"value": home_glucose}, "mg/dL", demo_day + timedelta(hours=7, minutes=55), "MEDICAL_DEVICE", "Glucometer", "patient-entered from device", "PATIENT_ENTERED", True)
        sleep_start, sleep_end = demo_day - timedelta(minutes=42), demo_day + timedelta(hours=6, minutes=47)
        session = upsert(db, SleepSession, "sleep-ramesh-2026-10-07", patient_id="p-ramesh", start_time=sleep_start, end_time=sleep_end,
                         source_type="WEARABLE", source_device="Fitness Band", acquisition_method="wearable sleep-stage feed", status="SYNCED",
                         sync_timestamp=demo_day + timedelta(hours=7, minutes=2), patient_confirmed=False,
                         metadata_json={"demo_label":"Synthetic Demo Data"}, synthetic_demo=True)
        stage_data = [("LIGHT",28),("DEEP",52),("LIGHT",26),("REM",24),("LIGHT",110),("DEEP",56),("AWAKE",18),("REM",57),("LIGHT",78)]
        cursor = sleep_start
        for index, (stage, minutes) in enumerate(stage_data):
            end = cursor + timedelta(minutes=minutes)
            upsert(db, SleepStage, f"sleep-ramesh-stage-{index}", session_id=session.id, stage=stage, start_time=cursor, end_time=end,
                   source_type="WEARABLE", source_device="Fitness Band", synthetic_demo=True)
            cursor = end
        if reset:
            db.flush()
            db.get(Hospital, "h-kangra").name = "Kangra District Hospital"
            db.get(Patient, "p-ramesh").name = "Ramesh Chandra"
            db.get(User, "u-ramesh").display_name = "Ramesh Chandra"
            db.get(User, "u-caregiver").display_name = "Tirthraj"
            db.get(CaregiverRelationship, "cg-ramesh").relationship = "Father"
        db.commit()
    finally: db.close()
if __name__=="__main__":run(reset=True);print("Seed complete: synthetic demo records are ready.")
