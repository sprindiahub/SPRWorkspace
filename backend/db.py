"""Database layer. MySQL when DB_USER is set in .env, otherwise a local SQLite file (data/workspace.db)."""
import os
from datetime import datetime
from pathlib import Path
from urllib.parse import quote_plus

from dotenv import load_dotenv
from sqlalchemy import (Column, DateTime, ForeignKey, Index, Integer, MetaData, String, Table, Text, UniqueConstraint,
                        create_engine, text)

BASE = Path(__file__).parent
load_dotenv(BASE / ".env")
USE_MYSQL = bool(os.getenv("DB_USER"))


def _make(server_only=False):
    if USE_MYSQL:
        name = "" if server_only else os.getenv("DB_NAME", "spr_workspace")
        url = (f"mysql+pymysql://{quote_plus(os.getenv('DB_USER', ''))}:{quote_plus(os.getenv('DB_PASSWORD', ''))}"
               f"@{os.getenv('DB_HOST', '127.0.0.1')}:{os.getenv('DB_PORT', '3306')}/{name}?charset=utf8mb4")
        return create_engine(url, pool_size=8, pool_recycle=1800, pool_pre_ping=True, future=True)
    (BASE / "data").mkdir(exist_ok=True)
    return create_engine(f"sqlite:///{(BASE / 'data' / 'workspace.db').as_posix()}",
                         connect_args={"check_same_thread": False}, future=True)


if USE_MYSQL:
    with _make(server_only=True).begin() as _c:
        _c.exec_driver_sql(f"CREATE DATABASE IF NOT EXISTS `{os.getenv('DB_NAME', 'spr_workspace')}` "
                           "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci")
engine = _make()
meta = MetaData()

users = Table("users", meta,
              Column("id", Integer, primary_key=True, autoincrement=True),
              Column("username", String(60), nullable=False, unique=True),
              Column("name", String(120), nullable=False),
              Column("email", String(160)),
              Column("pw_hash", String(120), nullable=False),
              Column("role", String(20), nullable=False, default="user"),
              Column("title", String(120)),
              Column("department_id", Integer),
              Column("last_seen", DateTime),
              Column("pastel_color", String(9), nullable=False, default="#E2F0CB"),
              Column("phone", String(30)),
              Column("photo", String(80)),
              Column("is_active", Integer, nullable=False, default=1),
              Column("token_ver", Integer, nullable=False, default=1),
              Column("status", String(12), nullable=False, default="available"),   # available|busy|dnd|away
              Column("status_until", DateTime),
              Column("status_msg", String(140)),
              Column("created_at", DateTime, default=datetime.utcnow))

tasks = Table("tasks", meta,
              Column("id", Integer, primary_key=True, autoincrement=True),
              Column("title", String(255), nullable=False),
              Column("description", Text),
              Column("created_by", Integer, ForeignKey("users.id"), nullable=False),
              Column("due_date", String(10)),
              Column("priority", String(10), nullable=False, default="Medium"),
              Column("status", String(10), nullable=False, default="Open"),
              Column("closed_at", DateTime), Column("reopened_at", DateTime),
              Column("created_at", DateTime, default=datetime.utcnow),
              Column("updated_at", DateTime, default=datetime.utcnow),
              Index("ix_tasks_status", "status"))

task_participants = Table("task_participants", meta,
                          Column("id", Integer, primary_key=True, autoincrement=True),
                          Column("task_id", Integer, ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False),
                          Column("user_id", Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
                          Column("added_by", Integer),
                          Column("created_at", DateTime, default=datetime.utcnow),
                          UniqueConstraint("task_id", "user_id", name="uq_task_user"))

task_notes = Table("task_notes", meta,
                   Column("id", Integer, primary_key=True, autoincrement=True),
                   Column("task_id", Integer, ForeignKey("tasks.id", ondelete="CASCADE"), nullable=False),
                   Column("user_id", Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
                   Column("note_text", Text, nullable=False),
                   Column("note_type", String(10), nullable=False, default="reply"),
                   Column("edited", Integer, nullable=False, default=0),
                   Column("created_at", DateTime, default=datetime.utcnow),
                   Index("ix_notes_task", "task_id"))

departments = Table("departments", meta,
                    Column("id", Integer, primary_key=True, autoincrement=True),
                    Column("name", String(120), nullable=False, unique=True),
                    Column("description", String(255)),
                    Column("created_at", DateTime, default=datetime.utcnow))

teams = Table("teams", meta,
              Column("id", Integer, primary_key=True, autoincrement=True),
              Column("name", String(120), nullable=False, unique=True),
              Column("description", String(255)),
              Column("department_id", Integer),
              Column("created_at", DateTime, default=datetime.utcnow))

team_members = Table("team_members", meta,
                     Column("id", Integer, primary_key=True, autoincrement=True),
                     Column("team_id", Integer, ForeignKey("teams.id", ondelete="CASCADE"), nullable=False),
                     Column("user_id", Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
                     Column("role", String(10), nullable=False, default="member"),      # owner | member
                     Column("removed", Integer, nullable=False, default=0),
                     Column("created_at", DateTime, default=datetime.utcnow),
                     UniqueConstraint("team_id", "user_id", name="uq_team_user"))

# kind: channel (inside a team), group (SA-made, no team), direct (two people)
chats = Table("chats", meta,
              Column("id", Integer, primary_key=True, autoincrement=True),
              Column("kind", String(10), nullable=False),
              Column("team_id", Integer),
              Column("name", String(120)),
              Column("description", String(255)),
              Column("dm_key", String(30), unique=True),
              Column("created_by", Integer),
              Column("created_at", DateTime, default=datetime.utcnow))

# A removed member keeps read access up to read_upto (the last message id when they were removed).
chat_members = Table("chat_members", meta,
                     Column("id", Integer, primary_key=True, autoincrement=True),
                     Column("chat_id", Integer, ForeignKey("chats.id", ondelete="CASCADE"), nullable=False),
                     Column("user_id", Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
                     Column("removed", Integer, nullable=False, default=0),
                     Column("read_upto", Integer),
                     Column("last_read_id", Integer, nullable=False, default=0),
                     Column("pinned", Integer, nullable=False, default=0),
                     Column("mute", Integer, nullable=False, default=0),     # 0 all alerts | 1 muted | 2 mentions only
                     Column("created_at", DateTime, default=datetime.utcnow),
                     UniqueConstraint("chat_id", "user_id", name="uq_chat_user"),
                     Index("ix_cm_user", "user_id"))

messages = Table("messages", meta,
                 Column("id", Integer, primary_key=True, autoincrement=True),
                 Column("chat_id", Integer, ForeignKey("chats.id", ondelete="CASCADE"), nullable=False),
                 Column("user_id", Integer, nullable=False),
                 Column("body", Text),
                 Column("reply_to", Integer),
                 Column("file_name", String(255)), Column("file_key", String(80)),
                 Column("file_size", Integer), Column("file_type", String(100)),
                 Column("edited", Integer, nullable=False, default=0),
                 Column("deleted", Integer, nullable=False, default=0),
                 Column("kind", String(12)),                       # NULL = normal message; call|call_end|rec|rec_saved|sys = event row
                 Column("ref", Integer),                           # meeting id for call/recording events
                 Column("pinned_by", Integer),                     # who pinned it to the top of the chat
                 Column("forwarded", String(120)),                 # original author when forwarded
                 Column("poll", Text),                             # JSON {options, multi, closed}; body is the question
                 Column("created_at", DateTime, default=datetime.utcnow),
                 Index("ix_msg_chat", "chat_id", "id"))

reactions = Table("reactions", meta,
                  Column("id", Integer, primary_key=True, autoincrement=True),
                  Column("message_id", Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False),
                  Column("user_id", Integer, nullable=False),
                  Column("kind", String(10), nullable=False),
                  UniqueConstraint("message_id", "user_id", "kind", name="uq_react"))

notifications = Table("notifications", meta,
                      Column("id", Integer, primary_key=True, autoincrement=True),
                      Column("user_id", Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
                      Column("task_id", Integer),
                      Column("chat_id", Integer),
                      Column("meeting_id", Integer),
                      Column("message", Text, nullable=False),
                      Column("is_read", Integer, nullable=False, default=0),
                      Column("created_at", DateTime, default=datetime.utcnow),
                      Index("ix_notif_user", "user_id", "is_read"))

# ---- meetings (calendar + video rooms). Times are UTC.
meetings = Table("meetings", meta,
                 Column("id", Integer, primary_key=True, autoincrement=True),
                 Column("title", String(160), nullable=False),
                 Column("description", Text),
                 Column("start_at", DateTime, nullable=False),
                 Column("end_at", DateTime, nullable=False),
                 Column("organizer_id", Integer, nullable=False),
                 Column("chat_id", Integer),                       # optional: channel/group the meeting belongs to
                 Column("recurrence", String(10), nullable=False, default="none"),   # none|daily|weekly|monthly
                 Column("repeat_until", DateTime),
                 Column("cancelled", Integer, nullable=False, default=0),
                 Column("reminded", Integer, nullable=False, default=0),
                 Column("recording_by", Integer),                  # who is recording right now (shown to everyone)
                 Column("call_started_at", DateTime),              # current/last call in this meeting
                 Column("ended_at", DateTime),                     # NULL while the call is live
                 Column("had_joined", Integer, nullable=False, default=0),
                 Column("instant", Integer, nullable=False, default=0),    # 1 = rang people (Meet now / call), not a scheduled meeting
                 Column("created_at", DateTime, default=datetime.utcnow),
                 Index("ix_meet_start", "start_at"))

call_missed = Table("call_missed", meta,
                    Column("id", Integer, primary_key=True, autoincrement=True),
                    Column("meeting_id", Integer, nullable=False),
                    Column("user_id", Integer, nullable=False),
                    UniqueConstraint("meeting_id", "user_id", name="uq_call_missed"))

meeting_attendees = Table("meeting_attendees", meta,
                          Column("id", Integer, primary_key=True, autoincrement=True),
                          Column("meeting_id", Integer, ForeignKey("meetings.id", ondelete="CASCADE"), nullable=False),
                          Column("user_id", Integer, nullable=False),
                          Column("response", String(10), nullable=False, default="pending"),   # pending|accepted|declined
                          Column("invited_at", DateTime),   # set when someone is added to a call in progress
                          UniqueConstraint("meeting_id", "user_id", name="uq_meet_user"),
                          Index("ix_ma_user", "user_id"))

meeting_presence = Table("meeting_presence", meta,
                         Column("id", Integer, primary_key=True, autoincrement=True),
                         Column("meeting_id", Integer, nullable=False),
                         Column("user_id", Integer, nullable=False),
                         Column("sid", String(24), nullable=False),     # changes on every join so stale signals are dropped
                         Column("joined_at", DateTime, nullable=False),
                         Column("last_seen", DateTime, nullable=False),
                         Column("state", String(40)),    # mic, camera and sharing, so the others see why there is no picture
                         UniqueConstraint("meeting_id", "user_id", name="uq_presence"))

push_subs = Table("push_subs", meta,
                  Column("id", Integer, primary_key=True, autoincrement=True),
                  Column("user_id", Integer, nullable=False),
                  Column("endpoint", Text, nullable=False),
                  Column("endpoint_hash", String(64), nullable=False, unique=True),
                  Column("p256dh", String(200), nullable=False),
                  Column("auth", String(100), nullable=False),
                  Column("created_at", DateTime, default=datetime.utcnow),
                  Index("ix_push_user", "user_id"))

meeting_signals = Table("meeting_signals", meta,
                        Column("id", Integer, primary_key=True, autoincrement=True),
                        Column("meeting_id", Integer, nullable=False),
                        Column("from_user", Integer, nullable=False),
                        Column("to_user", Integer, nullable=False),
                        Column("sid", String(24), nullable=False),
                        Column("kind", String(12), nullable=False),    # offer|answer|ice
                        Column("payload", Text, nullable=False),
                        Column("created_at", DateTime, default=datetime.utcnow),
                        Index("ix_sig_to", "meeting_id", "to_user", "id"))

meeting_messages = Table("meeting_messages", meta,
                         Column("id", Integer, primary_key=True, autoincrement=True),
                         Column("meeting_id", Integer, nullable=False),
                         Column("user_id", Integer, nullable=False),
                         Column("body", Text, nullable=False),
                         Column("created_at", DateTime, default=datetime.utcnow),
                         Index("ix_mm_meet", "meeting_id", "id"))

recordings = Table("recordings", meta,
                   Column("id", Integer, primary_key=True, autoincrement=True),
                   Column("meeting_id", Integer, nullable=False),
                   Column("user_id", Integer, nullable=False),
                   Column("file_key", String(80), nullable=False),
                   Column("file_type", String(60)),
                   Column("size", Integer),
                   Column("seconds", Integer),
                   Column("created_at", DateTime, default=datetime.utcnow),
                   Index("ix_rec_meet", "meeting_id"))

audit_logs = Table("audit_logs", meta,
                   Column("id", Integer, primary_key=True, autoincrement=True),
                   Column("task_id", Integer), Column("user_id", Integer),
                   Column("action", String(60), nullable=False), Column("details", Text),
                   Column("created_at", DateTime, default=datetime.utcnow))


saved_messages = Table("saved_messages", meta,
                       Column("id", Integer, primary_key=True, autoincrement=True),
                       Column("user_id", Integer, nullable=False),
                       Column("message_id", Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False),
                       Column("created_at", DateTime, default=datetime.utcnow),
                       UniqueConstraint("user_id", "message_id", name="uq_saved"))

poll_votes = Table("poll_votes", meta,
                   Column("id", Integer, primary_key=True, autoincrement=True),
                   Column("message_id", Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False),
                   Column("user_id", Integer, nullable=False),
                   Column("opt", Integer, nullable=False),
                   UniqueConstraint("message_id", "user_id", "opt", name="uq_vote"))

later_messages = Table("later_messages", meta,
                       Column("id", Integer, primary_key=True, autoincrement=True),
                       Column("chat_id", Integer, ForeignKey("chats.id", ondelete="CASCADE"), nullable=False),
                       Column("user_id", Integer, nullable=False),
                       Column("body", Text, nullable=False),
                       Column("send_at", DateTime, nullable=False),
                       Index("ix_later_at", "send_at"))


login_codes = Table("login_codes", meta,                                # one live sign-in code per address, only its hash
                    Column("email", String(160), primary_key=True),
                    Column("code_hash", String(64), nullable=False),
                    Column("tries", Integer, nullable=False, default=0),
                    Column("sent_at", Integer, nullable=False),             # unix seconds
                    Column("expires_at", Integer, nullable=False))


def init_schema():
    meta.create_all(engine)
    # create_all never alters an existing table, so add columns introduced after the first release here
    from sqlalchemy import inspect
    ucols = {c["name"] for c in inspect(engine).get_columns("users")}
    for col, ddl in (("phone", "VARCHAR(30)"), ("photo", "VARCHAR(80)"), ("status", "VARCHAR(12) NOT NULL DEFAULT 'available'"), ("status_until", "DATETIME"), ("status_msg", "VARCHAR(140)")):
        if col not in ucols:
            with engine.begin() as c:
                c.execute(text(f"ALTER TABLE users ADD COLUMN {col} {ddl}"))
    cols = {c["name"] for c in inspect(engine).get_columns("notifications")}
    if "meeting_id" not in cols:
        with engine.begin() as c:
            c.execute(text("ALTER TABLE notifications ADD COLUMN meeting_id INTEGER"))
    for tbl, add in (("messages", (("kind", "VARCHAR(12)"), ("ref", "INTEGER"), ("pinned_by", "INTEGER"), ("forwarded", "VARCHAR(120)"), ("poll", "TEXT"))),
                     ("chat_members", (("mute", "INTEGER NOT NULL DEFAULT 0"), ("pinned", "INTEGER NOT NULL DEFAULT 0"))),
                     ("meeting_attendees", (("invited_at", "DATETIME"),)),
                     ("meeting_presence", (("state", "VARCHAR(40)"),)),
                     ("meetings", (("call_started_at", "DATETIME"), ("ended_at", "DATETIME"), ("had_joined", "INTEGER NOT NULL DEFAULT 0"), ("instant", "INTEGER NOT NULL DEFAULT 0")))):
        have = {c["name"] for c in inspect(engine).get_columns(tbl)}
        for col, ddl in add:
            if col not in have:
                with engine.begin() as c:
                    c.execute(text(f"ALTER TABLE {tbl} ADD COLUMN {col} {ddl}"))


def q(sql: str, **p):
    with engine.connect() as c:
        return [dict(r._mapping) for r in c.execute(text(sql), p)]


def q1(sql: str, **p):
    r = q(sql, **p)
    return r[0] if r else None


def x(sql: str, **p):
    with engine.begin() as c:
        return c.execute(text(sql), p)


def insert(table: Table, **vals) -> int:
    with engine.begin() as c:
        return c.execute(table.insert().values(**vals)).inserted_primary_key[0]


def audit(user_id, action, task_id=None, details=None):
    insert(audit_logs, user_id=user_id, task_id=task_id, action=action, details=details)
