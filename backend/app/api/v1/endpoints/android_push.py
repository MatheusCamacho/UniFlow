import json
from datetime import timedelta
from hashlib import sha256
from secrets import token_urlsafe

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import get_current_session
from app.api.v1.endpoints.push import Endpoint, send_test_to_device
from app.core.config import get_settings
from app.core.security import encrypt_secret
from app.db.base import ensure_utc, utcnow
from app.db.session import get_db
from app.integrations.android_push import native_push_configured
from app.models.entities import AndroidPushPairing, PushDevice, UserSession

router = APIRouter(prefix="/notifications/push/native", tags=["Notificações Android"])


def digest(secret: str) -> str:
    return sha256(secret.encode()).hexdigest()


class PairingRequest(BaseModel):
    browser_subscription: Endpoint | None = None


class Registration(BaseModel):
    pairing_code: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    fcm_token: str = Field(pattern=r"^[A-Za-z0-9:_-]{20,4096}$")


class UpdateToken(BaseModel):
    credential: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    fcm_token: str = Field(pattern=r"^[A-Za-z0-9:_-]{20,4096}$")


def linked_device(db: Session, session_id: str) -> PushDevice | None:
    return db.query(PushDevice).filter_by(session_id=session_id, transport="android").first()


def active_session(session: UserSession | None) -> bool:
    return bool(session and not session.revoked_at and session.user and session.user.is_active)


def native_push_available(session: UserSession) -> bool:
    pilot_email = get_settings().push_fcm_pilot_email.strip().casefold()
    return active_session(session) and (not pilot_email or session.user.email.casefold() == pilot_email) and native_push_configured()


@router.get("/status")
def status(session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    return {"available": native_push_available(session), "enabled": linked_device(db, session.id) is not None}


@router.post("/pair")
def pair(payload: PairingRequest, session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    if not native_push_available(session):
        raise HTTPException(503, "As notificações nativas estão indisponíveis.")
    db.query(UserSession.id).filter_by(id=session.id).with_for_update().one()
    db.query(AndroidPushPairing).filter_by(session_id=session.id).delete()
    code = token_urlsafe(32)
    db.add(AndroidPushPairing(
        token_hash=digest(code), session_id=session.id, expires_at=utcnow() + timedelta(minutes=5),
        browser_endpoint_hash=digest(payload.browser_subscription.endpoint) if payload.browser_subscription else None,
    ))
    db.commit()
    return {"pairing_code": code}


@router.post("/register")
def register(payload: Registration, db: Session = Depends(get_db)):
    if not native_push_configured():
        raise HTTPException(503, "As notificações nativas estão indisponíveis.")
    token_hash = digest(payload.pairing_code)
    candidate = db.get(AndroidPushPairing, token_hash)
    if not candidate:
        raise HTTPException(401, "Abra o UniFlow e gere um novo vínculo.")
    # Take locks in the same order as the endpoint that creates the pairing.
    session = db.query(UserSession).filter_by(id=candidate.session_id).with_for_update().first()
    pairing = db.query(AndroidPushPairing).filter_by(token_hash=token_hash).with_for_update().first()
    now = utcnow()
    if not pairing or ensure_utc(pairing.expires_at) <= now or not active_session(session) or ensure_utc(session.expires_at) <= now:
        raise HTTPException(401, "Abra o UniFlow e gere um novo vínculo.")
    db.delete(pairing)
    old = linked_device(db, session.id)
    if old:
        db.delete(old)
    token_fingerprint = digest(payload.fcm_token)
    same_installation = db.query(PushDevice).filter_by(fcm_token_hash=token_fingerprint).with_for_update().first()
    if same_installation and same_installation is not old:
        db.delete(same_installation)
    if pairing.browser_endpoint_hash:
        browser = db.query(PushDevice).filter_by(
            session_id=session.id, transport="web", endpoint_hash=pairing.browser_endpoint_hash,
        ).first()
        if browser:
            db.delete(browser)
    db.flush()
    credential = token_urlsafe(32)
    db.add(PushDevice(
        session_id=session.id, transport="android", endpoint_hash=digest(credential),
        fcm_token_hash=token_fingerprint, subscription_encrypted=encrypt_secret(json.dumps({"token": payload.fcm_token})),
    ))
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(409, "Outro vínculo foi concluído. Tente novamente.") from error
    return {"credential": credential}


@router.put("/token", status_code=204)
def update_token(payload: UpdateToken, db: Session = Depends(get_db)):
    device = db.query(PushDevice).filter_by(endpoint_hash=digest(payload.credential), transport="android").first()
    if not device or not active_session(db.get(UserSession, device.session_id)):
        raise HTTPException(401, "Abra o UniFlow para vincular o aparelho novamente.")
    device.fcm_token_hash = digest(payload.fcm_token)
    device.subscription_encrypted = encrypt_secret(json.dumps({"token": payload.fcm_token}))
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(401, "Abra o UniFlow para vincular o aparelho novamente.") from error


@router.delete("", status_code=204)
def disconnect(session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    db.query(UserSession.id).filter_by(id=session.id).with_for_update().one()
    db.query(AndroidPushPairing).filter_by(session_id=session.id).delete()
    device = linked_device(db, session.id)
    if device:
        db.delete(device)
    db.commit()


@router.post("/test")
def test_push(session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    if not native_push_available(session):
        raise HTTPException(503, "As notificações nativas estão indisponíveis.")
    device = linked_device(db, session.id)
    if not device:
        raise HTTPException(409, "Vincule este aparelho para enviar um teste.")
    return send_test_to_device(db, session, device)
