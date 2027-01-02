# Changelog

## 2027-01-02 - Mail is sent from customercare@sprindia.com

- Mail goes out from customercare@sprindia.com, the mailbox the Purchase app uses, so it arrives under the name "Customer Care". Microsoft 365 always shows the mailbox's own name, and connect@ is named CRM-SPRINDIA.

## 2027-01-02 - Version 3.3.0: full-screen sharing, clear recordings, call status, teams for everyone

- Mail: Admin > E-mail has "Same as the Purchase app", which uses the Microsoft 365 connection that app already has on the server and sends from connect@sprindia.com. The details are read from that app's settings each time and are not copied. Nothing is sent until the Super Admin saves this.
- Mail: a new account needs an e-mail address and gets its sign-in details by mail. People who join with a company address get a welcome mail.
- Shared screen: it opens large for the audience, also in a two-person call, at a higher picture quality. "Full screen" or a double click fills the display; Esc leaves it.
- Recording: 1920 x 1080 with the name of the call, the number of people, each person with name, photo, camera and microphone state, and the shared screen.
- Calls: a caller is told when the other person is in another call, presenting or on Do not disturb. Calls do not ring for someone who is presenting. In a call and Presenting show across the app.
- Teams: any user can create a team. Owners manage its people and channels, and a team always keeps at least one owner.
- Fixed: the red "In a call" dot was drawn far too large.

## 2027-01-02 - Mail is sent from connect@sprindia.com

- Admin > Sign-in email opens with connect@sprindia.com filled in as the sender and as the mailbox name. Nothing is sent until the Super Admin saves the Microsoft 365 app details or the mailbox password there.
- The mail server option now says that Microsoft is switching off SMTP sign-in with a password, so a Microsoft 365 mailbox should use the Microsoft 365 app.
- `MAIL_SENDER` in `.env` changes the address that is filled in.

## 2027-01-02 - Version 3.2.0: stay signed in, company e-mail codes, calls while minimised

- Staying signed in: a sign-in lasts 90 days and renews itself while the app is used (`SESSION_DAYS`, which replaces `JWT_HOURS`). The desktop app hands its saved sign-in back to the page, so changing between the domain and the office address does not ask again.
- Sign in with a company e-mail and a 6-digit code. Only exact `sprindia.com` and `sprrg.com` addresses are accepted (`LOGIN_DOMAINS`). The first sign-in makes a normal `user` account. Codes last 10 minutes, work once, are stored hashed and have attempt and resend limits. Deactivated people are refused.
- Codes are sent by our own Microsoft 365 app or office mail server, not by a third-party mail service. The Super Admin sets this in Admin > Sign-in email. Until then the sign-in page shows only username and password. Saved secrets are never sent back to the browser.
- Calls: leaving the call screen for another section no longer ends the call or the sharing. The call continues in a small window.
- Desktop: a minimised or closed-to-tray app keeps its sound, camera and screen sharing running. Cause: Windows 11 moved the minimised app to the slow processor cores, and a busy PC then starved the call, so the voice stopped and played fast when the app was opened again. The app now opts all its processes out of that (`desktop/native/fullspeed.cs`, compiled by `npm run dist`).
- Desktop: the background task that restarts the app started it below normal priority. The app now sets itself back to normal.
- Calls: if the sound still falls 0.8 seconds or more behind for over 4 seconds, the connection is restarted, so nobody keeps hearing old speech.
- Calls: the voice player now plays only the sound tracks it was given, so sharing a screen does not disturb the voice.
- Desktop: the camera could stop in the middle of a call because Chromium's camera service crashed inside Intel's graphics driver. That GPU path is now off, and a lost camera is reopened by itself.

## 2027-01-02 - Desktop app 3.1.0

- New versions are announced by a card inside the app with one Update now button and a progress bar.

## 2027-01-02 - Calls are calls, new call screen

- The other person's video: if a camera cannot open at the start of a call (often because another app has it), the app now says so to both people and keeps trying until it opens. Before, the caller saw only an avatar and nobody was told.
- Turning the camera off now shows the person's picture and "Camera is off" instead of a black frame.
- A lost connection in a call is noticed and rebuilt. Before, it could stay on "Connecting".
- Share screen: the window was trapped inside the control bar and cut off. It now opens in the middle of the screen with two tabs, entire screen or one window, previews, screen names, and a switch for computer sound. While sharing, a gold bar says what is shared and has a Stop sharing button.
- Calls are no longer treated as meetings. They do not appear in the calendar, have no meeting name or lobby, and show as calls in chat, activity and history. "Meet now" in the calendar still makes a meeting.
- New call screen: labelled controls, the other person large with your own picture in the corner, spotlight for group calls, one More menu for recording, devices and full screen, and a phone layout.
- Chat: Join is hidden as soon as a call ends.
- Voice and video call buttons in quick search open the right call.

## 2027-01-02 - Desktop app 3.0.0

- Popups: sizing no longer waits for a hidden window to draw, which could stop a later popup from appearing. In testing the earlier code missed a second popup in one run and showed it in another; the released build showed every popup.
- Popups redesigned to match 3.0: caller card with icons, reply box, keyboard focus, leaving animation, reduced motion.
- A reply from a popup now says "Reply sent" only once the server has it. If it fails, the text stays so it can be sent again.
- Message popups stay while the pointer is over them or a reply is being typed. At most four are stacked.
- The app picks up a new web release by itself when nobody is using the window. It never does so during a call, with a dialog open or with text half typed.
- The window reopens at the size and place it was left.
- Alt+1 to Alt+6 no longer open the hidden menu bar.
- Tray: "Server address" replaced by "Reload", which is what it did. Only web, mail and phone links open outside the app.

## Web 3.0 - Quick search, pinned and saved messages, polls, send later, and a full bug pass
New
- Quick search (Ctrl K) for people, chats, messages and pages, with call buttons; keyboard shortcuts window; Alt+1 to 6 switches section.
- Chat: pin a chat, pin a message for everyone, save messages, forward, polls, send later, "is typing", seen receipts, bold and italic, arrow-up edits the last message, jump to a quoted or found message. Server side in new `backend/extras.py`.
- Status message, shown under the name in chats (`PUT /api/me/status-message`).
- Calls: M and V switch microphone and camera; "Declined" and "No answer" show to the caller and then return to the chat.
Fixed
- Calls: history direction and answered state, call-ended wording, calls no longer appear in the calendar, UTC meeting times, unreadable initials on the calling screen, gap in the three-person layout.
- Chat: call lines no longer count as unread or show "You:", edit limit, duplicate channel names, adding and removing group members, notification links, previews show text without bold and italic marks.
- Sign-in ignores capitals in the username and pauses after 10 wrong tries; usernames are unique; due dates are checked.
- Layout: dialog buttons, toasts covering the message box, mixed fonts on buttons, phone layouts. Hover and motion added across the app, and turned off for people who prefer reduced motion.
Database: new columns on `users`, `chat_members`, `messages`; new tables `saved_messages`, `poll_votes`, `later_messages` (added on start).
Tests: `python tests/run.py` runs 285 API checks on a temporary database.

## Web 2.9 - Teams-style Calendar, Calls and profile menu
- Calendar rebuilt like Teams: mini-month with the current week highlighted, My calendars, Today / prev / next, Day / Work week / Week views, hourly time grid with half-hour lines, current-time line, overlapping events side by side, double-click a slot to create an event, Meet now and New (with menu).
- New event window: title, attendees, date and time, repeat, share in a chat, meeting link, details, and a Scheduler day panel showing busy blocks and the chosen slot.
- New Calls page (`/calls`, new rail item): dial by name, history with All / Missed / Incoming / Outgoing, call-back, and Speed dial. Backed by new `GET /api/calls`.
- Profile menu on the avatar: change photo, status, pause notifications, status and sounds, sign out, add another account. Sign out and Status buttons moved into it.

## Web 2.8 / Desktop 1.3.5
- Calls: remote sound now plays through a dedicated audio element per person (was tied to the video tile), the remote stream is rebuilt on every new track, and the desktop app allows audio without a prior click. Fixes the caller not hearing the receiver.
- Calls: camera tiles always render the video and only overlay the avatar when the camera is off; 1:1 calls are full-screen with your own camera as a small corner preview.
- Hanging up returns to the chat the call was made from (not the meeting page).
- Wider chat area (no 860px cap), plus page, message, tile and button animations.

## Desktop 1.3.4
- Fix: 1.3.3 crashed on start ("Session can only be received when app is ready"). The screen-share handler is now set up after the app is ready.

## Web 2.7 / Desktop 1.3.3
- Calls: the person who answers now sends and receives video and audio (the answering side's tracks were never attached to the negotiated connection).
- Calls behave like phone calls: with two people, whoever hangs up ends it for both; with three or more the rest carry on until one person is left. Meetings are unchanged.
- "Add people" in a call (toolbar and People panel): search, pick, and they ring like a new call (desktop toast, push, ring popup, missed call if unanswered).
- Screen sharing: desktop app shows a picker with every screen (dual monitors, labelled with size and main) and every open window, with live thumbnails, plus "Share computer sound" (mixed with the mic). Browsers use their own picker, now with sound option. Previously the desktop app could not share at all.

## Desktop 1.3.2 - Update check on focus
- The desktop app also checks for a new version whenever its window is brought forward (at most every 5 minutes), so the Updates button shows the amber dot sooner. Also serves as the end-to-end test of the in-app Update now flow.

## Desktop 1.3.1 - Updates inside the app
- New **Updates** button in the app's left rail (desktop only). It checks the server, shows "You are up to date" or "Version X is available" (with an amber dot on the button), and **Update now** downloads with a progress bar and restarts the app. No more pop-up dialogs; tray "Check for updates" opens the app on the same panel.
- Fix: the 5-minute watchdog task was never created (the login-item check ignored the `--hidden` argument), so a killed app was not relaunched. Fixed; the tray "Start with Windows" tick is now correct too.

## 2.6.2 - Popups for desktop 1.2.x again
- Desktop 1.2.x relies on the open window to show call and message popups; web 2.6 had removed that, so un-updated desktops got no ring or notification. The window now keeps toasting for any desktop without the 1.3 background poller. Desktop 1.3.0 is unaffected.

## 2.6.1 - Calls start like Teams
- Placing a call no longer opens the meeting lobby with "Join now". The caller goes straight to a "Calling <name>…" screen with a ringback tone and a pulsing avatar; the other person is rung at once and the call connects the moment they accept. Cancel hangs up; after 45 s it shows "No answer".
- Hanging up a call returns to the chat instead of the calendar. Applies to web, phone and desktop (the desktop app loads the server UI, so no reinstall).

## 2.6 / Desktop 1.3.0 - Teams-style background alerts and controls
- **Alerts with the window closed:** the desktop app now polls for calls and messages itself (sign-in kept encrypted with Windows safeStorage), so the ring and popups arrive within ~3 s even if the window was never opened.
- **Always running:** "Start with Windows" is switched on automatically (hidden in the tray), plus a 5-minute watchdog task that relaunches the app if it is killed, and crash recovery. Quit from the tray stops it (same as Teams).
- **Ring stops correctly:** a call popup disappears when the caller hangs up, the call is answered on another device, or you decline (new `POST /api/meetings/{id}/decline`). The feed returns `ringing` ids.
- **Missed calls:** an unanswered call posts a "Missed call" notification, a popup and a push.
- **Taskbar:** unread count overlay on the taskbar icon and flashing when a message or call arrives while hidden.
- **Status:** Available / Busy / Do not disturb / Away (optional auto-reset). Do not disturb silences rings, popups, sounds and pushes.
- **Per-chat mute:** bell in the chat header: all messages, mentions only, or muted (`chat_members.mute`).
- **Sounds:** choose the call ringtone (Classic, Chime, Digital, Soft) and turn the message sound on or off, in the app and the desktop popups.
- Schema: `users.status/status_until`, `chat_members.mute`, `meetings.instant`, `call_missed`.

## 2.5 - Calls that connect, and a ring on every device
- **Calls across networks:** the call room had no STUN servers, so video and audio only worked between two people on the same LAN. Public STUN servers are now the default (a TURN relay can be added with `ICE_SERVERS` in the server `.env`). Each tile shows Connecting / Reconnecting while a link is being made.
- **Web Push (phones, browsers, installed PWA):** incoming calls and new messages now arrive as system notifications even when the app is closed. Calls stay on screen with Accept / Decline and a long vibration; messages have an inline Reply on Android. New `backend/push.py`, `push_subs` table, VAPID key kept in `backend/data/`.
- **Ringing inside the web / phone app:** an incoming-call banner with a looping ringtone, vibration and Accept / Audio only / Decline; a soft ding for new messages.
- "Turn on call and message alerts" prompt after sign-in; accepting a call opens the room and joins straight away.

## 2.4
- Live on https://chat.sprindia.com (Caddy on 192.168.1.40: automatic HTTPS, HTTP/3, gzip/zstd, hashed assets cached for a year). Camera, microphone, screen share and recording now work because the page is HTTPS. LAN http://192.168.1.40:8006 still works.
- Desktop 1.2.1 opens https://chat.sprindia.com by default and falls back to the LAN address if the domain is unreachable.

## 2.3
- Chat header like Teams: call icon with a dropdown (Video call, Audio call, Schedule a meeting) and a "View and add participants" button. Audio calls join with the camera off (`/meet/N?audio=1`).
- Desktop 1.2.0: incoming calls open a Teams-style popup bottom-right with a ringtone that repeats until answered, with Accept / Audio only / Decline. Accept opens the app in the meeting. New messages pop up with an inline Reply box (Enter to send) or click to open the chat. Popups are an own always-on-top window (toast.html), shown even when the app is in the tray.

## 2.2
- Call lifecycle fixed: a call now has live / ended states. Starting a call posts a "Call started" event; when everyone leaves it posts "Call ended 41m 6s" (or "Missed call" if nobody joined within 90 s). Join buttons appear only while the call is live, so ended calls no longer show "Join meeting". Old `/meet/N` links in history are resolved the same way. New `GET /api/meetings/status?ids=`.
- Teams-style chat: dark theme by default, header with Chat / Shared / Recap tabs, "Meet now" with a dropdown (Meet now, Schedule a meeting), people count, centred message column, event rows (call started/ended, recording started/stopped/saved, group renamed, people added/removed), recap card with "View recap", composer with emoji / attach / meet toolbar, list filters (All, Unread, Chats, Channels) and collapsible Chats and Teams-and-channels sections.
- Desktop 1.1.2 published to the auto-update feed.
- Desktop 1.1.3: in-app update popup. When a new version is found the app shows "Update available - Update now / Later"; Update now downloads (taskbar progress) and restarts into the new version by itself.

## 2.1
- Desktop 1.1.0: auto-update from the server (/updates, electron-updater), native popups for new messages and notifications, Teams-style incoming-call toast with Join/Decline. Backend: /api/notify/feed, /updates/{file}. To release an update: bump desktop/package.json version, `npm run dist`, upload dist/latest.yml + installer + blockmap to backend/data/updates.
- My profile: click your avatar (rail) or More > My profile to change your photo, name, job title and phone. Photos show everywhere (chat, teams, calendar, meetings). Backend: backend/userprofile.py, users.phone and users.photo.
- Desktop installer download: Desktop button in the rail (when the installer is on the server at backend/data/downloads/SPR-Workspace-Setup.exe, route /downloads/desktop). index.html is now served with no-cache so new releases appear without a hard refresh.
- Meetings: calendar (month grid, agenda, upcoming), scheduling with attendees, recurrence, linked chat, accept/decline, .ics export, 10-minute reminders, e-mail invites when SMTP is set.
- Meeting room: WebRTC video/audio (peer-to-peer, signalling through the API by polling), screen share, in-meeting chat, people list, recording saved to the meeting. Camera, mic and recording need HTTPS (blocked on plain http://192.168.1.40:8006).
- Chat: Start meeting button, /meet/<id> links render as Join buttons. People search with one-click chat already in New chat.
- Desktop: Electron tray app in `desktop/` (close to tray, start with Windows, unread tooltip, native notifications).
- Notifications for meetings open the meeting.

## 2.0
- SPR Workspace: new app replicated from spr-task-manager. Teams-style chat (channels, groups, direct), departments and teams, read-only history after removal, file sharing, mentions, reactions, Super Admin console (people, departments, audit), outline-icon UI, rail navigation on desktop and tab bar on mobile. Task Management kept as a feature.
## 2026-12-28 - 1.1 Mobile-first + installable app
- PWA: web manifest, SPR icons (incl. maskable + Apple touch icon), service worker (app shell cached, `/api` never cached), install prompt in More menu with iPhone hint.
- Phone layout (<=768px): top app bar, bottom tab bar (Home, Tasks, Alerts, Archive, More), More sheet (users, install, dark mode, sign out).
- Tasks: status filter chips, filters behind a toggle, list and thread as separate full screens with a Back button, sticky reply box, floating + button, forms as bottom sheets.
- Archive and Users tables turn into cards; 16px inputs and 44px+ tap targets; safe-area support.

## 2026-12-28 - 1.0
- First version: recreation of the Task Management app in the SPR stack. Login, Dashboard, Workspace (task threads), Archive, Notifications, Admin Users; SPR theme and logo; dark mode; hub SSO page.

