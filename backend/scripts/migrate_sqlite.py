"""Copia os dados locais para um Postgres vazio, preservando os IDs."""
import argparse
from getpass import getpass
import os
from pathlib import Path
import sys

from sqlalchemy import DateTime, create_engine, inspect, select, text
from sqlalchemy.exc import SQLAlchemyError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.security import hash_password, verify_password
from app.db.base import Base, ensure_utc
from app.models import entities  # noqa: F401 — registra as tabelas


def copy_data(source_path: Path, target_url: str) -> dict[str, int]:
    source_engine = create_engine(f"sqlite:///{source_path.as_uri()}?mode=ro&uri=true")
    target_engine = create_engine(target_url, hide_parameters=True)
    counts = {}
    try:
        with source_engine.connect() as source, target_engine.begin() as target:
            target.execute(text("SELECT pg_advisory_xact_lock(1000)"))
            Base.metadata.create_all(target)
            tables = Base.metadata.sorted_tables
            for table in tables:
                if target.execute(select(table).limit(1)).first() is not None:
                    raise ValueError("O Postgres de destino precisa estar vazio.")

            source_tables = set(inspect(source).get_table_names())
            for table in tables:
                if table.name not in source_tables or table.name in {"user_sessions", "google_oauth_attempts"}:
                    continue
                date_columns = [
                    column.name for column in table.columns
                    if isinstance(column.type, DateTime) and column.type.timezone
                ]
                count = 0
                for batch in source.execute(select(table)).mappings().partitions(500):
                    rows = [dict(row) for row in batch]
                    for row in rows:
                        for name in date_columns:
                            row[name] = ensure_utc(row[name])
                        if table.name == "users" and verify_password("uniflow123", row["password_hash"]):
                            password = getpass("Nova senha do UniFlow online (12+ caracteres): ")
                            if len(password) < 12 or password != getpass("Confirme a senha: "):
                                raise ValueError("Senha curta ou confirmação diferente.")
                            row["password_hash"] = hash_password(password)
                    target.execute(table.insert(), rows)
                    count += len(rows)
                counts[table.name] = count
    finally:
        source_engine.dispose()
        target_engine.dispose()
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Caminho do backup SQLite.")
    source = parser.parse_args().source.resolve()
    if not source.is_file():
        parser.error("Arquivo SQLite não encontrado.")
    url = os.environ.get("UNIFLOW_TARGET_DATABASE_URL") or getpass("URL Postgres de destino: ")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url.removeprefix("postgresql://")
    if not url.startswith("postgresql+psycopg://"):
        parser.error("Informe a URL Postgres direta do destino.")

    try:
        counts = copy_data(source, url)
    except ValueError as error:
        raise SystemExit(str(error)) from None
    except (ImportError, SQLAlchemyError) as error:
        raise SystemExit(f"Falha ao copiar o banco ({type(error).__name__}).") from None
    for table, count in counts.items():
        print(f"{table}: {count} registros")


if __name__ == "__main__":
    main()
