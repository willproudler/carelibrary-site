"""Build a private full-application deployment context from a published book release."""
import argparse
import hashlib
from itertools import chain
import json
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile


SITE = Path(__file__).resolve().parents[1]


def build(desktop, site, seed, destination):
    if destination.exists():
        raise ValueError("Use a new build directory.")
    sys.path[:0] = [str(desktop), str(desktop / "scripts")]
    from prepare_web_preview import preview_software
    from care_platform.library_transfer import inspect_library
    from care_platform.published_app import published_books

    from care_platform.published_corpora import CHAPTER_IDENTITY, chapter_grounding_files, release_files
    from care_platform import published_numo, published_translations

    books = published_books(site)
    editions = {work["edition"] for work in books.values()}
    info = inspect_library(seed)
    if {row["work_id"] for row in info["books"]} != editions or info["missing_count"]:
        raise ValueError("The seed must contain exactly the released editions and all recorded files.")
    # A title can have different builds. Check the actual source and sheet identities as well.
    with zipfile.ZipFile(seed) as z:
        chapters = {tuple(row[key] for key in CHAPTER_IDENTITY)
                    for record in json.loads(z.read("records/published_artifacts.json"))
                    if (row := record["row"])["stage"] == "CH" and row["work_id"] in editions}
        for table, key, field in (("raw_units", "raw_unit_id", "sources"), ("care_units", "care_unit_id", "units")):
            records = [item["row"] for item in json.loads(z.read("records/" + table + ".json"))]
            present = {(r["work_id"], r[key]) for r in records}
            expected = {(b["edition"], value) for b in books.values() for value in b[field]}
            if not expected <= present:
                raise ValueError("The selected seed is missing a published " + field + " location.")
    files = preview_software(desktop, site)
    with tempfile.TemporaryDirectory(prefix=".care-worker-", dir=destination.parent) as directory:
        staging = Path(directory) / "build"
        shutil.copytree(SITE / "deploy/full-app", staging, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        software = staging / "software"
        for name, source in files.items():
            target = software / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        config = software / ".streamlit/config.toml"
        config.write_text(config.read_text().replace("[server]\n", '[server]\nheadless = true\nfileWatcherType = "none"\n')
                          + "\n[browser]\ngatherUsageStats = false\n\n[secrets]\nfiles = []\n")
        from care_platform import published_kant_compare as compare
        if books.get("kant", {}).get("edition") == compare.BUILDS[0]:
            archive = staging / "kant-comparison.carelibrary"
            compare.prepare_archive(desktop, archive)
            family = compare.registry(desktop / "care_library/care.db")
            with archive.open("rb") as stream:
                family["archive_sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
            (software / "care-published-kant.json").write_text(json.dumps(family, sort_keys=True))
            books["kant"]["compare_builds"] = [row["id"] for row in compare.opening_readings(family["builds"])]
        (software / "care-published-books.json").write_text(json.dumps(books, sort_keys=True))
        for name, data in release_files(site).items():
            target = software / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        (software / published_numo.REFERENCE).write_text(
            json.dumps(published_numo.release_file(site), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        for name, data in chain(published_translations.release_files(site, desktop),
                                chapter_grounding_files(desktop / "care_library/care.db", chapters)):
            target = software / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        # Covers come from the released assets, never from the owner's display settings.
        catalog = json.loads((site / "data/catalogue.json").read_bytes())
        covers = staging / "covers"
        covers.mkdir()
        cover_index = {}
        for book in catalog["works"]:
            relative = book.get("cover_url", "").removeprefix("./")
            if not relative:
                continue
            cover = (site / relative).resolve(strict=True)
            if not cover.is_relative_to((site / "assets/covers").resolve()):
                raise ValueError("The published cover must be a released website asset.")
            name = hashlib.sha256(cover.read_bytes()).hexdigest() + cover.suffix
            shutil.copyfile(cover, covers / name)
            cover_index[book.get("version_work_id") or book["id"]] = {"filename": name, "approved_at": catalog["exported"]}
        (covers / "index.json").write_text(json.dumps(cover_index))
        revision = {p.relative_to(software).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in sorted(software.rglob("*")) if p.is_file()}
        stamp = hashlib.sha256(json.dumps(revision, sort_keys=True).encode()).hexdigest()
        (software / ".care-web-preview").write_text(stamp)
        revision[".care-web-preview"] = hashlib.sha256(stamp.encode()).hexdigest()
        (software / "software.json").write_text(json.dumps(revision, sort_keys=True))
        shutil.copyfile(desktop / "requirements-lock.txt", staging / "requirements.txt")
        shutil.copyfile(seed, staging / "published.carelibrary")
        with (staging / "published.carelibrary").open("rb") as stream:
            (staging / "seed.sha256").write_text(hashlib.file_digest(stream, "sha256").hexdigest())
        staging.rename(destination)
    return len(books)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("desktop", "seed", "destination"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--site", type=Path, default=SITE / "dist")
    args = parser.parse_args()
    print("Packaged", build(args.desktop.resolve(), args.site.resolve(), args.seed.resolve(),
                            args.destination.resolve()), "published books with the full CARE application.")
