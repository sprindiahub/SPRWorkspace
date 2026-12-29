"""Optional SMTP mail (welcome e-mail with login details). Does nothing unless SMTP_HOST is set in .env."""
import os
import smtplib
import threading
from email.message import EmailMessage


def configured() -> bool:
    return bool(os.getenv("SMTP_HOST"))


def _send(msg: EmailMessage):
    try:
        host, port = os.getenv("SMTP_HOST"), int(os.getenv("SMTP_PORT", "25"))
        security = os.getenv("SMTP_SECURITY", "").lower()          # "", "starttls" or "ssl"
        s = smtplib.SMTP_SSL(host, port, timeout=20) if security == "ssl" else smtplib.SMTP(host, port, timeout=20)
        with s:
            if security == "starttls":
                s.starttls()
            if os.getenv("SMTP_USER"):
                s.login(os.getenv("SMTP_USER"), os.getenv("SMTP_PASSWORD", ""))
            s.send_message(msg)
    except Exception as e:                                          # never break the request because mail failed
        print("mail failed:", e)


def send_welcome(name: str, email: str, username: str, password: str) -> str:
    """Returns 'sent' (queued), 'not_configured' or 'no_email'."""
    if not email:
        return "no_email"
    if not configured():
        return "not_configured"
    url = os.getenv("APP_URL", "")
    m = EmailMessage()
    m["From"] = os.getenv("SMTP_FROM", os.getenv("SMTP_USER", "no-reply@localhost"))
    m["To"] = email
    m["Subject"] = "Welcome to SPR Workspace"
    m.set_content(f"Hello {name},\n\nYour SPR Workspace account is ready.\n\n"
                  f"Address:  {url}\nUsername: {username}\nPassword: {password}\n\n"
                  "Please sign in and change your password from the More / profile menu.\n\n- SPR IT")
    threading.Thread(target=_send, args=(m,), daemon=True).start()
    return "sent"


def send_invite(email: str, subject: str, body: str, ics: str):
    """Meeting invitation with a calendar file attached. Silent no-op when SMTP is not configured."""
    if not email or not configured():
        return
    m = EmailMessage()
    m["From"] = os.getenv("SMTP_FROM", os.getenv("SMTP_USER", "no-reply@localhost"))
    m["To"] = email
    m["Subject"] = subject
    m.set_content(body)
    m.add_attachment(ics.encode("utf-8"), maintype="text", subtype="calendar", filename="meeting.ics")
    threading.Thread(target=_send, args=(m,), daemon=True).start()
