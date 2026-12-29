# SPR Workspace desktop

Windows tray app. Loads the server at `http://192.168.1.40:8006` (override with the `SPR_URL` env var or `config.json` `{"url": "..."}` in the app's userData folder).

- `npm install` then `npm start` to run.
- `npm run dist` builds the installer into `dist/`.
- Closing the window hides it to the tray. Tray menu: open, start with Windows, quit.
- Camera, mic and recording need HTTPS, same as the browser.
