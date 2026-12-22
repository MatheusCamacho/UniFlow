from datetime import datetime, timedelta
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session, joinedload

from app.activity import record_activity
from app.api.deps import get_current_user, require_owned_subject
from app.automation.reminders import schedule_changed_reminders
from app.db.base import ensure_utc, new_uuid, utcnow
from app.db.session import get_db
from app.integrations.google_calendar import PRIMARY_CALENDAR, compute_event_hash, google_connection
from app.models.entities import CalendarConnection, CalendarEvent, CalendarSource, ExternalEventMapping, Task, User
from app.schemas.dto import EventCreate, EventGoogleSyncOut, EventOut, EventUpdate

router = APIRouter(prefix="/events", tags=["Calendário"])
SeriesScope = Literal["one", "following", "all"]
SCHEDULE_FIELDS = {"all_day", "start_at", "end_at", "start_date", "end_date"}
REPEAT_DAYS = {"daily": 1, "weekly": 7, "biweekly": 14}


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
    ics_ids = [event.id for event in events if event.origin == "ics"]
    source_names = dict(db.query(ExternalEventMapping.calendar_event_id, CalendarSource.name)
                        .join(CalendarSource, CalendarSource.id == ExternalEventMapping.calendar_source_id)
                        .filter(CalendarSource.user_id == user_id, ExternalEventMapping.calendar_event_id.in_(ics_ids)).all()) if ics_ids else {}
    task_ids = [event.linked_task_id for event in events if event.linked_task_id]
    estimates = dict(db.query(Task.id, Task.estimated_minutes).filter(
        Task.user_id == user_id, Task.id.in_(task_ids),
    ).all()) if task_ids else {}
    result = []
    for event in events:
        output = EventOut.model_validate(event)
        output.source_name = source_names.get(event.id)
        output.task_estimated_minutes = estimates.get(event.linked_task_id)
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
    deleted: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = (
        db.query(CalendarEvent)
        .options(joinedload(CalendarEvent.subject))
        .filter(CalendarEvent.user_id == user.id, CalendarEvent.deleted_at.is_not(None) if deleted else CalendarEvent.deleted_at.is_(None))
    )
    if origin:
        q = q.filter(CalendarEvent.origin == origin)
    if start:
        q = q.filter(or_(
            CalendarEvent.end_at > ensure_utc(start),
            and_(CalendarEvent.end_at.is_(None), CalendarEvent.start_at >= ensure_utc(start)),
            CalendarEvent.end_date > start.date(),
            and_(CalendarEvent.end_date.is_(None), CalendarEvent.start_date >= start.date()),
        ))
    if end:
        q = q.filter(or_(CalendarEvent.start_at <= ensure_utc(end), CalendarEvent.start_date <= end.date()))

    events = q.order_by(CalendarEvent.start_at.asc().nullslast(), CalendarEvent.start_date.asc().nullslast()).all()
    return _with_google_status(db, user.id, events)


def _checked_zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "America/Sao_Paulo")
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Informe um fuso horário válido.") from None


def _event_schedule(values: dict, current: CalendarEvent | None = None) -> dict:
    def read(field: str):
        return values.get(field, getattr(current, field, None))

    if read("all_day"):
        start, end = read("start_date"), read("end_date")
        if start is None or (end is not None and end <= start):
            raise HTTPException(422, "Informe um intervalo válido para o evento de dia inteiro.")
        return dict(all_day=True, start_date=start, end_date=end, start_at=None, end_at=None)
    start, end = ensure_utc(read("start_at")), ensure_utc(read("end_at"))
    if start is None or (end is not None and end <= start):
        raise HTTPException(422, "Informe um início válido e um término posterior ao início.")
    return dict(all_day=False, start_at=start, end_at=end, start_date=None, end_date=None)


def _shift_schedule(schedule: dict, days: int, zone: ZoneInfo) -> dict:
    if not days:
        return schedule
    shifted = dict(schedule)
    offset = timedelta(days=days)
    for field in ("start_date", "end_date", "start_at", "end_at"):
        value = schedule.get(field)
        if value is not None:
            shifted[field] = ensure_utc(value.astimezone(zone) + offset) if isinstance(value, datetime) else value + offset
    if shifted["end_at"] and shifted["end_at"] <= shifted["start_at"]:
        shifted["end_at"] = shifted["start_at"] + (schedule["end_at"] - schedule["start_at"])
    return shifted


def _day_of(event: CalendarEvent, zone: ZoneInfo):
    return event.start_date if event.all_day else ensure_utc(event.start_at).astimezone(zone).date()


def _editable(event: CalendarEvent) -> None:
    if event.is_read_only:
        raise HTTPException(403, "Este calendário de origem é somente leitura.")
    if event.linked_task_id:
        raise HTTPException(409, "Gerencie o prazo pela tarefa vinculada a este evento.")


def _members(db: Session, event: CalendarEvent, scope: SeriesScope, *, restoring: bool = False) -> list[CalendarEvent]:
    if scope == "one" or not event.series_id:
        return [event]
    query = db.query(CalendarEvent).filter_by(user_id=event.user_id, series_id=event.series_id)
    if scope == "following":
        query = query.filter(CalendarEvent.series_index >= event.series_index)
    query = query.filter(CalendarEvent.deleted_at == event.deleted_at if restoring else CalendarEvent.deleted_at.is_(None))
    return query.order_by(CalendarEvent.series_index).all()


@router.post("", response_model=EventOut, status_code=status.HTTP_201_CREATED)
def create_event(
    payload: EventCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    background: BackgroundTasks = None,
):
    require_owned_subject(db, user.id, payload.subject_id)
    zone = _checked_zone(payload.timezone)
    values = payload.model_dump(exclude={"repeat_every", "repeat_count"})
    schedule = _event_schedule(values)
    fields = {key: value for key, value in values.items() if key not in SCHEDULE_FIELDS}
    if payload.repeat_count > 1 and not payload.repeat_every:
        raise HTTPException(422, "Escolha a frequência da repetição.")
    series_id = new_uuid() if payload.repeat_count > 1 else None
    events = [CalendarEvent(
        user_id=user.id, origin="uniflow", is_read_only=False, series_id=series_id,
        series_index=index if series_id else None, **fields,
        **_shift_schedule(schedule, index * REPEAT_DAYS.get(payload.repeat_every, 0), zone),
    ) for index in range(payload.repeat_count)]
    db.add_all(events)
    db.flush()
    event = events[0]
    record_activity(db, user.id, "event", event, "created", f"{len(events)} ocorrências" if series_id else None)
    db.commit()
    db.refresh(event)
    schedule_changed_reminders(background, events)
    return _with_google_status(db, user.id, [event])[0]


@router.patch("/{event_id}", response_model=EventOut)
def update_event(
    event_id: str,
    payload: EventUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    scope: SeriesScope = "one",
    background: BackgroundTasks = None,
):
    event = (
        db.query(CalendarEvent)
        .filter(CalendarEvent.id == event_id, CalendarEvent.user_id == user.id, CalendarEvent.deleted_at.is_(None))
        .first()
    )
    if not event:
        raise HTTPException(status_code=404, detail="Evento não encontrado.")
    _editable(event)

    changes = payload.model_dump(exclude_unset=True)
    require_owned_subject(db, user.id, changes.get("subject_id"))
    if any(field in changes and changes[field] is None for field in ("title", "event_type", "all_day", "sync_to_google", "timezone", "reminder_minutes")):
        raise HTTPException(status_code=422, detail="Os campos obrigatórios do evento não podem ficar vazios.")
    zone = _checked_zone(changes.get("timezone", event.timezone))
    rows = _members(db, event, scope)
    schedule = _event_schedule(changes, event) if SCHEDULE_FIELDS & changes.keys() else None
    previous_day = _day_of(event, zone) if schedule and (event.start_date or event.start_at) else None
    fields = {key: value for key, value in changes.items() if key not in SCHEDULE_FIELDS}
    for member in rows:
        for field, value in fields.items():
            setattr(member, field, value)
        if schedule:
            offset = (_day_of(member, zone) - previous_day).days if previous_day and member is not event else 0
            for field, value in _shift_schedule(schedule, offset, zone).items():
                setattr(member, field, value)
    if changes:
        record_activity(db, user.id, "event", event, "updated", f"{len(rows)} ocorrências" if len(rows) > 1 else None)
    db.commit()
    db.refresh(event)
    if schedule is not None or "reminder_minutes" in changes:
        schedule_changed_reminders(background, rows)
    return _with_google_status(db, user.id, [event])[0]


@router.patch("/{event_id}/subject", response_model=EventOut)
def assign_subject(event_id: str, payload: EventUpdate, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    event = db.query(CalendarEvent).filter_by(id=event_id, user_id=user.id, deleted_at=None).first()
    if not event:
        raise HTTPException(404, "Evento não encontrado.")
    if not event.is_read_only or event.linked_task_id or payload.model_fields_set != {"subject_id"}:
        raise HTTPException(422, "Esta ação vincula uma disciplina a um evento importado.")
    require_owned_subject(db, user.id, payload.subject_id)
    if event.subject_id != payload.subject_id:
        event.subject_id = payload.subject_id
        record_activity(db, user.id, "event", event, "updated", "Disciplina da agenda atualizada.")
        db.commit()
    return _with_google_status(db, user.id, [event])[0]


@router.delete("/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_event(
    event_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    scope: SeriesScope = "one",
):
    event = (
        db.query(CalendarEvent)
        .filter(CalendarEvent.id == event_id, CalendarEvent.user_id == user.id, CalendarEvent.deleted_at.is_(None))
        .first()
    )
    if not event:
        raise HTTPException(status_code=404, detail="Evento não encontrado.")
    _editable(event)
    rows = _members(db, event, scope)
    removed_at = utcnow()
    for member in rows:
        member.deleted_at = removed_at
    record_activity(db, user.id, "event", event, "deleted", f"{len(rows)} ocorrências" if len(rows) > 1 else None)
    db.commit()


@router.post("/{event_id}/restore", response_model=EventOut)
def restore_event(event_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db),
                  scope: SeriesScope = "one", background: BackgroundTasks = None):
    event = db.query(CalendarEvent).filter_by(id=event_id, user_id=user.id).first()
    if not event:
        raise HTTPException(404, "Evento não encontrado.")
    _editable(event)
    if event.deleted_at is not None:
        rows = _members(db, event, scope, restoring=True)
        for member in rows:
            member.deleted_at = None
        record_activity(db, user.id, "event", event, "restored", f"{len(rows)} ocorrências" if len(rows) > 1 else None)
        db.commit()
        schedule_changed_reminders(background, rows)
    return _with_google_status(db, user.id, [event])[0]
