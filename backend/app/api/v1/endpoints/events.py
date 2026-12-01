from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_current_user, require_owned_subject
from app.db.base import ensure_utc, utcnow
from app.db.session import get_db
from app.integrations.google_calendar import PRIMARY_CALENDAR, compute_event_hash, google_connection
from app.models.entities import CalendarConnection, CalendarEvent, ExternalEventMapping, User
from app.schemas.dto import EventCreate, EventGoogleSyncOut, EventOut, EventUpdate

router = APIRouter(prefix="/events", tags=["Calendário"])


def _with_google_status(db: Session, user_id: str, events: list[CalendarEvent]) -> list[EventOut]:
    if not events:
        return []
    primary = google_connection(db, user_id)
    mappings = {
        mapping.calendar_event_id: (mapping, calendar)
        for mapping, calendar in (
            db.query(ExternalEventMapping, CalendarConnection)
            .join(CalendarConnection, CalendarConnection.id == ExternalEventMapping.calendar_connection_id)
            .filter(
                CalendarConnection.user_id == user_id,
                ExternalEventMapping.provider == "google",
                ExternalEventMapping.calendar_event_id.in_([event.id for event in events]),
            )
            .all()
        )
    }
    connection_status = primary.connection_status if primary else "disconnected"
    result = []
    for event in events:
        output = EventOut.model_validate(event)
        linked = mappings.get(event.id)
        if linked:
            mapping, calendar = linked
            sync_status = "synced" if mapping.last_synced_hash == compute_event_hash(event) else "pending"
            if not event.is_read_only and not event.sync_to_google:
                sync_status = "paused"
            output.google_sync = EventGoogleSyncOut(
                status=sync_status,
                calendar_id=calendar.calendar_id,
                connection_status=calendar.connection_status if connection_status == "connected" else connection_status,
                last_synced_at=ensure_utc(mapping.updated_at),
                is_linked=True,
            )
        elif event.sync_to_google and not event.is_read_only:
            output.google_sync = EventGoogleSyncOut(
                status="pending", calendar_id=PRIMARY_CALENDAR,
                connection_status=connection_status, is_linked=False,
            )
        result.append(output)
    return result


@router.get("", response_model=list[EventOut])
def list_events(
    start: datetime | None = None,
    end: datetime | None = None,
    origin: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = (
        db.query(CalendarEvent)
        .options(joinedload(CalendarEvent.subject))
        .filter(CalendarEvent.user_id == user.id, CalendarEvent.deleted_at.is_(None))
    )
    if origin:
        q = q.filter(CalendarEvent.origin == origin)
    if start:
        q = q.filter((CalendarEvent.start_at >= start) | (CalendarEvent.start_date >= start.date()))
    if end:
        q = q.filter((CalendarEvent.start_at <= end) | (CalendarEvent.start_date <= end.date()))

    events = q.order_by(CalendarEvent.start_at.asc().nullslast(), CalendarEvent.start_date.asc().nullslast()).all()
    return _with_google_status(db, user.id, events)


@router.post("", response_model=EventOut, status_code=status.HTTP_201_CREATED)
def create_event(
    payload: EventCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    require_owned_subject(db, user.id, payload.subject_id)
    event = CalendarEvent(
        user_id=user.id,
        origin="uniflow",
        is_read_only=False,
        **{**payload.model_dump(), 'start_at': ensure_utc(payload.start_at), 'end_at': ensure_utc(payload.end_at)},
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return _with_google_status(db, user.id, [event])[0]


@router.patch("/{event_id}", response_model=EventOut)
def update_event(
    event_id: str,
    payload: EventUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    event = (
        db.query(CalendarEvent)
        .filter(CalendarEvent.id == event_id, CalendarEvent.user_id == user.id, CalendarEvent.deleted_at.is_(None))
        .first()
    )
    if not event:
        raise HTTPException(status_code=404, detail="Evento não encontrado.")
    if event.is_read_only:
        raise HTTPException(status_code=403, detail="Este calendário de origem é somente leitura.")
    if event.linked_task_id:
        raise HTTPException(status_code=409, detail="Altere o prazo na tarefa vinculada a este evento.")

    changes = payload.model_dump(exclude_unset=True)
    require_owned_subject(db, user.id, changes.get("subject_id"))
    if any(field in changes and changes[field] is None for field in ("title", "event_type", "all_day", "sync_to_google")):
        raise HTTPException(status_code=422, detail="Os campos obrigatórios do evento não podem ficar vazios.")
    if {"all_day", "start_at", "end_at", "start_date", "end_date"} & changes.keys():
        if changes.get("all_day", event.all_day):
            start = changes.get("start_date", event.start_date)
            end = changes.get("end_date", event.end_date)
            if start is None or (end is not None and end <= start):
                raise HTTPException(status_code=422, detail="Informe um intervalo válido para o evento de dia inteiro.")
            changes.update(start_at=None, end_at=None)
        else:
            start = ensure_utc(changes.get("start_at", event.start_at))
            end = ensure_utc(changes.get("end_at", event.end_at))
            if start is None or (end is not None and end <= start):
                raise HTTPException(status_code=422, detail="O término precisa ser depois do início.")
            changes.update(start_at=start, end_at=end, start_date=None, end_date=None)

    for field, value in changes.items():
        setattr(event, field, value)
    db.commit()
    db.refresh(event)
    return _with_google_status(db, user.id, [event])[0]


@router.delete("/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_event(
    event_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    event = (
        db.query(CalendarEvent)
        .filter(CalendarEvent.id == event_id, CalendarEvent.user_id == user.id, CalendarEvent.deleted_at.is_(None))
        .first()
    )
    if not event:
        raise HTTPException(status_code=404, detail="Evento não encontrado.")
    if event.is_read_only:
        raise HTTPException(status_code=403, detail="Eventos importados de ICS são somente leitura.")

    # Tombstone lógico para propagar exclusão ao Google Calendar no próximo sync
    event.deleted_at = utcnow()
    db.commit()
