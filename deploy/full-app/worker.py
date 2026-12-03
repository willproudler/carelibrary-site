"""Run one full CARE application for the reader assigned to this private instance."""
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from urllib.parse import urlsplit

from starlette.responses import PlainTextResponse


class PrivateWorkspace:
    def __init__(self, app, host, ticket):
        self.app, self.host, self.ticket = app, host.encode("ascii"), ticket.encode("ascii")
        if len(self.ticket) < 32 or not self.host:
            raise ValueError("Set a dedicated gateway token and hostname for this reader.")

    async def __call__(self, scope, receive, send):
        if scope["type"] not in {"http", "websocket"}:
            return await self.app(scope, receive, send)
        headers = scope["headers"]
        values = lambda name: [v for k, v in headers if k.lower() == name]
        tokens = values(b"x-care-reader-gateway")
        protected = scope["type"] == "websocket" or scope["method"] not in {"GET", "HEAD"}
        same_origin = values(b"origin") == [b"https://" + self.host]
        if (not scope.get("client") or not ipaddress.ip_address(scope["client"][0]).is_loopback
                or values(b"host") != [self.host] or len(tokens) != 1
                or not hmac.compare_digest(self.ticket, tokens[0]) or protected and not same_origin):
            if scope["type"] == "websocket":
                return await send({"type": "websocket.close", "code": 1008})
            return await PlainTextResponse("Open your CARE workspace to continue.", 403)(scope, receive, send)
        clean = [(k, v) for k, v in headers if k.lower() not in
                 {b"authorization", b"x-care-reader-gateway", b"x-care-local-writing"}]
        await self.app({**scope, "headers": clean, "care.private_reader": same_origin,
                        "scheme": "wss" if scope["type"] == "websocket" else "https"}, receive, send)


def install(template, workspace, seed, seed_hash):
    from contextlib import closing

    workspace = workspace.resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    inventory = json.loads((template / "software.json").read_text())
    previous = workspace / ".care-worker-files.json"
    old = json.loads(previous.read_text()) if previous.is_file() else {}
    for name in set(old) | set(inventory):
        target = workspace / name
        if target.resolve() != target or not target.is_relative_to(workspace):
            raise ValueError("Unexpected link in the application workspace.")
        if name not in inventory:
            if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == old[name]:
                target.unlink()
            continue
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == inventory[name]:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        pending = target.with_suffix(target.suffix + ".installing")
        shutil.copyfile(template / name, pending)
        pending.replace(target)
    sys.path.insert(0, str(workspace))
    from care_platform.library_transfer import import_library
    from care_platform.portable_book_records import initialise_book_database
    db = workspace / "care_library/care.db"
    approved = {w["edition"] for w in json.loads((workspace / "care-published-books.json").read_text()).values()}
    marker = workspace / ".care-seed-version"
    if marker.exists() and marker.read_text() != seed_hash:
        raise ValueError("Stage a new seed in a fresh reader volume before migrating this workspace.")
    if not marker.is_file():
        with seed.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != seed_hash:
                raise ValueError("The published seed changed after packaging.")
        if not db.exists() or not db.stat().st_size:
            initialise_book_database(db)
        with closing(sqlite3.connect(db)) as connection:
            existing = {r[0] for r in connection.execute("SELECT work_id FROM works")}
        if existing and existing != approved:
            raise ValueError("Use a new reader volume for a different seed. Keep the existing workspace for migration.")
        if not existing:
            import_library(seed, workspace)
        with closing(sqlite3.connect(db)) as connection:
            if {r[0] for r in connection.execute("SELECT work_id FROM works")} != approved:
                raise ValueError("The installed editions do not match the published collection.")
        covers = db.parent / "display_covers"
        if not covers.exists():
            shutil.copytree(template.parent / "covers", covers)
        marker.write_text(seed_hash)
    elif not db.is_file():
        raise ValueError("The reader workspace database is missing.")
    family_file = workspace / "care-published-kant.json"
    if family_file.is_file():
        from care_platform.published_kant_compare import install as install_comparison
        family = json.loads(family_file.read_bytes())
        archive = template.parent / "kant-comparison.carelibrary"
        with archive.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != family["archive_sha256"]:
                raise ValueError("The published comparison archive changed after packaging.")
        install_comparison(workspace, archive, family)
    pending = previous.with_suffix(".tmp")
    pending.write_text(json.dumps(inventory))
    pending.replace(previous)


def main():
    import fcntl
    import uvicorn

    os.umask(0o077)
    template = Path(__file__).resolve().parent / "software"
    workspace = Path("/reader/app")
    workspace.parent.mkdir(parents=True, exist_ok=True)
    lock = (workspace.parent / ".worker-lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    host = os.environ["CARE_READER_HOST"].lower()
    if urlsplit("https://" + host).hostname != host or "." not in host:
        raise ValueError("Set the reader's dedicated HTTPS hostname.")
    install(template, workspace, template.parent / "published.carelibrary",
            (template.parent / "seed.sha256").read_text().strip())
    os.chdir(workspace)
    os.environ["STREAMLIT_BROWSER_SERVER_ADDRESS"] = host
    os.environ["STREAMLIT_BROWSER_SERVER_PORT"] = "443"
    from care_library_server import app
    worker = PrivateWorkspace(app, host, os.environ.pop("CARE_GATEWAY_TOKEN"))
    uvicorn.run(worker, host="127.0.0.1", port=8879, proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
