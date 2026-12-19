import base64
from dataclasses import dataclass
import hashlib
import json
from secrets import compare_digest
from urllib.parse import urlencode

from app.core.config import get_settings
from app.core.security import decrypt_secret, encrypt_secret, generate_token
from app.db.base import utcnow
from app.integrations.google_calendar import GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL
from app.integrations.http_client import ExternalServiceError, request_with_retry

GOOGLE_SIGN_IN_COOKIE = "uniflow_google_sign_in"
GOOGLE_SIGN_IN_PREFIX = "signin."


@dataclass(frozen=True)
class SignInAttempt:
    state: str
    nonce: str
    verifier: str
    expires_at: int


def create_sign_in_attempt() -> tuple[SignInAttempt, str]:
    attempt = SignInAttempt(generate_token(24), generate_token(24), generate_token(48), int(utcnow().timestamp()) + 600)
    return attempt, encrypt_secret(json.dumps(attempt.__dict__))


def read_sign_in_attempt(cookie: str) -> SignInAttempt | None:
    if not cookie or len(cookie) > 1500:
        return None
    try:
        attempt = SignInAttempt(**json.loads(decrypt_secret(cookie)))
    except (ValueError, TypeError):
        return None
    return attempt if attempt.expires_at > utcnow().timestamp() else None


def build_sign_in_url(attempt: SignInAttempt) -> str:
    settings = get_settings()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(attempt.verifier.encode()).digest()).decode().rstrip("=")
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": settings.google_redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": f"{GOOGLE_SIGN_IN_PREFIX}{attempt.state}",
        "nonce": attempt.nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def verify_google_identity(code: str, attempt: SignInAttempt) -> dict:
    from google.auth import exceptions
    from google.auth.transport.requests import Request
    from google.oauth2.id_token import verify_oauth2_token

    settings = get_settings()
    response = request_with_retry("POST", GOOGLE_TOKEN_URL, data={
        "code": code,
        "client_id": settings.google_client_id,
        "client_secret": settings.google_client_secret,
        "redirect_uri": settings.google_redirect_uri,
        "grant_type": "authorization_code",
        "code_verifier": attempt.verifier,
    })
    if response.status_code != 200:
        raise ExternalServiceError("O Google não aceitou o código de acesso.", response.status_code)
    try:
        claims = verify_oauth2_token(response.json()["id_token"], Request(), settings.google_client_id)
    except (ValueError, KeyError, exceptions.GoogleAuthError):
        raise ExternalServiceError("O Google não confirmou a identidade.", 401) from None
    subject = claims.get("sub")
    nonce = claims.get("nonce")
    if (not isinstance(subject, str) or not 1 <= len(subject) <= 255 or claims.get("email_verified") is not True
            or not isinstance(nonce, str) or not nonce.isascii() or not compare_digest(nonce, attempt.nonce)):
        raise ExternalServiceError("O Google não confirmou a identidade.", 401)
    return claims
