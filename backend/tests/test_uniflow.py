from datetime import date, datetime, timedelta, timezone
from email.message import Message
from io import BytesIO
import json
import socket
from urllib.parse import parse_qs, urlsplit
from fastapi import HTTPException, Request
from httpx import Response
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api.v1.endpoints.dashboard import get_dashboard
from app.api.v1.endpoints.events import create_event, list_events, update_event
from app.api.v1.endpoints import integrations
from app.api.v1.endpoints.integrations import add_google_calendar, remove_google_calendar, trigger_google_sync
from app.api.v1.endpoints.tasks import create_task
from app.core.config import Settings
from app.core.security import decrypt_secret, encrypt_secret, hash_password, hash_token, verify_password
from app.db.base import Base, ensure_utc, utcnow
from app.integrations.google_calendar import compute_event_hash, sync_google_calendar
from app.integrations import ical_sync
from app.integrations.ical_sync import import_ics_content, validate_public_ics_url
from app.integrations.notifier import evaluate_deadlines_and_notify
from app.models.entities import ActivityEntry, CalendarConnection, CalendarEvent, CalendarSource, Notification, Subject, Task, User, UserSession
from app.schemas.dto import EventCreate, EventUpdate, GoogleCalendarCreate, TaskCreate


@pytest.fixture()
def db_session():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture()
def demo_user(db_session):
    user = User(
        email="teste@uniflow.local",
        display_name="Matheus Teste",
        password_hash=hash_password("senha-segura-123"),
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


def test_security_password_and_encryption():
    hashed = hash_password("minha-senha")
    assert verify_password("minha-senha", hashed) is True
    assert verify_password("errada", hashed) is False

    token = "ya29.token-secreto-oauth"
    encrypted = encrypt_secret(token)
    assert encrypted != token
    assert decrypt_secret(encrypted) == token


def test_google_web_client_file_and_redirect_validation(tmp_path):
    redirect = "http://localhost:8000/api/v1/integrations/google/callback"
    path = tmp_path / "google-oauth-client.json"
    path.write_text(json.dumps({"web": {
        "client_id": "file-client", "client_secret": "secret-in-file", "redirect_uris": [redirect],
    }}), encoding="utf-8")
    settings = Settings(_env_file=None, google_client_id="seu_google_client_id",
        google_client_secret="seu_google_client_secret", google_redirect_uri=redirect)
    settings.load_google_oauth_file(path)
    assert settings.google_client_id == "file-client"
    assert settings.google_client_secret == "secret-in-file"

    direct = Settings(_env_file=None, google_client_id="env-client", google_client_secret="secret-from-env")
    direct.load_google_oauth_file(path)
    assert direct.google_client_id == "env-client"

    invalid = Settings(_env_file=None, google_client_id="", google_client_secret="",
        google_redirect_uri=redirect.replace("localhost", "127.0.0.1"))
    invalid.load_google_oauth_file(path)
    assert not invalid.google_client_id
    assert "redirecionamento" in invalid.google_setup_error
    assert "secret-in-file" not in invalid.google_setup_error


def test_google_oauth_state_expires_and_cannot_be_reused(db_session, demo_user, monkeypatch):
    now = utcnow()
    monkeypatch.setattr(integrations, "utcnow", lambda: now)
    monkeypatch.setattr(integrations, "is_google_configured", lambda: True)
    monkeypatch.setattr(integrations, "exchange_code_for_tokens", lambda _: pytest.fail("Tentativa inválida chegou ao Google."))
    db_session.add(UserSession(user_id=demo_user.id, session_token_hash=hash_token("browser-session"),
                               csrf_token="csrf", expires_at=now + timedelta(hours=1)))
    db_session.commit()
    request = Request({"type": "http", "method": "GET", "headers": [(b"cookie", b"uniflow_session=browser-session")]})

    def state():
        return parse_qs(urlsplit(integrations.google_connect(user=demo_user, db=db_session)["auth_url"]).query)["state"][0]

    old = state()
    now += timedelta(minutes=11)
    expired = integrations.google_callback(request, code="code", state=old, db=db_session)
    assert expired.headers["location"].endswith("google=expired")
    current = state()
    with sessionmaker(bind=db_session.get_bind())() as callback_session:
        denied = integrations.google_callback(request, state=current, error="access_denied", db=callback_session)
    assert denied.headers["location"].endswith("google=denied")
    replay = integrations.google_callback(request, code="code", state=current, db=db_session)
    assert replay.headers["location"].endswith("google=expired")


def test_local_accounts_cannot_reference_another_accounts_subject(db_session, demo_user):
    owner = User(email="outro@example.com", display_name="Outra pessoa", password_hash="unused")
    db_session.add(owner)
    db_session.flush()
    subject = Subject(user_id=owner.id, name="Disciplina privada")
    db_session.add(subject)
    db_session.commit()

    for create, payload in (
        (create_event, EventCreate(title="Evento", subject_id=subject.id)),
        (create_task, TaskCreate(title="Tarefa", subject_id=subject.id)),
    ):
        with pytest.raises(HTTPException) as error:
            create(payload, user=demo_user, db=db_session)
        assert error.value.status_code == 404


def test_shared_webhook_only_receives_the_initial_accounts_alerts(db_session, demo_user, monkeypatch):
    owner = User(email="dono@example.com", display_name="Dono", password_hash="unused")
    db_session.add(owner)
    db_session.flush()
    db_session.add_all([
        Task(user_id=demo_user.id, title="Entrega do convidado", due_at=utcnow() - timedelta(hours=1)),
        Task(user_id=owner.id, title="Entrega do dono", due_at=utcnow() - timedelta(hours=1)),
    ])
    db_session.commit()
    config = Settings(_env_file=None, alert_webhook_url="https://example.com/webhook", admin_email=owner.email)
    monkeypatch.setattr("app.integrations.notifier.get_settings", lambda: config)
    sent = []

    def send(title, body):
        sent.append(title)
        return True

    monkeypatch.setattr("app.integrations.notifier._send_external_webhook", send)
    evaluate_deadlines_and_notify(db_session, demo_user.id)
    evaluate_deadlines_and_notify(db_session, owner.id)
    assert sent == ["Tarefa atrasada: Entrega do dono"]
    assert db_session.query(Notification).count() == 2


def test_ssrf_blocks_private_and_loopback():
    with pytest.raises(ValueError):
        validate_public_ics_url("http://localhost:8000/calendar.ics")
    with pytest.raises(ValueError):
        validate_public_ics_url("http://127.0.0.1/secret.ics")
    with pytest.raises(ValueError):
        validate_public_ics_url("ftp://example.com/cal.ics")


def test_ics_fetch_uses_validated_address_and_preserves_hostname(monkeypatch):
    checked = []

    def resolve(host, port, *, type):
        assert (host, port, type) == ("calendar.example.com", 443, socket.SOCK_STREAM)
        checked.append("resolved")
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", port))]

    class Response(BytesIO):
        status = 200
        headers = Message()
        headers["ETag"] = '"calendar-v1"'

    class Connection:
        def __init__(self, hostname, address, port, timeout):
            assert (hostname, address, port) == ("calendar.example.com", "93.184.216.34", 443)

        def request(self, method, path, *, headers):
            assert (method, path) == ("GET", "/academic.ics?term=1")
            assert headers["Host"] == "calendar.example.com"
            assert headers["Accept-Encoding"] == "identity"

        def getresponse(self):
            return Response(b"calendar data")

        def close(self):
            checked.append("closed")

    monkeypatch.setattr(ical_sync.socket, "getaddrinfo", resolve)
    monkeypatch.setattr(ical_sync, "_PinnedHTTPSConnection", Connection)
    url = "https://calendar.example.com/academic.ics?term=1"
    assert ical_sync._fetch_public_ics(url, {}, 64, 5) == (200, {"ETag": '"calendar-v1"'}, b"calendar data")
    assert checked == ["resolved", "closed"]
    with pytest.raises(ValueError, match="limite de tamanho"):
        ical_sync._fetch_public_ics(url, {}, 4, 5)
    assert checked[-1] == "closed"


def test_ics_rejects_nonpublic_dns_results_before_connecting(monkeypatch):
    monkeypatch.setattr(ical_sync.socket, "getaddrinfo", lambda *_args, **_kwargs: [
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", 443)),
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("192.168.1.10", 443)),
    ])
    monkeypatch.setattr(ical_sync, "_PinnedHTTPSConnection", lambda *_: pytest.fail("Destino não aprovado."))
    with pytest.raises(ValueError, match="endereço público"):
        ical_sync._fetch_public_ics("https://calendar.example.com/academic.ics", {}, 64, 5)


def test_ics_import_idempotent_without_duplicates(db_session, demo_user):
    ics_bytes = b"""BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//UniFlow Test//PT-BR
BEGIN:VEVENT
UID:prova-test-001@uniflow
DTSTART:20261210T220000Z
DTEND:20261211T000000Z
SUMMARY:Prova de Redes
LOCATION:Sala 201
END:VEVENT
END:VCALENDAR"""

    source = CalendarSource(user_id=demo_user.id, name="Demo ICS", source_type="upload")
    db_session.add(source)
    db_session.commit()

    run1 = import_ics_content(db_session, demo_user.id, source, ics_bytes, trigger="manual")
    assert run1.status == "completed"
    assert run1.items_created == 1

    # Segunda execução com o mesmo conteúdo NÃO pode duplicar
    run2 = import_ics_content(db_session, demo_user.id, source, ics_bytes, trigger="manual")
    assert run2.status == "completed"
    assert run2.items_created == 0
    assert run2.items_unchanged == 1

    events = db_session.query(CalendarEvent).filter(CalendarEvent.user_id == demo_user.id).all()
    assert len(events) == 1
    assert events[0].is_read_only is True
    assert events[0].event_type == "exam"


def test_deadline_notifications_deduplication(db_session, demo_user):
    now = utcnow()
    task_overdue = Task(
        user_id=demo_user.id,
        title="Entrega atrasada",
        status="pending",
        priority="high",
        due_at=now - timedelta(hours=3),
    )
    task_soon = Task(
        user_id=demo_user.id,
        title="Entrega urgente",
        status="pending",
        priority="urgent",
        due_at=now + timedelta(minutes=45),
    )
    db_session.add_all([task_overdue, task_soon])
    db_session.commit()

    run1 = evaluate_deadlines_and_notify(db_session, demo_user.id, trigger="manual")
    assert run1.items_created == 2

    # Rodar novamente não cria notificações duplicadas
    run2 = evaluate_deadlines_and_notify(db_session, demo_user.id, trigger="manual")
    assert run2.items_created == 0
    assert db_session.query(Notification).count() == 2


def test_simulated_google_failure_is_logged_safely(db_session, demo_user):
    run = sync_google_calendar(db_session, demo_user.id, trigger="simulation", simulate_failure=True)
    assert run.status == "failed"
    assert run.error_summary is not None
    assert "503" in run.error_summary


def test_event_hash_detects_change():
    now = utcnow()
    ev = CalendarEvent(
        user_id="u1",
        title="Aula 1",
        all_day=False,
        start_at=now,
        end_at=now + timedelta(hours=1),
    )
    h1 = compute_event_hash(ev)
    ev.title = "Aula 1 — Sala alterada"
    h2 = compute_event_hash(ev)
    assert h1 != h2


def test_dashboard_groups_events_by_local_day(db_session, demo_user, monkeypatch):
    now = datetime(2026, 12, 4, 1, 0, tzinfo=timezone.utc)
    monkeypatch.setattr("app.api.v1.endpoints.dashboard.utcnow", lambda: now)
    demo_user.timezone = "America/Sao_Paulo"
    db_session.add_all([
        CalendarEvent(user_id=demo_user.id, title="À noite", start_at=now),
        CalendarEvent(user_id=demo_user.id, title="Próximo dia local", start_at=now + timedelta(hours=2)),
        CalendarEvent(
            user_id=demo_user.id, title="Evento de vários dias", all_day=True,
            start_date=date(2026, 12, 2), end_date=date(2026, 12, 4),
        ),
    ])
    db_session.commit()
    result = get_dashboard(user=demo_user, db=db_session)
    assert {event.title for event in result.today_events} == {"À noite", "Evento de vários dias"}


@pytest.fixture()
def google_connection(db_session, demo_user):
    conn = CalendarConnection(
        user_id=demo_user.id,
        connection_status="connected",
        access_token_encrypted=encrypt_secret("access-for-test"),
        refresh_token_encrypted=encrypt_secret("refresh-for-test"),
        token_expires_at=utcnow() + timedelta(hours=1),
    )
    db_session.add(conn)
    db_session.commit()
    return conn


def test_google_sync_exports_and_imports_without_duplicates(db_session, demo_user, google_connection, monkeypatch):
    now = utcnow() + timedelta(days=1)
    local = create_event(
        EventCreate(title="Prova criada no UniFlow", start_at=now, end_at=now + timedelta(hours=1), sync_to_google=True),
        user=demo_user,
        db=db_session,
    )
    google_events = {
        "google-event": {
            "id": "google-event",
            "summary": "Aula criada no Google",
            "start": {"date": now.date().isoformat()},
            "end": {"date": (now + timedelta(days=1)).date().isoformat()},
        },
    }
    calls = []

    def request(method, url, *, headers, params=None, json_body=None):
        calls.append(method)
        assert headers == {"Authorization": "Bearer access-for-test"}
        if method == "POST":
            # Simula o Google gravando a primeira tentativa e a resposta se perdendo.
            assert json_body["summary"] == local.title
            assert json_body["id"] == local.id.replace("-", "")
            google_events[json_body["id"]] = json_body
            return Response(409)
        if method == "PATCH":
            event_id = url.rsplit("/", 1)[-1]
            google_events[event_id].update(json_body)
            return Response(200, json=google_events[event_id])
        if params is None:
            return Response(200, json=google_events[url.rsplit("/", 1)[-1]])
        if calls.count("GET") == 2:
            assert "timeMin" in params
        else:
            assert params["syncToken"] == "next"
            assert "timeMin" not in params
        return Response(200, json={"items": list(google_events.values()), "nextSyncToken": "next"})

    monkeypatch.setattr("app.integrations.google_calendar.request_with_retry", request)

    first = trigger_google_sync(user=demo_user, db=db_session)
    second = trigger_google_sync(user=demo_user, db=db_session)

    assert first.status == second.status == "completed"
    assert first.items_created == 2
    assert second.items_created == 0
    assert calls == ["POST", "GET", "PATCH", "GET", "GET"]
    assert len(google_events) == 2
    events = list_events(user=demo_user, db=db_session)
    assert {(event.title, event.origin) for event in events} == {
        ("Prova criada no UniFlow", "uniflow"),
        ("Aula criada no Google", "google"),
    }
    assert next(event for event in events if event.origin == "google").all_day


@pytest.mark.parametrize("previously_skipped", [False, True])
def test_google_sync_moves_the_linked_task_deadline(
    db_session, demo_user, google_connection, monkeypatch, previously_skipped,
):
    due = utcnow().replace(microsecond=0) + timedelta(days=1)
    new_due = due + timedelta(hours=2)
    task = create_task(
        TaskCreate(title="Entrega de prova", due_at=due, sync_due_to_google=True, reminder_minutes=30),
        user=demo_user, db=db_session,
    )
    remote = {}
    changes = []
    methods = []

    def request(method, url, *, headers, params=None, json_body=None):
        methods.append(method)
        if method == "POST":
            remote.update(json_body)
            return Response(201, json=remote)
        assert method == "GET"
        if params is None:
            assert url.endswith("/" + remote["id"])
            return Response(200, json=remote)
        if not changes and "syncToken" not in params:
            return Response(200, json={"items": [remote], "nextSyncToken": "next"})
        items = changes[:]
        changes.clear()
        return Response(200, json={"items": items, "nextSyncToken": "next"})

    monkeypatch.setattr("app.integrations.google_calendar.request_with_retry", request)
    assert trigger_google_sync(user=demo_user, db=db_session).status == "completed"
    remote["start"] = {"dateTime": new_due.astimezone(timezone(timedelta(hours=-3))).isoformat()}
    remote["end"] = {"dateTime": (new_due + timedelta(minutes=5)).isoformat()}
    remote["summary"] = "Outro título no Google"
    if previously_skipped:
        google_connection.task_deadlines_reconciled = False
        db_session.commit()
    else:
        changes.append(remote)

    run = trigger_google_sync(user=demo_user, db=db_session)
    assert run.status == "completed"
    assert run.items_updated == 1
    assert ensure_utc(task.due_at) == new_due
    assert task.title == "Entrega de prova"
    assert task.reminder_minutes == 30
    event = db_session.query(CalendarEvent).filter_by(linked_task_id=task.id).one()
    assert ensure_utc(event.start_at) == new_due
    assert event.end_at is None
    assert db_session.query(ActivityEntry).filter_by(item_id=task.id, action="rescheduled").count() == 1

    assert trigger_google_sync(user=demo_user, db=db_session).items_updated == 0
    assert methods == ["POST", "GET", "GET"] + (["GET"] if previously_skipped else []) + ["GET"]


def test_google_sync_stops_when_renewed_token_is_rejected(db_session, demo_user, google_connection, monkeypatch):
    auth_headers = []

    def request(method, url, **kwargs):
        if method == "POST":
            assert kwargs["data"]["refresh_token"] == "refresh-for-test"
            return Response(200, json={"access_token": "renewed"})
        auth_headers.append(kwargs["headers"]["Authorization"])
        return Response(401)

    monkeypatch.setattr("app.integrations.google_calendar.request_with_retry", request)
    run = trigger_google_sync(user=demo_user, db=db_session)

    assert auth_headers == ["Bearer access-for-test", "Bearer renewed"]
    assert run.status == "failed"
    assert google_connection.connection_status == "needs_reauth"
    assert google_connection.last_error == run.error_summary


def test_edited_event_stays_pending_until_google_accepts_it(db_session, demo_user, google_connection, monkeypatch):
    start = utcnow() + timedelta(days=1)
    local = create_event(
        EventCreate(title="Prova", start_at=start, end_at=start + timedelta(hours=1), sync_to_google=True),
        user=demo_user, db=db_session,
    )
    remote = {}
    reject_update = True

    def request(method, url, *, headers, params=None, json_body=None):
        if method == "POST":
            remote.update(json_body)
            return Response(200, json=remote)
        if method == "PATCH":
            assert url.endswith(remote["id"])
            assert json_body["start"] == {"date": "2027-04-05", "dateTime": None, "timeZone": None}
            assert json_body["end"]["date"] == "2027-04-07"
            if reject_update:
                return Response(503)
            remote.update(json_body)
            return Response(200, json=remote)
        return Response(200, json={"items": [remote], "nextSyncToken": "cursor"})

    monkeypatch.setattr("app.integrations.google_calendar.request_with_retry", request)
    assert local.google_sync.status == "pending"
    assert trigger_google_sync(user=demo_user, db=db_session).status == "completed"
    original = list_events(user=demo_user, db=db_session)[0]
    assert original.google_sync.status == "synced"
    assert original.google_sync.last_synced_at

    updated = update_event(
        local.id,
        EventUpdate(title="Prova remarcada", all_day=True, start_date=date(2027, 4, 5), end_date=date(2027, 4, 7)),
        user=demo_user, db=db_session,
    )
    assert updated.start_at is None and updated.end_at is None
    assert updated.google_sync.status == "pending"
    assert updated.google_sync.last_synced_at == original.google_sync.last_synced_at
    assert trigger_google_sync(user=demo_user, db=db_session).status == "failed"
    pending = list_events(user=demo_user, db=db_session)[0]
    assert pending.title == "Prova remarcada"
    assert pending.google_sync.status == "pending"
    assert remote["summary"] == "Prova"

    reject_update = False
    assert trigger_google_sync(user=demo_user, db=db_session).status == "completed"
    synced = list_events(user=demo_user, db=db_session)[0]
    assert synced.google_sync.status == "synced"
    assert synced.google_sync.last_synced_at > original.google_sync.last_synced_at
    assert remote["summary"] == "Prova remarcada"


def test_additional_google_calendar_imports_events_without_affecting_primary(
    db_session, demo_user, google_connection, monkeypatch,
):
    calendar_id = "turma#1@group.calendar.google.com"
    extra_cursors = []
    remote_event = {
        "id": "same-id",
        "summary": "Aula no calendário adicional",
        "start": {"date": "2026-12-03"},
        "end": {"date": "2026-12-04"},
    }

    def request(method, url, *, params, headers):
        assert method == "GET"
        if url.endswith("/primary/events"):
            assert params.get("syncToken") in (None, "primary-cursor")
            primary = {**remote_event, "summary": "Evento no calendário principal"}
            return Response(200, json={"items": [primary], "nextSyncToken": "primary-cursor"})
        assert url.endswith("/turma%231%40group.calendar.google.com/events")
        if params.get("fields") == "kind":
            return Response(200, json={"kind": "calendar#events"})
        extra_cursors.append(params.get("syncToken"))
        return Response(200, json={"items": [remote_event], "nextSyncToken": "extra-cursor"})

    monkeypatch.setattr("app.integrations.google_calendar.request_with_retry", request)
    calendar = add_google_calendar(GoogleCalendarCreate(calendar_id=calendar_id), user=demo_user, db=db_session)

    for _ in range(2):
        assert trigger_google_sync(user=demo_user, db=db_session).status == "completed"
    events = list_events(user=demo_user, db=db_session)
    assert extra_cursors == [None, "extra-cursor"]
    assert {(event.title, event.is_read_only) for event in events} == {
        ("Aula no calendário adicional", True),
        ("Evento no calendário principal", False),
    }

    remove_google_calendar(calendar.id, user=demo_user, db=db_session)
    assert trigger_google_sync(user=demo_user, db=db_session).status == "completed"
    assert extra_cursors == [None, "extra-cursor"]
    assert [event.title for event in list_events(user=demo_user, db=db_session)] == ["Evento no calendário principal"]


def test_deadline_agenda_and_dashboard_survive_many_overdue_items(db_session, demo_user, monkeypatch):
    from app.api.v1.endpoints import dashboard
    from app.api.v1.endpoints.tasks import delete_task, restore_task, update_task
    from app.schemas.dto import TaskUpdate

    now = datetime(2026, 12, 19, 13, tzinfo=timezone.utc)
    monkeypatch.setattr(dashboard, "utcnow", lambda: now)
    for index in range(9):
        create_task(TaskCreate(title=f"Atrasada {index}", due_at=now - timedelta(days=1)), demo_user, db_session)
    task = create_task(TaskCreate(title="Entrega de hoje", due_at=now + timedelta(hours=2), priority="urgent"), demo_user, db_session)
    projected = next(event for event in list_events(user=demo_user, db=db_session) if event.linked_task_id == task.id)
    assert projected.end_at is None and not projected.sync_to_google
    data = get_dashboard(demo_user, db_session)
    assert data.overdue_count == 9
    assert [row.id for row in data.today_tasks] == [task.id]
    assert not data.today_events
    update_task(task.id, TaskUpdate(status="completed"), demo_user, db_session)
    assert not any(event.linked_task_id == task.id for event in list_events(user=demo_user, db=db_session))
    update_task(task.id, TaskUpdate(status="pending"), demo_user, db_session)
    delete_task(task.id, demo_user, db_session)
    restore_task(task.id, demo_user, db_session)
    assert [event.id for event in list_events(user=demo_user, db=db_session) if event.linked_task_id == task.id] == [projected.id]


def test_daily_tasks_keep_local_time_and_have_independent_occurrences(db_session, demo_user, monkeypatch):
    from app.api.v1.endpoints import tasks
    from app.automation.reminders import reminder_times
    from app.schemas.dto import TaskUpdate
    from app.task_schedule import materialize_daily_tasks

    now = datetime(2026, 3, 7, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(tasks, "utcnow", lambda: now)
    demo_user.timezone = "America/New_York"
    first = tasks.create_task(TaskCreate(
        title="Estudar", repeat_daily=True, due_at=datetime.fromisoformat("2026-03-07T19:00-05:00"),
        reminder_minutes=30, sync_due_to_google=True,
    ), demo_user, db_session)
    occurrences = tasks.list_tasks(user=demo_user, db=db_session)
    assert first.repeat_daily
    assert [ensure_utc(task.due_at).isoformat() for task in occurrences[:3]] == [
        "2026-03-08T00:00:00+00:00",
        "2026-03-08T23:00:00+00:00",
        "2026-03-09T23:00:00+00:00",
    ]
    assert all(task.daily_series_id == first.daily_series_id and task.repeat_daily for task in occurrences)
    assert reminder_times(occurrences[1]) == (ensure_utc(occurrences[1].due_at) - timedelta(minutes=30),)
    assert {event.linked_task_id for event in list_events(user=demo_user, db=db_session)} == {task.id for task in occurrences}

    now += timedelta(days=2)
    tasks.update_task(first.id, TaskUpdate(status="completed"), demo_user, db_session)
    materialize_daily_tasks(db_session, now)
    materialize_daily_tasks(db_session, now)
    extended = tasks.list_tasks(user=demo_user, db=db_session)
    assert len(extended) == len(occurrences) + 2 == len({task.due_at for task in extended})
    assert [task.status for task in extended] == ["completed"] + ["pending"] * (len(extended) - 1)

    tasks.stop_repeating_task(first.id, demo_user, db_session)
    materialize_daily_tasks(db_session, now + timedelta(days=10))
    remaining = tasks.list_tasks(user=demo_user, db=db_session)
    assert remaining == extended[:2]
    assert all(not task.repeat_daily for task in remaining)
    assert [event.linked_task_id for event in list_events(user=demo_user, db=db_session)] == [remaining[1].id]
    assert len(tasks.list_tasks(deleted=True, user=demo_user, db=db_session)) == len(extended) - len(remaining)


def test_daily_task_requires_date_and_time(db_session, demo_user):
    with pytest.raises(HTTPException) as error:
        create_task(TaskCreate(title="Estudar", repeat_daily=True), demo_user, db_session)
    assert error.value.status_code == 422
    assert db_session.query(Task).count() == 0


def test_manual_series_scopes_and_dst(db_session, demo_user):
    from app.api.v1.endpoints.events import delete_event, restore_event

    series = create_event(EventCreate(
        title="Aula Redes", timezone="America/New_York", repeat_every="weekly", repeat_count=3,
        start_at=datetime.fromisoformat("2026-03-02T09:00-05:00"), end_at=datetime.fromisoformat("2026-03-02T10:00-05:00"),
    ), demo_user, db_session)
    events = list_events(user=demo_user, db=db_session)
    assert [event.series_id for event in events] == [series.series_id] * 3
    assert [event.start_at.hour for event in events] == [14, 13, 13]
    update_event(events[1].id, EventUpdate(title="Aula Redes II"), demo_user, db_session, scope="following")
    assert [event.title for event in list_events(user=demo_user, db=db_session)] == ["Aula Redes", "Aula Redes II", "Aula Redes II"]
    delete_event(events[0].id, demo_user, db_session)
    delete_event(events[1].id, demo_user, db_session, scope="following")
    assert not list_events(user=demo_user, db=db_session)
    restore_event(events[1].id, demo_user, db_session, scope="all")
    assert [event.id for event in list_events(user=demo_user, db=db_session)] == [events[1].id, events[2].id]


def test_ics_series_includes_overrides_exdates_rdates_and_is_idempotent(db_session, demo_user):
    source = CalendarSource(user_id=demo_user.id, name="Faculdade", source_type="upload")
    db_session.add(source)
    db_session.commit()
    content = "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//UniFlow Tests//PT",
        "BEGIN:VEVENT", "UID:aula@example.com", "DTSTAMP:20260201T000000Z",
        "DTSTART;TZID=America/New_York:20260302T090000", "DURATION:PT90M",
        "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE;TZID=America/New_York:20260316T090000",
        "RDATE;TZID=America/New_York:20260324T090000", "SUMMARY:Aula de Marcha",
        "DESCRIPTION:Material para revisão", "END:VEVENT",
        "BEGIN:VEVENT", "UID:aula@example.com", "RECURRENCE-ID;TZID=America/New_York:20260309T090000",
        "DTSTART;TZID=America/New_York:20260310T110000", "SUMMARY:Aula remarcada", "END:VEVENT",
        "BEGIN:VEVENT", "UID:aula@example.com", "RECURRENCE-ID;TZID=America/New_York:20260323T090000",
        "STATUS:CANCELLED", "END:VEVENT", "END:VCALENDAR", "",
    ]).encode()
    run = import_ics_content(db_session, demo_user.id, source, content)
    assert (run.status, run.items_created) == ("completed", 3)
    events = list_events(user=demo_user, db=db_session)
    assert [event.start_at.day for event in events] == [2, 10, 24]
    assert [event.start_at.hour for event in events] == [14, 15, 13]
    assert {event.description for event in events} == {"Material para revisão"}
    assert {event.source_name for event in events} == {"Faculdade"}
    assert all((event.end_at - event.start_at) == timedelta(minutes=90) for event in events)
    again = import_ics_content(db_session, demo_user.id, source, content)
    assert (again.items_created, again.items_updated, again.items_deleted, again.items_unchanged) == (0, 0, 0, 3)
    unsupported = content.replace(b"FREQ=WEEKLY", b"FREQ=MINUTELY")
    assert import_ics_content(db_session, demo_user.id, source, unsupported).status == "failed"
    assert [item.id for item in list_events(user=demo_user, db=db_session)] == [item.id for item in events]


def test_additive_upgrade_backfills_existing_tasks(tmp_path):
    from sqlalchemy import inspect, text
    from sqlalchemy.orm import Session
    from app.db.upgrade import upgrade_schema

    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        user = User(email="legacy@example.com", display_name="Conta anterior", password_hash="unused")
        db.add(user)
        db.flush()
        task = Task(user_id=user.id, title="Prazo anterior", due_at=utcnow())
        db.add(task)
        db.commit()
        task_id = task.id
    with engine.begin() as conn:
        conn.execute(text("DROP INDEX IF EXISTS ix_calendar_events_series_id"))
        for table, fields in (("subjects", ["institution"]), ("calendar_events", ["series_id", "series_index"]), ("tasks", ["reminder_minutes"])):
            for field in fields:
                conn.exec_driver_sql(f"ALTER TABLE {table} DROP COLUMN {field}")
    upgrade_schema(engine)
    upgrade_schema(engine)
    assert "institution" in {column["name"] for column in inspect(engine).get_columns("subjects")}
    with Session(engine) as db:
        event = db.query(CalendarEvent).filter_by(linked_task_id=task_id).one()
        assert event.end_at is None
        assert event.deleted_at is None
        assert event.sync_to_google is False
