# SPR Workspace
FastAPI (backend/main.py, chat.py, db.py, mailer.py; SQLAlchemy Core with raw SQL, SQLite default / MySQL when DB_USER set) + React/TS/Vite (frontend). Replica of spr-task-manager (which stays unchanged), extended with Teams-style chat.
- Add a CHANGELOG.md entry after every change. Never print or overwrite a server `.env`.
- Roles: `superadmin` and `user` only. Only the Super Admin creates departments, teams, channels, groups and users.
- Removed chat members keep read-only history up to `chat_members.read_upto`; the server blocks posting, editing and reacting for them.
- Task visibility rule lives in `VIS` in main.py; keep list, get and stats on it.
- Files: backend/data/files, 25 MB limit. Real-time is polling (8 s), not websockets.
- Timestamps are UTC, returned as ISO strings with `Z` by `clean()`.
- Dev ports: backend 8050, Vite 5230.
- Meetings: backend/meetings.py, pages Calendar.tsx and MeetingRoom.tsx. WebRTC mesh signalled by polling (1.5 s); recording is client-side MediaRecorder uploaded to `recordings`. Camera/mic need HTTPS or localhost. Desktop tray app in `desktop/` (Electron).
