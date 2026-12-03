"""Serve only the files named by the staged Mac release, outside the static build."""
from html import escape
import json
from pathlib import Path
import re

from starlette.responses import FileResponse, HTMLResponse, Response


async def mac_download(request):
    name = request.path_params.get("name", "")
    folder = request.app.state.mac_release
    if not folder or not (folder / "release.json").is_file():
        return HTMLResponse("<title>CARE Library for Mac</title><h1>CARE Library for Mac</h1><p>The Mac download is being prepared.</p>", status_code=200 if not name else 404)
    feed = folder / "release.json"
    release = json.loads(feed.read_bytes())["release"]
    build = release["build"]
    app = f"CARE-Library-{build}-macOS-arm64.zip"
    src = f"CARE-Library-{build}-source.zip"
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,2}", build) or app != release["file"]:
        return Response(status_code=503)
    if not name:
        size = round(release["bytes"]/1_000_000)
        return HTMLResponse('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>CARE Library for Mac</title><style>html{color-scheme:dark}body{margin:10vh auto;padding:0 2rem;max-width:38rem;background:#101615;color:#edeadf;font:18px/1.65 system-ui}h1{font:normal 3rem Georgia}a{color:#b9d5c5}</style>'
            '<a href="/library.html">CARE Library</a><h1>CARE Library for Mac</h1><p>Download books and their CARE readings to your own library. Open a .care file to read it offline.</p>'
            f'<p><a href="{app}" download>Download for Apple silicon · {size} MB</a><br>macOS 14 or later · Version {escape(release["version"])} · Build {build}</p>'
            f'<p><a href="{src}" download>Matching source</a></p></html>')
    if name not in {app, src, "release.json"}:
        return Response(status_code=404)
    path = folder / name
    if path.is_symlink() or not path.is_file():
        return Response(status_code=404)
    return FileResponse(path, media_type="application/json" if name=="release.json" else "application/zip",
                        filename=name if name.endswith(".zip") else None)
