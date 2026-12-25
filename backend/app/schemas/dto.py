from datetime import date, datetime
import re
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from app.db.base import ensure_utc


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --- Auth ---
class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=128)


def normalize_email(email: str) -> str:
    email = email.strip().lower()
    if not re.fullmatch(r"[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+", email) or len(email) > 255:
        raise ValueError("Informe um endereço de e-mail válido.")
    return email


class AccountSettings(BaseModel):
    display_name: str = Field(min_length=2, max_length=120)
    timezone: str = Field(default="America/Sao_Paulo", max_length=64)

    @field_validator("display_name", mode="before")
    @classmethod
    def strip_name(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Selecione um fuso horário válido.") from None
        return value


class RegisterRequest(AccountSettings):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=12, max_length=128)

    @field_validator("password", mode="before")
    @classmethod
    def validate_password_length(cls, value):
        if isinstance(value, str) and len(value) < 12:
            raise ValueError("Use pelo menos 12 caracteres na senha.")
        return value

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return normalize_email(value)


class EmailUnlockRequest(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class EmailChangeRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return normalize_email(value)


class PasswordResetRequest(BaseModel):
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    password: str = Field(min_length=12, max_length=128)


class EmailCodeRequest(BaseModel):
    code: str = Field(pattern=r"^[0-9]{8}$")


class DeleteAccountRequest(BaseModel):
    confirmation: Literal["EXCLUIR"]


class UserOut(ORMModel):
    id: str
    email: str
    email_verified_at: datetime | None = None
    display_name: str
    timezone: str


class AuthResponse(BaseModel):
    user: UserOut
    csrf_token: str


# --- Subjects ---
class SubjectCreate(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    code: str | None = Field(default=None, max_length=60)
    professor: str | None = Field(default=None, max_length=160)
    term: str | None = Field(default=None, max_length=80)
    institution: str | None = Field(default=None, max_length=120)
    color: str = Field(default="#365D73", pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None


class SubjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=160)
    code: str | None = Field(default=None, max_length=60)
    professor: str | None = Field(default=None, max_length=160)
    term: str | None = Field(default=None, max_length=80)
    institution: str | None = Field(default=None, max_length=120)
    color: str | None = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")
    description: str | None = None
    is_archived: bool | None = None


class SubjectOut(ORMModel):
    id: str
    name: str
    code: str | None
    professor: str | None
    term: str | None
    institution: str | None
    color: str
    description: str | None
    is_archived: bool


# --- Tasks ---
TaskStatus = Literal["pending", "in_progress", "completed", "cancelled", "deadline_closed"]
TaskPriority = Literal["low", "normal", "high", "urgent"]


class TaskCreate(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    description: str | None = None
    subject_id: str | None = None
    status: TaskStatus = "pending"
    priority: TaskPriority = "normal"
    due_at: datetime | None = None
    estimated_minutes: int | None = Field(default=None, gt=0, le=1440)
    reminder_minutes: int | None = Field(default=None, ge=0, le=10080)
    sync_due_to_google: bool = False
    repeat_daily: bool = False


class TaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=2, max_length=200)
    description: str | None = None
    subject_id: str | None = None
    status: TaskStatus | None = None
    priority: TaskPriority | None = None
    due_at: datetime | None = None
    estimated_minutes: int | None = Field(default=None, gt=0, le=1440)
    reminder_minutes: int | None = Field(default=None, ge=0, le=10080)
    sync_due_to_google: bool | None = None


class OverdueTaskResolution(BaseModel):
    status: Literal["completed", "cancelled", "deadline_closed"]
    expected_due_at: datetime


class TaskOut(ORMModel):
    id: str
    subject_id: str | None
    title: str
    description: str | None
    status: str
    priority: str
    due_at: datetime | None
    estimated_minutes: int | None
    reminder_minutes: int | None
    sync_due_to_google: bool
    repeat_daily: bool = False
    completed_at: datetime | None
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    subject: SubjectOut | None = None

    @field_serializer("due_at", "completed_at", "created_at", "updated_at", "deleted_at")
    def serialize_utc(self, value: datetime | None) -> datetime | None:
        return ensure_utc(value)


# --- Calendar Events ---
EventType = Literal["class", "exam", "assignment", "academic", "personal", "travel", "other"]


class EventCreate(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    description: str | None = None
    location: str | None = Field(default=None, max_length=240)
    subject_id: str | None = None
    event_type: EventType = "academic"
    all_day: bool = False
    start_at: datetime | None = None
    end_at: datetime | None = None
    start_date: date | None = None
    end_date: date | None = None
    timezone: str = "America/Sao_Paulo"
    sync_to_google: bool = False
    reminder_minutes: int = Field(default=30, ge=0, le=1440)
    repeat_every: Literal["daily", "weekly", "biweekly"] | None = None
    repeat_count: int = Field(default=1, ge=1, le=104)

    @field_validator("end_at")
    @classmethod
    def check_timed_range(cls, v, info):
        start_at = info.data.get("start_at")
        if not info.data.get("all_day") and start_at and v and ensure_utc(v) <= ensure_utc(start_at):
            raise ValueError("end_at deve ser posterior a start_at.")
        return v


class EventUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=2, max_length=200)
    description: str | None = None
    location: str | None = Field(default=None, max_length=240)
    subject_id: str | None = None
    event_type: EventType | None = None
    all_day: bool | None = None
    start_at: datetime | None = None
    end_at: datetime | None = None
    start_date: date | None = None
    end_date: date | None = None
    sync_to_google: bool | None = None
    timezone: str | None = None
    reminder_minutes: int | None = Field(default=None, ge=0, le=1440)


class EventGoogleSyncOut(BaseModel):
    status: Literal["synced", "pending", "paused"]
    calendar_id: str
    connection_status: str
    last_synced_at: datetime | None = None
    is_linked: bool


class EventOut(ORMModel):
    id: str
    subject_id: str | None
    linked_task_id: str | None
    series_id: str | None
    series_index: int | None
    title: str
    description: str | None
    location: str | None
    event_type: str
    all_day: bool
    start_at: datetime | None
    end_at: datetime | None
    start_date: date | None
    end_date: date | None
    timezone: str
    origin: str
    sync_to_google: bool
    is_read_only: bool
    subject: SubjectOut | None = None
    created_at: datetime
    updated_at: datetime
    deleted_at: datetime | None
    google_sync: EventGoogleSyncOut | None = None
    source_name: str | None = None
    task_estimated_minutes: int | None = None
    reminder_minutes: int

    @field_serializer("start_at", "end_at", "created_at", "updated_at", "deleted_at")
    def serialize_timed_event(self, value: datetime | None) -> datetime | None:
        return ensure_utc(value)


# --- Integrations & Sync ---
class CalendarSourceCreate(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    url: str = Field(min_length=8, max_length=2000)


class CalendarSourceOut(ORMModel):
    id: str
    name: str
    source_type: str
    last_fetched_at: datetime | None
    is_enabled: bool
    last_error: str | None


class GoogleStatusOut(BaseModel):
    configured: bool
    connection_status: str
    account_email: str | None = None
    calendar_id: str | None = None
    last_synced_at: datetime | None = None
    last_error: str | None = None


class GoogleSetupOut(BaseModel):
    managed: bool = False
    redirect_uri: str
    setup_error: str | None = None


class GoogleCalendarCreate(BaseModel):
    calendar_id: str = Field(min_length=1, max_length=255)

    @field_validator("calendar_id", mode="before")
    @classmethod
    def trim_calendar_id(cls, value):
        return value.strip() if isinstance(value, str) else value


class GoogleCalendarOut(ORMModel):
    id: str
    calendar_id: str
    last_error: str | None


class SyncRunOut(ORMModel):
    id: str
    provider: str
    trigger: str
    status: str
    started_at: datetime
    finished_at: datetime | None
    items_created: int
    items_updated: int
    items_deleted: int
    items_unchanged: int
    error_summary: str | None


class NotificationOut(ORMModel):
    id: str
    notification_type: str
    title: str
    body: str
    related_task_id: str | None
    related_event_id: str | None
    webhook_sent: bool
    read_at: datetime | None
    created_at: datetime


class DashboardOut(BaseModel):
    today_events: list[EventOut]
    next_event: EventOut | None
    today_tasks: list[TaskOut]
    weekly_rescheduled: int
    overdue_tasks: list[TaskOut]
    upcoming_tasks: list[TaskOut]
    weekly_completed: int
    weekly_pending: int
    overdue_count: int
    google_status: GoogleStatusOut
    unread_notifications: int
