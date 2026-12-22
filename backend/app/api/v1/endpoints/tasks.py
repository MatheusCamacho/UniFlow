from datetime import datetime
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload
from zoneinfo import ZoneInfo

from app.activity import record_activity
from app.api.deps import get_current_user, require_owned_subject
from app.automation.reminders import schedule_changed_reminders
from app.db.base import ensure_utc, utcnow
from app.db.session import get_db
from app.models.entities import CalendarEvent, OPEN_TASK_STATUSES, Task, User
from app.schemas.dto import OverdueTaskResolution, TaskCreate, TaskOut, TaskUpdate

router = APIRouter(prefix="/tasks", tags=["Tarefas"])


def _sync_linked_event_for_task(db: Session, task: Task) -> None:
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


@router.get("", response_model=list[TaskOut])
def list_tasks(
    status_filter: str | None = None,
    priority: str | None = None,
    subject_id: str | None = None,
    deleted: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = (
        db.query(Task)
        .options(joinedload(Task.subject))
        .filter(Task.user_id == user.id, Task.deleted_at.is_not(None) if deleted else Task.deleted_at.is_(None))
    )
    if status_filter:
        q = q.filter(Task.status == status_filter)
    if priority:
        q = q.filter(Task.priority == priority)
    if subject_id:
        q = q.filter(Task.subject_id == subject_id)
    return q.order_by(Task.due_at.asc().nullslast(), Task.created_at.desc()).all()


@router.post("", response_model=TaskOut, status_code=status.HTTP_201_CREATED)
def create_task(
    payload: TaskCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    background: BackgroundTasks = None,
):
    data = payload.model_dump()
    require_owned_subject(db, user.id, payload.subject_id)
    data['due_at'] = ensure_utc(data.get('due_at'))
    task = Task(user_id=user.id, **data)
    if task.status == "completed":
        task.completed_at = utcnow()
    db.add(task)
    db.flush()
    _sync_linked_event_for_task(db, task)
    record_activity(db, user.id, "task", task, "created")
    db.commit()
    db.refresh(task)
    schedule_changed_reminders(background, [task])
    return task


def _locked_task(db: Session, user: User, task_id: str) -> Task:
    task = (
        db.query(Task)
        .options(joinedload(Task.subject))
        .filter(Task.id == task_id, Task.user_id == user.id, Task.deleted_at.is_(None))
        .with_for_update(of=Task)
        .first()
    )
    if not task:
        raise HTTPException(404, "Tarefa não encontrada.")
    return task


def _apply_task_update(db: Session, user: User, task: Task, updates: dict) -> Task:
    if any(updates.get(field, True) is None for field in ("title", "status", "priority", "sync_due_to_google")):
        raise HTTPException(422, "Os campos obrigatórios da tarefa não podem ficar vazios.")
    old_status = task.status
    old_due = ensure_utc(task.due_at)
    require_owned_subject(db, user.id, updates.get("subject_id"))
    if "due_at" in updates:
        updates["due_at"] = ensure_utc(updates["due_at"])
    for field, value in updates.items():
        setattr(task, field, value)

    new_due = ensure_utc(task.due_at)
    if task.status != old_status:
        task.completed_at = utcnow() if task.status == "completed" else None

    _sync_linked_event_for_task(db, task)
    if old_due != new_due:
        def local_due(value: datetime | None) -> str:
            return value.astimezone(ZoneInfo(user.timezone)).strftime("%d/%m/%Y %H:%M") if value else "Sem prazo"

        record_activity(db, user.id, "task", task, "rescheduled", f"{local_due(old_due)} → {local_due(new_due)}")
    if task.status != old_status and task.status not in OPEN_TASK_STATUSES:
        late = task.completed_at and new_due and task.completed_at > new_due
        record_activity(db, user.id, "task", task, task.status, "Feita com atraso." if late else None)
    elif old_due == new_due and updates:
        record_activity(db, user.id, "task", task, "updated")
    db.commit()
    db.refresh(task)
    return task


@router.patch("/{task_id}", response_model=TaskOut)
def update_task(
    task_id: str,
    payload: TaskUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    background: BackgroundTasks = None,
):
    changes = payload.model_dump(exclude_unset=True)
    task = _apply_task_update(db, user, _locked_task(db, user, task_id), changes)
    if {"due_at", "reminder_minutes", "status"} & changes.keys():
        schedule_changed_reminders(background, [task])
    return task


@router.post("/{task_id}/resolve-overdue", response_model=TaskOut)
def resolve_overdue_task(
    task_id: str, payload: OverdueTaskResolution,
    user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    task = _locked_task(db, user, task_id)
    due = ensure_utc(task.due_at)
    if task.status not in OPEN_TASK_STATUSES or due is None or due >= utcnow() or due != ensure_utc(payload.expected_due_at):
        raise HTTPException(409, "A tarefa foi atualizada. Confira a lista de atrasadas.")
    return _apply_task_update(db, user, task, {"status": payload.status})


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(
    task_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    task = db.query(Task).filter_by(id=task_id, user_id=user.id, deleted_at=None).with_for_update(of=Task).first()
    if not task:
        raise HTTPException(status_code=404, detail="Tarefa não encontrada.")

    task.deleted_at = utcnow()
    _sync_linked_event_for_task(db, task)
    record_activity(db, user.id, "task", task, "deleted")
    db.commit()


@router.post("/{task_id}/restore", response_model=TaskOut)
def restore_task(task_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db),
                 background: BackgroundTasks = None):
    task = db.query(Task).filter_by(id=task_id, user_id=user.id).with_for_update(of=Task).first()
    if not task:
        raise HTTPException(404, "Tarefa não encontrada.")
    if task.deleted_at is not None:
        task.deleted_at = None
        _sync_linked_event_for_task(db, task)
        record_activity(db, user.id, "task", task, "restored")
        db.commit()
        schedule_changed_reminders(background, [task])
    return task
