import json
import logging
import re
from datetime import datetime, timedelta

from cryptography.fernet import InvalidToken
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.base import ensure_utc, utcnow
from app.integrations.android_push import native_push_configured, send_native_push
from app.models.entities import CalendarEvent, Notification, OPEN_TASK_STATUSES, PushDelivery, PushDevice, Task, UserSession

logger = logging.getLogger("uniflow.push")
REMINDER_GRACE = timedelta(minutes=30)
# Restrict delivery to known push providers and never follow redirects.
ENDPOINT_PATTERN = (
    r"https://(?:fcm\.googleapis\.com/(?:fcm/send|wp)/[A-Za-z0-9_:.~-]{1,1900}"
    r"|[a-z0-9-]{1,63}\.push\.apple\.com/[A-Za-z0-9_~-]{1,1900})"
)


def event_reminder_keys(event: CalendarEvent) -> tuple[str, ...]:
    start = ensure_utc(event.start_at)
    base = f"{event.user_id}:event-reminder:{event.id}:{start.isoformat()}"
    current = f"{base}:{event.reminder_minutes}"
    return (current, base) if event.reminder_minutes == 30 else (current,)


def web_push_configured() -> bool:
    settings = get_settings()
    return bool(settings.push_vapid_public_key and settings.push_vapid_private_key and settings.push_vapid_subject)


def push_configured() -> bool:
    return web_push_configured() or native_push_configured()


def devices_for_user(db: Session, user_id: str):
    return (db.query(PushDevice).join(UserSession, UserSession.id == PushDevice.session_id)
            .filter(UserSession.user_id == user_id, UserSession.revoked_at.is_(None)))


def queue_push(db: Session, notice: Notification, devices: list[PushDevice], expires_at: datetime) -> None:
    if devices:
        db.flush()
        db.add_all(PushDelivery(notification_id=notice.id, device_id=device.id, expires_at=expires_at) for device in devices)


def _send(subscription: dict, notice: Notification, ttl: int) -> int:
    import requests
    from py_vapid import VapidException
    from pywebpush import WebPushException, webpush

    class NoRedirectSession(requests.Session):
        def request(self, *args, **kwargs):
            return super().request(*args, **{**kwargs, "allow_redirects": False})

    if not re.fullmatch(ENDPOINT_PATTERN, subscription["endpoint"]):
        return 410
    settings = get_settings()
    if notice.notification_type == "android_test":
        kind = "test"
    else:
        kind = "event" if notice.related_event_id else "task"
    with NoRedirectSession() as session:
        try:
            reply = webpush(
                subscription_info=subscription, vapid_private_key=settings.push_vapid_private_key,
                vapid_claims={"sub": settings.push_vapid_subject}, timeout=4, ttl=ttl,
                # Keep private calendar and task titles off the lock screen.
                data=json.dumps({"id": notice.id, "kind": kind}),
                requests_session=session,
            )
            return reply.status_code
        except WebPushException as exc:
            return exc.response.status_code if exc.response is not None else 503
        except (VapidException, requests.RequestException):
            return 503


def deliver_pending_pushes(db: Session, user_id: str, notification_id: str | None = None) -> bool:
    if not push_configured():
        return False
    now = utcnow()
    query = (db.query(PushDelivery, PushDevice, Notification)
            .join(PushDevice, PushDevice.id == PushDelivery.device_id)
            .join(UserSession, UserSession.id == PushDevice.session_id)
            .join(Notification, Notification.id == PushDelivery.notification_id)
            .filter(UserSession.user_id == user_id, Notification.user_id == user_id))
    if notification_id:
        query = query.filter(Notification.id == notification_id)
    rows = query.order_by(PushDelivery.expires_at).with_for_update(of=PushDelivery, skip_locked=True).limit(5).all()
    accepted = False
    removed_devices = set()
    for delivery, device, notice in rows:
        if device.id in removed_devices:
            continue
        ttl = int((ensure_utc(delivery.expires_at) - now).total_seconds())
        session = db.get(UserSession, device.session_id)
        is_test = notice.notification_type == "android_test"
        if ttl <= 0 or (notice.read_at and not is_test) or not session or session.revoked_at:
            db.delete(delivery)
            continue
        if not is_test:
            item = db.get(Task, notice.related_task_id) if notice.related_task_id else db.get(CalendarEvent, notice.related_event_id)
            if not item or item.deleted_at or (isinstance(item, Task) and item.status not in OPEN_TASK_STATUSES):
                db.delete(delivery)
                continue
            scheduled = ensure_utc(item.due_at if isinstance(item, Task) else item.start_at)
            if scheduled is None or (isinstance(item, CalendarEvent) and item.all_day):
                db.delete(delivery)
                continue
            valid_expirations = {scheduled}
            if isinstance(item, CalendarEvent):
                if notice.deduplication_key not in event_reminder_keys(item):
                    db.delete(delivery)
                    continue
                valid_expirations.add(scheduled + REMINDER_GRACE)
            elif notice.notification_type == "task_reminder":
                key = f"{item.user_id}:reminder:{item.id}:{scheduled.isoformat()}:{item.reminder_minutes}"
                if notice.deduplication_key != key:
                    db.delete(delivery)
                    continue
                valid_expirations.add(scheduled + REMINDER_GRACE)
            if ensure_utc(delivery.expires_at) not in valid_expirations:
                db.delete(delivery)
                continue
        try:
            subscription = json.loads(decrypt_secret(device.subscription_encrypted))
        except (ValueError, InvalidToken):
            logger.warning("Não foi possível ler uma inscrição de notificação.")
            delivery.attempts += 1
            if delivery.attempts >= 3:
                db.delete(delivery)
            continue
        try:
            if device.transport == "android":
                code = send_native_push(subscription["token"], notice, ttl)
            else:
                code = _send(subscription, notice, ttl)
        except (ValueError, KeyError):
            logger.warning("Não foi possível preparar um lembrete para envio.")
            code = 503
        if 200 <= code < 300:
            accepted = True
        if code in (404, 410):
            removed_devices.add(device.id)
            db.delete(device)
        elif 200 <= code < 300 or delivery.attempts >= 2 or (400 <= code < 500 and code != 429):
            if 200 <= code < 300:
                logger.info(
                    "%s aceito pelo serviço de push: %s",
                    "Alerta de teste" if is_test else "Lembrete",
                    notice.id,
                )
            else:
                logger.warning("O serviço de push recusou um lembrete (HTTP %s).", code)
            db.delete(delivery)
        else:
            delivery.attempts += 1
    db.commit()
    return accepted
