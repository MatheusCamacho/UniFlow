from datetime import datetime, timedelta
from uuid import NAMESPACE_URL, uuid5
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import RedirectResponse
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.api.deps import SESSION_COOKIE_NAME, get_current_session, get_current_user
from app.api.v1.endpoints.auth import complete_google_sign_in
from app.core.config import get_settings
from app.core.security import encrypt_secret, generate_token, hash_token
from app.db.base import utcnow
from app.db.session import get_db
from app.integrations.google_calendar import (
    PRIMARY_CALENDAR,
    additional_google_calendars,
    build_google_auth_url,
    exchange_code_for_tokens,
    google_connection,
    is_google_configured,
    sync_google_calendar,
    validate_google_calendar_access,
)
from app.integrations.http_client import ExternalServiceError
from app.integrations.google_identity import GOOGLE_SIGN_IN_PREFIX
from app.integrations.ical_sync import (
    import_ics_content,
    sync_ics_url_source,
    validate_public_ics_url,
)
from app.integrations.notifier import evaluate_deadlines_and_notify
from app.models.entities import CalendarConnection, CalendarEvent, CalendarSource, ExternalEventMapping, GoogleOAuthAttempt, SyncRun, User
from app.schemas.dto import (
    CalendarSourceCreate,
    CalendarSourceOut,
    GoogleCalendarCreate,
    GoogleCalendarOut,
    GoogleSetupOut,
    GoogleStatusOut,
    SyncRunOut,
)

router = APIRouter(prefix="/integrations", tags=["Integrações e Automação"])

@router.get("/google/status", response_model=GoogleStatusOut)
def google_status(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    conn = google_connection(db, user.id)
    if not conn:
        return GoogleStatusOut(configured=is_google_configured(), connection_status="disconnected")
    return GoogleStatusOut(
        configured=is_google_configured(),
        connection_status=conn.connection_status,
        account_email=conn.account_email,
        calendar_id=conn.calendar_id,
        last_synced_at=conn.last_synced_at,
        last_error=conn.last_error,
    )


@router.get("/google/setup", response_model=GoogleSetupOut)
def google_setup(user: User = Depends(get_current_user)):
    settings = get_settings()
    managed = settings.app_env == "production"
    return GoogleSetupOut(redirect_uri=settings.google_redirect_uri, setup_error=None if managed else settings.google_setup_error,
                          managed=managed)


@router.get("/google/calendars", response_model=list[GoogleCalendarOut])
def list_google_calendars(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return additional_google_calendars(db, user.id)


@router.post("/google/calendars", response_model=GoogleCalendarOut, status_code=status.HTTP_201_CREATED)
def add_google_calendar(
    payload: GoogleCalendarCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    calendar_id = payload.calendar_id
    if calendar_id.lower() == PRIMARY_CALENDAR:
        raise HTTPException(400, "O calendário principal já está incluído na sincronização.")

    conn = google_connection(db, user.id)
    if conn is None or conn.connection_status != "connected":
        raise HTTPException(409, "Conecte sua conta Google antes de adicionar outro calendário.")
    try:
        validate_google_calendar_access(conn, calendar_id)
    except ExternalServiceError as exc:
        if exc.status_code == 401:
            conn.connection_status = "needs_reauth"
            conn.last_error = str(exc)
            db.commit()
        raise HTTPException(422 if exc.status_code in (403, 404) else 502, str(exc)) from exc

    source_id = str(uuid5(NAMESPACE_URL, f"uniflow:google-calendar:{user.id}:{calendar_id}"))
    calendar = db.get(CalendarConnection, source_id)
    if not calendar:
        calendar = CalendarConnection(id=source_id, user_id=user.id, provider="google", calendar_id=calendar_id)
        db.add(calendar)
    calendar.connection_status = "connected"
    calendar.last_error = None
    db.commit()
    db.refresh(calendar)
    return calendar


@router.delete("/google/calendars/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_google_calendar(source_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    calendar = db.get(CalendarConnection, source_id)
    if (
        not calendar or calendar.user_id != user.id or calendar.provider != "google"
        or calendar.calendar_id == PRIMARY_CALENDAR
    ):
        raise HTTPException(404, "Calendário adicional não encontrado.")
    calendar.connection_status = "disconnected"
    calendar.sync_token = None
    for event in (
        db.query(CalendarEvent)
        .join(ExternalEventMapping, ExternalEventMapping.calendar_event_id == CalendarEvent.id)
        .filter(ExternalEventMapping.calendar_connection_id == calendar.id, CalendarEvent.deleted_at.is_(None))
        .all()
    ):
        event.deleted_at = utcnow()
    db.commit()


@router.post("/google/connect")
def google_connect(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not is_google_configured():
        raise HTTPException(
            status_code=400,
            detail=get_settings().google_setup_error or "Configure as credenciais no guia de Integrações.",
        )
    state = generate_token(24)
    now = utcnow()
    db.execute(delete(GoogleOAuthAttempt).where(GoogleOAuthAttempt.expires_at <= now))
    db.add(GoogleOAuthAttempt(
        state_hash=hash_token(state), user_id=user.id, expires_at=now + timedelta(minutes=10),
    ))
    db.commit()
    return {"auth_url": build_google_auth_url(state)}


@router.get("/google/callback")
def google_callback(request: Request, code: str | None = None, state: str | None = None,
                    error: str | None = None, db: Session = Depends(get_db)):
    settings = get_settings()
    if state and state.startswith(GOOGLE_SIGN_IN_PREFIX):
        return complete_google_sign_in(request, db, state, code, error)
    try:
        session = get_current_session(request, request.cookies.get(SESSION_COOKIE_NAME), None, db)
    except HTTPException:
        return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google=expired")
    user_id = None
    if state and session.user.is_active:
        user_id = db.execute(
            delete(GoogleOAuthAttempt)
            .where(GoogleOAuthAttempt.state_hash == hash_token(state), GoogleOAuthAttempt.expires_at > utcnow(),
                   GoogleOAuthAttempt.user_id == session.user_id)
            .returning(GoogleOAuthAttempt.user_id)
        ).scalar_one_or_none()
        db.commit()
    if not user_id:
        return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google=expired")
    if error or not code:
        result = "denied" if error == "access_denied" else "error"
        return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google={result}")
    try:
        tokens = exchange_code_for_tokens(code)
    except ExternalServiceError:
        return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google=error")
    if not tokens.get("refresh_token") or not tokens.get("access_token"):
        return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google=no_refresh_token")
    scopes = tokens.get("scope")
    if isinstance(scopes, str) and not set(settings.google_scopes.split()).issubset(scopes.split()):
        return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google=denied")

    conn = google_connection(db, user_id)
    if not conn:
        conn = CalendarConnection(user_id=user_id, provider="google", calendar_id=PRIMARY_CALENDAR)
        db.add(conn)

    conn.access_token_encrypted = encrypt_secret(tokens["access_token"])
    conn.refresh_token_encrypted = encrypt_secret(tokens["refresh_token"])
    conn.token_expires_at = utcnow() + timedelta(seconds=int(tokens.get("expires_in", 3500)) - 60)
    conn.connection_status = "connected"
    conn.last_error = None
    db.commit()

    # Executa sincronização inicial imediatamente após conectar
    run = sync_google_calendar(db, user_id, trigger="manual")
    result = "connected" if run.status == "completed" else "sync_error"
    return RedirectResponse(url=f"{settings.frontend_origin}/integrations?google={result}")


@router.post("/google/disconnect", status_code=status.HTTP_204_NO_CONTENT)
def google_disconnect(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    conn = google_connection(db, user.id)
    if conn:
        conn.access_token_encrypted = None
        conn.refresh_token_encrypted = None
        conn.sync_token = None
        conn.connection_status = "disconnected"
        conn.last_error = None
        db.commit()


@router.post("/google/sync", response_model=SyncRunOut)
def trigger_google_sync(
    simulate_failure: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    trigger = "simulation" if simulate_failure else "manual"
    return sync_google_calendar(db, user.id, trigger=trigger, simulate_failure=simulate_failure)


@router.post("/deadlines/check", response_model=SyncRunOut)
def trigger_deadline_check(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return evaluate_deadlines_and_notify(db, user.id, trigger="manual")


# --- Fontes ICS ---
@router.get("/ics", response_model=list[CalendarSourceOut])
def list_ics_sources(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return (
        db.query(CalendarSource)
        .filter(CalendarSource.user_id == user.id)
        .order_by(CalendarSource.created_at.desc())
        .all()
    )


@router.post("/ics/url", response_model=SyncRunOut, status_code=status.HTTP_201_CREATED)
def add_ics_url_source(
    payload: CalendarSourceCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        validate_public_ics_url(payload.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    source = CalendarSource(
        user_id=user.id,
        name=payload.name,
        source_type="url",
        url_encrypted=encrypt_secret(payload.url),
    )
    db.add(source)
    db.commit()
    db.refresh(source)
    return sync_ics_url_source(db, source, trigger="manual")


@router.post("/ics/upload", response_model=SyncRunOut, status_code=status.HTTP_201_CREATED)
async def upload_ics_file(
    name: str = Form("Calendário Acadêmico (.ics)", min_length=2, max_length=160),
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    raw = await file.read(settings.ics_max_bytes + 1)
    if len(raw) > settings.ics_max_bytes:
        raise HTTPException(status_code=400, detail="Arquivo .ics excede 5 MB.")

    source = (
        db.query(CalendarSource)
        .filter(CalendarSource.user_id == user.id, CalendarSource.name == name, CalendarSource.source_type == "upload")
        .first()
    )
    if not source:
        source = CalendarSource(user_id=user.id, name=name, source_type="upload")
        db.add(source)
        db.commit()
        db.refresh(source)

    return import_ics_content(db, user.id, source, raw, trigger="manual")


@router.post("/ics/{source_id}/sync", response_model=SyncRunOut)
def sync_single_ics(source_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    source = (
        db.query(CalendarSource)
        .filter(CalendarSource.id == source_id, CalendarSource.user_id == user.id)
        .first()
    )
    if not source:
        raise HTTPException(status_code=404, detail="Fonte ICS não encontrada.")
    return sync_ics_url_source(db, source, trigger="manual")


@router.delete("/ics/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_ics_source(source_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    source = (
        db.query(CalendarSource)
        .filter(CalendarSource.id == source_id, CalendarSource.user_id == user.id)
        .first()
    )
    if not source:
        raise HTTPException(status_code=404, detail="Fonte ICS não encontrada.")
    db.delete(source)
    db.commit()


# --- Histórico de Execuções (Sync Runs) ---
@router.get("/sync-runs", response_model=list[SyncRunOut])
def list_sync_runs(
    limit: int = 30,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return (
        db.query(SyncRun)
        .filter(SyncRun.user_id == user.id)
        .order_by(SyncRun.started_at.desc())
        .limit(min(limit, 100))
        .all()
    )
