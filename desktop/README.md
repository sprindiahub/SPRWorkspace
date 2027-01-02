# SPR Workspace for Windows

A small Electron app around the web app at `https://chat.sprindia.com`. The screens come from the server, so a web release reaches the desktop app without a new installer. This folder only holds what the browser cannot do: tray icon, start with Windows, message and call popups while the window is closed, screen picker, taskbar badge and in-app updates.

If the domain cannot be reached it falls back to the office network address. To use another server, put `{"url": "https://..."}` in `config.json` in the app's user data folder, or set `SPR_URL`.

## Release

1. Raise `version` in `package.json` (keep major and minor equal to the web version).
2. `npm run dist`. Always start `dist/win-unpacked/SPR Workspace.exe` and check it before publishing.
3. Copy `SPR-Workspace-Setup-<version>.exe` and its `.blockmap` to the server's `backend/data/updates`, then `latest.yml` **last**. Installed apps offer the update within 30 minutes.
4. Copy the same exe to `backend/data/downloads/SPR-Workspace-Setup.exe` (the web download button).

No service restart is needed.

## Testing without touching your own installed app

Set `SPR_URL` to a local test server and start with `--user-data-dir=<empty folder>`. With `SPR_URL` set the app does not register itself to start with Windows. `SPR_FRESH_MS` shortens the check for a new web release.

Check popups with no debugger attached: a debugger keeps hidden windows drawing and hides "popup never appears" faults.
