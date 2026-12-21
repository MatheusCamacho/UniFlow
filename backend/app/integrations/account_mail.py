from email.headerregistry import Address
from email.message import EmailMessage
from smtplib import SMTP, SMTPException, SMTP_SSL
from ssl import create_default_context

from app.core.config import get_settings


class AccountMailError(Exception):
    """Falha de configuração ou envio de e-mail."""


def account_mail_available() -> bool:
    settings = get_settings()
    return all((settings.email_smtp_host, settings.email_smtp_username, settings.email_smtp_password, settings.email_from))


def send_account_email(recipient: str, subject: str, content: str) -> None:
    if not account_mail_available():
        raise AccountMailError()
    settings = get_settings()
    try:
        sender = Address(display_name="UniFlow", addr_spec=settings.email_from)
        destination = Address(addr_spec=recipient)
        message = EmailMessage()
        message["From"] = sender
        message["To"] = destination
        message["Subject"] = subject
        message.set_content(content)

        tls = create_default_context()
        port = settings.email_smtp_port
        smtp = (
            SMTP_SSL(settings.email_smtp_host, port, timeout=6, context=tls)
            if port == 465
            else SMTP(settings.email_smtp_host, port, timeout=6)
        )
        with smtp:
            if port != 465:
                smtp.starttls(context=tls)
            smtp.login(settings.email_smtp_username, settings.email_smtp_password)
            smtp.send_message(message, from_addr=sender.addr_spec, to_addrs=[destination.addr_spec])
    except (OSError, ValueError, SMTPException) as error:
        raise AccountMailError() from error
