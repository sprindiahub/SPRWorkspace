# SPR Workspace

In-office Teams-style workspace for SPR: chat, departments and teams with channels, group and direct chats, file sharing (25 MB), @mentions, reactions, and the existing Task Management as a built-in feature.

- Anyone with a company address (`LOGIN_DOMAINS`) signs in with a code sent to their e-mail and gets a User account the first time. Set up the sending mailbox in **Admin > Sign-in email**. People stay signed in (`SESSION_DAYS`, renewed while they use the app).
- **Super Admin** can also add people, sets usernames and passwords, creates departments, teams, channels and groups. Everyone else is a User.
- Removing someone from a chat stops updates and posting; they can still read history up to the removal.
- Tasks work exactly as in spr-task-manager.

## Run locally
```
cd backend && pip install -r requirements.txt && ADMIN_PASSWORD=... uvicorn main:app --port 8050
cd frontend && npm install && npm run dev      # http://localhost:5230
```
Copy `backend/.env.example` to `.env` for MySQL, JWT and mail settings.
