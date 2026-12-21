from functools import lru_cache
import json
from pathlib import Path
from pydantic import Field, PrivateAttr
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
DEFAULT_SQLITE_URL = f"sqlite:///{(BACKEND_DIR / 'uniflow.db').as_posix()}"


class Settings(BaseSettings):
    """Configurações centralizadas lidas do arquivo backend/.env."""

    model_config = SettingsConfigDict(
        env_file=(str(BACKEND_DIR / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    default_timezone: str = "America/Sao_Paulo"

    app_secret_key: str = "dev-secret-change-in-production"
    token_encryption_key: str = ""

    database_url: str = DEFAULT_SQLITE_URL
    frontend_origin: str = "http://localhost:5173"
    backend_public_url: str = "http://localhost:8000"

    # Google Calendar OAuth 2.0
    google_oauth_enabled: bool = True
    google_client_id: str = ""
    google_client_secret: str = Field(default="", repr=False)
    google_redirect_uri: str = "http://localhost:8000/api/v1/integrations/google/callback"
    google_scopes: str = "https://www.googleapis.com/auth/calendar.events"
    _google_setup_error: str | None = PrivateAttr(default=None)

    # Webhook externo opcional (Discord / Telegram) para alertas
    alert_webhook_url: str = ""

    # Intervalos do worker (em minutos)
    google_sync_interval_minutes: int = 5
    ics_sync_interval_minutes: int = 30
    deadline_check_interval_minutes: int = 5
    cron_secret: str = Field(default="", repr=False)
    push_vapid_public_key: str = ""
    push_vapid_private_key: str = Field(default="", repr=False)
    push_vapid_subject: str = ""
    push_fcm_credentials_json: str = Field(default="", repr=False)
    push_fcm_pilot_email: str = Field(default="", repr=False)

    # E-mails transacionais
    email_smtp_host: str = ""
    email_smtp_port: int = 465
    email_smtp_username: str = ""
    email_smtp_password: str = Field(default="", repr=False)
    email_from: str = ""

    # Conta inicial
    admin_email: str = "estudante@uniflow.local"
    admin_password: str = "uniflow123"
    admin_name: str = "Estudante UniFlow"

    # Sessão e limites HTTP
    session_ttl_hours: int = 24 * 14  # 14 dias
    http_timeout_seconds: float = 15.0
    ics_max_bytes: int = 5 * 1024 * 1024  # 5 MB

    def resolved_database_url(self) -> str:
        """Garante caminho absoluto no SQLite para API e Worker compartilharem o mesmo arquivo."""
        url = self.database_url.strip()
        if url.startswith("postgresql://"):
            return "postgresql+psycopg://" + url.removeprefix("postgresql://")
        if url.startswith("sqlite:///./"):
            rel = url.removeprefix("sqlite:///./")
            return f"sqlite:///{(BACKEND_DIR / rel).as_posix()}"
        return url

    @property
    def google_setup_error(self) -> str | None:
        return self._google_setup_error

    def load_google_oauth_file(self, path: Path) -> None:
        client_id = self.google_client_id.strip()
        client_secret = self.google_client_secret.strip()
        self.google_client_id = "" if client_id == "seu_google_client_id" else client_id
        self.google_client_secret = "" if client_secret == "seu_google_client_secret" else client_secret
        if self.google_client_id and self.google_client_secret:
            return
        if self.google_client_id or self.google_client_secret:
            self._google_setup_error = "Preencha as duas credenciais no backend/.env ou deixe ambas vazias para usar o arquivo JSON."
            return

        try:
            with path.open(encoding="utf-8") as file:
                data = json.load(file)
        except FileNotFoundError:
            return
        except (OSError, ValueError):
            self._google_setup_error = "Não foi possível ler o arquivo google-oauth-client.json."
            return

        web = data.get("web") if isinstance(data, dict) else None
        if not isinstance(web, dict):
            self._google_setup_error = "Baixe o JSON de um cliente Google OAuth do tipo Aplicativo da Web."
            return
        client_id, client_secret = web.get("client_id"), web.get("client_secret")
        if not all(isinstance(value, str) and value.strip() for value in (client_id, client_secret)):
            self._google_setup_error = "O JSON do Google precisa conter o ID e o segredo do cliente."
            return
        redirects = web.get("redirect_uris")
        if not isinstance(redirects, list) or self.google_redirect_uri not in redirects:
            self._google_setup_error = "O redirecionamento do UniFlow não consta no JSON. Confira o endereço no Google e baixe o JSON atualizado."
            return
        self.google_client_id = client_id.strip()
        self.google_client_secret = client_secret.strip()


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    settings.load_google_oauth_file(BACKEND_DIR / "google-oauth-client.json")
    return settings
