from datetime import datetime, timedelta
import logging
from math import ceil
import os
from typing import Iterable

from fastapi import BackgroundTasks

from app.db.base import ensure_utc, utcnow
from app.db.session import SessionLocal
from app.models.entities import CalendarEvent, OPEN_TASK_STATUSES, Task

TOPIC = "uniflow-reminders"
LOOKAHEAD = timedelta(minutes=35)
logger = logging.getLogger("uniflow.reminders")


def reminder_times(item: Task | CalendarEvent) -> tuple[datetime, ...]:
    if item.deleted_at is not None:
        return ()
    if isinstance(item, Task):
        deadline = ensure_utc(item.due_at)
        if deadline is None or item.status not in OPEN_TASK_STATUSES:
            return ()
        offsets = (1440, 120) if item.reminder_minutes is None else (item.reminder_minutes,)
        return tuple(deadline - timedelta(minutes=offset) for offset in offsets)
    start = ensure_utc(item.start_at)
    if start is None or item.all_day or item.linked_task_id is not None:
        return ()
    return (start - timedelta(minutes=item.reminder_minutes),)


def reminder_wakes(items: Iterable[Task | CalendarEvent], now: datetime) -> set[tuple[str, str, str, datetime]]:
    until = now + LOOKAHEAD
    return {
        (item.user_id, "task" if isinstance(item, Task) else "event", item.id, at)
        for item in items
        for at in reminder_times(item)
        if now <= at <= until
    }


def _publish(wakes: set[tuple[str, str, str, datetime]]) -> None:
    from vercel.queue.sync import QueueClient

    queue = QueueClient(timeout=4)
    count = 0
    for user_id, kind, item_id, at in sorted(wakes, key=lambda wake: wake[3]):
        try:
            queue.send(
                TOPIC, {"user_id": user_id, "kind": kind, "item_id": item_id, "at": at.isoformat()},
                delay=max(0, ceil((at - utcnow()).total_seconds())), retention=3600,
                idempotency_key=f"{kind}:{item_id}:{at.isoformat()}",
            )
            count += 1
        except Exception as error:
            logger.warning("A fila não aceitou o agendamento do lembrete (%s).", type(error).__name__)
    if count:
        logger.info("Fila de lembretes aceitou %d agendamento(s).", count)


def schedule_changed_reminders(background: BackgroundTasks | None, items: Iterable[Task | CalendarEvent]) -> None:
    if background is not None and os.getenv("VERCEL_ENV") == "production":
        wakes = reminder_wakes(items, utcnow())
        if wakes:
            background.add_task(_publish, wakes)


def schedule_upcoming_reminders() -> None:
    if os.getenv("VERCEL_ENV") != "production":
        return
    now = utcnow()
    with SessionLocal() as db:
        tasks = db.query(Task).filter(
            Task.deleted_at.is_(None), Task.status.in_(OPEN_TASK_STATUSES),
            Task.due_at.between(now, now + LOOKAHEAD + timedelta(days=7)),
        ).all()
        events = db.query(CalendarEvent).filter(
            CalendarEvent.deleted_at.is_(None), CalendarEvent.all_day.is_(False),
            CalendarEvent.linked_task_id.is_(None),
            CalendarEvent.start_at.between(now, now + LOOKAHEAD + timedelta(days=1)),
        ).all()
        wakes = reminder_wakes([*tasks, *events], now)
    if wakes:
        _publish(wakes)
