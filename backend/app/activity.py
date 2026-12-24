from datetime import datetime
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models.entities import ActivityEntry, Subject, Task


def record_activity(db: Session, user_id: str, kind: str, item, action: str, detail: str | None = None) -> None:
    title = item.name if kind == "subject" else item.title
    if kind == "subject":
        institution = item.institution
    else:
        subject = db.get(Subject, item.subject_id) if item.subject_id else None
        institution = subject.institution if subject else None
    db.add(ActivityEntry(
        user_id=user_id, kind=kind, item_id=item.id, title=title, action=action, detail=detail,
        institution=institution, note=item.description,
    ))


def record_task_reschedule(
    db: Session, task: Task, old_due: datetime | None, new_due: datetime | None, timezone: str,
) -> None:
    zone = ZoneInfo(timezone)

    def local_due(value: datetime | None) -> str:
        return value.astimezone(zone).strftime("%d/%m/%Y %H:%M") if value else "Sem prazo"

    record_activity(db, task.user_id, "task", task, "rescheduled", f"{local_due(old_due)} → {local_due(new_due)}")
