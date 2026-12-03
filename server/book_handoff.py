"""A short-lived app handoff scoped to one published book and browser session."""
import re
import secrets
import time
from urllib.parse import quote

from starlette.concurrency import run_in_threadpool
from starlette.responses import RedirectResponse, Response


def issue(auth, session, slug):
    ticket = secrets.token_urlsafe(32)
    now = time.time()
    with auth.connect() as db:
        if not auth.session(session, connection=db):
            return None
        db.execute("CREATE TABLE IF NOT EXISTS book_tickets (digest TEXT PRIMARY KEY, session_hash TEXT NOT NULL, slug TEXT NOT NULL, expires REAL NOT NULL)")
        db.execute("DELETE FROM book_tickets WHERE expires <= ?", (now,))
        db.execute("INSERT INTO book_tickets VALUES(?,?,?,?)", (auth.token_hash(ticket), auth.token_hash(session), slug, now+300))
    return ticket


def redeem(auth, ticket, slug):
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", ticket):
        return False
    now = time.time()
    with auth.connect() as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='book_tickets' AND type='table'").fetchone():
            return False
        return db.execute("DELETE FROM book_tickets WHERE digest=? AND slug=? AND expires>? AND session_hash IN "
                          "(SELECT s.token_hash FROM sessions s JOIN users u ON u.email=s.email WHERE s.expires_at>? AND u.enabled=1)",
                          (auth.token_hash(ticket), slug, now, now)).rowcount == 1


async def open_book(request):
    from .app import token, resource_path
    slug = request.path_params["slug"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,95}", slug):
        return Response(status_code=404)
    resource_path(request.app.state.settings.web_root, f"downloads/books/{slug}.care")
    mode = await run_in_threadpool(request.app.state.site_settings.get)
    host = "preview-book" if request.scope.get("care.local_book_preview") else "book"
    target = f"care-library://{host}/{slug}"
    if mode["beta_enabled"]:
        ticket = await run_in_threadpool(issue, request.app.state.auth, token(request), slug)
        if not ticket:
            return RedirectResponse("/login.html?next=" + quote(request.url.path, safe=""), 303)
        target += "?ticket=" + ticket
    return RedirectResponse(target, 303, headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"})
