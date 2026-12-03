"""Launch the full CARE workspace and the published search pages together on this Mac."""
import hashlib
import json
import os
from pathlib import Path
import socket
import tempfile
import signal
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener


SITE = Path(__file__).resolve().parents[1]
DESKTOP = SITE.parents[1]
PREVIEW = DESKTOP / "tmp/CARE-Web-Beta-Preview/app"
WORKSPACE_PORTS = (8879, 8886, 8887)
SITE_URL = "http://127.0.0.1:8881"
opener = build_opener(ProxyHandler({}))


def read(url):
    try:
        with opener.open(url, timeout=0.8) as response:
            return response.read(4096).decode()
    except (OSError, URLError):
        return ""


def prepare_browser():
    from refresh_desktop_workspace import refresh_components

    refresh_components(DESKTOP)
    def revision():
        digest = hashlib.sha256()
        for folder in (SITE, SITE / "native", SITE / "tools"):
            for source in sorted(folder.iterdir()):
                if source.is_file() and source.suffix in {".html", ".mjs", ".js", ".css", ".json", ".py"}:
                    digest.update(source.relative_to(SITE).as_posix().encode() + b"\0")
                    digest.update(hashlib.sha256(source.read_bytes()).digest())
        return digest.hexdigest()

    stamp = SITE / ".care-beta/preview-browser-revision"
    if not (SITE / "dist/library.html").is_file() or not stamp.is_file() or stamp.read_text() != revision():
        subprocess.run([sys.executable, SITE / "tools/build-production-site.py"], cwd=SITE, check=True)
        stamp.parent.mkdir(parents=True, exist_ok=True)
        stamp.write_text(revision())


def workspace_port(revision):
    available = []
    for port in WORKSPACE_PORTS:
        health = read(f"http://127.0.0.1:{port}/__care_web_beta_preview")
        if health == "care-web-preview/" + revision:
            return port, True
        if not health:
            with socket.socket() as probe:
                try:
                    probe.bind(("127.0.0.1", port))
                except OSError:
                    continue
                available.append(port)
    if not available:
        raise SystemExit("The CARE preview ports are in use. Close an earlier preview window.")
    return available[0], False


def main():
    os.umask(0o077)
    prepare_browser()
    revision = subprocess.check_output([sys.executable, DESKTOP / "scripts/prepare_web_preview.py",
                                        "--site", SITE / "dist"], text=True).strip()
    expected = "care-web-preview/" + revision
    port, running = workspace_port(revision)
    workspace_url = f"http://127.0.0.1:{port}"
    health = workspace_url + "/__care_web_beta_preview"
    children = []
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        if not running:
            environment = {"PATH": os.defpath, "CARE_WEBSITE_ORIGIN": SITE_URL}
            children.append(subprocess.Popen([sys.executable, "-m", "streamlit", "run", "care_library_server.py",
                      "--server.address=127.0.0.1", f"--server.port={port}", "--server.headless=true"],
                      cwd=PREVIEW, env=environment))
            for _ in range(120):
                if read(health) == expected:
                    break
                if children[-1].poll() is not None:
                    raise SystemExit(f"The full CARE preview could not start on port {port}.")
                time.sleep(.25)
            else:
                raise SystemExit("The full CARE preview did not finish starting.")
        if not read(SITE_URL + "/care-version.json"):
            children.append(subprocess.Popen([sys.executable, SITE / "tools/preview-local.py"], cwd=SITE,
                env={**os.environ, "CARE_BETA_PREVIEW_PORT": "8881", "CARE_PREVIEW_NO_OPEN": "1"}))
        # Only the local launcher creates this descriptor, outside the website's build inputs.
        destination = SITE / "dist/native/local-preview-workspace.json"
        with tempfile.NamedTemporaryFile(mode="w", dir=destination.parent, delete=False) as output:
            json.dump({"port": port, "revision": revision}, output)
        Path(output.name).replace(destination)
        address = SITE_URL + "/library.html"
        if os.environ.get("CARE_PREVIEW_NO_OPEN") != "1":
            subprocess.run(["/usr/bin/open", address], check=True)
        print("CARE web beta preview at " + address + "\nWorkspace at " + workspace_url, flush=True)
        while children and all(child.poll() is None for child in children):
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
        for child in children:
            child.wait()


if __name__ == "__main__":
    main()
