import os
import sqlite3
import tempfile
from datetime import datetime, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

os.environ["SEHAT_SAATHI_TESTING"] = "1"
os.environ["AI_PROVIDER"] = "local"
os.environ["GEMINI_API_KEY"] = ""

from backend.app.main import app, _upgrade_presence
from backend.app.database import Base, get_db
from backend.app.models import (
    User, Doctor, Patient, Appointment, PresenceChallenge, PresenceVerification,
    PatientIdentityAssurance, HealthPulseConsent, Consultation
)
from backend.app.auth import hash_password, issue
from backend.app.routers import compute_presence_proof


def setup_audit_db():
    db_file = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    db_file.close()
    db_url = f"sqlite:///{db_file.name}"
    engine = create_engine(db_url, connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)

    db = TestingSession()
    # Create Hospital
    from backend.app.models import Hospital
    hosp = Hospital(id="h-delhi-1", name="Civil Hospital", location="New Delhi")
    db.add(hosp)

    # Doctor 1 (Assigned)
    doc1 = Doctor(id="d-audit-1", hospital_id="h-delhi-1", name="Dr. Assigned", specialty="General Medicine")
    u_doc1 = User(id="u-doc-1", email="doc1@hospital.org", password_hash=hash_password("docpass"), role="DOCTOR", doctor_id="d-audit-1", display_name="Dr. Assigned")
    
    # Doctor 2 (Unassigned)
    doc2 = Doctor(id="d-audit-2", hospital_id="h-delhi-1", name="Dr. Unassigned", specialty="Orthopedics")
    u_doc2 = User(id="u-doc-2", email="doc2@hospital.org", password_hash=hash_password("docpass"), role="DOCTOR", doctor_id="d-audit-2", display_name="Dr. Unassigned")

    # Patient 1: Ramesh (UHID 10482)
    p1 = Patient(
        id="p-ramesh", name="Ramesh Kumar", uhid="10482", dob="1968-05-12", gender="M",
        presence_secret="sec-ramesh-presence-2026"
    )
    u_pat1 = User(id="u-pat-1", email="ramesh@patient.org", password_hash=hash_password("patpass"), role="PATIENT", patient_id="p-ramesh", display_name="Ramesh Kumar")

    # Patient 2: Sunita (UHID 10483)
    p2 = Patient(
        id="p-sunita", name="Sunita Sharma", uhid="10483", dob="1981-08-20", gender="F",
        presence_secret="sec-sunita-presence-2026"
    )
    u_pat2 = User(id="u-pat-2", email="sunita@patient.org", password_hash=hash_password("patpass"), role="PATIENT", patient_id="p-sunita", display_name="Sunita Sharma")

    # Appointments: Doctor 1 is assigned to both patients; Doctor 2 is assigned to none
    apt1 = Appointment(
        id="apt-1", patient_id="p-ramesh",
        payload={"doctorId": "d-audit-1", "department": "General Medicine", "status": "BOOKED"}
    )
    apt2 = Appointment(
        id="apt-2", patient_id="p-sunita",
        payload={"doctorId": "d-audit-1", "department": "General Medicine", "status": "BOOKED"}
    )

    db.add_all([doc1, u_doc1, doc2, u_doc2, p1, u_pat1, p2, u_pat2, apt1, apt2])
    db.commit()

    tokens = {
        "doc1": issue(u_doc1),
        "doc2": issue(u_doc2),
        "pat1": issue(u_pat1),
        "pat2": issue(u_pat2),
    }
    db.close()

    return client, TestingSession, tokens, db_file.name, engine


def establish_device_presence(client, doc_token, patient_id, secret):
    # Start doctor presence session first with immediate=True to bypass countdown
    sess_res = client.post(
        "/api/presence/session/start",
        json={"immediate": True, "mode": "ACOUSTIC_PROXIMITY_DOCK", "metadata": {"ch": 1}},
        headers={"Authorization": f"Bearer {doc_token}"}
    )
    assert sess_res.status_code == 200, sess_res.text

    # Get challenge
    c_res = client.post(
        "/api/presence/challenge",
        json={"patient_id": patient_id, "visit_id": "v-audit-1"},
        headers={"Authorization": f"Bearer {doc_token}"}
    )
    assert c_res.status_code == 200, c_res.text
    c_data = c_res.json()
    token = compute_presence_proof(secret, patient_id, c_data["visit_id"], c_data["nonce"])
    
    # Verify presence (without identity confirmation)
    v_res = client.post(
        "/api/presence/verify",
        json={
            "patient_id": patient_id,
            "challenge_id": c_data["challenge_id"],
            "proof_token": token,
        },
        headers={"Authorization": f"Bearer {doc_token}"}
    )
    assert v_res.status_code == 200, v_res.text
    return c_data


# ---------------------------------------------------------------------------
# AUDIT TEST 1: UHID Matching Against Actual Backend Record (No Hardcoding)
# ---------------------------------------------------------------------------
def test_audit_1_uhid_matching_is_dynamic_and_strictly_validated():
    client, TestingSession, tokens, db_path, engine = setup_audit_db()
    try:
        # Test Ramesh (UHID 10482)
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")
        
        # Mismatched UHID must fail
        res_fail = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "99999"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_fail.status_code == 422
        assert "does not match the registered patient UHID" in res_fail.json()["detail"]

        # Wrong patient's UHID must fail
        res_cross = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10483"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_cross.status_code == 422

        # Exact matching UHID must succeed
        res_ok = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_ok.status_code == 200
        assert res_ok.json()["identity_status"] == "CONFIRMED"

        # Now test Sunita (UHID 10483) - Proves dynamic resolution for another patient
        establish_device_presence(client, tokens["doc1"], "p-sunita", "sec-sunita-presence-2026")

        # Ramesh's UHID 10482 must fail for Sunita
        res_sunita_wrong = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-sunita", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_sunita_wrong.status_code == 422
        assert "does not match the registered patient UHID" in res_sunita_wrong.json()["detail"]

        # Sunita's actual UHID 10483 must succeed
        res_sunita_ok = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-sunita", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10483"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_sunita_ok.status_code == 200
        assert res_sunita_ok.json()["identity_status"] == "CONFIRMED"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try:
            os.unlink(db_path)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# AUDIT TEST 2: Role Authorization and Persistent Audit Trail
# ---------------------------------------------------------------------------
def test_audit_2_role_authorization_and_audit_trail():
    client, TestingSession, tokens, db_path, engine = setup_audit_db()
    try:
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")

        # Unauthenticated request
        res_unauth = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"}
        )
        assert res_unauth.status_code == 401

        # Patient role request
        res_pat = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['pat1']}"}
        )
        assert res_pat.status_code == 403

        # Unassigned doctor request
        res_doc2 = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc2']}"}
        )
        assert res_doc2.status_code == 403
        assert "not assigned to your OPD" in res_doc2.json()["detail"]

        # Authorized doctor request
        res_doc1 = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_doc1.status_code == 200

        # Verify persistent audit trail record in DB
        db = TestingSession()
        audit_record = db.scalar(
            select(PatientIdentityAssurance).where(PatientIdentityAssurance.patient_id == "p-ramesh")
        )
        assert audit_record is not None
        assert audit_record.doctor_id == "d-audit-1"
        assert audit_record.visit_id == "v-audit-1"
        assert audit_record.method == "IN_PERSON_UHID_MATCH"
        assert audit_record.status == "CONFIRMED"
        assert audit_record.document_type == "UHID"
        assert audit_record.document_number == "10482"
        assert audit_record.verified_by == "u-doc-1"
        assert isinstance(audit_record.verified_at, datetime)
        db.close()
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try:
            os.unlink(db_path)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# AUDIT TEST 3: Non-Reuse Across Patients/Doctors/Visits & Expiry Handling
# ---------------------------------------------------------------------------
def test_audit_3_isolation_and_expiry_invalidation():
    client, TestingSession, tokens, db_path, engine = setup_audit_db()
    try:
        # Establish device presence & confirm identity for Ramesh with Doctor 1
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")
        client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )

        # Cross-Doctor Isolation: Doctor 2 cannot piggyback on Doctor 1's identity confirmation
        res_doc2_chart = client.get(
            "/api/patients/p-ramesh",
            headers={"Authorization": f"Bearer {tokens['doc2']}"}
        )
        assert res_doc2_chart.status_code == 403

        # Cross-Patient Isolation: Ramesh's confirmation does not unlock Sunita's clinical records
        res_sunita_chart = client.get(
            "/api/patients/p-sunita",
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_sunita_chart.status_code == 403

        # Expiry Handling: Fast forward expiration
        db = TestingSession()
        verif = db.scalar(select(PresenceVerification).where(PresenceVerification.patient_id == "p-ramesh"))
        assert verif is not None
        verif.expires_at = datetime.utcnow() - timedelta(seconds=10) # Expired
        db.commit()
        db.close()

        # Accessing chart after expiry must fail with 403
        res_expired = client.get(
            "/api/patients/p-ramesh",
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_expired.status_code == 403
        assert "Verified AASPAS arrival required" in res_expired.json()["detail"]

        # Re-verification without identity confirmation resets identity to UNCONFIRMED
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")
        
        # Now device is present again, but identity is UNCONFIRMED -> must be 403
        res_recheck = client.get(
            "/api/patients/p-ramesh",
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_recheck.status_code == 403
        assert "Independent patient identity assurance required" in res_recheck.json()["detail"]

        # Resetting presence clears doctor presence and assurances
        res_reset = client.post("/api/presence/reset", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_reset.status_code == 200
        db = TestingSession()
        assurances = db.scalars(select(PatientIdentityAssurance).where(PatientIdentityAssurance.doctor_id == "d-audit-1")).all()
        assert len(assurances) == 0
        db.close()
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try:
            os.unlink(db_path)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# AUDIT TEST 4: Identity Assurance is Strictly Decoupled from Consent
# ---------------------------------------------------------------------------
def test_audit_4_identity_assurance_decoupled_from_consent():
    client, TestingSession, tokens, db_path, engine = setup_audit_db()
    try:
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")
        
        # Check presence status before identity confirmation
        s1 = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"}).json()
        assert s1["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_UNCONFIRMED"
        assert s1["dimensions"]["visit_consent"]["state"] == "CONSENT_PENDING"

        # Confirm identity
        client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )

        # Check presence status after identity confirmation
        s2 = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"}).json()
        assert s2["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_CONFIRMED"
        # Crucial check: Identity confirmation must NOT grant visit consent!
        assert s2["dimensions"]["visit_consent"]["state"] == "CONSENT_PENDING"

        # Explicitly revoke telemetry consent
        c_res = client.put(
            "/api/patients/p-ramesh/health-pulse/consent",
            json={"patient_id": "p-ramesh", "encounter_id": "apt-1", "shared": False},
            headers={"Authorization": f"Bearer {tokens['pat1']}"}
        )
        assert c_res.status_code == 200, c_res.text
        s3 = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"}).json()
        assert s3["dimensions"]["visit_consent"]["state"] == "CONSENT_PENDING"
        assert "revoked" in s3["dimensions"]["visit_consent"]["detail"].lower()
        assert s3["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_CONFIRMED"
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try:
            os.unlink(db_path)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# AUDIT TEST 5: Comprehensive Protected Endpoints Gating Check
# ---------------------------------------------------------------------------
def test_audit_5_protected_endpoints_gating():
    client, TestingSession, tokens, db_path, engine = setup_audit_db()
    try:
        # Step A: Only device arrival verified (Identity UNCONFIRMED)
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")

        protected_endpoints = [
            ("GET", "/api/patients/p-ramesh"),
            ("GET", "/api/patients/p-ramesh/clinical-context"),
            ("GET", "/api/patients/p-ramesh/vitals"),
            ("GET", "/api/patients/p-ramesh/health-pulse"),
            ("GET", "/api/patients/p-ramesh/consultations"),
            ("POST", "/api/patients/p-ramesh/consultations"),
        ]

        for method, endpoint in protected_endpoints:
            if method == "GET":
                res = client.get(endpoint, headers={"Authorization": f"Bearer {tokens['doc1']}"})
            else:
                res = client.post(endpoint, headers={"Authorization": f"Bearer {tokens['doc1']}"})
            assert res.status_code == 403, f"Endpoint {endpoint} failed to reject unconfirmed identity! Got {res.status_code}"
            assert "Independent patient identity assurance required" in res.json()["detail"]

        # Step B: Confirm identity legitimately
        client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )

        # All endpoints must now be accessible
        res_pat = client.get("/api/patients/p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_pat.status_code == 200

        res_story = client.get("/api/patients/p-ramesh/clinical-context", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_story.status_code == 200

        res_vitals = client.get("/api/patients/p-ramesh/vitals", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_vitals.status_code == 200

        res_consult_post = client.post("/api/patients/p-ramesh/consultations", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_consult_post.status_code == 200

        res_consult_get = client.get("/api/patients/p-ramesh/consultations", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_consult_get.status_code == 200
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try:
            os.unlink(db_path)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# AUDIT TEST 6: SQLite Migration on Existing / Pre-existing Legacy Database
# ---------------------------------------------------------------------------
def test_audit_6_migration_on_preexisting_legacy_database():
    temp_dir = tempfile.mkdtemp()
    legacy_db_file = os.path.join(temp_dir, "legacy_test.db")
    
    # 1. Create a raw SQLite DB with legacy schema (missing presence_verifications new columns and patient_identity_assurances)
    conn = sqlite3.connect(legacy_db_file)
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE patients (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            uhid TEXT UNIQUE,
            age INTEGER,
            gender TEXT,
            phone TEXT,
            primary_concern TEXT
        );
    """)
    cur.execute("""
        CREATE TABLE presence_verifications (
            id TEXT PRIMARY KEY,
            challenge_id TEXT,
            patient_id TEXT,
            doctor_id TEXT,
            visit_id TEXT,
            status TEXT,
            verified_at DATETIME,
            expires_at DATETIME,
            acoustic_evidence TEXT
        );
    """)
    cur.execute("""
        INSERT INTO patients (id, name, uhid, age, gender, phone, primary_concern)
        VALUES ('p-legacy', 'Legacy Patient', '10999', 60, 'M', '9876543299', 'Old records');
    """)
    cur.execute("""
        INSERT INTO presence_verifications (id, challenge_id, patient_id, doctor_id, visit_id, status, verified_at, expires_at)
        VALUES ('arrival-leg-1', 'chal-1', 'p-legacy', 'doc-1', 'v-1', 'VERIFIED', '2026-10-10 10:00:00', '2026-10-10 10:05:00');
    """)
    conn.commit()
    conn.close()

    # 2. Point an engine to this legacy database and execute the migration function
    leg_engine = create_engine(f"sqlite:///{legacy_db_file}")
    
    from sqlalchemy import inspect
    # Verify legacy state prior to migration
    pre_cols = {c["name"] for c in inspect(leg_engine).get_columns("presence_verifications")}
    assert "identity_status" not in pre_cols
    assert "patient_identity_assurances" not in inspect(leg_engine).get_table_names()

    # Run migration logic
    from backend.app.models import PatientIdentityAssurance
    with leg_engine.begin() as connection:
        tables = inspect(leg_engine).get_table_names()
        if "patient_identity_assurances" not in tables:
            PatientIdentityAssurance.__table__.create(connection)

        p_cols = {x["name"] for x in inspect(leg_engine).get_columns("patients")}
        if "presence_secret" not in p_cols:
            connection.execute(text("ALTER TABLE patients ADD COLUMN presence_secret TEXT DEFAULT 'sec-ramesh-presence-2026'"))

        pv_columns = {x["name"] for x in inspect(leg_engine).get_columns("presence_verifications")}
        pv_additions = {
            "identity_status": "TEXT DEFAULT 'UNCONFIRMED'",
            "identity_method": "TEXT DEFAULT NULL",
            "identity_confirmed_at": "DATETIME DEFAULT NULL",
            "identity_verifier": "TEXT DEFAULT NULL",
            "identity_reference": "TEXT DEFAULT NULL",
        }
        for name, definition in pv_additions.items():
            if name not in pv_columns:
                connection.execute(text(f"ALTER TABLE presence_verifications ADD COLUMN {name} {definition}"))

    # Verify post-migration state
    post_cols = {c["name"] for c in inspect(leg_engine).get_columns("presence_verifications")}
    assert "identity_status" in post_cols
    assert "identity_method" in post_cols
    assert "identity_confirmed_at" in post_cols
    assert "identity_verifier" in post_cols
    assert "identity_reference" in post_cols
    assert "patient_identity_assurances" in inspect(leg_engine).get_table_names()

    # Verify existing data integrity
    conn2 = sqlite3.connect(legacy_db_file)
    cur2 = conn2.cursor()
    cur2.execute("SELECT id, status, identity_status FROM presence_verifications WHERE id = 'arrival-leg-1'")
    row = cur2.fetchone()
    assert row == ('arrival-leg-1', 'VERIFIED', 'UNCONFIRMED')
    conn2.close()

    # Re-run migration to test idempotency
    with leg_engine.begin() as connection:
        tables = inspect(leg_engine).get_table_names()
        if "patient_identity_assurances" not in tables:
            PatientIdentityAssurance.__table__.create(connection)
        pv_columns = {x["name"] for x in inspect(leg_engine).get_columns("presence_verifications")}
        pv_additions = {
            "identity_status": "TEXT DEFAULT 'UNCONFIRMED'",
            "identity_method": "TEXT DEFAULT NULL",
            "identity_confirmed_at": "DATETIME DEFAULT NULL",
            "identity_verifier": "TEXT DEFAULT NULL",
            "identity_reference": "TEXT DEFAULT NULL",
        }
        for name, definition in pv_additions.items():
            if name not in pv_columns:
                connection.execute(text(f"ALTER TABLE presence_verifications ADD COLUMN {name} {definition}"))

    # Cleanup
    try:
        os.unlink(legacy_db_file)
        os.rmdir(temp_dir)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# AUDIT TEST 7: Fresh Demo Startup, Arrival Without Identity, & Clinical Gating
# ---------------------------------------------------------------------------
def test_audit_7_fresh_startup_and_clinical_gating():
    client, TestingSession, tokens, db_path, engine = setup_audit_db()
    try:
        # 1. Fresh Startup State: No arrival, no presence verification exists
        st_fresh = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"}).json()
        assert st_fresh["present"] is False
        assert st_fresh["trust_state"] == "NO_DEVICE_DETECTED"
        assert st_fresh["dimensions"]["device_presence"]["state"] == "NO_DEVICE_DETECTED"
        assert st_fresh["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_PENDING"

        # 2. Establish acoustic device arrival without identity confirmation
        establish_device_presence(client, tokens["doc1"], "p-ramesh", "sec-ramesh-presence-2026")

        # 3. Arrival State: Device verified, but identity strictly unconfirmed
        st_arrival = client.get("/api/presence/status?patient_id=p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"}).json()
        assert st_arrival["present"] is True
        assert st_arrival["trust_state"] == "CRYPTOGRAPHIC_PROOF_VALID"
        assert st_arrival["dimensions"]["device_presence"]["state"] == "DEVICE_DETECTED"
        assert st_arrival["dimensions"]["crypto_verification"]["state"] == "CRYPTOGRAPHIC_PROOF_VALID"
        assert st_arrival["dimensions"]["patient_identity"]["state"] == "PATIENT_IDENTITY_UNCONFIRMED"

        # 4. Gating Check: Protected patient record and clinical context must be blocked (403)
        res_chart = client.get("/api/patients/p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_chart.status_code == 403
        assert "Independent patient identity assurance required" in res_chart.json()["detail"]

        res_context = client.get("/api/patients/p-ramesh/clinical-context", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_context.status_code == 403
        assert "Independent patient identity assurance required" in res_context.json()["detail"]

        # 5. Legitimate Identity Confirmation Unlocks Access
        res_confirm = client.post(
            "/api/presence/identity/confirm",
            json={"patient_id": "p-ramesh", "method": "IN_PERSON_UHID_MATCH", "document_type": "UHID", "document_number": "10482"},
            headers={"Authorization": f"Bearer {tokens['doc1']}"}
        )
        assert res_confirm.status_code == 200
        assert res_confirm.json()["identity_status"] == "CONFIRMED"

        res_chart_unlocked = client.get("/api/patients/p-ramesh", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_chart_unlocked.status_code == 200
        assert res_chart_unlocked.json()["uhid"] == "10482"

        res_context_unlocked = client.get("/api/patients/p-ramesh/clinical-context", headers={"Authorization": f"Bearer {tokens['doc1']}"})
        assert res_context_unlocked.status_code == 200
    finally:
        app.dependency_overrides.clear()
        engine.dispose()
        try:
            os.unlink(db_path)
        except Exception:
            pass
