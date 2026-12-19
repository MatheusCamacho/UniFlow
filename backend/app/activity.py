from sqlalchemy.orm import Session

from app.models.entities import ActivityEntry, Subject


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
