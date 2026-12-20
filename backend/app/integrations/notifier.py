from datetime import timedelta, timezone
import logging
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.base import ensure_utc, utcnow
from app.integrations.http_client import request_with_retry
from app.integrations.web_push import devices_for_user, push_configured, queue_push
from app.models.entities import CalendarEvent, Notification, SyncRun, Task, User

logger = logging.getLogger("uniflow.notifier")


def _send_external_webhook(title: str, body: str) -> bool:
    """Envia alerta formatado para Webhook externo (Discord/Slack/Telegram bridge) se configurado."""
    settings = get_settings()
    webhook_url = settings.alert_webhook_url.strip()
    if not webhook_url:
        return False

    try:
        payload = {"content": f"**[UniFlow] {title}**\n{body}"}
        resp = request_with_retry("POST", webhook_url, json_body=payload, max_attempts=2)
        return 200 <= resp.status_code < 300
    except Exception as exc:
        logger.warning("Não foi possível enviar webhook de alerta: %s", exc)
        return False


def evaluate_deadlines_and_notify(
    db: Session, user_id: str, trigger: str = "scheduled"
) -> SyncRun:
    """
    Analisa tarefas pendentes/em andamento e aplica regras condicionais de alerta:
    - Tarefa atrasada (1 alerta por dia por tarefa)
    - Prazo em até 2 horas (urgente)
    - Prazo em até 24 horas (lembrete preventivo)
    Deduplicação garantida por deduplication_key única no banco.
    """
    run = SyncRun(user_id=user_id, provider="notifications", trigger=trigger, status="running")
    db.add(run)
    db.commit()
    db.refresh(run)

    try:
        now = utcnow()
        user = db.get(User, user_id)
        try:
            zone = ZoneInfo(user.timezone) if user else timezone.utc
        except (ValueError, ZoneInfoNotFoundError):
            zone = timezone.utc
        today_key = now.astimezone(zone).date().isoformat()
        settings = get_settings()
        webhook_owner = bool(settings.alert_webhook_url.strip()) and db.query(User.id).filter_by(
            id=user_id, email=settings.admin_email.strip().lower(),
        ).first() is not None

        devices = devices_for_user(db, user_id).all() if push_configured() else []

        tasks = (
            db.query(Task)
            .filter(
                Task.user_id == user_id,
                Task.deleted_at.is_(None),
                Task.status != "completed",
                Task.due_at.is_not(None),
            )
            .all()
        )

        for task in tasks:
            due = task.due_at
            if due is None:
                continue
            if due.tzinfo is None:
                due = due.replace(tzinfo=timezone.utc)

            delta = due - now
            local_due = due.astimezone(zone).strftime("%d/%m/%Y às %H:%M")
            notif_type: str | None = None
            dedup_key: str | None = None
            title = ""
            body = ""

            if delta.total_seconds() < 0:
                notif_type = "task_overdue"
                dedup_key = f"{user_id}:overdue:{task.id}:{today_key}"
                title = f"Tarefa atrasada: {task.title}"
                body = f"O prazo venceu em {local_due}."
            elif task.reminder_minutes is not None:
                if delta <= timedelta(minutes=task.reminder_minutes):
                    notif_type = "task_reminder"
                    dedup_key = f"{user_id}:reminder:{task.id}:{due.isoformat()}:{task.reminder_minutes}"
                    title = f"Lembrete de entrega: {task.title}"
                    body = f"Prazo em {local_due}."
            elif delta <= timedelta(hours=2):
                notif_type = "task_due_2h"
                dedup_key = f"{user_id}:due2h:{task.id}:{due.isoformat()}"
                title = f"Entrega em menos de 2h: {task.title}"
                body = f"Prazo final em {local_due}."
            elif delta <= timedelta(hours=24):
                notif_type = "task_due_24h"
                dedup_key = f"{user_id}:due24h:{task.id}:{due.isoformat()}"
                title = f"Prazo nas próximas 24h: {task.title}"
                body = f"Lembrete preventivo para entrega em {local_due}."

            if not notif_type or not dedup_key:
                run.items_unchanged += 1
                continue

            exists = (
                db.query(Notification)
                .filter(Notification.deduplication_key == dedup_key)
                .first()
            )
            if exists:
                run.items_unchanged += 1
                continue

            webhook_ok = webhook_owner and _send_external_webhook(title, body)
            notice = Notification(
                user_id=user_id, notification_type=notif_type, title=title[:200], body=body,
                deduplication_key=dedup_key, related_task_id=task.id, webhook_sent=webhook_ok,
            )
            db.add(notice)
            if delta > timedelta(0):
                queue_push(db, notice, devices, due)
            run.items_created += 1

        if devices:
            starting_soon = db.query(CalendarEvent).filter(
                CalendarEvent.user_id == user_id, CalendarEvent.deleted_at.is_(None),
                CalendarEvent.linked_task_id.is_(None), CalendarEvent.all_day.is_(False),
                CalendarEvent.start_at > now, CalendarEvent.start_at <= now + timedelta(minutes=30),
            )
            for event in starting_soon:
                starts_at = ensure_utc(event.start_at)
                key = f"{user_id}:event-reminder:{event.id}:{starts_at.isoformat()}"
                if db.query(Notification.id).filter_by(deduplication_key=key).first():
                    continue
                notice = Notification(
                    user_id=user_id, notification_type="event_reminder", deduplication_key=key,
                    title=f"Compromisso em breve: {event.title}"[:200],
                    body=f"Início em {starts_at.astimezone(zone).strftime('%d/%m/%Y às %H:%M')}.",
                    related_event_id=event.id,
                )
                db.add(notice)
                queue_push(db, notice, devices, starts_at)
                run.items_created += 1

        run.status = "completed"
        run.finished_at = utcnow()
        db.commit()
        return run

    except Exception as exc:
        db.rollback()
        logger.exception("Erro ao avaliar prazos.")
        run.status = "failed"
        run.finished_at = utcnow()
        run.error_summary = str(exc)[:500]
        db.commit()
        return run
