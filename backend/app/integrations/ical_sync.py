from datetime import date, datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException, HTTPSConnection
import ipaddress
import logging
import socket
import ssl
import time
from urllib.parse import quote, urlsplit, urlunsplit
from icalendar import Calendar
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.base import utcnow
from app.integrations.google_calendar import compute_event_hash
from app.integrations.http_client import ExternalServiceError
from app.models.entities import (
    CalendarEvent,
    CalendarSource,
    ExternalEventMapping,
    SyncRun,
)

logger = logging.getLogger("uniflow.ics")
IP_TRANSLATION_NETWORKS = tuple(
    ipaddress.ip_network(net) for net in ("64:ff9b::/96", "64:ff9b:1::/48", "2001::/32", "2002::/16")
)


def _resolve_ics_url(url: str) -> tuple[str, str, int, str, tuple[str, ...]]:
    parsed = urlsplit(url)
    if parsed.scheme not in ("https", "http"):
        raise ValueError("A URL do calendário ICS deve usar protocolo HTTPS (ou HTTP).")
    if not parsed.hostname:
        raise ValueError("URL inválida: host ausente.")
    if parsed.username is not None or parsed.password is not None or "%" in parsed.hostname or "\\" in parsed.netloc:
        raise ValueError("A URL do calendário ICS contém um host ou credenciais inválidos.")

    hostname = parsed.hostname.lower().encode("idna").decode("ascii")
    default_port = 443 if parsed.scheme == "https" else 80
    port = parsed.port if parsed.port is not None else default_port
    if port == 0:
        raise ValueError("A porta do calendário ICS é inválida.")

    try:
        addr_info = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Não foi possível resolver o host '{hostname}'.") from exc

    addresses = []
    for _, _, _, _, sockaddr in addr_info:
        ip_obj = ipaddress.ip_address(sockaddr[0])
        if isinstance(ip_obj, ipaddress.IPv6Address):
            if any(ip_obj in network for network in IP_TRANSLATION_NETWORKS):
                raise ValueError("O destino do calendário ICS deve ter um endereço público direto.")
            ip_obj = ip_obj.ipv4_mapped or ip_obj
        if not ip_obj.is_global or ip_obj.is_reserved or ip_obj.is_multicast:
            raise ValueError("O destino do calendário ICS deve ter um endereço público.")
        addresses.append(str(ip_obj))
    if not addresses:
        raise ValueError("O host do calendário ICS não retornou um endereço público.")

    path = quote(parsed.path or "/", safe="/:%@!$&'()*+,;=")
    query = quote(parsed.query, safe="/%:@!$&'()*+,;=?[]")
    if path.startswith("//"):
        raise ValueError("O caminho do calendário ICS deve estar codificado em uma URL válida.")
    target = urlunsplit(("", "", path, query, ""))
    return parsed.scheme, hostname, port, target, tuple(dict.fromkeys(addresses))


def validate_public_ics_url(url: str) -> None:
    _resolve_ics_url(url)


class _PinnedHTTPSConnection(HTTPSConnection):
    def __init__(self, hostname: str, address: str, port: int, timeout: float):
        self.tls_context = ssl.create_default_context()
        super().__init__(hostname, port, timeout=timeout, context=self.tls_context)
        self.address = address

    def connect(self) -> None:
        sock = socket.create_connection((self.address, self.port), self.timeout)
        try:
            self.sock = self.tls_context.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise


def _fetch_public_ics(url: str, headers: dict[str, str], max_bytes: int, timeout: float) -> tuple[int, dict, bytes]:
    scheme, hostname, port, target, addresses = _resolve_ics_url(url)
    host_header = f"[{hostname}]" if ":" in hostname else hostname
    if port != (443 if scheme == "https" else 80):
        host_header += f":{port}"
    request_headers = {**headers, "Host": host_header, "Accept-Encoding": "identity"}
    deadline = time.monotonic() + timeout

    for address in addresses:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        connection = (
            _PinnedHTTPSConnection(hostname, address, port, remaining)
            if scheme == "https" else HTTPConnection(address, port, timeout=remaining)
        )
        try:
            connection.request("GET", target, headers=request_headers)
            with connection.getresponse() as response:
                if response.status not in (200, 304):
                    raise ExternalServiceError(f"Feed ICS respondeu HTTP {response.status}.", response.status)
                body = bytearray()
                if response.status == 200:
                    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                        raise ValueError("O feed ICS respondeu com uma codificação de conteúdo incompatível.")
                    while len(body) <= max_bytes:
                        if time.monotonic() >= deadline:
                            raise ExternalServiceError("Tempo limite excedido ao baixar o feed ICS.")
                        chunk = response.read1(min(65536, max_bytes - len(body) + 1))
                        if not chunk:
                            break
                        body.extend(chunk)
                    if len(body) > max_bytes:
                        raise ValueError("O calendário ICS excede o limite de tamanho.")
                validators = {}
                for key in ("ETag", "Last-Modified"):
                    value = response.headers.get(key)
                    if value and len(value) <= 255 and all(32 <= ord(char) <= 126 for char in value):
                        validators[key] = value
                return response.status, validators, bytes(body)
        except (OSError, HTTPException):
            continue
        finally:
            connection.close()

    raise ExternalServiceError("Não foi possível conectar ao feed ICS.")


def _classify_event_type(summary: str, categories: str) -> str:
    text = f"{summary} {categories}".lower()
    if any(k in text for k in ("prova", "avaliação", "avaliacao", "exame", "exam")):
        return "exam"
    if any(k in text for k in ("trabalho", "entrega", "projeto", "assignment")):
        return "assignment"
    if any(k in text for k in ("aula", "class", "disciplina", "lab")):
        return "class"
    return "academic"


def _normalize_dt(dt_val) -> tuple[bool, datetime | None, date | None]:
    """Normaliza DTSTART/DTEND do RFC 5545 diferenciando dia inteiro vs instante UTC."""
    if isinstance(dt_val, datetime):
        if dt_val.tzinfo is None:
            dt_val = dt_val.replace(tzinfo=timezone(timedelta(hours=-3)))
        return False, dt_val.astimezone(timezone.utc), None
    if isinstance(dt_val, date):
        return True, None, dt_val
    return False, None, None


def import_ics_content(
    db: Session,
    user_id: str,
    source: CalendarSource,
    raw_bytes: bytes,
    trigger: str = "manual",
) -> SyncRun:
    """Faz o parse de conteúdo .ics (RFC 5545) e realiza upsert idempotente por UID."""
    run = SyncRun(user_id=user_id, provider="ics", trigger=trigger, status="running")
    db.add(run)
    db.commit()
    db.refresh(run)

    try:
        cal = Calendar.from_ical(raw_bytes)
        seen_uids: set[str] = set()

        for component in cal.walk("VEVENT"):
            uid = str(component.get("uid") or "").strip()
            if not uid:
                continue

            recurrence_id = component.get("recurrence-id")
            ext_id = f"{uid}::{recurrence_id.dt.isoformat()}" if recurrence_id else uid
            seen_uids.add(ext_id)

            summary = str(component.get("summary") or "Evento acadêmico").strip()[:200]
            description = str(component.get("description") or "").strip() or None
            location = str(component.get("location") or "").strip()[:240] or None
            categories_raw = component.get("categories")
            categories = str(categories_raw.to_ical().decode("utf-8", errors="ignore")) if hasattr(categories_raw, "to_ical") else str(categories_raw or "")

            dtstart_prop = component.get("dtstart")
            if not dtstart_prop:
                continue

            all_day, start_at, start_date = _normalize_dt(dtstart_prop.dt)
            dtend_prop = component.get("dtend")
            if dtend_prop:
                _, end_at, end_date = _normalize_dt(dtend_prop.dt)
            else:
                end_at = (start_at + timedelta(hours=1)) if start_at else None
                end_date = (start_date + timedelta(days=1)) if start_date else None

            if not all_day and start_at and (not end_at or end_at <= start_at):
                end_at = start_at + timedelta(hours=1)
            if all_day and start_date and (not end_date or end_date <= start_date):
                end_date = start_date + timedelta(days=1)

            event_type = _classify_event_type(summary, categories)

            mapping = (
                db.query(ExternalEventMapping)
                .filter(
                    ExternalEventMapping.provider == "ics",
                    ExternalEventMapping.calendar_source_id == source.id,
                    ExternalEventMapping.external_event_id == ext_id,
                )
                .first()
            )

            if mapping and mapping.event:
                ev = mapping.event
                ev.title = summary
                ev.description = description
                ev.location = location
                ev.event_type = event_type
                ev.all_day = all_day
                ev.start_at = start_at
                ev.end_at = end_at
                ev.start_date = start_date
                ev.end_date = end_date
                ev.deleted_at = None
                ev.is_read_only = True
                new_hash = compute_event_hash(ev)
                if mapping.last_synced_hash != new_hash:
                    mapping.last_synced_hash = new_hash
                    run.items_updated += 1
                else:
                    run.items_unchanged += 1
            else:
                ev = CalendarEvent(
                    user_id=user_id,
                    title=summary,
                    description=description,
                    location=location,
                    event_type=event_type,
                    all_day=all_day,
                    start_at=start_at,
                    end_at=end_at,
                    start_date=start_date,
                    end_date=end_date,
                    origin="ics",
                    sync_to_google=False,
                    is_read_only=True,
                )
                db.add(ev)
                db.flush()
                db.add(
                    ExternalEventMapping(
                        calendar_event_id=ev.id,
                        provider="ics",
                        calendar_source_id=source.id,
                        external_event_id=ext_id,
                        last_synced_hash=compute_event_hash(ev),
                    )
                )
                run.items_created += 1

        # Remove logicamente eventos que desapareceram do feed ICS (sem tocar nos manuais)
        existing_mappings = (
            db.query(ExternalEventMapping)
            .filter(
                ExternalEventMapping.provider == "ics",
                ExternalEventMapping.calendar_source_id == source.id,
            )
            .all()
        )
        for m in existing_mappings:
            if m.external_event_id not in seen_uids and m.event and m.event.deleted_at is None:
                m.event.deleted_at = utcnow()
                run.items_deleted += 1

        source.last_fetched_at = utcnow()
        source.last_error = None
        run.status = "completed"
        run.finished_at = utcnow()
        db.commit()
        return run

    except Exception as exc:
        db.rollback()
        logger.warning("Falha ao importar calendário ICS (%s).", type(exc).__name__)
        source.last_error = "Não foi possível importar os eventos deste calendário ICS."
        run.status = "failed"
        run.finished_at = utcnow()
        run.error_summary = source.last_error
        db.commit()
        return run


def sync_ics_url_source(db: Session, source: CalendarSource, trigger: str = "scheduled") -> SyncRun:
    """Baixa feed ICS via HTTPS usando ETag/Last-Modified e validação anti-SSRF."""
    settings = get_settings()
    if source.source_type != "url" or not source.url_encrypted:
        run = SyncRun(
            user_id=source.user_id,
            provider="ics",
            trigger=trigger,
            status="completed",
            finished_at=utcnow(),
            error_summary="Fonte baseada em upload manual.",
        )
        db.add(run)
        db.commit()
        return run

    try:
        url = decrypt_secret(source.url_encrypted)
        headers: dict[str, str] = {"Accept": "text/calendar, text/plain"}
        if source.etag:
            headers["If-None-Match"] = source.etag
        if source.last_modified_header:
            headers["If-Modified-Since"] = source.last_modified_header

        status, validators, content = _fetch_public_ics(url, headers, settings.ics_max_bytes, settings.http_timeout_seconds)

        if status == 304:
            source.last_fetched_at = utcnow()
            source.last_error = None
            run = SyncRun(
                user_id=source.user_id,
                provider="ics",
                trigger=trigger,
                status="completed",
                finished_at=utcnow(),
            )
            db.add(run)
            db.commit()
            return run

        run = import_ics_content(db, source.user_id, source, content, trigger=trigger)
        if run.status == "completed":
            source.etag = validators.get("ETag")
            source.last_modified_header = validators.get("Last-Modified")
            db.commit()
        return run

    except Exception as exc:
        source.last_error = str(exc)[:500]
        run = SyncRun(
            user_id=source.user_id,
            provider="ics",
            trigger=trigger,
            status="failed",
            finished_at=utcnow(),
            error_summary=str(exc)[:500],
        )
        db.add(run)
        db.commit()
        return run
