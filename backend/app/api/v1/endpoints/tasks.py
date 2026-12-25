from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy import update
from sqlalchemy.orm import Session, joinedload

from app.activity import record_activity, record_task_reschedule
from app.api.deps import get_current_user, require_owned_subject
from app.automation.reminders import schedule_changed_reminders
from app.db.base import ensure_utc, utcnow
from app.db.session import get_db
from app.models.entities import DailyTaskSeries, OPEN_TASK_STATUSES, Task, User
from app.schemas.dto import OverdueTaskResolution, TaskCreate, TaskOut, TaskUpdate
from app.task_schedule import start_daily_series, sync_linked_event_for_task

router = APIRouter(prefix="/tasks", tags=["Tarefas"])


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
    if payload.repeat_daily and (not payload.due_at or payload.status not in OPEN_TASK_STATUSES):
        raise HTTPException(422, "Para repetir todo dia, informe a data e o horário de uma tarefa em aberto.")
    data = payload.model_dump(exclude={"repeat_daily"})
    require_owned_subject(db, user.id, payload.subject_id)
    data['due_at'] = ensure_utc(data.get('due_at'))
    task = Task(user_id=user.id, **data)
    if task.status == "completed":
        task.completed_at = utcnow()
    db.add(task)
    db.flush()
    sync_linked_event_for_task(db, task)
    occurrences = start_daily_series(db, task, user.timezone, utcnow()) if payload.repeat_daily else []
    record_activity(db, user.id, "task", task, "created")
    db.commit()
    db.refresh(task)
    schedule_changed_reminders(background, [task, *occurrences])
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

    sync_linked_event_for_task(db, task)
    if old_due != new_due:
        record_task_reschedule(db, task, old_due, new_due, user.timezone)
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


@router.post("/{task_id}/stop-repeating", status_code=status.HTTP_204_NO_CONTENT)
def stop_repeating_task(task_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    task = db.query(Task).filter_by(id=task_id, user_id=user.id, deleted_at=None).first()
    if not task or not task.daily_series_id:
        raise HTTPException(404, "Repetição diária não encontrada.")

    now = utcnow()
    stopped = db.execute(
        update(DailyTaskSeries)
        .where(DailyTaskSeries.id == task.daily_series_id, DailyTaskSeries.user_id == user.id, DailyTaskSeries.stopped_at.is_(None))
        .values(stopped_at=now)
    )
    if stopped.rowcount:
        future_tasks = (
            db.query(Task)
            .filter(
                Task.daily_series_id == task.daily_series_id, Task.user_id == user.id,
                Task.id != task.id, Task.deleted_at.is_(None), Task.status.in_(OPEN_TASK_STATUSES), Task.due_at > now,
            )
            .order_by(Task.id)
            .with_for_update()
            .all()
        )
        for future in future_tasks:
            future.deleted_at = now
            sync_linked_event_for_task(db, future)
        record_activity(db, user.id, "task", task, "updated", "Repetição diária encerrada.")
    db.commit()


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
    sync_linked_event_for_task(db, task)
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
        sync_linked_event_for_task(db, task)
        record_activity(db, user.id, "task", task, "restored")
        db.commit()
        schedule_changed_reminders(background, [task])
    return task
