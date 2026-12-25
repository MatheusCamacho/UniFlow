from sqlalchemy import inspect, or_, text
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.entities import CalendarEvent, DailyTaskSeries, OPEN_TASK_STATUSES, Task
from app.task_schedule import sync_linked_event_for_task


def upgrade_schema(engine) -> None:
    additions = {
        "users": {"email_verified_at": "TIMESTAMP WITH TIME ZONE"},
        "user_sessions": {"email_change_until": "TIMESTAMP WITH TIME ZONE"},
        "subjects": {"institution": "VARCHAR(120)"},
        "push_devices": {"transport": "VARCHAR(12) NOT NULL DEFAULT 'web'", "fcm_token_hash": "VARCHAR(64)"},
        "tasks": {
            "reminder_minutes": "INTEGER",
            "daily_series_id": "VARCHAR(36) REFERENCES daily_task_series(id) ON DELETE SET NULL",
        },
        "calendar_connections": {"task_deadlines_reconciled": "BOOLEAN NOT NULL DEFAULT FALSE"},
        "activity_entries": {"institution": "VARCHAR(120)", "note": "TEXT"},
        "calendar_events": {
            "series_id": "VARCHAR(36)", "series_index": "INTEGER",
            "reminder_minutes": "INTEGER NOT NULL DEFAULT 30",
        },
    }
    with engine.begin() as connection:
        if connection.dialect.name == "postgresql":
            connection.execute(text("SELECT pg_advisory_xact_lock(1000)"))
        elif connection.dialect.name == "sqlite":
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        inspector = inspect(connection)
        if inspector.has_table("tasks"):
            DailyTaskSeries.__table__.create(connection, checkfirst=True)
        backfill = False
        for table, columns in additions.items():
            if not inspector.has_table(table):
                continue
            existing = {column["name"] for column in inspector.get_columns(table)}
            for name, column_type in columns.items():
                if name not in existing:
                    connection.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {column_type}")
                    backfill |= table == "tasks" and name == "reminder_minutes"
        Base.metadata.create_all(bind=connection)
        connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_tasks_daily_series_id ON tasks (daily_series_id)")
        connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_calendar_events_series_id ON calendar_events (series_id)")
        connection.exec_driver_sql("CREATE UNIQUE INDEX IF NOT EXISTS ix_push_devices_fcm_token_hash ON push_devices (fcm_token_hash)")
        if backfill:
            with Session(bind=connection) as db:
                for task in db.query(Task).filter(or_(
                    (Task.due_at.is_not(None) & Task.deleted_at.is_(None) & (Task.status.in_(OPEN_TASK_STATUSES))),
                    db.query(CalendarEvent.id).filter(CalendarEvent.linked_task_id == Task.id).exists(),
                )).yield_per(100):
                    sync_linked_event_for_task(db, task)
                db.flush()
