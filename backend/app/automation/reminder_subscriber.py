from datetime import datetime
import logging
from math import ceil

from vercel.queue import RetryAfter, subscribe

from app.automation.reminders import TOPIC, reminder_times
from app.db.base import ensure_utc, utcnow
from app.db.session import SessionLocal
from app.integrations.notifier import evaluate_deadlines_and_notify
from app.integrations.web_push import REMINDER_GRACE, deliver_pending_pushes
from app.models.entities import CalendarEvent, Notification, PushDelivery, Task, User

logger = logging.getLogger("uniflow.reminders")


def process_reminder(payload: dict[str, str]) -> None:
    try:
        item_type = {"task": Task, "event": CalendarEvent}[payload["kind"]]
        user_id, item_id = payload["user_id"], payload["item_id"]
        at = ensure_utc(datetime.fromisoformat(payload["at"]))
    except (KeyError, TypeError, ValueError):
        logger.warning("A fila recebeu um agendamento de lembrete inválido.")
        return

    now = utcnow()
    if now < at:
        raise RetryAfter(ceil((at - now).total_seconds()))
    if now - at >= REMINDER_GRACE:
        return

    with SessionLocal() as db:
        item = db.get(item_type, item_id)
        user = db.get(User, user_id)
        if not item or item.user_id != user_id or not user or not user.is_active or at not in reminder_times(item):
            return
        run = evaluate_deadlines_and_notify(db, user_id, trigger="scheduled")
        if run.status == "failed":
            raise RuntimeError("Não foi possível verificar os lembretes deste usuário.")
        deliver_pending_pushes(db, user_id)
        relation = Notification.related_task_id if item_type is Task else Notification.related_event_id
        if db.query(PushDelivery.notification_id).join(Notification).filter(
            Notification.user_id == user_id, relation == item_id, PushDelivery.expires_at > utcnow(),
        ).first():
            raise RetryAfter(30)
        logger.info("Horário do lembrete verificado pela fila.")


@subscribe(topic=TOPIC, max_attempts=4, max_concurrency=4, retry_after=30)
def handle_reminder(payload: dict[str, str]) -> None:
    process_reminder(payload)
