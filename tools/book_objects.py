"""Build portable reading editions solely from the website's published assets."""
import hashlib
import io
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def build(root: Path):
    catalogue = json.loads((root / "data/catalogue.json").read_bytes())
    downloads = root / "downloads/books"
    downloads.mkdir(parents=True, exist_ok=True)
    entries = []
    for row in catalogue["works"]:
        slug = row["slug"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,95}", slug):
            raise ValueError("Unsupported published book address")
        asset = catalogue["public_assets"]["works"][row["id"]]
        sha = asset["sha256"]
        if not re.fullmatch(r"[0-9a-f]{64}", sha) or asset["url"] != f"./data/chunks/work-{sha[:24]}.json":
            raise ValueError("Invalid released book descriptor")
        payload = (root / asset["url"]).read_bytes()
        work = json.loads(payload)
        if hashlib.sha256(payload).hexdigest() != sha or work["id"] != row["id"] or work["slug"] != slug:
            raise ValueError("Released book content differs from its catalogue")
        files = {"book.json": payload}
        cover = work.get("cover_url", "")
        if re.fullmatch(r"\./assets/covers/web/cover-[0-9a-f]+\.webp", cover):
            files["cover.webp"] = (root / cover).read_bytes()
        manifest = {"format": "CARE", "format_version": 1, "type": "book", "profile": "published-reading/1",
                    "title": work["title"], "identity": work.get("version_work_id") or work["id"],
                    "files": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}}
        files["manifest.json"] = json.dumps(manifest, ensure_ascii=False, sort_keys=True).encode()
        out = io.BytesIO()
        with ZipFile(out, "w") as archive:
            for name, data in files.items():
                archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED, compresslevel=6)
        package = out.getvalue()
        (downloads / (slug + ".care")).write_bytes(package)
        entry = {k: row[k] for k in ("id", "slug", "title", "author", "year", "language_code", "version_work_id") if k in row}
        entry.update(sha256=hashlib.sha256(package).hexdigest(), bytes=len(package),
                     source_count=len(work["sources"]), care_count=len(work["units"]))
        entries.append(entry)
    index = {"format": "care-beta-shelf/1", "works": entries}
    (downloads / "catalogue.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n")
    return index


if __name__ == "__main__":
    build(Path(__file__).resolve().parents[1] / "dist")
