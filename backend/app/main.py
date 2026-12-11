from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect, text
from .database import Base, engine
from .routers import router
from .config import get_settings

Base.metadata.create_all(bind=engine)
def _upgrade_ai_drafts():
    columns={x["name"] for x in inspect(engine).get_columns("ai_drafts")}
    additions={"provider":"TEXT DEFAULT 'local'","model":"TEXT DEFAULT 'deterministic-local-v1'","prompt_version":"TEXT DEFAULT 'v1'","status":"TEXT DEFAULT 'GENERATED'","reviewed_content":"TEXT","reviewed_at":"DATETIME","reviewed_by":"TEXT","updated_at":"DATETIME"}
    with engine.begin() as connection:
        for name, definition in additions.items():
            if name not in columns: connection.execute(text(f"ALTER TABLE ai_drafts ADD COLUMN {name} {definition}"))
_upgrade_ai_drafts()

def _upgrade_prescriptions():
    with engine.begin() as connection:
        rx_columns = {x["name"] for x in inspect(engine).get_columns("prescriptions")}
        rx_additions = {
            "clinical_assessment": "TEXT DEFAULT '[]'",
            "investigations": "TEXT DEFAULT '[]'",
            "doctor_instructions": "TEXT DEFAULT ''",
            "finalized_at": "DATETIME",
        }
        for name, definition in rx_additions.items():
            if name not in rx_columns:
                connection.execute(text(f"ALTER TABLE prescriptions ADD COLUMN {name} {definition}"))
        
        item_columns = {x["name"] for x in inspect(engine).get_columns("prescription_items")}
        item_additions = {
            "strength": "TEXT DEFAULT ''",
            "route": "TEXT DEFAULT 'Oral'",
            "quantity": "TEXT DEFAULT ''",
        }
        for name, definition in item_additions.items():
            if name not in item_columns:
                connection.execute(text(f"ALTER TABLE prescription_items ADD COLUMN {name} {definition}"))

_upgrade_prescriptions()

def _upgrade_consultations():
    with engine.begin() as connection:
        c_columns = {x["name"] for x in inspect(engine).get_columns("consultations")}
        c_additions = {
            "structured_notes": "TEXT DEFAULT '{}'",
            "confirmed_clinical_summary": "TEXT DEFAULT NULL",
            "recording_transcript": "TEXT DEFAULT NULL",
            "completed_at": "DATETIME",
        }
        for name, definition in c_additions.items():
            if name not in c_columns:
                connection.execute(text(f"ALTER TABLE consultations ADD COLUMN {name} {definition}"))
        connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS idx_active_consultation_per_patient ON consultations (patient_id) WHERE status = 'IN_PROGRESS';"))

_upgrade_consultations()

def _upgrade_presence():
    from .models import PatientIdentityAssurance
    with engine.begin() as connection:
        tables = inspect(engine).get_table_names()
        if "patient_identity_assurances" not in tables:
            PatientIdentityAssurance.__table__.create(connection)

        p_columns = {x["name"] for x in inspect(engine).get_columns("patients")}
        if "presence_secret" not in p_columns:
            connection.execute(text("ALTER TABLE patients ADD COLUMN presence_secret TEXT DEFAULT 'sec-ramesh-presence-2026'"))

        pv_columns = {x["name"] for x in inspect(engine).get_columns("presence_verifications")}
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

_upgrade_presence()

def _upgrade_payment_intents():
    from .models import PaymentIntent
    with engine.begin() as connection:
        tables = inspect(engine).get_table_names()
        if "payment_intents" not in tables:
            PaymentIntent.__table__.create(connection)
        else:
            cols = {x["name"] for x in inspect(engine).get_columns("payment_intents")}
            additions = {
                "amount_other": "INTEGER DEFAULT 0",
                "other_description": "TEXT DEFAULT NULL",
                "stage": "TEXT DEFAULT 'CREATED'",
                "signature": "TEXT DEFAULT NULL",
                "expires_at": "DATETIME DEFAULT NULL"
            }
            for name, definition in additions.items():
                if name not in cols:
                    connection.execute(text(f"ALTER TABLE payment_intents ADD COLUMN {name} {definition}"))

_upgrade_payment_intents()
get_settings() # Fail fast for malformed local configuration before providers are selected.
app=FastAPI(title="Sehat Saathi API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5500",
        "http://localhost:5500",
        "http://127.0.0.1:4173",
        "http://localhost:4173",
        "http://10.14.20.220:5500",
        "http://192.168.137.1:5500",
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:(5500|4173|8000))?$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Origin", "X-Requested-With"],
)
app.include_router(router)
