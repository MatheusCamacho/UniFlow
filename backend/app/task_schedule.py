from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.db.base import ensure_utc, utcnow
from app.models.entities import CalendarEvent, DailyTaskSeries, OPEN_TASK_STATUSES, Task, User

LOOKAHEAD = timedelta(days=8)
MAX_OCCURRENCES_PER_RUN = 31
TEMPLATE_FIELDS = ("title", "description", "priority", "estimated_minutes", "reminder_minutes", "sync_due_to_google")


def sync_linked_event_for_task(db: Session, task: Task) -> None:
    """Mantém a marca de prazo local das tarefas abertas."""
    existing = (
        db.query(CalendarEvent)
        .filter(CalendarEvent.linked_task_id == task.id, CalendarEvent.user_id == task.user_id)
        .first()
    )

    if task.deleted_at is not None or task.status not in OPEN_TASK_STATUSES or not task.due_at:
        if existing and existing.deleted_at is None:
            existing.deleted_at = utcnow()
        return

    due_utc = ensure_utc(task.due_at)
    owner = db.get(User, task.user_id)
    timezone = owner.timezone if owner else "America/Sao_Paulo"
    title = f"[Entrega] {task.title}"[:200]

    if existing:
        existing.title = title
        existing.description = task.description
        existing.subject_id = task.subject_id
        existing.start_at = due_utc
        existing.end_at = None
        existing.timezone = timezone
        existing.sync_to_google = task.sync_due_to_google
        existing.deleted_at = None
    else:
        db.add(
            CalendarEvent(
                user_id=task.user_id,
                subject_id=task.subject_id,
                linked_task_id=task.id,
                title=title,
                description=task.description,
                event_type="assignment",
                all_day=False,
                start_at=due_utc,
                timezone=timezone,
                origin="task",
                sync_to_google=task.sync_due_to_google,
                is_read_only=False,
            )
        )


def extend_daily_series(db: Session, series: DailyTaskSeries, through: date) -> list[Task]:
    first_day = series.next_day
    if first_day > through:
        return []
    days = min((through - first_day).days + 1, MAX_OCCURRENCES_PER_RUN)
    # Reserve the dates in the same transaction that writes their occurrences.
    reserved = db.execute(
        update(DailyTaskSeries)
        .where(DailyTaskSeries.id == series.id, DailyTaskSeries.next_day == first_day, DailyTaskSeries.stopped_at.is_(None))
        .values(next_day=first_day + timedelta(days=days))
        .execution_options(synchronize_session=False)
    )
    if not reserved.rowcount:
        return []

    zone = ZoneInfo(series.timezone)
    wall_clock = ensure_utc(series.starts_at).astimezone(zone).time()
    tasks = [
        Task(
            user_id=series.user_id, subject_id=series.subject_id, daily_series_id=series.id,
            due_at=ensure_utc(datetime.combine(first_day + timedelta(days=index), wall_clock, zone)),
            **series.template,
        )
        for index in range(days)
    ]
    db.add_all(tasks)
    db.flush()
    for task in tasks:
        sync_linked_event_for_task(db, task)
    return tasks


def start_daily_series(db: Session, task: Task, timezone: str, now: datetime) -> list[Task]:
    zone = ZoneInfo(timezone)
    first_day = ensure_utc(task.due_at).astimezone(zone).date()
    series = DailyTaskSeries(
        user_id=task.user_id, subject_id=task.subject_id, timezone=timezone,
        starts_at=task.due_at, next_day=first_day + timedelta(days=1),
        template={field: getattr(task, field) for field in TEMPLATE_FIELDS},
    )
    task.daily_series = series
    db.flush()
    through = max(first_day + timedelta(days=7), (now.astimezone(zone) + LOOKAHEAD).date())
    return extend_daily_series(db, series, through)


def materialize_daily_tasks(db: Session, now: datetime) -> None:
    # Include candidate dates for time zones ahead of UTC.
    latest = (now + LOOKAHEAD).date() + timedelta(days=1)
    series_list = (
        db.query(DailyTaskSeries)
        .join(User, DailyTaskSeries.user_id == User.id)
        .filter(User.is_active.is_(True), DailyTaskSeries.stopped_at.is_(None), DailyTaskSeries.next_day <= latest)
        .order_by(DailyTaskSeries.id)
        .all()
    )
    for series in series_list:
        through = (now.astimezone(ZoneInfo(series.timezone)) + LOOKAHEAD).date()
        extend_daily_series(db, series, through)
    db.commit()


