"""Outgoing mail through the company's own mail system: sign-in codes, welcome mails and meeting invitations.

Two ways to send, set by the Super Admin in Admin > Sign-in email (kept in data/mail.json) or with SMTP_* in .env:
  graph  a Microsoft 365 app registration with the Mail.Send permission (no mailbox password).
         With "shared" it is the connection the Purchase app already uses: its details are read from that app's
         .env (MAIL_SHARED_ENV) each time, so nothing is copied and a renewed secret works here too.
  smtp   any SMTP server: a Microsoft 365 mailbox, or an office relay without a password"""
import base64
import json
import os
import smtplib
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from html import escape
from pathlib import Path

FILE = Path(__file__).resolve().parent / "data" / "mail.json"
# Overridden only by the tests, which run a stand-in for Microsoft on this machine.
GRAPH_LOGIN = os.getenv("GRAPH_LOGIN_URL", "https://login.microsoftonline.com").rstrip("/")
GRAPH_API = os.getenv("GRAPH_API_URL", "https://graph.microsoft.com").rstrip("/")
SHARED_ENV = Path(os.getenv("MAIL_SHARED_ENV") or r"D:\img\SPRIndent\backend\.env")
_tok: dict = {}


class MailError(Exception):
    """Carries a sentence the Super Admin can act on."""


def shared() -> dict:
    """The Purchase app's Microsoft 365 connection, or {} when this machine does not have it. Never log or return it."""
    try:
        lines = SHARED_ENV.read_text("utf-8-sig", errors="replace").splitlines()
    except OSError:
        return {}
    env = {k.strip(): v.strip().strip("\"'") for k, eq, v in (ln.partition("=") for ln in lines if not ln.lstrip().startswith("#")) if eq}
    c = {"tenant": env.get("MS_GRAPH_TENANT_ID", ""), "client_id": env.get("MS_GRAPH_CLIENT_ID", ""), "secret": env.get("MS_GRAPH_CLIENT_SECRET", "")}
    return c if all(c.values()) else {}


def settings() -> dict:
    try:
        c = json.loads(FILE.read_text("utf-8"))
        return {**c, **(shared() or {"tenant": "", "client_id": "", "secret": ""})} if c.get("shared") else c
    except (OSError, ValueError):
        pass
    if os.getenv("SMTP_HOST"):
        return {"mode": "smtp", "host": os.getenv("SMTP_HOST"), "port": int(os.getenv("SMTP_PORT") or 25),
                "security": os.getenv("SMTP_SECURITY", "").lower(), "user": os.getenv("SMTP_USER", ""),
                "secret": os.getenv("SMTP_PASSWORD", ""), "from": os.getenv("SMTP_FROM") or os.getenv("SMTP_USER") or "no-reply@localhost", "env": True}
    return {}


def save(cfg: dict):
    FILE.parent.mkdir(exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg), "utf-8")
    tmp.replace(FILE)
    _tok.clear()


def turn_off():
    FILE.unlink(missing_ok=True)
    _tok.clear()


def configured() -> bool:
    return bool(settings())


def _post(url: str, data: bytes, headers: dict):
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers, method="POST"), timeout=15) as r:
        return r.read()


def _graph(c: dict, m: EmailMessage):
    key = (c["tenant"], c["client_id"])
    try:
        if _tok.get("key") != key or _tok.get("until", 0) < time.time():
            r = json.loads(_post(f"{GRAPH_LOGIN}/{urllib.parse.quote(c['tenant'])}/oauth2/v2.0/token", urllib.parse.urlencode(
                {"client_id": c["client_id"], "client_secret": c["secret"], "scope": "https://graph.microsoft.com/.default",
                 "grant_type": "client_credentials"}).encode(), {"Content-Type": "application/x-www-form-urlencoded"}))
            _tok.update(key=key, value=r["access_token"], until=time.time() + int(r.get("expires_in", 3600)) - 120)
    except urllib.error.HTTPError as e:
        raise MailError("Microsoft 365 did not accept the tenant ID, application ID or secret. Check all three, and that the secret has not expired") from e
    html = m.get_body(("html",))
    body = html or m.get_body(("plain",))
    msg = {"subject": m["Subject"], "body": {"contentType": "HTML" if html else "Text", "content": body.get_content()},
           "toRecipients": [{"emailAddress": {"address": m["To"]}}],
           "attachments": [{"@odata.type": "#microsoft.graph.fileAttachment", "name": a.get_filename(), "contentType": a.get_content_type(),
                            "contentBytes": base64.b64encode(a.get_payload(decode=True)).decode()} for a in m.iter_attachments()]}
    try:
        _post(f"{GRAPH_API}/v1.0/users/{urllib.parse.quote(c['from'])}/sendMail", json.dumps({"message": msg, "saveToSentItems": False}).encode(),
              {"Authorization": "Bearer " + _tok["value"], "Content-Type": "application/json"})
    except urllib.error.HTTPError as e:
        _tok.clear()
        raise MailError({403: f"Microsoft 365 does not let this app send as {c['from']}. In Microsoft 365, allow the app to send from that mailbox (Mail.Send application permission with admin consent)",
                         404: "Microsoft 365 has no mailbox with that sender address"}.get(e.code, f"Microsoft 365 refused the mail (error {e.code})")) from e


def _smtp(c: dict, m: EmailMessage):
    ctx = ssl.create_default_context()
    try:
        s = smtplib.SMTP_SSL(c["host"], c["port"], timeout=15, context=ctx) if c.get("security") == "ssl" else smtplib.SMTP(c["host"], c["port"], timeout=15)
        with s:
            if c.get("security") == "starttls":
                s.starttls(context=ctx)
            if c.get("user"):
                s.login(c["user"], c.get("secret", ""))
            s.send_message(m)
    except smtplib.SMTPAuthenticationError as e:
        raise MailError("The mail server refused the mailbox sign-in. Check the password, and that SMTP sign-in is allowed for this mailbox") from e
    except smtplib.SMTPRecipientsRefused as e:
        code, why = next(iter(e.recipients.values()))
        raise MailError(f"The mail server refused the recipient: {code} {why.decode(errors='replace')[:200]}") from e
    except smtplib.SMTPResponseException as e:
        raise MailError(f"The mail server refused the mail: {e.smtp_code} {str(e.smtp_error)[:200]}") from e


def deliver(m: EmailMessage):
    """Sends now. Raises MailError when the mail was not accepted."""
    c = settings()
    if not c:
        raise MailError("E-mail is not set up yet")
    if c.get("shared") and not c["secret"]:
        raise MailError("The Purchase app's Microsoft 365 details could not be read on this server. Enter them here instead")
    m["From"] = c["from"] if c["mode"] == "graph" else f"SPR Workspace <{c['from']}>"
    m["Date"] = formatdate()
    m["Message-ID"] = make_msgid(domain=c["from"].split("@")[-1])
    try:
        (_graph if c["mode"] == "graph" else _smtp)(c, m)
    except MailError:
        raise
    except (OSError, smtplib.SMTPException, KeyError, ValueError) as e:
        raise MailError(f"Could not reach the mail server ({type(e).__name__})") from e


def _send(m: EmailMessage):
    try:
        deliver(m)
    except Exception as e:                                          # never break the request because mail failed
        print("mail failed:", e)


def _mail(to: str, subject: str, text: str) -> EmailMessage:
    m = EmailMessage()
    m["To"], m["Subject"] = to, subject
    m.set_content(text)
    return m


def send_code(email: str, code: str, minutes: int):
    """Raises MailError when it cannot be sent, so the person is told instead of waiting for nothing."""
    m = _mail(email, f"{code} is your SPR Workspace sign-in code",
              f"Your SPR Workspace sign-in code is {code}\n\nIt works once and expires in {minutes} minutes.\n"
              "If you did not ask for it, ignore this mail and do not share the code with anyone.\n\n- SPR IT")
    m.add_alternative(f"""<div style="font-family:Segoe UI,Arial,sans-serif;color:#222;max-width:460px">
<p style="font-size:15px">Your SPR Workspace sign-in code is</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;color:#5b1a3a;margin:12px 0">{escape(code)}</p>
<p style="font-size:14px">It works once and expires in {minutes} minutes.</p>
<p style="font-size:13px;color:#666">If you did not ask for it, ignore this mail and do not share the code with anyone.</p></div>""", subtype="html")
    deliver(m)


def send_test(email: str):
    deliver(_mail(email, "SPR Workspace test mail", "Mail from SPR Workspace is working. People can now sign in with a code sent to their company address.\n\n- SPR IT"))


def _details(rows) -> str:
    return "".join(f'<tr><td style="padding:6px 16px 6px 0;color:#666">{escape(k)}</td><td style="padding:6px 0;font-weight:600">{escape(v)}</td></tr>' for k, v in rows if v)


def send_welcome(name: str, email: str, username: str, password: str = "", reset: bool = False) -> dict:
    """Mails the sign-in details and waits for the answer, so the Super Admin knows whether it went out.
    Returns {"mail": "sent" | "not_configured" | "no_email" | "failed", "mail_error": why}."""
    if not email:
        return {"mail": "no_email"}
    if not configured():
        return {"mail": "not_configured"}
    url = os.getenv("APP_URL", "") or "https://chat.sprindia.com"
    lead = "Your SPR Workspace password was changed by the Super Admin." if reset else "Your SPR Workspace account is ready. Use it to chat, call, meet and share files with everyone at SPR."
    rows = [("Address", url), ("E-mail", email), ("Username", username), ("Password", password)]
    how = "Change this password after you sign in: your picture, then Profile." if password else ""
    code = "You can also sign in without a password: enter your e-mail address and we mail you a code." if email.rpartition("@")[2].lower() in \
        [d.strip().lower() for d in os.getenv("LOGIN_DOMAINS", "sprindia.com,sprrg.com").split(",")] else ""
    m = _mail(email, "Your new SPR Workspace password" if reset else "Welcome to SPR Workspace",
              f"Hello {name},\n\n{lead}\n\n" + "".join(f"{k + ':':<10}{v}\n" for k, v in rows if v) + "\n" + "".join(t + "\n" for t in (how, code) if t) + "\n- SPR IT")
    m.add_alternative(f"""<div style="font-family:Segoe UI,Arial,sans-serif;color:#222;max-width:520px">
<div style="background:#5b1a3a;color:#fff;padding:18px 22px;border-radius:8px 8px 0 0;font-size:19px;font-weight:600;border-bottom:3px solid #c8963e">SPR Workspace</div>
<div style="border:1px solid #e4dbe0;border-top:0;border-radius:0 0 8px 8px;padding:22px">
<p style="font-size:15px;margin:0 0 12px">Hello {escape(name)},</p><p style="font-size:14px;margin:0 0 14px">{escape(lead)}</p>
<table style="font-size:14px;border-collapse:collapse;margin:0 0 18px">{_details(rows)}</table>
<p style="margin:0 0 18px"><a href="{escape(url)}" style="background:#5b1a3a;color:#fff;text-decoration:none;padding:10px 20px;border-radius:6px;font-size:14px;font-weight:600;display:inline-block">Open SPR Workspace</a></p>
<p style="font-size:13px;color:#555;margin:0">{escape(" ".join(t for t in (how, code) if t))}</p></div></div>""", subtype="html")
    try:
        deliver(m)
    except MailError as e:
        print("welcome mail not sent:", e)
        return {"mail": "failed", "mail_error": str(e)}
    return {"mail": "sent"}


def send_invite(email: str, subject: str, body: str, ics: str):
    """Meeting invitation with a calendar file attached. Silent no-op when mail is not set up."""
    if not email or not configured():
        return
    m = _mail(email, subject, body)
    m.add_attachment(ics.encode("utf-8"), maintype="text", subtype="calendar", filename="meeting.ics")
    threading.Thread(target=_send, args=(m,), daemon=True).start()
