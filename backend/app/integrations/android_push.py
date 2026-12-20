import json
import re
from functools import lru_cache

from app.core.config import get_settings
from app.models.entities import Notification

FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"


@lru_cache(maxsize=1)
def _credentials(config: str):
    if not config:
        return None
    from google.auth import exceptions
    from google.oauth2 import service_account

    try:
        info = json.loads(config)
        if not re.fullmatch(r"[a-z][a-z0-9-]{4,62}", info["project_id"]):
            return None
        return service_account.Credentials.from_service_account_info(info, scopes=[FCM_SCOPE])
    except (ValueError, KeyError, TypeError, exceptions.GoogleAuthError):
        return None


def native_push_configured() -> bool:
    return _credentials(get_settings().push_fcm_credentials_json) is not None


def send_native_push(token: str, notice: Notification, ttl: int) -> int:
    credentials = _credentials(get_settings().push_fcm_credentials_json)
    if not credentials:
        return 503

    import requests
    from google.auth import exceptions
    from google.auth.transport.requests import AuthorizedSession

    kind = "test" if notice.notification_type == "android_test" else "event" if notice.related_event_id else "task"
    payload = {
        "message": {
            "token": token,
            "data": {"id": notice.id, "kind": kind},
            "android": {"priority": "HIGH", "ttl": f"{max(0, ttl)}s", "restrictedPackageName": "com.matheuscamacho.uniflow"},
        },
    }
    url = f"https://fcm.googleapis.com/v1/projects/{credentials.project_id}/messages:send"
    try:
        with AuthorizedSession(credentials, refresh_timeout=5) as client:
            reply = client.post(url, json=payload, timeout=5, allow_redirects=False)
    except (requests.RequestException, exceptions.GoogleAuthError):
        return 503

    if reply.status_code == 404:
        try:
            details = reply.json().get("error", {}).get("details", [])
            if any(detail.get("errorCode") == "UNREGISTERED" for detail in details):
                return 410
        except (ValueError, AttributeError):
            pass
        return 503
    return reply.status_code
