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
              Column("is_active", Integer, nullable=False, default=1),
              Column("token_ver", Integer, nullable=False, default=1),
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
                      Column("message", Text, nullable=False),
                      Column("is_read", Integer, nullable=False, default=0),
                      Column("created_at", DateTime, default=datetime.utcnow),
                      Index("ix_notif_user", "user_id", "is_read"))

audit_logs = Table("audit_logs", meta,
                   Column("id", Integer, primary_key=True, autoincrement=True),
                   Column("task_id", Integer), Column("user_id", Integer),
                   Column("action", String(60), nullable=False), Column("details", Text),
                   Column("created_at", DateTime, default=datetime.utcnow))


def init_schema():
    meta.create_all(engine)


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
