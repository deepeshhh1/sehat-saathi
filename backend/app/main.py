from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect, text
from sqlalchemy.exc import SQLAlchemyError
from .database import Base, engine
from .routers import router
from .config import get_settings

# Fixed key for the single transaction-scoped bootstrap lock. Only
# pg_advisory_xact_lock is used anywhere: session-level advisory locks are
# unsafe behind Supabase's transaction pooler (pgbouncer), where a lock can
# be orphaned on a pooled server connection and hang cold starts.
_BOOTSTRAP_LOCK_KEY = 613500721
# Columns added by the upgrade helpers below; used by the lock-free
# "schema already current" fast path on warm databases.
_UPGRADE_COLUMNS = {
    "ai_drafts": {"provider", "model", "prompt_version", "status", "reviewed_content", "reviewed_at", "reviewed_by", "updated_at"},
    "prescriptions": {"clinical_assessment", "investigations", "doctor_instructions", "finalized_at"},
    "prescription_items": {"strength", "route", "quantity"},
    "consultations": {"structured_notes", "confirmed_clinical_summary", "recording_transcript", "completed_at"},
    "patients": {"presence_secret"},
    "presence_verifications": {"identity_status", "identity_method", "identity_confirmed_at", "identity_verifier", "identity_reference"},
    "payment_intents": {"amount_other", "other_description", "stage", "signature", "expires_at"},
}
def _upgrade_ai_drafts(connection):
    columns={x["name"] for x in inspect(connection).get_columns("ai_drafts")}
    additions={"provider":"TEXT DEFAULT 'local'","model":"TEXT DEFAULT 'deterministic-local-v1'","prompt_version":"TEXT DEFAULT 'v1'","status":"TEXT DEFAULT 'GENERATED'","reviewed_content":"TEXT","reviewed_at":"DATETIME","reviewed_by":"TEXT","updated_at":"DATETIME"}
    for name, definition in additions.items():
        if name not in columns: connection.execute(text(f"ALTER TABLE ai_drafts ADD COLUMN {name} {definition}"))

def _upgrade_prescriptions(connection):
    if True:
        rx_columns = {x["name"] for x in inspect(connection).get_columns("prescriptions")}
        rx_additions = {
            "clinical_assessment": "TEXT DEFAULT '[]'",
            "investigations": "TEXT DEFAULT '[]'",
            "doctor_instructions": "TEXT DEFAULT ''",
            "finalized_at": "DATETIME",
        }
        for name, definition in rx_additions.items():
            if name not in rx_columns:
                connection.execute(text(f"ALTER TABLE prescriptions ADD COLUMN {name} {definition}"))
        
        item_columns = {x["name"] for x in inspect(connection).get_columns("prescription_items")}
        item_additions = {
            "strength": "TEXT DEFAULT ''",
            "route": "TEXT DEFAULT 'Oral'",
            "quantity": "TEXT DEFAULT ''",
        }
        for name, definition in item_additions.items():
            if name not in item_columns:
                connection.execute(text(f"ALTER TABLE prescription_items ADD COLUMN {name} {definition}"))


def _upgrade_consultations(connection):
    if True:
        c_columns = {x["name"] for x in inspect(connection).get_columns("consultations")}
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


def _upgrade_presence(connection):
    from .models import PatientIdentityAssurance
    if True:
        tables = inspect(connection).get_table_names()
        if "patient_identity_assurances" not in tables:
            PatientIdentityAssurance.__table__.create(connection)

        p_columns = {x["name"] for x in inspect(connection).get_columns("patients")}
        if "presence_secret" not in p_columns:
            connection.execute(text("ALTER TABLE patients ADD COLUMN presence_secret TEXT DEFAULT 'sec-ramesh-presence-2026'"))

        pv_columns = {x["name"] for x in inspect(connection).get_columns("presence_verifications")}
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


def _upgrade_payment_intents(connection):
    from .models import PaymentIntent
    if True:
        tables = inspect(connection).get_table_names()
        if "payment_intents" not in tables:
            PaymentIntent.__table__.create(connection)
        else:
            cols = {x["name"] for x in inspect(connection).get_columns("payment_intents")}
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

def _run_upgrades(connection):
    _upgrade_ai_drafts(connection)
    _upgrade_prescriptions(connection)
    _upgrade_consultations(connection)
    _upgrade_presence(connection)
    _upgrade_payment_intents(connection)

def _core_tables_exist():
    try:
        existing = set(inspect(engine).get_table_names())
    except SQLAlchemyError:
        return False
    return set(Base.metadata.tables).issubset(existing)

def _schema_current():
    # Lock-free fast path: schema + upgrade columns already in place, so a
    # cold start needs no DDL and no advisory lock at all. Two queries on
    # one connection only — the function region and the database region
    # differ, so per-table inspector round trips would dominate startup.
    try:
        with engine.connect() as connection:
            tables = {
                row[0]
                for row in connection.execute(
                    text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
                )
            }
            if not set(Base.metadata.tables).issubset(tables):
                return False
            columns = {}
            for table, column in connection.execute(
                text("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'")
            ):
                columns.setdefault(table, set()).add(column)
            return all(
                needed.issubset(columns.get(table, set()))
                for table, needed in _UPGRADE_COLUMNS.items()
            )
    except SQLAlchemyError:
        return False

def _try_bootstrap_lock(connection):
    # Bounded wait: at most ~5s (20 x 250ms), never an unbounded block.
    for attempt in range(21):
        locked = connection.execute(
            text("SELECT pg_try_advisory_xact_lock(:key)"), {"key": _BOOTSTRAP_LOCK_KEY}
        ).scalar()
        if locked:
            return True
        if attempt < 20:
            connection.execute(text("SELECT pg_sleep(0.25)"))
    return False

def _bootstrap_schema():
    if engine.dialect.name != "postgresql":
        Base.metadata.create_all(bind=engine)
        with engine.begin() as connection:
            _run_upgrades(connection)
        return
    if _schema_current():
        return
    locked = False
    try:
        with engine.begin() as connection:
            # Hard bounds so startup can never hang: no statement or lock
            # wait inside this transaction may exceed these limits.
            connection.execute(text("SET LOCAL statement_timeout = '10s'"))
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            locked = _try_bootstrap_lock(connection)
            if locked:
                Base.metadata.create_all(bind=connection)
                _run_upgrades(connection)
    except SQLAlchemyError:
        # Another instance may have finished the bootstrap concurrently;
        # only fail startup if the schema genuinely is not there.
        if _schema_current() or _core_tables_exist():
            return
        raise
    if locked:
        return
    # Another instance holds the lock and is bootstrapping; wait briefly
    # for its commit instead of queueing behind it.
    import time
    for _ in range(20):
        if _schema_current():
            return
        time.sleep(0.25)
    # Last resort: one blocking attempt, still bounded by the timeouts.
    try:
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '10s'"))
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(
                text("SELECT pg_advisory_xact_lock(:key)"), {"key": _BOOTSTRAP_LOCK_KEY}
            )
            Base.metadata.create_all(bind=connection)
            _run_upgrades(connection)
    except SQLAlchemyError:
        if _schema_current() or _core_tables_exist():
            return
        raise

_bootstrap_schema()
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
