from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.activity import record_activity
from app.api.deps import get_current_user
from app.db.session import get_db
from app.models.entities import Subject, User
from app.schemas.dto import SubjectCreate, SubjectOut, SubjectUpdate

router = APIRouter(prefix="/subjects", tags=["Disciplinas"])


@router.get("", response_model=list[SubjectOut])
def list_subjects(
    include_archived: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(Subject).filter(Subject.user_id == user.id)
    if not include_archived:
        q = q.filter(Subject.is_archived.is_(False))
    return q.order_by(Subject.institution.asc().nullslast(), Subject.name.asc()).all()


@router.post("", response_model=SubjectOut, status_code=status.HTTP_201_CREATED)
def create_subject(
    payload: SubjectCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    subject = Subject(user_id=user.id, **payload.model_dump())
    db.add(subject)
    db.flush()
    record_activity(db, user.id, "subject", subject, "created")
    db.commit()
    db.refresh(subject)
    return subject


@router.patch("/{subject_id}", response_model=SubjectOut)
def update_subject(
    subject_id: str,
    payload: SubjectUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    subject = db.query(Subject).filter(Subject.id == subject_id, Subject.user_id == user.id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Disciplina não encontrada.")

    changes = payload.model_dump(exclude_unset=True)
    if any(changes.get(field, True) is None for field in ("name", "color", "is_archived")):
        raise HTTPException(422, "Nome, cor e situação da disciplina precisam estar preenchidos.")
    previous_archive = subject.is_archived
    for field, value in changes.items():
        setattr(subject, field, value)
    if changes:
        action = ("archived" if subject.is_archived else "restored") if previous_archive != subject.is_archived else "updated"
        record_activity(db, user.id, "subject", subject, action)
    db.commit()
    db.refresh(subject)
    return subject


@router.delete("/{subject_id}", status_code=status.HTTP_204_NO_CONTENT)
def archive_subject(
    subject_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    subject = db.query(Subject).filter(Subject.id == subject_id, Subject.user_id == user.id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Disciplina não encontrada.")
    if not subject.is_archived:
        subject.is_archived = True
        record_activity(db, user.id, "subject", subject, "archived")
        db.commit()
