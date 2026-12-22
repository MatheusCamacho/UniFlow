from contextlib import asynccontextmanager
import os
from secrets import compare_digest
from cryptography.fernet import Fernet
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.api.v1.endpoints import (
    android_push,
    auth,
    dashboard,
    events,
    history,
    integrations,
    notifications,
    push,
    subjects,
    tasks,
)
from app.core.config import get_settings
from app.automation.reminders import schedule_upcoming_reminders
from app.automation.worker import job_check_deadlines, job_sync_google, job_sync_ics
from app.db.upgrade import upgrade_schema
from app.db.session import SessionLocal, engine
from app.models import entities  # noqa: F401 — garante registro dos modelos

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    if os.environ.get("VERCEL") == "1":
        if settings.app_env != "production" or engine.dialect.name != "postgresql":
            raise RuntimeError("Configure APP_ENV=production e DATABASE_URL com Postgres na Vercel.")
        if not settings.frontend_origin.startswith("https://"):
            raise RuntimeError("Configure FRONTEND_ORIGIN com a URL HTTPS do UniFlow.")
        try:
            Fernet(settings.token_encryption_key.encode("utf-8"))
        except ValueError:
            raise RuntimeError("Configure TOKEN_ENCRYPTION_KEY com uma chave Fernet válida.") from None
    upgrade_schema(engine)
    yield


app = FastAPI(
    title="UniFlow API",
    version="1.1.0",
    description="API REST do UniFlow — Personal Academic Management",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_origin] if settings.app_env == "production" else [
        settings.frontend_origin, "http://localhost:5173", "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def protect_api_responses(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-store")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response


API_PREFIX = "/api/v1"
app.include_router(auth.router, prefix=API_PREFIX)
app.include_router(dashboard.router, prefix=API_PREFIX)
app.include_router(subjects.router, prefix=API_PREFIX)
app.include_router(tasks.router, prefix=API_PREFIX)
app.include_router(events.router, prefix=API_PREFIX)
app.include_router(history.router, prefix=API_PREFIX)
app.include_router(integrations.router, prefix=API_PREFIX)
app.include_router(notifications.router, prefix=API_PREFIX)
app.include_router(push.router, prefix=API_PREFIX)
app.include_router(android_push.router, prefix=API_PREFIX)


@app.get(f"{API_PREFIX}/health/live", tags=["Diagnóstico"])
def health_live():
    return {"status": "alive"}


@app.get(f"{API_PREFIX}/health/ready", tags=["Diagnóstico"])
def health_ready():
    db = SessionLocal()
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ready", "database": "ok"}
    finally:
        db.close()


@app.post(f"{API_PREFIX}/automation/run", status_code=204, include_in_schema=False)
def run_automation(authorization: str = Header(default="")):
    if not settings.cron_secret or not compare_digest(
        authorization.encode("utf-8"), f"Bearer {settings.cron_secret}".encode("utf-8"),
    ):
        raise HTTPException(status_code=401, detail="Não autorizado.")
    job_check_deadlines()
    job_sync_google()
    job_sync_ics()
    schedule_upcoming_reminders()
