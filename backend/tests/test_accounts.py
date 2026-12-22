from urllib.parse import parse_qs, urlsplit

import pytest
from anyio import to_thread
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.v1.endpoints import auth, integrations
from app.core.config import Settings
from app.core.security import decrypt_secret
from app.db.base import Base
from app.db.session import get_db
from app.integrations import google_identity
from app.main import app
from app.models.entities import CalendarConnection, User


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def account_clients(anyio_backend, monkeypatch):
    async def run_sync(func, *args, **_options):
        return func(*args)

    # Keep the in-memory database and the ASGI calls on one thread.
    monkeypatch.setattr(to_thread, "run_sync", run_sync)
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(engine)

    def test_db():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_db] = test_db
    try:
        transport = ASGITransport(app=app)
        async with (
            AsyncClient(transport=transport, base_url="http://testserver") as first,
            AsyncClient(transport=transport, base_url="http://testserver") as second,
        ):
            yield first, second, engine
    finally:
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()


async def create_account(client, email):
    return await client.post("/api/v1/auth/register", json={
        "email": email, "display_name": " Pessoa Teste ", "password": "uma-senha-forte-de-teste",
        "timezone": "America/Recife",
    })


@pytest.mark.anyio
async def test_register_profile_logout_and_isolation(account_clients):
    first, second, _ = account_clients
    registered = await create_account(first, " First@example.com ")
    assert registered.status_code == 201
    assert registered.json()["user"]["email"] == "first@example.com"
    assert "HttpOnly" in registered.headers["set-cookie"]
    csrf = {"X-CSRF-Token": registered.json()["csrf_token"]}
    me = await first.get("/api/v1/auth/me")
    assert me.json()["user"]["display_name"] == "Pessoa Teste"
    assert me.headers["cache-control"] == "no-store"
    assert (await create_account(second, "first@example.com")).status_code == 409
    assert (await create_account(second, "second@example.com")).status_code == 201

    settings = {"display_name": "Nome salvo", "timezone": "Europe/Lisbon"}
    assert (await first.patch("/api/v1/auth/me", json=settings)).status_code == 403
    assert (await first.patch("/api/v1/auth/me", json={**settings, "timezone": "bad"}, headers=csrf)).status_code == 422
    assert (await first.patch("/api/v1/auth/me", json=settings, headers=csrf)).status_code == 200
    subject = await first.post("/api/v1/subjects", json={"name": "Disciplina pessoal"}, headers=csrf)
    assert subject.status_code == 201
    assert (await second.get("/api/v1/subjects")).json() == []
    assert (await first.post("/api/v1/auth/logout", headers=csrf)).status_code == 204
    assert (await first.get("/api/v1/auth/me")).status_code == 401
    login = await first.post("/api/v1/auth/login", json={"email": "first@example.com", "password": "uma-senha-forte-de-teste"})
    assert login.status_code == 200
    assert login.json()["user"]["timezone"] == "Europe/Lisbon"
    assert (await first.get("/api/v1/subjects")).json()[0]["id"] == subject.json()["id"]
    assert (await first.request("DELETE", "/api/v1/auth/me", json={"confirmation": "EXCLUIR"},
                         headers={"X-CSRF-Token": login.json()["csrf_token"]})).status_code == 204
    assert (await first.get("/api/v1/auth/me")).status_code == 401
    assert (await create_account(first, "first@example.com")).status_code == 201
    assert (await first.get("/api/v1/subjects")).json() == []
    assert (await second.get("/api/v1/auth/me")).status_code == 200


@pytest.mark.anyio
async def test_google_login_separates_calendar_consent_and_binds_state_to_browser(account_clients, monkeypatch):
    first, second, engine = account_clients
    config = Settings(_env_file=None, google_client_id="test-client", google_client_secret="test-secret")
    monkeypatch.setattr(google_identity, "get_settings", lambda: config)
    monkeypatch.setattr(auth, "is_google_configured", lambda: True)
    verified = []

    def verify(code, attempt):
        verified.append((code, attempt.state))
        email = "existing@example.com" if code == "collision" else "google-user@example.com"
        return {"sub": "stable-google-subject" if code != "collision" else "unlinked-subject", "email": email, "name": "Google Test"}

    monkeypatch.setattr(auth, "verify_google_identity", verify)

    async def start(client):
        response = await client.get("/api/v1/auth/google/start", follow_redirects=False)
        assert response.status_code == 303
        params = parse_qs(urlsplit(response.headers["location"]).query)
        assert set(params["scope"][0].split()) == {"openid", "email", "profile"}
        assert params["code_challenge_method"] == ["S256"]
        return params["state"][0]

    callback = "/api/v1/integrations/google/callback"
    state = await start(first)
    rejected = await second.get(callback, params={"state": state, "code": "google-code"}, follow_redirects=False)
    assert rejected.headers["location"].endswith("auth=expired")
    assert verified == []
    complete = await first.get(callback, params={"state": state, "code": "google-code"}, follow_redirects=False)
    assert complete.status_code == 303
    first_user = (await first.get("/api/v1/auth/me")).json()["user"]
    assert first_user["email"] == "google-user@example.com"
    replay = await first.get(callback, params={"state": state, "code": "google-code"}, follow_redirects=False)
    assert replay.headers["location"].endswith("auth=expired")
    assert len(verified) == 1

    state = await start(second)
    await second.get(callback, params={"state": state, "code": "second-google-code"}, follow_redirects=False)
    assert (await second.get("/api/v1/auth/me")).json()["user"]["id"] == first_user["id"]
    assert (await create_account(second, "existing@example.com")).status_code == 201
    second.cookies.clear()
    state = await start(second)
    collision = await second.get(callback, params={"state": state, "code": "collision"}, follow_redirects=False)
    assert collision.headers["location"].endswith("auth=existing_account")
    with Session(engine) as db:
        assert db.query(User).count() == 2
        assert db.query(CalendarConnection).count() == 0


@pytest.mark.anyio
async def test_calendar_consent_saves_tokens_for_its_account(account_clients, monkeypatch):
    first, second, engine = account_clients
    config = Settings(_env_file=None, google_client_id="test-client", google_client_secret="test-secret")
    monkeypatch.setattr(google_identity, "get_settings", lambda: config)
    monkeypatch.setattr(integrations, "is_google_configured", lambda: True)
    monkeypatch.setattr(integrations, "sync_google_calendar", lambda *_args, **_kwargs: type("Run", (), {"status": "completed"})())
    exchanges = []

    def exchange(code):
        exchanges.append(code)
        return {"access_token": "provider-access", "refresh_token": "provider-refresh"}

    monkeypatch.setattr(integrations, "exchange_code_for_tokens", exchange)
    first_auth = (await create_account(first, "owner@example.com")).json()
    assert (await create_account(second, "other@example.com")).status_code == 201
    csrf = {"X-CSRF-Token": first_auth["csrf_token"]}
    connected = await first.post("/api/v1/integrations/google/connect", headers=csrf)
    state = parse_qs(urlsplit(connected.json()["auth_url"]).query)["state"][0]
    callback = "/api/v1/integrations/google/callback"
    rejected = await second.get(callback, params={"state": state, "code": "external-code"}, follow_redirects=False)
    assert rejected.headers["location"].endswith("google=expired")
    assert exchanges == []
    approved = await first.get(callback, params={"state": state, "code": "external-code"}, follow_redirects=False)
    assert approved.headers["location"].endswith("google=connected")
    with Session(engine) as db:
        connection = db.query(CalendarConnection).one()
        assert connection.user_id == first_auth["user"]["id"]
        assert connection.refresh_token_encrypted != "provider-refresh"
        assert decrypt_secret(connection.refresh_token_encrypted) == "provider-refresh"
    assert (await first.get("/api/v1/integrations/google/status")).json()["connection_status"] == "connected"
    assert (await second.get("/api/v1/integrations/google/status")).json()["connection_status"] == "disconnected"


@pytest.mark.anyio
async def test_activity_and_exports_are_private_and_support_restoration(account_clients):
    from icalendar import Calendar

    first, second, _ = account_clients
    registration = await create_account(first, "history@example.com")
    await create_account(second, "stranger@example.com")
    csrf = {"X-CSRF-Token": registration.json()["csrf_token"]}
    subject = (await first.post("/api/v1/subjects", headers=csrf, json={
        "name": "Redes", "institution": "Faculdade Norte", "term": "2026/2",
    })).json()
    created = await first.post("/api/v1/tasks", headers=csrf, json={
        "title": "Revisão", "subject_id": subject["id"], "description": "=1+1",
        "due_at": "2026-12-21T10:00:00-03:00", "estimated_minutes": 45, "reminder_minutes": 60,
    })
    assert created.status_code == 201, created.text
    task_id = created.json()["id"]
    assert (await first.delete(f"/api/v1/tasks/{task_id}", headers=csrf)).status_code == 204
    assert (await second.get("/api/v1/history")).json() == []
    matches = (await first.get("/api/v1/history", params={"q": "revisao faculdade sul"})).json()
    assert matches == []
    matches = (await first.get("/api/v1/history", params={"q": "revisao norte", "kind": "task"})).json()
    assert [item["action"] for item in matches] == ["deleted", "created"]
    assert (await second.get("/api/v1/history/export/json")).json()["tasks"] == []
    exported = (await first.get("/api/v1/history/export/json")).json()
    assert exported["tasks"][0]["deleted_at"]
    assert exported["activity"][-1]["institution"] == "Faculdade Norte"
    assert "'=1+1" in (await first.get("/api/v1/history/export/csv")).text
    assert not Calendar.from_ical((await first.get("/api/v1/history/export/ics")).content).walk("VTODO")
    assert (await first.post(f"/api/v1/tasks/{task_id}/restore", headers=csrf)).status_code == 200
    todos = Calendar.from_ical((await first.get("/api/v1/history/export/ics")).content).walk("VTODO")
    assert len(todos) == 1 and str(todos[0]["summary"]) == "Revisão"


@pytest.mark.anyio
async def test_overdue_task_resolution_preserves_history_and_supports_reopening(account_clients):
    from datetime import timedelta
    from icalendar import Calendar
    from app.db.base import utcnow
    from app.models.entities import CalendarEvent

    owner, other, engine = account_clients
    owner_csrf = {"X-CSRF-Token": (await create_account(owner, "late@example.com")).json()["csrf_token"]}
    other_csrf = {"X-CSRF-Token": (await create_account(other, "other@example.com")).json()["csrf_token"]}
    overdue = utcnow() - timedelta(hours=1)
    future = utcnow() + timedelta(days=1)

    async def create(title, due):
        response = await owner.post("/api/v1/tasks", headers=owner_csrf, json={"title": title, "due_at": due.isoformat()})
        assert response.status_code == 201, response.text
        return response.json()

    def path(task):
        return f"/api/v1/tasks/{task['id']}/resolve-overdue"

    completed = await create("Relatório", overdue)
    cancelled = await create("Exercícios", overdue)
    closed = await create("Questionário", overdue)
    upcoming = await create("Prova", future)
    payload = {"status": "completed", "expected_due_at": completed["due_at"]}
    assert (await other.post(path(completed), headers=other_csrf, json=payload)).status_code == 404
    assert (await owner.post(path(upcoming), headers=owner_csrf, json={
        **payload, "expected_due_at": upcoming["due_at"],
    })).status_code == 409
    assert (await owner.post(path(completed), headers=owner_csrf, json={
        **payload, "expected_due_at": (overdue - timedelta(minutes=5)).isoformat(),
    })).status_code == 409
    assert (await owner.get("/api/v1/dashboard")).json()["overdue_count"] == 3
    for task, outcome in [(completed, "completed"), (cancelled, "cancelled"), (closed, "deadline_closed")]:
        response = await owner.post(path(task), headers=owner_csrf, json={"status": outcome, "expected_due_at": task["due_at"]})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == outcome
        assert bool(response.json()["completed_at"]) == (outcome == "completed")
    assert (await owner.post(path(completed), headers=owner_csrf, json=payload)).status_code == 409

    dashboard = (await owner.get("/api/v1/dashboard")).json()
    assert dashboard["overdue_count"] == 0
    assert dashboard["weekly_completed"] == 1
    assert dashboard["weekly_pending"] == 1
    assert (await owner.get("/api/v1/tasks", params={"deleted": True})).json() == []
    history = (await owner.get("/api/v1/history")).json()
    actions = {entry["action"]: entry for entry in history if entry["action"] != "created"}
    assert set(actions) == {"completed", "cancelled", "deadline_closed"}
    assert actions["completed"]["detail"] == "Feita com atraso."
    ics = await owner.get("/api/v1/history/export/ics")
    todos = Calendar.from_ical(ics.content).walk("VTODO")
    assert {str(todo["summary"]): str(todo["status"]) for todo in todos} == {
        "Relatório": "COMPLETED", "Exercícios": "CANCELLED", "Questionário": "CANCELLED", "Prova": "NEEDS-ACTION",
    }
    with Session(engine) as db:
        assert {event.linked_task_id for event in db.query(CalendarEvent).filter_by(deleted_at=None)} == {upcoming["id"]}

    reopened = await owner.patch(f"/api/v1/tasks/{closed['id']}", headers=owner_csrf, json={"status": "pending"})
    assert reopened.status_code == 200
    assert (await owner.get("/api/v1/dashboard")).json()["overdue_count"] == 1
    with Session(engine) as db:
        assert db.query(CalendarEvent).filter_by(linked_task_id=closed["id"]).one().deleted_at is None


@pytest.mark.anyio
async def test_short_registration_password_message_is_localized(account_clients):
    first, _, _ = account_clients
    result = await first.post("/api/v1/auth/register", json={
        "email": "short-password@example.com", "display_name": "Conta teste", "password": "curta",
    })
    assert result.status_code == 422
    assert "Use pelo menos 12 caracteres na senha." in result.json()["detail"][0]["msg"]


@pytest.mark.anyio
async def test_unread_indicator_is_account_scoped_and_survives_notice_limit(account_clients):
    from datetime import timedelta
    from app.db.base import utcnow
    from app.models.entities import Notification

    first, second, engine = account_clients
    registration = (await create_account(first, "notice-owner@example.com")).json()
    await create_account(second, "other-notices@example.com")
    csrf = {"X-CSRF-Token": registration["csrf_token"]}
    with Session(engine) as db:
        ago = utcnow() - timedelta(days=2)
        unread = Notification(user_id=registration["user"]["id"], notification_type="task_overdue",
                              title="Aviso por ler", body="Prazo", deduplication_key="test-unread", created_at=ago)
        db.add(unread)
        db.add_all([
            Notification(user_id=unread.user_id, notification_type="task_overdue", title="Já lido",
                         body="Prazo", deduplication_key=f"test-read-{index}", read_at=utcnow())
            for index in range(50)
        ])
        db.commit()
        unread_id = unread.id

    assert (await first.get("/api/v1/notifications/unread")).json() == {"unread": True}
    assert (await second.get("/api/v1/notifications/unread")).json() == {"unread": False}
    assert (await first.get("/api/v1/notifications")).json()[0]["id"] == unread_id
    assert (await first.patch(f"/api/v1/notifications/{unread_id}/read", headers=csrf)).status_code == 200
    assert (await first.get("/api/v1/notifications/unread")).json() == {"unread": False}


@pytest.mark.anyio
async def test_android_push_opt_in_event_reminder_and_logout(account_clients, monkeypatch):
    from base64 import urlsafe_b64encode
    from datetime import timedelta
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import serialization
    from app.core.config import get_settings
    from app.db.base import utcnow
    from app.integrations import notifier, web_push
    from app.models.entities import Notification, PushDelivery

    first, second, engine = account_clients
    owner = (await create_account(first, "own-push@example.com")).json()
    another = (await create_account(second, "different-push@example.com")).json()
    csrf = {"X-CSRF-Token": owner["csrf_token"]}
    other_csrf = {"X-CSRF-Token": another["csrf_token"]}
    settings = get_settings()
    monkeypatch.setattr(settings, "push_vapid_public_key", "public-for-test")
    monkeypatch.setattr(settings, "push_vapid_private_key", "private-for-test")
    monkeypatch.setattr(settings, "push_vapid_subject", "https://example.com/push")

    def encode(value):
        return urlsafe_b64encode(value).decode().rstrip("=")

    public = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint,
    )
    endpoint = "https://fcm.googleapis.com/fcm/send/uniflow-test"
    payload = {"endpoint": endpoint, "keys": {"p256dh": encode(public), "auth": encode(b"0" * 16)}}
    assert (await first.put("/api/v1/notifications/push", json=payload)).status_code == 403
    forged = {**payload, "endpoint": "https://localhost/fcm/send/test"}
    assert (await first.put("/api/v1/notifications/push", json=forged, headers=csrf)).status_code == 422
    assert (await first.put("/api/v1/notifications/push", json=payload, headers=csrf)).status_code == 204
    assert (await second.post("/api/v1/notifications/push/status", json={"endpoint": endpoint}, headers=other_csrf)).json() == {"enabled": False}

    then = utcnow() + timedelta(minutes=20)
    item = await first.post("/api/v1/events", json={
        "title": "Aula do Android", "start_at": then.isoformat(), "end_at": (then + timedelta(hours=1)).isoformat(),
        "reminder_minutes": 0,
    }, headers=csrf)
    assert item.status_code == 201
    path = "/api/v1/integrations/deadlines/check"
    monkeypatch.setattr(notifier, "utcnow", lambda: then - timedelta(seconds=1))
    assert (await first.post(path, headers=csrf)).status_code == 200
    with Session(engine) as db:
        assert db.query(Notification).count() == 0
        assert db.query(PushDelivery).count() == 0

    monkeypatch.setattr(notifier, "utcnow", lambda: then + timedelta(seconds=17))
    monkeypatch.setattr(web_push, "utcnow", lambda: then + timedelta(seconds=17))
    for _ in range(2):
        assert (await first.post(path, headers=csrf)).status_code == 200
    sent = []
    monkeypatch.setattr(web_push, "_send", lambda subscription, notice, ttl: sent.append(subscription["endpoint"]) or 201)
    with Session(engine) as db:
        assert db.query(Notification).filter_by(notification_type="event_reminder").count() == 1
        assert db.query(PushDelivery).count() == 1
        web_push.deliver_pending_pushes(db, another["user"]["id"])
        assert not sent
        web_push.deliver_pending_pushes(db, owner["user"]["id"])
        assert sent == [endpoint]
        assert db.query(PushDelivery).count() == 0

    monkeypatch.setattr(web_push, "utcnow", utcnow)
    test_path = "/api/v1/notifications/push/test"
    assert (await second.post(test_path, json={"endpoint": endpoint}, headers=other_csrf)).status_code == 409
    result = await first.post(test_path, json={"endpoint": endpoint}, headers=csrf)
    assert result.json() == {"accepted": True}
    assert sent == [endpoint, endpoint]
    assert (await first.post(test_path, json={"endpoint": endpoint}, headers=csrf)).status_code == 429

    assert (await first.post("/api/v1/auth/logout", headers=csrf)).status_code == 204
    with Session(engine) as db:
        assert web_push.devices_for_user(db, owner["user"]["id"]).count() == 0


@pytest.mark.anyio
async def test_native_push_pairs_once_replaces_browser_and_rotates_token(account_clients, monkeypatch):
    from app.api.v1.endpoints import android_push
    from app.core.config import get_settings
    from app.core.security import encrypt_secret
    from app.integrations import web_push
    from app.models.entities import PushDevice, UserSession

    first, second, engine = account_clients
    owner = (await create_account(first, "native-owner@example.com")).json()
    another = (await create_account(second, "native-other@example.com")).json()
    csrf = {"X-CSRF-Token": owner["csrf_token"]}
    other_csrf = {"X-CSRF-Token": another["csrf_token"]}
    native = "/api/v1/notifications/push/native"
    endpoint = "https://fcm.googleapis.com/fcm/send/legacy-device"
    with Session(engine) as db:
        for account in [owner, another]:
            session = db.query(UserSession).filter_by(user_id=account["user"]["id"]).one()
            url = endpoint if account is owner else endpoint + "-other"
            db.add(PushDevice(session_id=session.id, endpoint_hash=android_push.digest(url), subscription_encrypted=encrypt_secret("{}")))
        db.commit()

    assert (await first.get(native + "/status")).json() == {"available": False, "enabled": False}
    monkeypatch.setattr(android_push, "native_push_configured", lambda: True)
    monkeypatch.setattr(web_push, "native_push_configured", lambda: True)
    sent = []
    monkeypatch.setattr(web_push, "send_native_push", lambda token, notice, ttl: sent.append((token, notice.user_id, ttl)) or 200)
    monkeypatch.setattr(web_push, "_send", lambda *_: pytest.fail("O teste do APK foi enviado ao navegador"))

    body = {"browser_subscription": {"endpoint": endpoint}}
    monkeypatch.setattr(get_settings(), "push_fcm_pilot_email", "native-owner@example.com")
    assert (await second.get(native + "/status")).json() == {"available": False, "enabled": False}
    assert (await second.post(native + "/pair", json=body, headers=other_csrf)).status_code == 503
    assert (await first.get(native + "/status")).json() == {"available": True, "enabled": False}
    monkeypatch.setattr(get_settings(), "push_fcm_pilot_email", "")
    assert (await first.post(native + "/pair", json=body)).status_code == 403
    pairing = await first.post(native + "/pair", json=body, headers=csrf)
    token = "fcm-test:registered-native-token"
    registration = {"pairing_code": pairing.json()["pairing_code"], "fcm_token": token}
    reply = await second.post(native + "/register", json=registration)
    assert reply.status_code == 200
    credential = reply.json()["credential"]
    assert (await second.post(native + "/register", json=registration)).status_code == 401
    assert (await first.get(native + "/status")).json() == {"available": True, "enabled": True}
    assert (await second.get(native + "/status")).json() == {"available": True, "enabled": False}
    assert (await second.post(native + "/test", headers=other_csrf)).status_code == 409
    with Session(engine) as db:
        assert db.query(PushDevice).filter_by(transport="web").one().endpoint_hash == android_push.digest(endpoint + "-other")

    new_token = token + "-rotated"
    rotation = {"credential": credential, "fcm_token": new_token}
    assert (await second.put(native + "/token", json=rotation)).status_code == 204
    assert (await first.post(native + "/test", headers=csrf)).json() == {"accepted": True}
    assert len(sent) == 1
    assert sent[0][:2] == (new_token, owner["user"]["id"])
    assert 0 < sent[0][2] <= 300

    second_pair = await second.post(native + "/pair", json=body, headers=other_csrf)
    rebound = await first.post(native + "/register", json={
        "pairing_code": second_pair.json()["pairing_code"], "fcm_token": new_token,
    })
    assert rebound.status_code == 200
    assert not (await first.get(native + "/status")).json()["enabled"]
    assert (await second.get(native + "/status")).json()["enabled"]
    assert (await first.put(native + "/token", json=rotation)).status_code == 401
    assert (await second.delete(native, headers=other_csrf)).status_code == 204
    assert not (await second.get(native + "/status")).json()["enabled"]


@pytest.mark.anyio
async def test_reminder_options_keep_one_hour_and_notify_at_deadline(account_clients, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from app.core.security import encrypt_secret
    from app.integrations import notifier, web_push
    from app.models.entities import Notification, PushDevice, UserSession

    first, second, engine = account_clients
    owner = (await create_account(first, "reminder-timing@example.com")).json()
    other = (await create_account(second, "other-reminder-timing@example.com")).json()
    user_id = owner["user"]["id"]
    csrf = {"X-CSRF-Token": owner["csrf_token"]}
    due = datetime(2026, 12, 21, 14, tzinfo=timezone.utc)
    with Session(engine) as db:
        session = db.query(UserSession).filter_by(user_id=user_id).one()
        db.add(PushDevice(
            session_id=session.id, endpoint_hash="fcm-test-device", transport="android",
            subscription_encrypted=encrypt_secret('{"token":"fake-fcm-token"}'),
        ))
        db.commit()

    event_data = {"start_at": due.isoformat(), "end_at": (due + timedelta(hours=2)).isoformat()}
    early = await first.post("/api/v1/events", json={"title": "Aula", **event_data, "reminder_minutes": 60}, headers=csrf)
    default = await first.post("/api/v1/events", json={"title": "Prova", **event_data}, headers=csrf)
    deadline = await first.post("/api/v1/tasks", json={"title": "Entrega", "due_at": due.isoformat(), "reminder_minutes": 0}, headers=csrf)
    assert early.json()["reminder_minutes"] == 60
    assert default.json()["reminder_minutes"] == 30
    assert deadline.json()["reminder_minutes"] == 0
    between = await first.get("/api/v1/events", params={
        "start": (due + timedelta(hours=1)).isoformat(), "end": (due + timedelta(hours=3)).isoformat(),
    })
    assert {event["id"] for event in between.json()} == {early.json()["id"], default.json()["id"]}

    monkeypatch.setattr(web_push, "native_push_configured", lambda: True)
    sent = []
    monkeypatch.setattr(web_push, "send_native_push", lambda token, notice, ttl: sent.append(notice.title) or 200)
    phases = [
        (due - timedelta(hours=1, seconds=1), []),
        (due - timedelta(hours=1) + timedelta(seconds=19), ["Compromisso na agenda: Aula"]),
        (due - timedelta(minutes=30) + timedelta(seconds=19), ["Compromisso na agenda: Aula", "Compromisso na agenda: Prova"]),
        (due + timedelta(seconds=19), ["Compromisso na agenda: Aula", "Compromisso na agenda: Prova", "Lembrete de entrega: Entrega"]),
    ]
    for current_time, expected in phases:
        monkeypatch.setattr(notifier, "utcnow", lambda: current_time)
        monkeypatch.setattr(web_push, "utcnow", lambda: current_time)
        with Session(engine) as db:
            notifier.evaluate_deadlines_and_notify(db, user_id)
            notifier.evaluate_deadlines_and_notify(db, user_id)
            if current_time >= due:
                assert db.query(Notification).filter_by(notification_type="task_reminder").count() == 1
            web_push.deliver_pending_pushes(db, user_id)
        assert sent == expected

    with Session(engine) as db:
        notice = db.query(Notification).filter_by(related_event_id=early.json()["id"]).one()
        notice_path = f"/api/v1/notifications/{notice.id}/read"
    assert (await second.patch(notice_path, headers={"X-CSRF-Token": other["csrf_token"]})).status_code == 404
    opened = await first.patch(notice_path, headers=csrf)
    assert opened.status_code == 200
    assert opened.json()["related_event_id"] == early.json()["id"]
    assert opened.json()["read_at"] is not None
    assert (await first.patch(notice_path, headers=csrf)).json()["read_at"] == opened.json()["read_at"]

    sent.clear()
    due += timedelta(days=1)
    next_event = await first.post("/api/v1/events", json={
        "title": "Aula remarcada", "start_at": due.isoformat(),
        "end_at": (due + timedelta(hours=1)).isoformat(), "reminder_minutes": 60,
    }, headers=csrf)
    next_task = await first.post("/api/v1/tasks", json={
        "title": "Entrega cancelada", "due_at": due.isoformat(), "reminder_minutes": 60,
    }, headers=csrf)
    assert next_event.status_code == next_task.status_code == 201
    current_time = due - timedelta(hours=1)
    with Session(engine) as db:
        notifier.evaluate_deadlines_and_notify(db, user_id)

    next_start = due + timedelta(hours=1)
    updated = await first.patch(f"/api/v1/events/{next_event.json()['id']}", json={
        "start_at": next_start.isoformat(), "end_at": (next_start + timedelta(hours=1)).isoformat(),
    }, headers=csrf)
    cancelled = await first.patch(f"/api/v1/tasks/{next_task.json()['id']}", json={"status": "cancelled"}, headers=csrf)
    assert updated.status_code == cancelled.status_code == 200
    with Session(engine) as db:
        assert not web_push.deliver_pending_pushes(db, user_id)
        assert sent == []
        current_time = due
        notifier.evaluate_deadlines_and_notify(db, user_id)
        assert web_push.deliver_pending_pushes(db, user_id)
        assert sent == ["Compromisso na agenda: Aula remarcada"]


@pytest.mark.anyio
async def test_delayed_queue_tracks_new_deadline_and_drops_cancelled_tasks(account_clients, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from app.automation import reminder_subscriber, reminders
    from app.integrations import notifier
    from app.models.entities import Notification

    client, _, engine = account_clients
    user = (await create_account(client, "queued-reminders@example.com")).json()
    csrf = {"X-CSRF-Token": user["csrf_token"]}
    now = datetime(2026, 12, 22, 14, tzinfo=timezone.utc)
    sent = []
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setattr(reminders, "utcnow", lambda: now)
    monkeypatch.setattr(reminders, "_publish", sent.extend)
    monkeypatch.setattr(reminder_subscriber, "utcnow", lambda: now)
    monkeypatch.setattr(reminder_subscriber, "SessionLocal", lambda: Session(engine))
    monkeypatch.setattr(notifier, "utcnow", lambda: now)

    original = now + timedelta(minutes=3)
    moved = original + timedelta(minutes=2)
    first = await client.post("/api/v1/tasks", json={
        "title": "Remarcada pela fila", "due_at": original.isoformat(), "reminder_minutes": 0,
    }, headers=csrf)
    second = await client.post("/api/v1/tasks", json={
        "title": "Cancelada pela fila", "due_at": original.isoformat(), "reminder_minutes": 0,
    }, headers=csrf)
    assert first.status_code == second.status_code == 201
    first_id, second_id = first.json()["id"], second.json()["id"]
    assert (await client.patch(f"/api/v1/tasks/{first_id}", json={"due_at": moved.isoformat()}, headers=csrf)).status_code == 200
    assert (await client.patch(f"/api/v1/tasks/{second_id}", json={"status": "cancelled"}, headers=csrf)).status_code == 200
    assert [(item_id, at) for _, _, item_id, at in sent] == [(first_id, original), (second_id, original), (first_id, moved)]

    def consume(wake):
        user_id, kind, item_id, at = wake
        reminder_subscriber.process_reminder({"user_id": user_id, "kind": kind, "item_id": item_id, "at": at.isoformat()})

    now = original
    consume(sent[0])
    consume(sent[1])
    with Session(engine) as db:
        assert db.query(Notification).count() == 0

    now = moved
    consume(sent[2])
    consume(sent[2])
    with Session(engine) as db:
        notice = db.query(Notification).filter_by(notification_type="task_reminder").one()
        assert notice.related_task_id == first_id


@pytest.mark.anyio
async def test_email_verification_password_unlock_and_confirmed_change(account_clients, monkeypatch):
    from app.api.v1.endpoints import auth

    first, other_session, _ = account_clients
    original = "email-verification@example.com"
    new_email = "email-replacement@example.com"
    password = "uma-senha-forte-de-teste"
    account = await create_account(first, original)
    assert account.status_code == 201
    assert account.json()["user"]["email_verified_at"] is None
    csrf = {"X-CSRF-Token": account.json()["csrf_token"]}
    other_login = await other_session.post("/api/v1/auth/login", json={"email": original, "password": password})
    other_csrf = {"X-CSRF-Token": other_login.json()["csrf_token"]}
    base = "/api/v1/auth/me/email"

    sent = []
    monkeypatch.setattr(auth, "account_mail_available", lambda: True)
    monkeypatch.setattr(auth, "send_account_email", lambda *mail: sent.append(mail))
    values = iter([12345678, 87654321])
    monkeypatch.setattr(auth, "randbelow", lambda _: next(values))

    assert (await first.get(base)).json()["pending_email"] is None
    assert (await first.post(base + "/change", json={"email": new_email}, headers=csrf)).status_code == 403
    assert (await first.post(base + "/unlock", json={"password": "senha-incorreta"}, headers=csrf)).status_code == 403
    assert (await first.post(base + "/verify", headers=csrf)).status_code == 204
    assert sent[0][0] == original
    assert "12345678" in sent[0][2]
    assert (await first.post(base + "/verify", headers=csrf)).status_code == 429
    assert (await first.post(base + "/confirm", json={"code": "11111111"}, headers=csrf)).status_code == 400
    confirmed = await first.post(base + "/confirm", json={"code": "12345678"}, headers=csrf)
    assert confirmed.json()["email"] == original
    assert confirmed.json()["email_verified_at"]
    assert (await first.post(base + "/confirm", json={"code": "12345678"}, headers=csrf)).status_code == 400

    assert (await first.post(base + "/unlock", json={"password": password}, headers=csrf)).status_code == 200
    assert (await other_session.post(base + "/change", json={"email": new_email}, headers=other_csrf)).status_code == 403
    assert (await first.post(base + "/change", json={"email": new_email}, headers=csrf)).status_code == 204
    assert sent[1][0] == new_email
    assert (await first.get("/api/v1/auth/me")).json()["user"]["email"] == original
    assert (await first.get(base)).json()["unlock_expires_at"] is None
    changed = await first.post(base + "/confirm", json={"code": "87654321"}, headers=csrf)
    assert changed.json()["email"] == new_email
    assert (await other_session.get("/api/v1/auth/me")).status_code == 401
    assert sent[2][0] == original


@pytest.mark.anyio
async def test_failed_verification_delivery_leaves_no_confirmation_code(account_clients, monkeypatch):
    from app.api.v1.endpoints import auth

    first, _, _ = account_clients
    account = (await create_account(first, "delivery-offline@example.com")).json()
    csrf = {"X-CSRF-Token": account["csrf_token"]}
    base = "/api/v1/auth/me/email"

    def unavailable(*_):
        raise auth.AccountMailError()

    monkeypatch.setattr(auth, "send_account_email", unavailable)
    assert (await first.post(base + "/verify", headers=csrf)).status_code == 503
    assert (await first.get(base)).json()["pending_email"] is None
    assert (await first.get("/api/v1/auth/me")).json()["user"]["email_verified_at"] is None


@pytest.mark.anyio
async def test_existing_google_account_has_verified_email_without_local_password(account_clients, monkeypatch):
    from app.api.v1.endpoints import auth
    from app.models.entities import GoogleIdentity, User

    first, _, engine = account_clients
    account = (await create_account(first, "google-legacy@example.com")).json()
    user_id = account["user"]["id"]
    with Session(engine) as db:
        assert db.get(User, user_id).email_verified_at is None
        db.add(GoogleIdentity(user_id=user_id, subject="google-account-verified-before-release"))
        db.commit()

    monkeypatch.setattr(auth, "account_mail_available", lambda: False)
    base = "/api/v1/auth/me/email"
    result = (await first.get(base)).json()
    assert result["email_verified"] is True
    assert result["password_account"] is False
    assert result["delivery_available"] is False
    csrf = {"X-CSRF-Token": account["csrf_token"]}
    assert (await first.post(base + "/verify", headers=csrf)).status_code == 409
    assert (await first.post(base + "/unlock", json={"password": "uma-senha-forte-de-teste"}, headers=csrf)).status_code == 409


@pytest.mark.anyio
async def test_password_recovery_is_private_single_use_and_revokes_sessions(account_clients, monkeypatch):
    from app.models.entities import User
    from app.db.base import utcnow

    first, other, engine = account_clients
    email = "password-recovery@example.com"
    old_password = "uma-senha-forte-de-teste"
    new_password = "uma-nova-senha-forte"
    account = (await create_account(first, email)).json()
    await other.post("/api/v1/auth/login", json={"email": email, "password": old_password})
    monkeypatch.setattr(auth, "SessionLocal", lambda: Session(engine))
    monkeypatch.setattr(auth, "account_mail_available", lambda: True)
    sent = []
    monkeypatch.setattr(auth, "send_account_email", lambda *message: sent.append(message))

    base = "/api/v1/auth/password"
    missing = await first.post(base + "/forgot", json={"email": "unknown@example.com"})
    unverified = await first.post(base + "/forgot", json={"email": email})
    assert missing.status_code == unverified.status_code == 202
    assert missing.json() == unverified.json()
    assert sent == []

    with Session(engine) as db:
        db.get(User, account["user"]["id"]).email_verified_at = utcnow()
        db.commit()
    valid = await first.post(base + "/forgot", json={"email": email})
    assert valid.json() == missing.json()
    assert sent[0][0] == email
    token = sent[0][2].split("#recuperar-senha=", 1)[1].split()[0]
    await first.post(base + "/forgot", json={"email": email})
    assert len(sent) == 1

    reset = {"token": token, "password": new_password}
    assert (await first.post(base + "/reset", json=reset)).status_code == 204
    assert (await first.post(base + "/reset", json=reset)).status_code == 400
    assert (await other.get("/api/v1/auth/me")).status_code == 401
    assert (await first.post("/api/v1/auth/login", json={"email": email, "password": old_password})).status_code == 401
    assert (await first.post("/api/v1/auth/login", json={"email": email, "password": new_password})).status_code == 200


@pytest.mark.anyio
async def test_apple_web_push_registration_and_test_delivery(account_clients, monkeypatch):
    from base64 import urlsafe_b64encode
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import serialization
    from app.core.config import get_settings
    from app.integrations import web_push

    first, _, _ = account_clients
    owner = (await create_account(first, "apple-notices@example.com")).json()
    headers = {"X-CSRF-Token": owner["csrf_token"]}
    settings = get_settings()
    monkeypatch.setattr(settings, "push_vapid_public_key", "configured")
    monkeypatch.setattr(settings, "push_vapid_private_key", "configured")
    monkeypatch.setattr(settings, "push_vapid_subject", "mailto:push@example.com")

    public = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint,
    )
    endpoint = "https://web.push.apple.com/SafariSubscription_123"
    subscription = {"endpoint": endpoint, "keys": {
        "p256dh": urlsafe_b64encode(public).decode().rstrip("="),
        "auth": urlsafe_b64encode(b"0" * 16).decode().rstrip("="),
    }}
    base = "/api/v1/notifications/push"
    rejected = {**subscription, "endpoint": "https://example.com/SafariSubscription_123"}
    assert (await first.put(base, json=rejected, headers=headers)).status_code == 422
    assert (await first.put(base, json=subscription, headers=headers)).status_code == 204
    sent = []
    monkeypatch.setattr(web_push, "_send", lambda payload, *_: sent.append(payload["endpoint"]) or 201)
    assert (await first.post(base + "/test", json={"endpoint": endpoint}, headers=headers)).json() == {"accepted": True}
    assert sent == [endpoint]
    assert (await first.request("DELETE", base, json={"endpoint": endpoint}, headers=headers)).status_code == 204
