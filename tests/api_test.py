"""End-to-end check of every server section. Run it only against a throwaway copy: it creates users and data.

    ADMIN_PASSWORD=... python tests/api_test.py http://127.0.0.1:8050
"""
from pathlib import Path
import io
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8050").rstrip("/")
if not any(h in BASE for h in ("127.0.0.1", "localhost")):
    sys.exit("Refusing to run: this test creates data, point it at a local copy")
PW = os.environ["ADMIN_PASSWORD"]
USER_PW = "Local-test-1234"
ok, bad = 0, []


def call(method, path, tok=None, body=None, files=None, raw=False):
    h = {}
    data = None
    if tok:
        h["Authorization"] = "Bearer " + tok
    if files:
        b = uuid.uuid4().hex
        buf = io.BytesIO()
        for k, v in (body or {}).items():
            buf.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        for k, (fn, content, ct) in files.items():
            buf.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"; filename="{fn}"\r\nContent-Type: {ct}\r\n\r\n'.encode() + content + b"\r\n")
        buf.write(f"--{b}--\r\n".encode())
        data = buf.getvalue()
        h["Content-Type"] = "multipart/form-data; boundary=" + b
    elif body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    try:
        r = urllib.request.urlopen(urllib.request.Request(BASE + path, data=data, headers=h, method=method), timeout=30)
        code, out = r.status, r.read()
    except urllib.error.HTTPError as e:
        code, out = e.code, e.read()
    if raw:
        return code, out
    try:
        return code, json.loads(out)
    except Exception:
        return code, out


def t(name, cond, info=""):
    global ok
    if cond:
        ok += 1
    else:
        bad.append(name)
        print("FAIL", name, str(info)[:260])


def want(name, code, method, path, tok=None, body=None, **k):
    c, o = call(method, path, tok, body, **k)
    t(f"{name} [{method} {path.split('?')[0]}]", c == code, f"got {c}, wanted {code}: {o}")
    return o if isinstance(o, dict) else {"_": o}


def login(name, pw=USER_PW):
    return want(f"login {name}", 200, "POST", "/api/auth/login", body={"username": name, "password": pw}).get("token")


def iso(d):
    return d.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ------------------------------------------------------------ sign in and users
want("wrong password refused", 401, "POST", "/api/auth/login", body={"username": "superadmin", "password": "nope"})
want("no token refused", 401, "GET", "/api/auth/me")
sa = login("superadmin", PW)
SA = want("me", 200, "GET", "/api/auth/me", sa)
SA = SA.get("user", SA)
dep = {}
for n in ("Accounts", "Production", "Information Technology"):
    dep[n] = want("create department", 200, "POST", "/api/departments", sa, {"name": n, "description": n + " department"})
want("duplicate department refused", 400, "POST", "/api/departments", sa, {"name": "Accounts"})
deps = want("list departments", 200, "GET", "/api/departments", sa)
deps = deps.get("departments", deps.get("_"))
did = {d["name"]: d["id"] for d in deps}
want("rename department", 200, "PUT", f"/api/departments/{did['Production']}", sa, {"name": "Production Floor"})

people = {}
for un, nm, ti, d in (("priya.r", "Priya Raman", "Accounts Manager", "Accounts"), ("arun.k", "Arun Kumar", "Shift Supervisor", "Production"),
                      ("meera.s", "Meera Sundar", "Quality Lead", "Production"), ("dev.p", "Dev Patel", "Systems Engineer", "Information Technology"),
                      ("gone.g", "Gita Gopal", "Trainee", "Accounts")):
    r = want("create user", 200, "POST", "/api/users", sa, {"name": nm, "username": un, "password": USER_PW, "title": ti, "department_id": did[d], "email": un + "@example.test"})
us = want("list users", 200, "GET", "/api/users", sa)
us = us.get("users", us.get("_"))
uid = {x["username"]: x["id"] for x in us}
want("duplicate username refused", 400, "POST", "/api/users", sa, {"name": "X", "username": "priya.r", "password": USER_PW, "email": "x.y@example.test"})
want("e-mail is needed for a new person", 400, "POST", "/api/users", sa, {"name": "X", "username": "no.mail", "password": USER_PW})
want("short password refused", 400, "POST", "/api/users", sa, {"name": "X", "username": "short.pw", "password": "abc", "email": "s.p@example.test"})
P, A, M, D, G = (login(n) for n in ("priya.r", "arun.k", "meera.s", "dev.p", "gone.g"))
t("login ignores username case", call("POST", "/api/auth/login", body={"username": "Priya.R", "password": USER_PW})[0] == 200)
want("user cannot create user", 403, "POST", "/api/users", P, {"name": "X", "username": "xx.yy", "password": USER_PW, "email": "x.y@example.test"})
want("user cannot create department", 403, "POST", "/api/departments", P, {"name": "Nope"})
want("edit user", 200, "PUT", f"/api/users/{uid['gone.g']}", sa, {"name": "Gita Gopal", "username": "gone.g", "title": "Assistant", "department_id": did["Accounts"], "email": "g@example.test"})
want("reset password", 200, "PUT", f"/api/users/{uid['gone.g']}/reset-password", sa, {"password": USER_PW + "x"})
want("old password stops working", 401, "POST", "/api/auth/login", body={"username": "gone.g", "password": USER_PW})
G = login("gone.g", USER_PW + "x")
want("change own password wrong current", 400, "POST", "/api/auth/password", G, {"current": "bad", "new": USER_PW})
want("change own password", 200, "POST", "/api/auth/password", G, {"current": USER_PW + "x", "new": USER_PW})
G = login("gone.g")
want("presence ping", 200, "POST", "/api/me/seen", P)

# ------------------------------------------------------------ profile
want("edit profile", 200, "PUT", "/api/auth/profile", P, {"name": "Priya Raman", "title": "Accounts Manager", "phone": "5550100"})
PNG = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0f01f0005000201a5f645400000000049454e44ae426082")
r = want("photo upload", 200, "POST", "/api/auth/photo", P, files={"file": ("p.png", PNG, "image/png")})
ph = want("photo list", 200, "GET", "/api/people/photos", A)
want("photo not an image refused", 400, "POST", "/api/auth/photo", P, files={"file": ("p.exe", b"MZ123", "application/octet-stream")})
want("photo remove", 200, "DELETE", "/api/auth/photo", P)

# ------------------------------------------------------------ teams and channels
r = want("a user creates a team", 200, "POST", "/api/teams", P, {"name": "Priya's team", "member_ids": [uid["meera.s"], uid["gone.g"]]})
own = r["id"]
o = want("their team", 200, "GET", f"/api/teams/{own}", P)
t("the person who creates it owns it", o["can_manage"] and [x["id"] for x in o["members"] if x["role"] == "owner"] == [uid["priya.r"]], o)
t("a member cannot manage it", not want("as a member", 200, "GET", f"/api/teams/{own}", M)["can_manage"])
want("unknown person refused", 400, "POST", "/api/teams", P, {"name": "Ghost team", "member_ids": [99999]})
want("same team name refused", 400, "POST", "/api/teams", A, {"name": "priya's TEAM"})
for nm_, me_, pa_, bo_ in (("rename", "PUT", "", {"name": "Taken"}), ("delete", "DELETE", "", None), ("add people", "POST", "/members", {"user_ids": [uid["dev.p"]]}),
                           ("make owner", "PUT", f"/members/{uid['meera.s']}", {"role": "owner"}), ("remove people", "DELETE", f"/members/{uid['gone.g']}", None), ("add a channel", "POST", "/channels", {"name": "Mine"})):
    want(f"member cannot {nm_}", 403, me_, f"/api/teams/{own}{pa_}", M, bo_)
want("owner renames", 200, "PUT", f"/api/teams/{own}", P, {"name": "Month end"})
want("owner adds a person", 200, "POST", f"/api/teams/{own}/members", P, {"user_ids": [uid["dev.p"]]})
ch_ = want("owner adds a channel", 200, "POST", f"/api/teams/{own}/channels", P, {"name": "Closing"})["id"]
want("member cannot rename a channel", 403, "PUT", f"/api/chats/{ch_}/rename", M, {"name": "Mine"})
want("owner renames a channel", 200, "PUT", f"/api/chats/{ch_}/rename", P, {"name": "Year end"})
want("owner deletes a channel", 200, "DELETE", f"/api/chats/{ch_}", P)
want("last owner cannot leave", 400, "DELETE", f"/api/teams/{own}/members/{uid['priya.r']}", P)
want("last owner cannot step down", 400, "PUT", f"/api/teams/{own}/members/{uid['priya.r']}", P, {"role": "member"})
want("owner shares ownership", 200, "PUT", f"/api/teams/{own}/members/{uid['meera.s']}", P, {"role": "owner"})
want("then can leave", 200, "DELETE", f"/api/teams/{own}/members/{uid['priya.r']}", P)
want("and no longer sees the team", 403, "GET", f"/api/teams/{own}", P)
want("member leaves", 200, "DELETE", f"/api/teams/{own}/members/{uid['dev.p']}", D)
want("other owner deletes the team", 200, "DELETE", f"/api/teams/{own}", M)
r = want("create team", 200, "POST", "/api/teams", sa, {"name": "Plant Operations", "description": "Daily running of the plant", "department_id": did["Production"]})
tid = (r.get("team") or r).get("id")
want("add members", 200, "POST", f"/api/teams/{tid}/members", sa, {"user_ids": [uid["arun.k"], uid["meera.s"], uid["gone.g"]]})
want("make owner", 200, "PUT", f"/api/teams/{tid}/members/{uid['arun.k']}", sa, {"user_ids": [], "role": "owner"})
r = want("create channel", 200, "POST", f"/api/teams/{tid}/channels", sa, {"name": "Shift handover", "description": "Notes between shifts"})
chan = (r.get("channel") or r.get("chat") or r).get("id")
c, o = call("POST", f"/api/teams/{tid}/channels", sa, {"name": "Shift handover"})
t("duplicate channel refused", c == 400, f"{c} {o}")
want("user cannot create channel", 403, "POST", f"/api/teams/{tid}/channels", M, {"name": "Mine"})
r = want("team detail", 200, "GET", f"/api/teams/{tid}", A)
want("outsider cannot see team", 403, "GET", f"/api/teams/{tid}", P)
want("team list", 200, "GET", "/api/teams", A)
want("rename team", 200, "PUT", f"/api/teams/{tid}", sa, {"name": "Plant Operations", "description": "Running the plant", "department_id": did["Production"]})
r = want("extra channel", 200, "POST", f"/api/teams/{tid}/channels", sa, {"name": "Temp"})
tmp = (r.get("channel") or r.get("chat") or r).get("id")
c, o = call("PUT", f"/api/chats/{tmp}/rename", sa, {"name": "Shift handover"})
t("rename channel to a taken name refused", c == 400, f"{c} {o}")
want("rename channel", 200, "PUT", f"/api/chats/{tmp}/rename", sa, {"name": "Temporary"})
want("delete channel", 200, "DELETE", f"/api/chats/{tmp}", sa)

# ------------------------------------------------------------ groups, direct chats, messages
want("user cannot create group", 403, "POST", "/api/groups", P, {"name": "X", "member_ids": []})
r = want("create group", 200, "POST", "/api/groups", sa, {"name": "Diwali planning", "member_ids": [uid["priya.r"], uid["arun.k"]]})
grp = r.get("id") or (r.get("chat") or {}).get("id")
want("group add", 200, "POST", f"/api/chats/{grp}/members", sa, {"user_ids": [uid["gone.g"]]})
r = want("direct chat", 200, "POST", "/api/direct", P, {"user_id": uid["arun.k"]})
dm = r.get("id") or (r.get("chat") or {}).get("id")
r2 = want("direct chat is reused", 200, "POST", "/api/direct", A, {"user_id": uid["priya.r"]})
t("one direct chat per pair", (r2.get("id") or (r2.get("chat") or {}).get("id")) == dm)
want("direct with self refused", 400, "POST", "/api/direct", P, {"user_id": uid["priya.r"]})


def say(tok, cid, body, **k):
    return want("send", 200, "POST", f"/api/chats/{cid}/messages", tok, {"body": body, **k}).get("message", {})


def unread(tok, cid):
    cs = want("chat list", 200, "GET", "/api/chats", tok)
    cs = cs.get("chats", cs.get("_"))
    return next((c.get("unread") for c in cs if c["id"] == cid), None)


m1 = say(P, dm, "Morning Arun, can you send the March packing numbers?")
t("unread count for receiver", unread(A, dm) == 1, unread(A, dm))
m2 = say(A, dm, "Sending them in ten minutes.", reply_to=m1.get("id"))
t("reply keeps link", m2.get("reply_to") == m1.get("id") or bool(m2.get("reply")), m2)
t("own send clears unread", unread(A, dm) == 0)
want("mark read", 200, "POST", f"/api/chats/{dm}/read", P)
want("outsider cannot read", 404, "GET", f"/api/chats/{dm}/messages", M)
want("outsider cannot send", 404, "POST", f"/api/chats/{dm}/messages", M, {"body": "x"})
want("empty message refused", 400, "POST", f"/api/chats/{dm}/messages", P, {"body": "   "})
want("long message refused", 400, "POST", f"/api/chats/{dm}/messages", P, {"body": "x" * 8001})
want("edit own", 200, "PUT", f"/api/messages/{m1['id']}", P, {"body": "Morning Arun, can you send the April packing numbers?"})
want("edit too long refused", 400, "PUT", f"/api/messages/{m1['id']}", P, {"body": "x" * 8001})
want("edit someone else's refused", 403, "PUT", f"/api/messages/{m1['id']}", A, {"body": "hack"})
want("react", 200, "POST", f"/api/messages/{m1['id']}/react", A, {"kind": "like"})
want("unknown reaction refused", 400, "POST", f"/api/messages/{m1['id']}/react", A, {"kind": "zzz"})
m3 = say(P, dm, "This one will be deleted")
want("delete someone else's refused", 403, "DELETE", f"/api/messages/{m3['id']}", A)
want("delete own", 200, "DELETE", f"/api/messages/{m3['id']}", P)
c, o = call("GET", f"/api/chats/{dm}/messages", A)
d3 = next((x for x in o["messages"] if x["id"] == m3["id"]), None)
t("deleted text is not sent", not d3 or "deleted" not in (d3.get("body") or "").lower() or d3.get("deleted"), d3)
t("deleted body hidden", not d3 or "This one will" not in json.dumps(d3), d3)
fm = want("file upload", 200, "POST", f"/api/chats/{dm}/files", A, {"body": "Packing numbers"}, files={"file": ("April packing.csv", b"line,qty\n1,420\n", "text/csv")}).get("message", {})
c, o = call("GET", f"/api/messages/{fm.get('id')}/file?token=" + P, P, raw=True)
t("file download", c == 200 and b"420" in o, (c, o[:80]))
c, o = call("GET", f"/api/messages/{fm.get('id')}/file?token=" + M, M, raw=True)
t("file blocked for outsider", c in (403, 404), c)
for i in range(70):
    call("POST", f"/api/chats/{chan}/messages", A if i % 2 else M, {"body": f"Line {i % 4 + 1} checked, {400 + i} cartons packed"})
pg = want("paging", 200, "GET", f"/api/chats/{chan}/messages?limit=30", A)["messages"]
older = want("older page", 200, "GET", f"/api/chats/{chan}/messages?limit=30&before={pg[0]['id']}", A)["messages"]
t("pages do not overlap", len(pg) == 30 and len(older) == 30 and older[-1]["id"] < pg[0]["id"])
say(A, chan, "@Meera.S please sign off line 3")
n = want("notifications", 200, "GET", "/api/notifications", M)
n = n.get("notifications", n.get("_"))
t("mention notifies, any letter case", any("mentioned" in x["message"] for x in n), n[:2])
want("mute", 200, "PUT", f"/api/chats/{chan}/mute", M, {"mode": 1})
want("unmute", 200, "PUT", f"/api/chats/{chan}/mute", M, {"mode": 0})
want("search", 200, "GET", "/api/search?term=cartons", A)
r = want("search stays private", 200, "GET", "/api/search?term=packing", M)
t("search leaks nothing", "April packing numbers" not in json.dumps(r), r)
want("unread total", 200, "GET", "/api/chats/unread-count", M)
want("status dnd", 200, "PUT", "/api/me/status", M, {"status": "dnd", "minutes": 30})
want("status back", 200, "PUT", "/api/me/status", M, {"status": "available"})
want("bad status refused", 400, "PUT", "/api/me/status", M, {"status": "zzz"})
want("notify feed", 200, "GET", "/api/notify/feed", A)

# removed people keep the history but nothing new
say(P, grp, "Budget is fixed at last year's level")
gm = say(G, grp, "I can handle the sweets order")
want("remove from group", 200, "DELETE", f"/api/chats/{grp}/members/{uid['gone.g']}", sa)
say(P, grp, "Secret after removal")
r = want("removed person can still read", 200, "GET", f"/api/chats/{grp}/messages", G)
t("removed person sees old messages", "sweets order" in json.dumps(r))
t("removed person sees nothing new", "Secret after removal" not in json.dumps(r))
t("removed flag", r["removed"] and not r["can_post"])
want("removed cannot post", 403, "POST", f"/api/chats/{grp}/messages", G, {"body": "x"})
want("removed cannot edit", 403, "PUT", f"/api/messages/{gm['id']}", G, {"body": "x"})
want("removed cannot react", 403, "POST", f"/api/messages/{gm['id']}/react", G, {"kind": "like"})
c, o = call("DELETE", f"/api/chats/{grp}/members/{uid['dev.p']}", sa)
t("removing a non-member is refused", c == 404 or c == 400, f"{c} {o}")
before = len(want("msgs", 200, "GET", f"/api/chats/{grp}/messages", P)["messages"])
want("re-adding an existing member", 200, "POST", f"/api/chats/{grp}/members", sa, {"user_ids": [uid["arun.k"]]})
after = len(want("msgs", 200, "GET", f"/api/chats/{grp}/messages", P)["messages"])
t("no false 'added' line for an existing member", before == after, (before, after))
call("POST", f"/api/chats/{grp}/read", P)
want("add one more", 200, "POST", f"/api/chats/{grp}/members", sa, {"user_ids": [uid["meera.s"]]})
t("system lines are not unread messages", unread(P, grp) == 0, unread(P, grp))
ev = next(x for x in want("msgs", 200, "GET", f"/api/chats/{grp}/messages", P)["messages"] if x.get("kind"))
c, _ = call("PUT", f"/api/messages/{ev['id']}", sa, {"body": "forged"})
t("system lines cannot be edited", c in (400, 403, 404), c)
c, _ = call("DELETE", f"/api/messages/{ev['id']}", sa)
t("system lines cannot be deleted", c in (400, 403, 404), c)
want("remove from team", 200, "DELETE", f"/api/teams/{tid}/members/{uid['gone.g']}", sa)
want("removed from team cannot post", 403, "POST", f"/api/chats/{chan}/messages", G, {"body": "x"})
want("audit for super admin", 200, "GET", "/api/audit", sa)
want("audit hidden from users", 403, "GET", "/api/audit", P)

# ------------------------------------------------------------ tasks
today = (datetime.utcnow() + timedelta(minutes=330)).strftime("%Y-%m-%d")
past = (datetime.utcnow() - timedelta(days=3)).strftime("%Y-%m-%d")
r = want("create task", 200, "POST", "/api/tasks", P, {"title": "Close April books", "description": "All ledgers", "due_date": today, "priority": "High", "assigned_employees": [uid["arun.k"]]})
tk = r.get("taskId")
want("bad priority refused", 400, "POST", "/api/tasks", P, {"title": "x", "priority": "Zzz"})
want("bad date refused", 400, "POST", "/api/tasks", P, {"title": "x", "due_date": "01/02/2027"})
want("impossible date refused", 400, "POST", "/api/tasks", P, {"title": "x", "due_date": "2027-13-45"})
r = want("late task", 200, "POST", "/api/tasks", P, {"title": "Vendor reconciliation", "due_date": past, "priority": "Urgent"})
late = r.get("taskId")
c, o = call("POST", f"/api/tasks/{tk}/participants", P, {"user_id": uid["meera.s"]})
t("add participant", c == 200, f"{c} {o}")
want("task detail", 200, "GET", f"/api/tasks/{tk}", M)
c, _ = call("GET", f"/api/tasks/{tk}", D)
t("task hidden from others", c in (403, 404), c)
r = want("note", 200, "POST", f"/api/tasks/{tk}/notes", M, {"note_text": "Packing ledger done"})
nid = r.get("id") or (r.get("note") or {}).get("id")
if nid:
    want("edit note", 200, "PUT", f"/api/tasks/notes/{nid}", M, {"note_text": "Packing ledger finished"})
    c, _ = call("PUT", f"/api/tasks/notes/{nid}", A, {"note_text": "x"})
    t("note of another person locked", c == 403, c)
want("edit task", 200, "PUT", f"/api/tasks/{tk}", P, {"title": "Close April books", "due_date": today, "priority": "Urgent"})
want("participant can edit a shared task", 200, "PUT", f"/api/tasks/{tk}", M, {"title": "Close April books", "due_date": today, "priority": "Urgent"})
want("remove participant", 200, "DELETE", f"/api/tasks/{tk}/participants/{uid['meera.s']}", P)
st = want("stats", 200, "GET", "/api/tasks/stats", P)
t("stats count due today and overdue", "overdue" in json.dumps(st), st)
want("list", 200, "GET", "/api/tasks", P)
want("close", 200, "PUT", f"/api/tasks/{late}/close", P)
want("reopen", 200, "PUT", f"/api/tasks/{late}/reopen", P)
want("close again", 200, "PUT", f"/api/tasks/{late}/close", P)
want("archive is for the super admin", 403, "PUT", f"/api/tasks/{late}/archive", P)
want("archive", 200, "PUT", f"/api/tasks/{late}/archive", sa)
n = want("task notice", 200, "GET", "/api/notifications", A)
n = n.get("notifications", n.get("_"))
t("participant told about the task", any(x.get("task_id") == tk for x in n), n[:2])
want("read one", 200, "PUT", f"/api/notifications/{n[0]['id']}/read", A)
want("read all", 200, "PUT", "/api/notifications/read-all", A)
r = want("unread zero", 200, "GET", "/api/notifications/unread-count", A)
t("read all clears", 0 in r.values(), r)

# ------------------------------------------------------------ meetings
now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
body = {"title": "Monthly review", "description": "Numbers and plan", "start_at": iso(now + timedelta(hours=3)), "end_at": iso(now + timedelta(hours=4)), "attendee_ids": [uid["arun.k"], uid["meera.s"]]}
r = want("create meeting", 200, "POST", "/api/meetings", P, body)["meeting"]
mid = r["id"]
t("meeting time kept exactly", r["start_at"].startswith(body["start_at"][:19]), (r["start_at"], body["start_at"]))
want("end before start refused", 400, "POST", "/api/meetings", P, {**body, "end_at": iso(now)})
want("respond", 200, "POST", f"/api/meetings/{mid}/respond", A, {"response": "accepted"})
r = want("edit without moving", 200, "PUT", f"/api/meetings/{mid}", P, {**body, "title": "Monthly review (April)"})
dt = want("detail", 200, "GET", f"/api/meetings/{mid}", A)
t("reply kept when time did not move", "accepted" in json.dumps(dt), dt)
c, _ = call("GET", f"/api/meetings/{mid}", D)
t("meeting hidden from others", c in (403, 404), c)
want("attendee cannot edit", 403, "PUT", f"/api/meetings/{mid}", A, body)
c, o = call("GET", f"/api/meetings/{mid}/ics", A, raw=True)
t("calendar file", c == 200 and b"BEGIN:VCALENDAR" in o, c)
r = want("weekly meeting", 200, "POST", "/api/meetings", P, {**body, "title": "Weekly standup", "recurrence": "weekly", "chat_id": grp, "repeat_until": iso(now + timedelta(days=30))})
wk = r["meeting"]["id"]
ms = want("calendar", 200, "GET", f"/api/meetings?from={iso(now - timedelta(days=1))}&to={iso(now + timedelta(days=28))}", A)["meetings"]
t("weekly repeats", sum(x["id"] == wk for x in ms) == 4, sum(x["id"] == wk for x in ms))
want("cancel", 200, "DELETE", f"/api/meetings/{wk}", P)
want("people search", 200, "GET", "/api/people?q=mee", P)

# ------------------------------------------------------------ calls
r = want("call someone", 200, "POST", "/api/meetings/instant", P, {"chat_id": dm, "audio": True})["meeting"]
cl = r["id"]
f = want("ring shows for the other person", 200, "GET", "/api/notify/feed", A)
t("ringing now", cl in json.dumps(f.get("ringing", [])) if isinstance(f.get("ringing"), str) else str(cl) in json.dumps([f.get("ringing"), f.get("calls")]), f)
want("caller joins", 200, "POST", f"/api/meetings/{cl}/join", P)
want("callee joins", 200, "POST", f"/api/meetings/{cl}/join", A)
r = want("poll", 200, "GET", f"/api/meetings/{cl}/poll", A)
t("both in the call", len(r["participants"]) == 2, r["participants"])
want("signal", 200, "POST", f"/api/meetings/{cl}/signal", P, {"to": uid["arun.k"], "kind": "offer", "payload": "{}"})
t("signal arrives", want("poll", 200, "GET", f"/api/meetings/{cl}/poll", A)["signals"])
want("in-call chat", 200, "POST", f"/api/meetings/{cl}/messages", P, {"body": "hello"})
want("add a person", 200, "POST", f"/api/meetings/{cl}/invite", P, {"user_ids": [uid["dev.p"]]})
want("added person can join", 200, "POST", f"/api/meetings/{cl}/join", D)
want("record flag", 200, "POST", f"/api/meetings/{cl}/recording", P, {"on": True})
c, o = call("POST", f"/api/meetings/{cl}/recordings", P, {"seconds": 5}, files={"file": ("r.webm", b"\x1aE\xdf\xa3" + b"0" * 2000, "video/webm")})
t("recording upload", c == 200, f"{c} {o}")
rid = (o.get("recording") or o).get("id") if isinstance(o, dict) else None
time.sleep(2)
for z in (D, A, P):
    want("leave", 200, "POST", f"/api/meetings/{cl}/leave", z)
r = want("call history", 200, "GET", "/api/calls", P)
me = next((x for x in r.get("calls", []) if x["id"] == cl), {})
t("history: outgoing with a length", me.get("direction") == "outgoing" and me.get("seconds", 0) >= 1, me)
r = want("call history callee", 200, "GET", "/api/calls", A)
me = next((x for x in r.get("calls", []) if x["id"] == cl), {})
t("history: incoming", me.get("direction") == "incoming", me)
want("call status", 200, "GET", f"/api/meetings/status?ids={cl}", P)
if rid:
    c, o = call("GET", f"/api/recordings/{rid}/file?token=" + A, A, raw=True)
    t("recording plays for people in the call", c in (200, 206), c)
    want("recording delete", 200, "DELETE", f"/api/recordings/{rid}", P)
last = want("msgs", 200, "GET", f"/api/chats/{dm}/messages", P)["messages"][-1]
t("chat says how long the call was", "Call ended" in (last.get("body") or ""), last.get("body"))

# nobody answers: caller joins alone and hangs up
cl = want("call 2", 200, "POST", "/api/meetings/instant", P, {"chat_id": dm})["meeting"]["id"]
want("caller joins", 200, "POST", f"/api/meetings/{cl}/join", P)
want("caller gives up", 200, "POST", f"/api/meetings/{cl}/leave", P)
last = want("msgs", 200, "GET", f"/api/chats/{dm}/messages", P)["messages"][-1]
t("unanswered call says so in the chat", "missed" in (last.get("body") or "").lower() or "no answer" in (last.get("body") or "").lower(), last.get("body"))
me = next((x for x in want("calls", 200, "GET", "/api/calls", A).get("calls", []) if x["id"] == cl), {})
t("unanswered call is missed in history", me.get("direction") == "missed", me)
f = want("feed", 200, "GET", "/api/notify/feed", A)
t("ring stops after the caller gives up", str(cl) not in json.dumps(f.get("ringing", [])), f.get("ringing"))

# declined
cl = want("call 3", 200, "POST", "/api/meetings/instant", P, {"chat_id": dm})["meeting"]["id"]
want("caller joins", 200, "POST", f"/api/meetings/{cl}/join", P)
want("callee declines", 200, "POST", f"/api/meetings/{cl}/decline", A)
r = want("caller learns of the decline", 200, "GET", f"/api/meetings/{cl}/poll", P)
t("poll reports the decline", uid["arun.k"] in (r.get("declined") or []), r)
want("caller leaves", 200, "POST", f"/api/meetings/{cl}/leave", P)
me = next((x for x in want("calls", 200, "GET", "/api/calls", A).get("calls", []) if x["id"] == cl), {})
t("declined call is labelled", me.get("direction") == "declined", me)
ms = want("calendar", 200, "GET", f"/api/meetings?from={iso(now - timedelta(days=1))}&to={iso(now + timedelta(days=7))}", P)["meetings"]
t("calls stay out of the calendar", not any(x["id"] == cl for x in ms))

# ------------------------------------------------------------ in a call, presenting, do not disturb
def seen_as(tok, who):
    return next(x["status"] for x in want("people", 200, "GET", "/api/people", tok)["people"] if x["id"] == uid[who])


t("free before the call", seen_as(D, "arun.k") == "available", seen_as(D, "arun.k"))
c1 = want("call arun", 200, "POST", "/api/meetings/instant", P, {"chat_id": dm})["meeting"]["id"]
for z in (P, A):
    want("join", 200, "POST", f"/api/meetings/{c1}/join", z)
t("shown as in a call", seen_as(D, "arun.k") == "incall", seen_as(D, "arun.k"))
t("chat list says in a call", next(x for x in want("chats", 200, "GET", "/api/chats", P)["chats"] if x["id"] == dm)["other"]["status"] == "incall")
t("chat says in a call", "incall" in json.dumps(want("chat", 200, "GET", f"/api/chats/{dm}", P)))
t("group says who is in a call", "incall" in json.dumps(want("group", 200, "GET", f"/api/chats/{grp}", P)))
dd = want("dev to arun chat", 200, "POST", "/api/direct", D, {"user_id": uid["arun.k"]})["id"]
c2 = want("call someone who is in a call", 200, "POST", "/api/meetings/instant", D, {"chat_id": dd})["meeting"]["id"]
want("second caller joins", 200, "POST", f"/api/meetings/{c2}/join", D)
line = lambda: want("poll", 200, "GET", f"/api/meetings/{c2}/poll", D)["lines"].get(str(uid["arun.k"]))
t("caller is told about the other call", line() == "incall", line())
rings = lambda: json.dumps(want("feed", 200, "GET", "/api/notify/feed", A).get("ringing", []))
t("call waiting still shows", str(c2) in rings(), rings())
want("arun shares the screen", 200, "GET", f"/api/meetings/{c1}/poll?st=m1,c0,s1", A)
t("shown as presenting", seen_as(D, "arun.k") == "presenting", seen_as(D, "arun.k"))
t("caller is told about the presenting", line() == "presenting", line())
t("no call rings while presenting", str(c2) not in rings(), rings())
want("sharing ends", 200, "GET", f"/api/meetings/{c1}/poll?st=m1,c0,s0", A)
t("back to in a call", seen_as(D, "arun.k") == "incall")
want("do not disturb", 200, "PUT", "/api/me/status", A, {"status": "dnd"})
t("caller is told about do not disturb", line() == "dnd", line())
t("no call rings on do not disturb", str(c2) not in rings(), rings())
want("available again", 200, "PUT", "/api/me/status", A, {"status": "available"})
want("second caller leaves", 200, "POST", f"/api/meetings/{c2}/leave", D)
for z in (A, P):
    want("leave", 200, "POST", f"/api/meetings/{c1}/leave", z)
t("free after the call", seen_as(D, "arun.k") == "available", seen_as(D, "arun.k"))

# ------------------------------------------------------------ pins, saved, forward, polls, typing, later
m1 = say(P, dm, "pin and save me")
m1 = m1["id"] if isinstance(m1, dict) else m1
want("pin chat", 200, "PUT", f"/api/chats/{dm}/pin", P, {"on": True})
cl_ = next(x for x in want("chats", 200, "GET", "/api/chats", P)["chats"] if x["id"] == dm)
t("chat shows as pinned", cl_["pinned"] == 1, cl_)
t("other person's list is untouched", next(x for x in want("chats", 200, "GET", "/api/chats", A)["chats"] if x["id"] == dm)["pinned"] == 0)
want("pin message", 200, "PUT", f"/api/messages/{m1}/pin", A, {"on": True})
t("pinned list", [x["id"] for x in want("pins", 200, "GET", f"/api/chats/{dm}/pins", P)["messages"]] == [m1])
want("save message", 200, "PUT", f"/api/messages/{m1}/save", P, {"on": True})
want("save twice", 200, "PUT", f"/api/messages/{m1}/save", P, {"on": True})
sv = want("saved", 200, "GET", "/api/saved", P)["messages"]
t("saved once, with chat name", len(sv) == 1 and sv[0]["chat_name"], sv)
t("saved list is private", want("saved", 200, "GET", "/api/saved", A)["messages"] == [])
want("stranger cannot pin", 404, "PUT", f"/api/messages/{m1}/pin", sa, {"on": True})
want("stranger cannot save", 404, "PUT", f"/api/messages/{m1}/save", sa, {"on": True})
want("stranger cannot forward", 404, "POST", f"/api/messages/{m1}/forward", sa, {"user_ids": [uid["arun.k"]]})
want("stranger cannot see pins", 404, "GET", f"/api/chats/{dm}/pins", sa)
want("forward nowhere", 400, "POST", f"/api/messages/{m1}/forward", P, {})
want("forward to unknown chat", 404, "POST", f"/api/messages/{m1}/forward", P, {"chat_ids": [99999]})
want("forward", 200, "POST", f"/api/messages/{m1}/forward", A, {"user_ids": [SA["id"]], "note": "see this"})
sd = want("direct", 200, "POST", "/api/direct", A, {"user_id": SA["id"]})["id"]
fw = want("forwarded", 200, "GET", f"/api/chats/{sd}/messages", sa)["messages"][-2:]
t("forward keeps author and adds note", fw[0]["forwarded"] and fw[0]["body"] == "pin and save me" and fw[1]["body"] == "see this", fw)
want("poll one option", 400, "POST", f"/api/chats/{dm}/polls", P, {"question": "Lunch?", "options": ["a"]})
want("poll same options", 400, "POST", f"/api/chats/{dm}/polls", P, {"question": "Lunch?", "options": ["a", "A"]})
pl = want("poll", 200, "POST", f"/api/chats/{dm}/polls", P, {"question": "Lunch?", "options": ["Dosa", "Rice"]})["message"]["id"]
want("vote", 200, "POST", f"/api/messages/{pl}/vote", A, {"option": 0})
want("vote moves", 200, "POST", f"/api/messages/{pl}/vote", A, {"option": 1})
want("vote unknown", 400, "POST", f"/api/messages/{pl}/vote", A, {"option": 7})
want("stranger vote", 404, "POST", f"/api/messages/{pl}/vote", sa, {"option": 0})
po = next(x for x in want("messages", 200, "GET", f"/api/chats/{dm}/messages", P)["messages"] if x["id"] == pl)["poll"]
t("one vote, on the second option", [len(o["votes"]) for o in po["options"]] == [0, 1], po)
want("only the author closes", 403, "POST", f"/api/messages/{pl}/close-poll", A)
want("close", 200, "POST", f"/api/messages/{pl}/close-poll", P)
want("no votes after closing", 400, "POST", f"/api/messages/{pl}/vote", A, {"option": 0})
want("typing", 200, "POST", f"/api/chats/{dm}/typing", A)
r = want("messages", 200, "GET", f"/api/chats/{dm}/messages", P)
t("other side sees typing", len(r["typing"]) == 1, r["typing"])
t("own typing is hidden", want("messages", 200, "GET", f"/api/chats/{dm}/messages", A)["typing"] == [])
want("read", 200, "POST", f"/api/chats/{dm}/read", A)
r = want("messages", 200, "GET", f"/api/chats/{dm}/messages", P)
t("seen up to the last message", r["seen"][0]["last_read_id"] >= pl, r["seen"])
want("later in the past", 400, "POST", f"/api/chats/{dm}/later", P, {"body": "x", "send_at": "2020-01-01T00:00:00Z"})
want("later stranger", 404, "POST", f"/api/chats/{dm}/later", sa, {"body": "x", "send_at": iso(datetime.now(timezone.utc) + timedelta(hours=1))})
l1 = want("later", 200, "POST", f"/api/chats/{dm}/later", P, {"body": "cancel me", "send_at": iso(datetime.now(timezone.utc) + timedelta(hours=1))})["id"]
want("later not cancellable by others", 404, "DELETE", f"/api/later/{l1}", A)
want("later cancel", 200, "DELETE", f"/api/later/{l1}", P)
want("later soon", 200, "POST", f"/api/chats/{dm}/later", P, {"body": "sent by the clock", "send_at": iso(datetime.now(timezone.utc) + timedelta(seconds=1))})

time.sleep(8)
t("scheduled message arrives", want("messages", 200, "GET", f"/api/chats/{dm}/messages", A)["messages"][-1]["body"] == "sent by the clock")
t("queue is empty", want("later list", 200, "GET", f"/api/chats/{dm}/later", P)["items"] == [])
want("status message", 200, "PUT", "/api/me/status-message", A, {"text": "  On   site today "})
t("status message shows in chat", want("info", 200, "GET", f"/api/chats/{dm}", P)["other"]["status_msg"] == "On site today")
want("status message too long", 400, "PUT", "/api/me/status-message", A, {"text": "x" * 141})

# ------------------------------------------------------------ push, app info, deactivate
want("push key", 200, "GET", "/api/push/key", P)
want("post formatted text", 200, "POST", f"/api/chats/{dm}/messages", P, {"body": "**Ship** the _blue_ lot, file_name_v2 stays"})
t("preview drops bold and italic marks", any("Ship the blue lot, file_name_v2 stays" in json.dumps(v) for v in [want("chat list", 200, "GET", "/api/chats", P)]))
want("app info", 200, "GET", "/api/app-info")
c, _ = call("GET", "/updates/../db.py", raw=True)
t("update path cannot escape", c in (400, 404) or b"import" not in _, c)
c, o = call("DELETE", f"/api/users/{uid['gone.g']}", sa)
t("deactivate or delete user", c == 200, f"{c} {o}")
c, _ = call("GET", "/api/auth/me", G)
t("removed user is signed out", c in (401, 403), c)
c, _ = call("DELETE", f"/api/users/{SA['id']}", sa)
t("super admin cannot delete self", c in (400, 403), c)

# ------------------------------------------------------------ sign in with an e-mail code
import base64
import re
import socketserver
from http.server import BaseHTTPRequestHandler, HTTPServer
MAILS, MS = [], {"mail": 202, "token": 200}


class FakeMs(BaseHTTPRequestHandler):
    """Stands in for Microsoft 365: hands out a token and keeps the mails."""
    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path.endswith("/token"):
            code, out = MS["token"], {"access_token": "t", "expires_in": 3600}
        else:
            code, out = MS["mail"], {}
            if code == 202:
                MAILS.append({"from": self.path.split("/")[3], **json.loads(raw)["message"]})
        self.send_response(code)
        self.end_headers()
        self.wfile.write(json.dumps(out).encode())

    def log_message(self, *a):
        pass


class FakeSmtp(socketserver.StreamRequestHandler):
    def handle(self):
        say = lambda v: self.wfile.write(v.encode() + b"\r\n")
        say("220 test")
        while line := self.rfile.readline():
            w = line.decode().strip().upper()
            if w == "DATA":
                say("354 go")
                body = b""
                while (x := self.rfile.readline()) != b".\r\n":
                    body += x
                MAILS.append({"raw": body.decode()})
                say("250 ok")
            elif w.startswith("RCPT") and "REFUSED@" in w:
                say("550 blocked")
            elif w == "QUIT":
                say("221 bye")
                return
            else:
                say("250 ok")


ms = HTTPServer(("127.0.0.1", int(os.environ["FAKE_MS"])), FakeMs)
smtp = socketserver.ThreadingTCPServer(("127.0.0.1", 0), FakeSmtp)
smtp.daemon_threads = True
for s_ in (ms, smtp):
    threading.Thread(target=s_.serve_forever, daemon=True).start()

o = want("code sign-in off before mail is set up", 200, "GET", "/api/auth/options")
t("both company domains listed, mail off", o == {"email": False, "domains": ["sprindia.com", "sprrg.com"]}, o)
want("no code without mail", 503, "POST", "/api/auth/code", body={"email": "new.person@sprindia.com"})
GRAPH = {"mode": "graph", "sender": "no-reply@sprindia.com", "tenant": "ten-1", "client_id": "cli-1", "secret": "s3cret-value"}
want("user cannot read mail settings", 403, "GET", "/api/admin/mail", P)
want("user cannot change mail settings", 403, "PUT", "/api/admin/mail", P, GRAPH)
want("user cannot send a test", 403, "POST", "/api/admin/mail/test", P, {"email": "a.b@sprindia.com"})
o = want("mail page before set-up", 200, "GET", "/api/admin/mail", sa)
assert not o["on"] and o["sender"] == o["user"] == "customercare@sprindia.com", o
want("secret needed", 400, "PUT", "/api/admin/mail", sa, {**GRAPH, "secret": None})
want("sender must be an address", 400, "PUT", "/api/admin/mail", sa, {**GRAPH, "sender": "x\r\nBcc: a@b.com"})
want("save mail settings", 200, "PUT", "/api/admin/mail", sa, GRAPH)
o = want("read mail settings", 200, "GET", "/api/admin/mail", sa)
t("secret never comes back", o["has_secret"] and "s3cret" not in json.dumps(o), o)
want("keep the secret when only the sender changes", 200, "PUT", "/api/admin/mail", sa, {**GRAPH, "secret": None, "sender": "codes@sprindia.com"})
want("saved secret is not reused for another server", 400, "PUT", "/api/admin/mail", sa, {"mode": "smtp", "sender": "a@sprindia.com", "host": "evil.example", "user": "a"})
want("test mail", 200, "POST", "/api/admin/mail/test", sa, {"email": "it.desk@sprindia.com"})
t("test mail arrives from the sender", MAILS[-1]["from"] in ("codes@sprindia.com", "codes%40sprindia.com"), MAILS[-1])
# a new person always gets their sign-in details
def mail_to(addr, word, tries=20):
    """Newest mail to this address whose subject has the word; some go out just after the answer."""
    for _ in range(tries):
        for m_ in reversed(MAILS):
            if "subject" in m_ and re.search(word, m_["subject"]) and [r_["emailAddress"]["address"].lower() for r_ in m_["toRecipients"]] == [addr]:
                return m_
        time.sleep(.1)


def add_person(un):
    return want("create user with mail on", 200, "POST", "/api/users", sa, {"name": un.title(), "username": un, "password": USER_PW, "email": un + "@sprindia.com"})


t("says the mail went out", (r := add_person("wel.one"))["mail"] == "sent", r)
m_ = mail_to("wel.one@sprindia.com", "Welcome")
t("welcome mail has the sign-in details", m_ and "wel.one" in json.dumps(m_["body"]) and USER_PW in json.dumps(m_["body"]), m_)
r = want("reset mails the new password", 200, "PUT", f"/api/users/{r['id']}/reset-password", sa, {"password": USER_PW + "z"})
m_ = mail_to("wel.one@sprindia.com", "new .*password")
t("reset mail arrives", r["mail"] == "sent" and m_ and USER_PW + "z" in json.dumps(m_["body"]), r)
MS["mail"] = 403
r = add_person("wel.two")
t("a mail that fails is reported, the account stays", r["id"] and r["mail"] == "failed" and r["mail_error"], r)
MS["mail"] = 202
# the Purchase app's connection
SHARED = Path(os.environ["MAIL_SHARED_ENV"])
want("shared connection needs the Purchase app", 400, "PUT", "/api/admin/mail", sa, {"mode": "shared", "sender": "customercare@sprindia.com"})
SHARED.write_text("MS_GRAPH_TENANT_ID=ten-2\nMS_GRAPH_CLIENT_ID='cli-2'\nMS_GRAPH_CLIENT_SECRET=purchase-key\n", "utf-8")
t("offered once it is there", want("mail page", 200, "GET", "/api/admin/mail", sa)["shared_ready"])
want("use the shared connection", 200, "PUT", "/api/admin/mail", sa, {"mode": "shared", "sender": "customercare@sprindia.com"})
o = want("read it back", 200, "GET", "/api/admin/mail", sa)
t("no details come back", o["shared"] and not any(w in json.dumps(o) for w in ("purchase-key", "ten-2", "cli-2")), o)
r = add_person("wel.three")
m_ = mail_to("wel.three@sprindia.com", "Welcome")
t("welcome mail comes from customercare", r["mail"] == "sent" and m_ and m_["from"].replace("%40", "@") == "customercare@sprindia.com", m_)
want("back to own connection", 200, "PUT", "/api/admin/mail", sa, GRAPH)
for bad_mail in ("x@gmail.com", "x@sprindia.com.evil.com", "x@evilsprindia.com", "x@mail.sprindia.com", "x@sprindia.co", "x@gmail.com@sprindia.com", "sprindia.com", "@sprindia.com",
                 "a b@sprindia.com", "x@sprindia.com\nBcc: y@gmail.com", "x,y@gmail.com;z@sprindia.com", "x+1@sprindia.com", "<x>@sprindia.com", "x@sprindi\u0430.com", ""):
    n0 = len(MAILS)
    want(f"refused address {bad_mail!r}", 400, "POST", "/api/auth/code", body={"email": bad_mail})
    t("nothing mailed", len(MAILS) == n0)


def code_for(mail):
    want("ask for a code", 200, "POST", "/api/auth/code", body={"email": mail})
    m_ = mail_to(mail.strip().lower(), r"\d{6}")
    t("code goes only to that address", [r["emailAddress"]["address"] for r in m_["toRecipients"]] == [mail.strip().lower()], m_["toRecipients"])
    return re.search(r"\b(\d{6})\b", m_["subject"]).group(1)


def check(mail, code_):
    return call("POST", "/api/auth/code/verify", None, {"email": mail, "code": code_})


k = code_for(" New.Person@SPRindia.com ")
want("second code must wait", 429, "POST", "/api/auth/code", body={"email": "new.person@sprindia.com"})
wrong = f"{(int(k) + 1) % 10 ** 6:06d}"
t("wrong code refused", check("new.person@sprindia.com", wrong)[0] == 400)
t("code of another person refused", check("other.person@sprindia.com", k)[0] == 400)
c, o = check("new.person@sprindia.com", k)
t("first sign-in creates the account", c == 200 and o.get("new") and o["user"]["role"] == "user" and o["user"]["name"] == "New Person" and o["user"]["username"] == "new.person", o)
NEW = o.get("token")
t("first sign-in sends a welcome mail", mail_to("new.person@sprindia.com", "Welcome"))
want("new account works", 200, "GET", "/api/chats", NEW)
want("new account is not an admin", 403, "GET", "/api/admin/mail", NEW)
t("code works once", check("new.person@sprindia.com", k)[0] == 400)
t("no password sign-in for it", call("POST", "/api/auth/login", None, {"username": "new.person", "password": "!"})[0] == 401)
k = code_for("new.person@sprrg.com")
c, o = check("new.person@sprrg.com", k)
t("same name at the other company is a separate person", c == 200 and o["new"] and o["user"]["username"] == "new.person2", o)
k = code_for("lock.me@sprrg.com")
wrong = f"{(int(k) + 1) % 10 ** 6:06d}"
t("five wrong tries refused", all(check("lock.me@sprrg.com", wrong)[0] == 400 for _ in range(5)))
t("then even the right code is refused", check("lock.me@sprrg.com", k)[0] == 400)
want("give arun a company address", 200, "PUT", f"/api/users/{uid['arun.k']}", sa, {"name": "Arun K", "username": "arun.k", "email": "Arun.K@sprindia.com", "role": "user", "pastel_color": "#FFDFD3", "is_active": True})
k = code_for("arun.k@sprindia.com")
c, o = check("arun.k@sprindia.com", k)
t("existing person keeps their account", c == 200 and not o["new"] and o["user"]["id"] == uid["arun.k"], o)
me_ = want("me", 200, "GET", "/api/auth/me", o["token"])
t("no new token on the first day", me_["token"] is None, me_)
pay = json.loads(base64.urlsafe_b64decode(o["token"].split(".")[1] + "=="))
t("signed in for 90 days", pay["exp"] - pay["iat"] == 90 * 86400, pay)
import jwt
old = jwt.encode({**pay, "iat": pay["iat"] - 2 * 86400}, os.environ["JWT_SECRET"], algorithm="HS256")
me_ = want("me with a two day old sign-in", 200, "GET", "/api/auth/me", old)
t("renewed token works", bool(me_["token"]) and call("GET", "/api/chats", me_["token"])[0] == 200, me_)
before = jwt.encode({"sub": "arun.k", "tv": pay["tv"], "exp": pay["exp"]}, os.environ["JWT_SECRET"], algorithm="HS256")
t("sign-in from before the update is kept and renewed", bool(want("old style token", 200, "GET", "/api/auth/me", before)["token"]))
want("turn the account off", 200, "PUT", f"/api/users/{uid['arun.k']}", sa, {"name": "Arun K", "username": "arun.k", "email": "arun.k@sprindia.com", "role": "user", "pastel_color": "#FFDFD3", "is_active": False})
want("sign-in ends at once", 401, "GET", "/api/auth/me", me_["token"])
MS["mail"] = 403
want("mail refused is reported", 502, "POST", "/api/auth/code", body={"email": "fail.one@sprindia.com"})
c, o = call("POST", "/api/admin/mail/test", sa, {"email": "it.desk@sprindia.com"})
t("test names the missing permission", c == 400 and "Mail.Send" in str(o), o)
MS["mail"] = 202
code_for("fail.one@sprindia.com")
want("office relay saved", 200, "PUT", "/api/admin/mail", sa, {"mode": "smtp", "sender": "codes@sprindia.com", "host": "127.0.0.1", "port": smtp.server_address[1], "security": ""})
want("code through the relay", 200, "POST", "/api/auth/code", body={"email": "relay.one@sprrg.com"})
k = next(f_.group(1) for m_ in reversed(MAILS) if "raw" in m_ and (f_ := re.search(r"Subject: (\d{6}) ", m_["raw"])))
t("relay code signs in", check("relay.one@sprrg.com", k)[0] == 200)
want("relay refusal is reported", 502, "POST", "/api/auth/code", body={"email": "refused@sprrg.com"})
want("turn mail off", 200, "DELETE", "/api/admin/mail", sa)
t("code sign-in off again", want("options", 200, "GET", "/api/auth/options")["email"] is False)

print(f"\n{ok} passed, {len(bad)} failed")
sys.exit(bool(bad))
