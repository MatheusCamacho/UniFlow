import base64
from datetime import timedelta
import json
import re
from hashlib import sha256

from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.api.deps import get_current_session
from app.core.config import get_settings
from app.core.security import encrypt_secret
from app.db.base import new_uuid, utcnow
from app.db.session import get_db
from app.integrations.web_push import ENDPOINT_PATTERN, deliver_pending_pushes, queue_push, web_push_configured
from app.models.entities import Notification, PushDevice, User, UserSession

router = APIRouter(prefix="/notifications/push", tags=["Notificações"])


class Endpoint(BaseModel):
    endpoint: str = Field(max_length=2048, pattern="^" + ENDPOINT_PATTERN + "$")


class PushKeys(BaseModel):
    p256dh: str = Field(pattern=r"^[A-Za-z0-9_-]{87}$")
    auth: str = Field(pattern=r"^[A-Za-z0-9_-]{22}$")

    @field_validator("p256dh")
    @classmethod
    def validate_public_key(cls, value: str) -> str:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), base64.urlsafe_b64decode(value + "="))
        return value


class Subscription(Endpoint):
    keys: PushKeys


@router.get("/config")
def config(session: UserSession = Depends(get_current_session)):
    return {"public_key": get_settings().push_vapid_public_key if web_push_configured() and session.user.is_active else None}


@router.post("/status")
def subscription_status(payload: Endpoint, session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    device = db.query(PushDevice.id).filter_by(session_id=session.id, endpoint_hash=sha256(payload.endpoint.encode()).hexdigest()).first()
    return {"enabled": device is not None}


@router.put("", status_code=204)
def register(payload: Subscription, session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    if not session.user.is_active:
        raise HTTPException(403, "Usuário inativo.")
    if not web_push_configured():
        raise HTTPException(503, "Os lembretes no Android ainda estão indisponíveis.")
    if not re.fullmatch(ENDPOINT_PATTERN, payload.endpoint):
        raise HTTPException(422, "Este navegador não fornece uma inscrição Android compatível.")
    fingerprint = sha256(payload.endpoint.encode()).hexdigest()
    existing = db.query(PushDevice).filter_by(endpoint_hash=fingerprint).with_for_update().first()
    if existing and existing.session_id != session.id:
        db.delete(existing)
        db.flush()
    values = {"session_id": session.id, "subscription_encrypted": encrypt_secret(json.dumps(payload.model_dump()))}
    insert = pg_insert if db.bind.dialect.name == "postgresql" else sqlite_insert
    statement = insert(PushDevice).values(endpoint_hash=fingerprint, **values)
    db.execute(statement.on_conflict_do_update(index_elements=[PushDevice.endpoint_hash], set_=values,
                                              where=PushDevice.session_id == session.id))
    device = db.query(PushDevice.id).filter_by(endpoint_hash=fingerprint, session_id=session.id).first()
    if not device:
        raise HTTPException(409, "Inscrição em uso. Tente novamente.")
    db.commit()


@router.delete("", status_code=204)
def unregister(payload: Endpoint, session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    db.query(PushDevice).filter_by(session_id=session.id, endpoint_hash=sha256(payload.endpoint.encode()).hexdigest()).delete()
    db.commit()


@router.post("/test")
def test_push(payload: Endpoint, session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    if not session.user.is_active:
        raise HTTPException(403, "Usuário inativo.")
    if not web_push_configured():
        raise HTTPException(503, "O envio de notificações está indisponível.")
    endpoint_hash = sha256(payload.endpoint.encode()).hexdigest()
    device = db.query(PushDevice).filter_by(session_id=session.id, endpoint_hash=endpoint_hash).first()
    if not device:
        raise HTTPException(409, "Ative os lembretes neste aparelho antes de enviar um teste.")
    return send_test_to_device(db, session, device)


def send_test_to_device(db: Session, session: UserSession, device: PushDevice):
    endpoint_hash = device.endpoint_hash
    db.query(User.id).filter_by(id=session.user_id).with_for_update().one()
    now = utcnow()
    recent = db.query(Notification.id).filter(
        Notification.user_id == session.user_id, Notification.notification_type == "android_test",
        Notification.created_at > now - timedelta(seconds=45),
    ).first()
    if recent:
        raise HTTPException(429, "Aguarde 45 segundos entre os testes.")
    notice = Notification(
        id=new_uuid(), user_id=session.user_id, notification_type="android_test", title="Teste",
        body="Teste de notificação do UniFlow.", deduplication_key=f"android-test:{new_uuid()}",
    )
    db.add(notice)
    queue_push(db, notice, [device], now + timedelta(minutes=5))
    db.flush()
    accepted = deliver_pending_pushes(db, session.user_id, notice.id)
    if not accepted:
        expired = db.query(PushDevice.id).filter_by(session_id=session.id, endpoint_hash=endpoint_hash).first() is None
        if expired:
            return {"accepted": False, "reason": "expired"}
        raise HTTPException(502, "O serviço de notificações ainda não aceitou este teste. Tente novamente em instantes.")
    return {"accepted": True}
