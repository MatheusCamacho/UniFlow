from datetime import timedelta
import os
from secrets import compare_digest

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import delete, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import SESSION_COOKIE_NAME, get_current_session, get_current_user
from app.core.config import get_settings
from app.core.security import generate_token, hash_password, hash_token, verify_password
from app.db.base import utcnow
from app.db.session import get_db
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
from app.models.entities import AuthRateLimit, GoogleIdentity, User, UserSession
from app.schemas.dto import AccountSettings, AuthResponse, DeleteAccountRequest, LoginRequest, RegisterRequest, UserOut, normalize_email

router = APIRouter(prefix="/auth", tags=["Autenticação"])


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
    user = db.query(User).filter(User.email == payload.email.strip().lower()).first()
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
