import csv
import io
import json
from itertools import islice
from datetime import date, datetime, time, timedelta
from typing import Literal
from unicodedata import category, normalize
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from icalendar import Calendar, Event, Todo
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.base import ensure_utc, utcnow
from app.db.session import get_db
from app.models.entities import ActivityEntry, CalendarEvent, Subject, Task, User
from app.schemas.dto import EventOut, SubjectOut, TaskOut

router = APIRouter(prefix="/history", tags=["Histórico"])


def _search_text(value: str) -> str:
    return "".join(char for char in normalize("NFD", value.casefold()) if category(char) != "Mn")


@router.get("")
def activity(
    start: date | None = None,
    end: date | None = None,
    before: datetime | None = None,
    before_id: str | None = None,
    q: str = Query(default="", max_length=200),
    kind: Literal["task", "event", "subject"] | None = None,
    institution: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    zone = ZoneInfo(user.timezone)
    query = db.query(ActivityEntry).filter_by(user_id=user.id)
    if start and start != date.min:
        query = query.filter(ActivityEntry.created_at >= ensure_utc(datetime.combine(start, time.min, tzinfo=zone)))
    if end and end != date.max:
        query = query.filter(ActivityEntry.created_at < ensure_utc(datetime.combine(end + timedelta(days=1), time.min, tzinfo=zone)))
    if before:
        cutoff = ensure_utc(before)
        earlier = ActivityEntry.created_at < cutoff
        if before_id:
            earlier = or_(earlier, and_(ActivityEntry.created_at == cutoff, ActivityEntry.id < before_id))
        query = query.filter(earlier)
    if kind:
        query = query.filter_by(kind=kind)
    if institution:
        query = query.filter_by(institution=institution)
    query = query.order_by(ActivityEntry.created_at.desc(), ActivityEntry.id.desc())
    words = _search_text(q).split()

    def matches(row: ActivityEntry) -> bool:
        value = _search_text(" ".join(filter(None, (row.title, row.note, row.detail, row.institution))))
        return all(word in value for word in words)

    rows = islice(filter(matches, query.yield_per(100)), 200) if words else query.limit(200)
    keys = ("id", "kind", "item_id", "title", "action", "detail", "institution", "note")
    return [{**{key: getattr(row, key) for key in keys}, "created_at": ensure_utc(row.created_at)} for row in rows]


def _csv_cell(value):
    if isinstance(value, str) and value.lstrip()[:1] in {"=", "+", "-", "@"}:
        return "'" + value
    return value


@router.get("/export/{file_format}")
def export_data(file_format: Literal["json", "csv", "ics"], user: User = Depends(get_current_user),
                db: Session = Depends(get_db)):
    subjects = db.query(Subject).filter_by(user_id=user.id).all()
    tasks = db.query(Task).filter_by(user_id=user.id).all()
    events = db.query(CalendarEvent).filter_by(user_id=user.id).all()
    headers = {"Content-Disposition": f'attachment; filename="uniflow.{file_format}"'}
    if file_format == "ics":
        calendar = Calendar()
        calendar.add("prodid", "-//UniFlow//Exportação//PT")
        calendar.add("version", "2.0")
        for event in events:
            start = event.start_date if event.all_day else ensure_utc(event.start_at)
            if event.deleted_at or event.linked_task_id or not start:
                continue
            component = Event()
            component.add("uid", f"{event.id}@uniflow")
            component.add("dtstamp", ensure_utc(event.updated_at) or utcnow())
            component.add("summary", event.title)
            component.add("dtstart", start)
            end = event.end_date if event.all_day else ensure_utc(event.end_at)
            if end:
                component.add("dtend", end)
            if event.location:
                component.add("location", event.location)
            if event.description:
                component.add("description", event.description)
            calendar.add_component(component)
        for task in tasks:
            if task.deleted_at:
                continue
            component = Todo()
            component.add("uid", f"{task.id}@uniflow")
            component.add("dtstamp", ensure_utc(task.updated_at) or utcnow())
            component.add("summary", task.title)
            component.add("status", {"pending": "NEEDS-ACTION", "in_progress": "IN-PROCESS", "completed": "COMPLETED",
                                     "cancelled": "CANCELLED", "deadline_closed": "CANCELLED"}[task.status])
            if task.due_at:
                component.add("due", ensure_utc(task.due_at))
            if task.description:
                component.add("description", task.description)
            if task.completed_at:
                component.add("completed", ensure_utc(task.completed_at))
            calendar.add_component(component)
        return Response(calendar.to_ical(), media_type="text/calendar", headers=headers)

    models = {
        "subjects": [SubjectOut.model_validate(item).model_dump(mode="json") for item in subjects],
        "tasks": [TaskOut.model_validate(item).model_dump(mode="json", exclude={"subject"}) for item in tasks],
        "events": [EventOut.model_validate(item).model_dump(mode="json", exclude={"subject", "google_sync"})
                   for item in events if not item.linked_task_id],
    }
    if file_format == "json":
        models["activity"] = [
            {**{key: getattr(row, key) for key in ("id", "kind", "item_id", "title", "action", "detail", "institution", "note")},
         "created_at": ensure_utc(row.created_at)}
            for row in db.query(ActivityEntry).filter_by(user_id=user.id).order_by(ActivityEntry.created_at)
        ]
        return Response(json.dumps(models, ensure_ascii=False, default=str), media_type="application/json", headers=headers)

    stream = io.StringIO()
    writer = csv.writer(stream)
    writer.writerow(["Tipo", "ID", "Título", "Instituição", "Disciplina", "Local", "Observações", "Prazo ou início", "Fim", "Estado", "Atualizado", "Excluído"])
    by_subject = {subject.id: subject for subject in subjects}
    for group, items in models.items():
        for item in items:
            subject = by_subject.get(item["id"] if group == "subjects" else item.get("subject_id"))
            writer.writerow(map(_csv_cell, [
                group, item["id"], item.get("title") or item.get("name"), subject.institution if subject else None,
                subject.name if subject else None, item.get("location"), item.get("description"),
                item.get("due_at") or item.get("start_at") or item.get("start_date"), item.get("end_at") or item.get("end_date"),
                item.get("status") or item.get("event_type") or ("Arquivada" if item.get("is_archived") else ""),
                item.get("updated_at"), item.get("deleted_at"),
            ]))
    return Response("\ufeff" + stream.getvalue(), media_type="text/csv", headers=headers)
