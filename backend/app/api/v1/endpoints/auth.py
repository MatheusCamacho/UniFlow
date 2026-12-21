from datetime import timedelta
import logging
import os
from secrets import compare_digest, randbelow

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import SESSION_COOKIE_NAME, get_current_session, get_current_user
from app.core.config import get_settings
from app.core.security import decrypt_secret, encrypt_secret, generate_token, hash_password, hash_token, verify_password
from app.db.base import ensure_utc, utcnow
from app.db.session import SessionLocal, get_db
from app.integrations.account_mail import AccountMailError, account_mail_available, send_account_email
from app.integrations.google_calendar import is_google_configured
from app.integrations.google_identity import (
    GOOGLE_SIGN_IN_COOKIE,
    GOOGLE_SIGN_IN_PREFIX,
    build_sign_in_url,
    create_sign_in_attempt,
    read_sign_in_attempt,
    verify_google_identity,
)
from app.integrations.http_client import ExternalServiceError
from app.models.entities import AccountEmailCode, AuthRateLimit, GoogleIdentity, PasswordReset, User, UserSession
from app.schemas.dto import AccountSettings, AuthResponse, DeleteAccountRequest, EmailChangeRequest, EmailCodeRequest, EmailUnlockRequest, LoginRequest, PasswordResetRequest, RegisterRequest, UserOut, normalize_email

router = APIRouter(prefix="/auth", tags=["Autenticação"])
logger = logging.getLogger("uniflow.auth")


def throttle_auth(request: Request, db: Session, action: str, limit: int) -> None:
    client = request.headers.get("x-vercel-forwarded-for") if os.getenv("VERCEL") == "1" else None
    client = client or (request.client.host if request.client else "unknown")
    bucket = int(utcnow().timestamp()) // 600
    key = hash_token(f"{action}:{client.split(',')[0].strip()}")
    db.execute(delete(AuthRateLimit).where(AuthRateLimit.bucket < bucket - 1))
    attempts = db.execute(text("""
        INSERT INTO auth_rate_limits (key, bucket, attempts) VALUES (:key, :bucket, 1)
        ON CONFLICT (key, bucket) DO UPDATE SET attempts = auth_rate_limits.attempts + 1
        RETURNING attempts
    """), {"key": key, "bucket": bucket}).scalar_one()
    db.commit()
    if attempts > limit:
        raise HTTPException(429, "Muitas tentativas. Aguarde alguns minutos.", headers={"Retry-After": "600"})


def ensure_public_email(email: str) -> None:
    settings = get_settings()
    if settings.alert_webhook_url.strip() and email == settings.admin_email.strip().lower():
        raise HTTPException(409, "Este e-mail não está disponível para cadastro.")


def start_session(response: Response, db: Session, user: User) -> AuthResponse:
    settings = get_settings()
    raw_token = generate_token(32)
    csrf_token = generate_token(24)
    db.add(UserSession(
        user_id=user.id,
        session_token_hash=hash_token(raw_token),
        csrf_token=csrf_token,
        expires_at=utcnow() + timedelta(hours=settings.session_ttl_hours),
    ))
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        samesite="lax",
        secure=settings.app_env == "production",
        max_age=settings.session_ttl_hours * 3600,
        path="/",
    )
    return AuthResponse(user=UserOut.model_validate(user), csrf_token=csrf_token)


@router.post("/register", response_model=AuthResponse, status_code=201)
def register(payload: RegisterRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    throttle_auth(request, db, "register", 8)
    ensure_public_email(payload.email)
    user = User(email=payload.email, display_name=payload.display_name, timezone=payload.timezone,
                password_hash=hash_password(payload.password))
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Este e-mail já está em uso. Entre com sua conta.") from None
    return start_session(response, db, user)


@router.post("/login", response_model=AuthResponse)
def login(payload: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    throttle_auth(request, db, "login", 25)
    user = db.query(User).filter_by(email=payload.email.strip().lower()).with_for_update().first()
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="E-mail ou senha inválidos.")
    return start_session(response, db, user)


@router.get("/providers")
def auth_providers():
    return {"google": is_google_configured()}


@router.get("/google/start")
def google_sign_in_start(request: Request, db: Session = Depends(get_db)):
    if not is_google_configured():
        raise HTTPException(503, "O acesso com Google está indisponível.")
    throttle_auth(request, db, "google", 25)
    attempt, cookie = create_sign_in_attempt()
    response = RedirectResponse(build_sign_in_url(attempt), status_code=303)
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(GOOGLE_SIGN_IN_COOKIE, cookie, max_age=600, httponly=True, samesite="lax",
                        secure=get_settings().app_env == "production", path="/api/v1/integrations/google/callback")
    return response


def complete_google_sign_in(request: Request, db: Session, state: str, code: str | None, error: str | None):
    settings = get_settings()

    def redirect(result: str = ""):
        response = RedirectResponse(f"{settings.frontend_origin}/" + (f"?auth={result}" if result else ""), status_code=303)
        response.headers["Cache-Control"] = "no-store"
        response.delete_cookie(GOOGLE_SIGN_IN_COOKIE, path="/api/v1/integrations/google/callback")
        return response

    attempt = read_sign_in_attempt(request.cookies.get(GOOGLE_SIGN_IN_COOKIE, ""))
    if not attempt or not compare_digest(attempt.state.encode(), state.removeprefix(GOOGLE_SIGN_IN_PREFIX).encode()):
        return redirect("expired")
    if error or not code:
        return redirect("denied")
    try:
        claims = verify_google_identity(code, attempt)
        email = normalize_email(claims["email"])
    except (ExternalServiceError, ValueError, KeyError, TypeError):
        return redirect("error")

    identity = db.get(GoogleIdentity, claims["sub"])
    if identity:
        user = db.get(User, identity.user_id)
    else:
        if db.query(User.id).filter_by(email=email).first():
            return redirect("existing_account")
        try:
            ensure_public_email(email)
        except HTTPException:
            return redirect("existing_account")
        name = (claims.get("name") or email.split("@", 1)[0]).strip()[:120] or "Usuário Google"
        user = User(email=email, display_name=name, timezone=settings.default_timezone,
                    password_hash=hash_password(generate_token(48)))
        db.add(user)
        try:
            db.flush()
            db.add(GoogleIdentity(subject=claims["sub"], user_id=user.id))
            db.flush()
        except IntegrityError:
            db.rollback()
            identity = db.get(GoogleIdentity, claims["sub"])
            if not identity:
                return redirect("existing_account")
            user = db.get(User, identity.user_id)

    if user is None or not user.is_active:
        return redirect("error")
    if user.email == email and not user.email_verified_at:
        user.email_verified_at = utcnow()
    response = redirect()
    start_session(response, db, user)
    return response


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(response: Response, session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    session.revoked_at = utcnow()
    db.commit()
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")


@router.get("/me", response_model=AuthResponse)
def me(response: Response, session: UserSession = Depends(get_current_session), user: User = Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store"
    return AuthResponse(user=UserOut.model_validate(user), csrf_token=session.csrf_token)


@router.patch("/me", response_model=UserOut)
def update_account(payload: AccountSettings, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    user.display_name = payload.display_name
    user.timezone = payload.timezone
    db.commit()
    return user


@router.delete("/me", status_code=204)
def delete_account(payload: DeleteAccountRequest, response: Response,
                   user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.delete(user)
    db.commit()
    response.delete_cookie(SESSION_COOKIE_NAME, path="/")


def _lock_email_account(db: Session, session: UserSession) -> User:
    user = db.query(User).filter_by(id=session.user_id, is_active=True).with_for_update().first()
    db.refresh(session, with_for_update=True)
    if not user or session.revoked_at or ensure_utc(session.expires_at) <= utcnow():
        raise HTTPException(401, "Sua sessão expirou. Entre novamente.")
    return user


def _check_email_grant(session: UserSession) -> bool:
    return session.email_change_until is not None and ensure_utc(session.email_change_until) > utcnow()


@router.get("/me/email")
def email_status(session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    pending = db.get(AccountEmailCode, session.user_id)
    google_account = db.query(GoogleIdentity.subject).filter_by(user_id=session.user_id).first() is not None
    return {
        "delivery_available": account_mail_available(),
        "password_account": not google_account,
        "email_verified": bool(session.user.email_verified_at or google_account),
        "unlock_expires_at": ensure_utc(session.email_change_until) if _check_email_grant(session) else None,
        "pending_email": pending.target_email if pending and ensure_utc(pending.expires_at) > utcnow() and pending.attempts < 5 else None,
    }


@router.post("/me/email/unlock")
def unlock_email(payload: EmailUnlockRequest, request: Request,
                 session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    throttle_auth(request, db, "email_unlock", 8)
    user = _lock_email_account(db, session)
    if db.query(GoogleIdentity.subject).filter_by(user_id=user.id).first():
        raise HTTPException(409, "Esta conta entra com Google e não tem uma senha do UniFlow.")
    if not verify_password(payload.password, user.password_hash):
        raise HTTPException(403, "A senha atual está incorreta.")
    expires_at = utcnow() + timedelta(minutes=10)
    session.email_change_until = expires_at
    db.commit()
    return {"unlock_expires_at": expires_at}


def _send_email_code(db: Session, user: User, target: str) -> None:
    now = utcnow()
    pending = db.get(AccountEmailCode, user.id)
    if pending and ensure_utc(pending.sent_at) > now - timedelta(minutes=1):
        raise HTTPException(429, "Aguarde um minuto antes de pedir outro código.")
    code = f"{randbelow(100_000_000):08}"
    try:
        send_account_email(
            target, "Confirme seu e-mail no UniFlow",
            f"Seu código de confirmação é {code}.\n\nDigite-o em Minha conta. Ele vale por 15 minutos.",
        )
    except AccountMailError:
        raise HTTPException(503, "O UniFlow não conseguiu enviar o código. Tente novamente mais tarde.") from None
    if pending is None:
        pending = AccountEmailCode(user_id=user.id)
        db.add(pending)
    pending.original_email = user.email
    pending.target_email = target
    pending.encrypted_code = encrypt_secret(code)
    pending.sent_at = now
    pending.expires_at = now + timedelta(minutes=15)
    pending.attempts = 0


@router.post("/me/email/verify", status_code=204)
def request_email_verification(request: Request, session: UserSession = Depends(get_current_session),
                               db: Session = Depends(get_db)):
    throttle_auth(request, db, "email_delivery", 8)
    user = _lock_email_account(db, session)
    if user.email_verified_at or db.query(GoogleIdentity.subject).filter_by(user_id=user.id).first():
        raise HTTPException(409, "Seu e-mail já foi confirmado.")
    _send_email_code(db, user, user.email)
    db.commit()


@router.post("/me/email/change", status_code=204)
def request_email_change(payload: EmailChangeRequest, request: Request,
                         session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    throttle_auth(request, db, "email_delivery", 8)
    user = _lock_email_account(db, session)
    if not _check_email_grant(session):
        raise HTTPException(403, "Digite a senha atual para liberar a troca de e-mail.")
    if payload.email == user.email:
        raise HTTPException(422, "Digite um endereço diferente do e-mail atual.")
    ensure_public_email(payload.email)
    if db.query(User.id).filter_by(email=payload.email).first():
        raise HTTPException(409, "Este e-mail já está em uso.")
    _send_email_code(db, user, payload.email)
    session.email_change_until = None
    db.commit()


@router.post("/me/email/confirm", response_model=UserOut)
def confirm_email(payload: EmailCodeRequest, request: Request,
                  session: UserSession = Depends(get_current_session), db: Session = Depends(get_db)):
    throttle_auth(request, db, "email_confirmation", 25)
    user = _lock_email_account(db, session)
    pending = db.get(AccountEmailCode, user.id)
    now = utcnow()
    if not pending or pending.original_email != user.email or ensure_utc(pending.expires_at) <= now or pending.attempts >= 5:
        raise HTTPException(400, "O código expirou ou não pode mais ser usado. Peça um novo.")
    if not compare_digest(payload.code, decrypt_secret(pending.encrypted_code)):
        pending.attempts += 1
        db.commit()
        raise HTTPException(400, "Código incorreto.")

    previous_email = user.email if user.email_verified_at and user.email != pending.target_email else None
    if user.email != pending.target_email:
        ensure_public_email(pending.target_email)
        db.execute(update(UserSession).where(
            UserSession.user_id == user.id,
            UserSession.id != session.id,
            UserSession.revoked_at.is_(None),
        ).values(revoked_at=now, email_change_until=None))
    user.email = pending.target_email
    user.email_verified_at = now
    session.email_change_until = None
    db.delete(pending)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Este e-mail já está em uso.") from None
    if previous_email:
        try:
            send_account_email(previous_email, "Seu e-mail no UniFlow foi alterado",
                               "O endereço usado para entrar na sua conta do UniFlow foi alterado.")
        except AccountMailError:
            pass
    return user


def _send_password_reset(email: str) -> None:
    with SessionLocal() as db:
        user = db.query(User).filter_by(email=email, is_active=True).with_for_update().first()
        if not user or not user.email_verified_at or db.query(GoogleIdentity.subject).filter_by(user_id=user.id).first():
            return
        now = utcnow()
        reset = db.get(PasswordReset, user.id)
        if reset and ensure_utc(reset.requested_at) > now - timedelta(minutes=2):
            return
        if not reset:
            reset = PasswordReset(user_id=user.id)
            db.add(reset)

        token = generate_token()
        reset.email = user.email
        reset.token_hash = hash_token(token)
        reset.requested_at = now
        reset.expires_at = now + timedelta(minutes=30)
        url = f"{get_settings().frontend_origin.rstrip('/')}/#recuperar-senha={token}"
        try:
            send_account_email(
                user.email, "Redefina sua senha do UniFlow",
                f"Para escolher uma nova senha, abra este link em até 30 minutos:\n{url}\n\n"
                "Se você não pediu a troca, pode ignorar este e-mail.",
            )
        except AccountMailError:
            logger.warning("O serviço de e-mail recusou um pedido de recuperação.")
            return
        db.commit()
        logger.info("Mensagem de recuperação de senha aceita pelo serviço de e-mail.")


@router.post("/password/forgot", status_code=202)
def forgot_password(payload: EmailChangeRequest, request: Request, background: BackgroundTasks,
                    db: Session = Depends(get_db)):
    throttle_auth(request, db, "password_forgot", 8)
    if not account_mail_available():
        raise HTTPException(503, "A recuperação por e-mail está temporariamente indisponível.")
    background.add_task(_send_password_reset, payload.email)
    return {"message": "Se o endereço estiver confirmado em uma conta com senha, você receberá um link."}


@router.post("/password/reset", status_code=204)
def reset_password(payload: PasswordResetRequest, request: Request, response: Response,
                   db: Session = Depends(get_db)):
    throttle_auth(request, db, "password_reset", 15)
    token_hash = hash_token(payload.token)
    candidate = db.query(PasswordReset.user_id).filter_by(token_hash=token_hash).first()
    if not candidate:
        raise HTTPException(400, "Este link expirou ou já foi usado. Peça um novo.")
    user = db.query(User).filter_by(id=candidate.user_id, is_active=True).with_for_update().first()
    reset = db.query(PasswordReset).filter_by(token_hash=token_hash).first()
    now = utcnow()
    if not user or not user.email_verified_at or not reset or reset.email != user.email or ensure_utc(reset.expires_at) <= now:
        raise HTTPException(400, "Este link expirou ou já foi usado. Peça um novo.")
    user.password_hash = hash_password(payload.password)
    db.execute(update(UserSession).where(
        UserSession.user_id == user.id, UserSession.revoked_at.is_(None),
    ).values(revoked_at=now, email_change_until=None))
    db.execute(delete(AccountEmailCode).where(AccountEmailCode.user_id == user.id))
    db.delete(reset)
    db.commit()
    # Any session for this account has been revoked. Other accounts keep their own cookies.
    current_cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if current_cookie and db.query(UserSession.id).filter_by(
        user_id=user.id, session_token_hash=hash_token(current_cookie),
    ).first():
        response.delete_cookie(SESSION_COOKIE_NAME, path="/")
