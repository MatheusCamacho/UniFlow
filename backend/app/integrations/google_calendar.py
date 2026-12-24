from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import logging
from urllib.parse import quote, urlencode
from uuid import NAMESPACE_URL, uuid5
from sqlalchemy.orm import Session

from app.activity import record_task_reschedule
from app.core.config import get_settings
from app.core.security import decrypt_secret, encrypt_secret
from app.db.base import ensure_utc, utcnow
from app.integrations.http_client import ExternalServiceError, request_with_retry
from app.models.entities import (
    CalendarConnection,
    CalendarEvent,
    ExternalEventMapping,
    OPEN_TASK_STATUSES,
    SyncRun,
    Task,
    User,
)

logger = logging.getLogger("uniflow.google")

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_CALENDAR_API = "https://www.googleapis.com/calendar/v3"
PRIMARY_CALENDAR = "primary"


def is_google_configured() -> bool:
    settings = get_settings()
    return bool(
        settings.google_oauth_enabled
        and settings.google_client_id
        and settings.google_client_secret
        and "seu_google_client" not in settings.google_client_id
    )


def build_google_auth_url(state: str) -> str:
    """Monta URL de consentimento OAuth 2.0 do Google com escopo mínimo."""
    settings = get_settings()
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": settings.google_redirect_uri,
        "response_type": "code",
        "scope": settings.google_scopes,
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def exchange_code_for_tokens(code: str) -> dict:
    """Troca o código de autorização OAuth por access_token e refresh_token."""
    settings = get_settings()
    response = request_with_retry(
        "POST",
        GOOGLE_TOKEN_URL,
        data={
            "code": code,
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "redirect_uri": settings.google_redirect_uri,
            "grant_type": "authorization_code",
        },
    )
    if response.status_code != 200:
        raise ExternalServiceError(
            f"Erro ao trocar código OAuth (HTTP {response.status_code}).",
            status_code=response.status_code,
        )
    return response.json()


def _refresh_access_token(conn: CalendarConnection) -> str:
    """Renova o access_token usando o refresh_token cifrado no banco."""
    if not conn.refresh_token_encrypted:
        raise ExternalServiceError("Conexão Google exige reconexão (sem refresh token).", 401)

    settings = get_settings()
    refresh_token = decrypt_secret(conn.refresh_token_encrypted)

    response = request_with_retry(
        "POST",
        GOOGLE_TOKEN_URL,
        data={
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
    )

    if response.status_code in (400, 401):
        raise ExternalServiceError(
            "Autorização Google expirada ou revogada. Reconecte a conta. No modo Testing, a autorização expira em 7 dias.",
            401,
        )

    if response.status_code != 200:
        raise ExternalServiceError(
            f"Falha ao renovar token Google (HTTP {response.status_code}).",
            status_code=response.status_code,
        )

    payload = response.json()
    access_token = payload["access_token"]
    expires_in = int(payload.get("expires_in", 3500))

    conn.access_token_encrypted = encrypt_secret(access_token)
    conn.token_expires_at = utcnow() + timedelta(seconds=max(60, expires_in - 60))
    conn.connection_status = "connected"
    conn.last_error = None
    return access_token


def _get_valid_access_token(conn: CalendarConnection) -> str:
    now = utcnow()
    if (
        conn.access_token_encrypted
        and conn.token_expires_at
        and ensure_utc(conn.token_expires_at) > now
    ):
        return decrypt_secret(conn.access_token_encrypted)
    return _refresh_access_token(conn)


def _google_events_request(conn: CalendarConnection, method: str, url: str, **kwargs):
    token = _get_valid_access_token(conn)
    response = request_with_retry(method, url, headers={"Authorization": f"Bearer {token}"}, **kwargs)
    if response.status_code == 401:
        token = _refresh_access_token(conn)
        response = request_with_retry(method, url, headers={"Authorization": f"Bearer {token}"}, **kwargs)
        if response.status_code == 401:
            raise ExternalServiceError("Google recusou a autorização. Reconecte a conta.", 401)
    return response


def compute_event_hash(event: CalendarEvent) -> str:
    """Calcula hash determinístico dos campos relevantes para detectar mudanças reais."""
    canonical = {
        "title": event.title,
        "description": event.description or "",
        "location": event.location or "",
        "all_day": event.all_day,
        "start_at": ensure_utc(event.start_at).isoformat() if event.start_at else None,
        "end_at": ensure_utc(event.end_at).isoformat() if event.end_at else None,
        "start_date": event.start_date.isoformat() if event.start_date else None,
        "end_date": event.end_date.isoformat() if event.end_date else None,
        "deleted": event.deleted_at is not None,
    }
    raw = json.dumps(canonical, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _to_google_payload(event: CalendarEvent, *, patch: bool = False) -> dict:
    payload: dict = {
        "summary": event.title,
        "description": event.description or "",
        "location": event.location or "",
        "extendedProperties": {
            "private": {
                "uniflow_event_id": event.id,
                "uniflow_event_type": event.event_type,
            }
        },
    }
    if event.all_day and event.start_date:
        end_d = event.end_date or (event.start_date + timedelta(days=1))
        payload["start"] = {"date": event.start_date.isoformat()}
        payload["end"] = {"date": end_d.isoformat()}
    else:
        start_dt = ensure_utc(event.start_at) or utcnow()
        end_dt = ensure_utc(event.end_at) or (start_dt + (timedelta(minutes=5) if event.linked_task_id else timedelta(hours=1)))
        payload["start"] = {
            "dateTime": start_dt.astimezone(timezone.utc).isoformat(),
            "timeZone": event.timezone,
        }
        payload["end"] = {
            "dateTime": end_dt.astimezone(timezone.utc).isoformat(),
            "timeZone": event.timezone,
        }
    if patch:
        # Ao converter o tipo do evento, remova os campos do formato anterior.
        obsolete = ("dateTime", "timeZone") if event.all_day and event.start_date else ("date",)
        for edge in ("start", "end"):
            payload[edge].update(dict.fromkeys(obsolete))
    return payload


def _parse_iso_datetime(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)


def _insert_google_event(conn: CalendarConnection, url: str, event: CalendarEvent, remote_id: str | None = None) -> dict:
    payload = _to_google_payload(event)
    event_id = remote_id or event.id.replace("-", "")
    response = _google_events_request(conn, "POST", url, json_body={**payload, "id": event_id})
    if response.status_code == 409:
        # Uma tentativa anterior pode ter criado o evento antes de a resposta se perder.
        response = _google_events_request(conn, "GET", f"{url}/{event_id}")
        if response.status_code == 200:
            existing = response.json()
            owner = existing.get("extendedProperties", {}).get("private", {}).get("uniflow_event_id")
            if owner != event.id or existing.get("status") == "cancelled":
                raise ExternalServiceError("O identificador do evento já existe no Google.", 409)
            response = _google_events_request(conn, "PATCH", f"{url}/{event_id}", json_body=_to_google_payload(event, patch=True))
    if response.status_code not in (200, 201):
        raise ExternalServiceError(
            f"Falha ao criar evento no Google (HTTP {response.status_code}).", response.status_code
        )
    return response.json()


def google_connection(db: Session, user_id: str) -> CalendarConnection | None:
    return db.query(CalendarConnection).filter_by(
        user_id=user_id, provider="google", calendar_id=PRIMARY_CALENDAR,
    ).first()


def additional_google_calendars(db: Session, user_id: str) -> list[CalendarConnection]:
    return (
        db.query(CalendarConnection)
        .filter(
            CalendarConnection.user_id == user_id,
            CalendarConnection.provider == "google",
            CalendarConnection.calendar_id != PRIMARY_CALENDAR,
            CalendarConnection.connection_status == "connected",
        )
        .order_by(CalendarConnection.calendar_id)
        .all()
    )


def google_events_url(calendar_id: str) -> str:
    return f"{GOOGLE_CALENDAR_API}/calendars/{quote(calendar_id, safe='')}/events"


def validate_google_calendar_access(conn: CalendarConnection, calendar_id: str) -> None:
    response = _google_events_request(
        conn, "GET", google_events_url(calendar_id), params={"maxResults": 1, "fields": "kind"},
    )
    if response.status_code in (403, 404):
        raise ExternalServiceError("A conta conectada não tem acesso a esse calendário. Confira o ID e o compartilhamento.", response.status_code)
    if response.status_code != 200:
        raise ExternalServiceError(f"O Google recusou a consulta ao calendário (HTTP {response.status_code}).", response.status_code)


def _apply_google_task_deadline(db: Session, mapping: ExternalEventMapping, item: dict, run: SyncRun) -> None:
    event = mapping.event
    task = (
        db.query(Task)
        .filter_by(id=event.linked_task_id, user_id=run.user_id)
        .populate_existing()
        .with_for_update()
        .first()
    )
    # As edições locais travam a tarefa antes de atualizar o evento vinculado.
    db.refresh(event)
    db.refresh(mapping)
    if (
        not task or task.deleted_at or task.status not in OPEN_TASK_STATUSES
        or not task.sync_due_to_google or not event.sync_to_google or event.deleted_at
        or mapping.external_event_id != item.get("id")
        or mapping.last_synced_hash != compute_event_hash(event)
    ):
        return

    if item.get("status") == "cancelled":
        mapping.last_synced_hash = None
        return
    start = item.get("start", {}).get("dateTime")
    if not start:
        return

    old_due = ensure_utc(task.due_at)
    new_due = _parse_iso_datetime(start)
    mapping.remote_etag = item.get("etag")
    if new_due != old_due:
        task.due_at = event.start_at = new_due
        mapping.last_synced_hash = compute_event_hash(event)
        owner = db.get(User, task.user_id)
        record_task_reschedule(db, task, old_due, new_due, owner.timezone)
        run.items_updated += 1


def _reconcile_google_task_deadlines(db: Session, conn: CalendarConnection, run: SyncRun) -> None:
    # Versões anteriores avançavam o syncToken sem aplicar alterações nos prazos.
    mappings = (
        db.query(ExternalEventMapping)
        .join(ExternalEventMapping.event)
        .filter(
            ExternalEventMapping.calendar_connection_id == conn.id,
            ExternalEventMapping.provider == "google",
            CalendarEvent.linked_task_id.is_not(None),
            CalendarEvent.sync_to_google.is_(True),
            CalendarEvent.deleted_at.is_(None),
        )
        .all()
    )
    url = google_events_url(conn.calendar_id)
    for mapping in mappings:
        resp = _google_events_request(conn, "GET", f"{url}/{quote(mapping.external_event_id, safe='')}")
        if resp.status_code in (404, 410):
            continue
        if resp.status_code != 200:
            raise ExternalServiceError(f"Erro ao consultar prazo no Google (HTTP {resp.status_code}).", resp.status_code)
        _apply_google_task_deadline(db, mapping, resp.json(), run)
        db.commit()
    conn.task_deadlines_reconciled = True
    db.commit()


def _pull_google_events(
    db: Session, conn: CalendarConnection, calendar: CalendarConnection, run: SyncRun,
) -> None:
    cal_url = google_events_url(calendar.calendar_id)
    read_only = calendar.id != conn.id
    page_token: str | None = None
    sync_token = calendar.sync_token

    while True:
        params: dict = {"singleEvents": "true", "maxResults": 100}
        if sync_token:
            # Requisito da Google API: nunca enviar timeMin/orderBy junto a syncToken
            params["syncToken"] = sync_token
        else:
            # Sincronização inicial: últimos 30 dias em diante
            params["timeMin"] = (utcnow() - timedelta(days=30)).isoformat()

        if page_token:
            params["pageToken"] = page_token

        resp = _google_events_request(conn, "GET", cal_url, params=params)

        # Recuperação automática de syncToken inválido (HTTP 410 Gone)
        if resp.status_code == 410 and sync_token:
            logger.warning("syncToken expirado (HTTP 410). Reiniciando sincronização completa.")
            db.rollback()
            if not read_only:
                calendar.task_deadlines_reconciled = False
            sync_token = None
            page_token = None
            continue

        if resp.status_code != 200:
            raise ExternalServiceError(
                f"Erro ao consultar eventos do Google (HTTP {resp.status_code}).",
                resp.status_code,
            )

        data = resp.json()
        for item in data.get("items", []):
            ext_id = item.get("id")
            if not ext_id:
                continue

            mapping = (
                db.query(ExternalEventMapping)
                .filter(
                    ExternalEventMapping.provider == "google",
                    ExternalEventMapping.calendar_connection_id == calendar.id,
                    ExternalEventMapping.external_event_id == ext_id,
                )
                .first()
            )
            if mapping and mapping.event:
                existing_event = mapping.event
                if existing_event.linked_task_id:
                    if not read_only and existing_event.sync_to_google and not existing_event.deleted_at:
                        _apply_google_task_deadline(db, mapping, item, run)
                    continue
                if not existing_event.is_read_only:
                    if existing_event.origin == "uniflow" and not existing_event.sync_to_google:
                        # Pausar a sincronização preserva os dois calendários.
                        continue
                    if existing_event.sync_to_google and mapping.last_synced_hash != compute_event_hash(existing_event):
                        # Uma edição local pode ter chegado durante a consulta ao Google.
                        continue

            # Evento cancelado/apagado no Google
            if item.get("status") == "cancelled":
                if mapping and mapping.event and mapping.event.deleted_at is None:
                    mapping.event.deleted_at = utcnow()
                    mapping.last_synced_hash = compute_event_hash(mapping.event)
                    run.items_deleted += 1
                continue

            start_obj = item.get("start", {})
            end_obj = item.get("end", {})
            all_day = bool(start_obj.get("date"))

            start_at = _parse_iso_datetime(start_obj["dateTime"]) if not all_day and start_obj.get("dateTime") else None
            end_at = _parse_iso_datetime(end_obj["dateTime"]) if not all_day and end_obj.get("dateTime") else None
            start_date = date.fromisoformat(start_obj["date"]) if all_day else None
            end_date = date.fromisoformat(end_obj["date"]) if all_day and end_obj.get("date") else None

            title = (item.get("summary") or "(Sem título)").strip()[:200]
            description = item.get("description")
            location = (item.get("location") or "")[:240] or None

            if mapping and mapping.event:
                ev = mapping.event
                ev.title = title
                ev.description = description
                ev.location = location
                ev.all_day = all_day
                ev.start_at = start_at
                ev.end_at = end_at
                ev.start_date = start_date
                ev.end_date = end_date
                ev.deleted_at = None
                new_hash = compute_event_hash(ev)
                if mapping.last_synced_hash != new_hash:
                    mapping.last_synced_hash = new_hash
                    mapping.remote_etag = item.get("etag")
                    run.items_updated += 1
                else:
                    run.items_unchanged += 1
            else:
                ev = CalendarEvent(
                    id=str(uuid5(NAMESPACE_URL, f"uniflow:google:{calendar.id}:{ext_id}")),
                    user_id=calendar.user_id,
                    title=title,
                    description=description,
                    location=location,
                    event_type="personal",
                    all_day=all_day,
                    start_at=start_at,
                    end_at=end_at,
                    start_date=start_date,
                    end_date=end_date,
                    origin="google",
                    sync_to_google=not read_only,
                    is_read_only=read_only,
                )
                db.add(ev)
                db.flush()
                db.add(
                    ExternalEventMapping(
                        calendar_event_id=ev.id,
                        provider="google",
                        calendar_connection_id=calendar.id,
                        external_event_id=ext_id,
                        remote_etag=item.get("etag"),
                        last_synced_hash=compute_event_hash(ev),
                    )
                )
                run.items_created += 1

        db.flush()
        page_token = data.get("nextPageToken")
        if not page_token:
            calendar.sync_token = data.get("nextSyncToken")
            break


def sync_google_calendar(
    db: Session,
    user_id: str,
    trigger: str = "scheduled",
    simulate_failure: bool = False,
) -> SyncRun:
    """
    Sincronização bidirecional UniFlow <-> Google Calendar:
    1) Envia eventos locais marcados (criação, atualização e exclusão lógica).
    2) Busca alterações remotas de forma incremental via syncToken (recuperando HTTP 410).
    3) Registra métricas e possíveis falhas na tabela sync_runs.
    """
    run = SyncRun(user_id=user_id, provider="google", trigger=trigger, status="running")
    db.add(run)
    db.commit()
    db.refresh(run)

    conn = None
    try:
        if simulate_failure:
            # Permite testar e demonstrar resiliência (Requisito 6) ao vivo
            raise ExternalServiceError(
                "Simulação controlada de indisponibilidade da Google Calendar API (HTTP 503 / Timeout).",
                status_code=503,
            )

        conn = google_connection(db, user_id)
        if not conn or conn.connection_status == "disconnected":
            run.status = "failed"
            run.finished_at = utcnow()
            run.error_summary = "Conecte uma conta Google para sincronizar o calendário."
            db.commit()
            return run

        if conn.connection_status == "needs_reauth":
            raise ExternalServiceError(conn.last_error or "Reconecte a conta Google para sincronizar.", 401)

        cal_url = google_events_url(conn.calendar_id)

        # ------------------------------------------------------------------
        # ETAPA A: UniFlow -> Google (Push de eventos locais com sync ativo)
        # ------------------------------------------------------------------
        local_events = (
            db.query(CalendarEvent)
            .filter(
                CalendarEvent.user_id == user_id,
                CalendarEvent.sync_to_google.is_(True),
                CalendarEvent.is_read_only.is_(False),
            )
            .all()
        )

        for event in local_events:
            mapping = (
                db.query(ExternalEventMapping)
                .filter(
                    ExternalEventMapping.calendar_event_id == event.id,
                    ExternalEventMapping.provider == "google",
                    ExternalEventMapping.calendar_connection_id == conn.id,
                )
                .first()
            )
            current_hash = compute_event_hash(event)

            # A1. Exclusão lógica (tombstone) propagada para o Google
            if event.deleted_at is not None:
                if mapping and mapping.last_synced_hash != current_hash:
                    resp = _google_events_request(
                        conn, "DELETE", f"{cal_url}/{mapping.external_event_id}"
                    )
                    if resp.status_code in (200, 204, 404, 410):
                        mapping.last_synced_hash = current_hash
                        run.items_deleted += 1
                        db.commit()
                    else:
                        raise ExternalServiceError(
                            f"Falha ao remover evento no Google (HTTP {resp.status_code}).",
                            resp.status_code,
                        )
                continue

            # A2. Criação no Google (evento novo sem mapping)
            if not mapping:
                remote = _insert_google_event(conn, cal_url, event)
                db.add(
                    ExternalEventMapping(
                        calendar_event_id=event.id,
                        provider="google",
                        calendar_connection_id=conn.id,
                        external_event_id=remote["id"],
                        remote_etag=remote.get("etag"),
                        last_synced_hash=current_hash,
                    )
                )
                run.items_created += 1
                db.commit()

            # A3. Atualização no Google (hash local mudou desde o último sync)
            elif mapping.last_synced_hash != current_hash:
                resp = _google_events_request(
                    conn,
                    "PATCH",
                    f"{cal_url}/{mapping.external_event_id}",
                    json_body=_to_google_payload(event, patch=True),
                )
                if resp.status_code in (200, 404, 410):
                    if resp.status_code == 200:
                        remote = resp.json()
                    else:
                        # O ID do evento excluído fica reservado no Google. A restauração usa outro ID estável.
                        remote_id = uuid5(NAMESPACE_URL, f"uniflow:restore:{event.id}:{mapping.external_event_id}").hex
                        remote = _insert_google_event(conn, cal_url, event, remote_id=remote_id)
                        mapping.external_event_id = remote["id"]
                    mapping.remote_etag = remote.get("etag")
                    mapping.last_synced_hash = current_hash
                    run.items_updated += 1
                    db.commit()
                else:
                    raise ExternalServiceError(
                        f"Falha ao atualizar evento no Google (HTTP {resp.status_code}).",
                        resp.status_code,
                    )
            else:
                run.items_unchanged += 1

        db.commit()

        _pull_google_events(db, conn, conn, run)
        conn.last_synced_at = utcnow()
        conn.last_error = None
        db.commit()

        if not conn.task_deadlines_reconciled:
            _reconcile_google_task_deadlines(db, conn, run)

        for calendar in additional_google_calendars(db, user_id):
            try:
                _pull_google_events(db, conn, calendar, run)
            except ExternalServiceError as exc:
                db.rollback()
                if exc.status_code == 401:
                    raise
                calendar.last_error = str(exc)
                run.error_summary = "Um calendário adicional não pôde ser atualizado. Veja os detalhes em Automação."
            else:
                calendar.last_synced_at = utcnow()
                calendar.last_error = None
            db.commit()

        conn.connection_status = "connected"

        run.status = "failed" if run.error_summary else "completed"
        run.finished_at = utcnow()
        db.commit()
        return run

    except Exception as exc:
        logger.exception("Falha na sincronização Google Calendar.")
        db.rollback()
        run.status = "failed"
        run.finished_at = utcnow()
        run.error_summary = str(exc)[:500] if isinstance(exc, ExternalServiceError) else "Erro ao sincronizar com o Google Calendar."
        if conn is not None:
            conn.last_error = run.error_summary
            if isinstance(exc, ExternalServiceError) and exc.status_code == 401:
                conn.connection_status = "needs_reauth"
        db.commit()
        return run
