# Changelog

## 2.0
- SPR Workspace: new app replicated from spr-task-manager. Teams-style chat (channels, groups, direct), departments and teams, read-only history after removal, file sharing, mentions, reactions, Super Admin console (people, departments, audit), outline-icon UI, rail navigation on desktop and tab bar on mobile. Task Management kept as a feature.
## 2026-12-28 - 1.1 Mobile-first + installable app
- PWA: web manifest, SPR icons (incl. maskable + Apple touch icon), service worker (app shell cached, `/api` never cached), install prompt in More menu with iPhone hint.
- Phone layout (<=768px): top app bar, bottom tab bar (Home, Tasks, Alerts, Archive, More), More sheet (users, install, dark mode, sign out).
- Tasks: status filter chips, filters behind a toggle, list and thread as separate full screens with a Back button, sticky reply box, floating + button, forms as bottom sheets.
- Archive and Users tables turn into cards; 16px inputs and 44px+ tap targets; safe-area support.

## 2026-12-28 - 1.0
- First version: recreation of the Task Management app in the SPR stack. Login, Dashboard, Workspace (task threads), Archive, Notifications, Admin Users; SPR theme and logo; dark mode; hub SSO page.

