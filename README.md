# SPR Workspace

In-office Teams-style workspace for SPR: chat, departments and teams with channels, group and direct chats, file sharing (25 MB), @mentions, reactions, and the existing Task Management as a built-in feature.

- **Super Admin** adds people by e-mail, sets usernames and passwords, creates departments, teams, channels and groups. Everyone else is a User.
- Removing someone from a chat stops updates and posting; they can still read history up to the removal.
- Tasks work exactly as in spr-task-manager.

## Run locally
```
cd backend && pip install -r requirements.txt && ADMIN_PASSWORD=... uvicorn main:app --port 8050
cd frontend && npm install && npm run dev      # http://localhost:5230
```
Copy `backend/.env.example` to `.env` for MySQL, JWT and SMTP (welcome e-mails) settings.
