"""Refresh the hosted components and display text from the Mac release and reviewed public books."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SITE = Path(__file__).resolve().parents[1]


def link_published_facsimiles() -> None:
    # The desktop embeds crops. The website already serves identical, checksum-named files.
    module = SITE / "native/reading-views.mjs"
    source = module.read_text(encoding="utf-8")
    for image in sorted((SITE / "assets/facsimiles").glob("*.png")):
        data = image.read_bytes()
        if not image.stem.endswith("-" + hashlib.sha256(data).hexdigest()[:16]):
            raise ValueError(f"Facsimile checksum changed: {image.name}")
        embedded = "data:image/png;base64," + base64.b64encode(data).decode("ascii")
        source = source.replace(embedded, "/" + image.relative_to(SITE).as_posix())
    module.write_text(source, encoding="utf-8")


def refresh(workspace: Path) -> None:
    workspace = workspace.resolve(strict=True)
    sys.path.insert(0, str(workspace))
    from care_platform.beta_publish import _write_reading_views

    # Materialize and verify the published release in a scratch directory. The website's
    # tracked catalogue stays in its checked-in, multipart form.
    with tempfile.TemporaryDirectory(prefix="care-published-readings-") as directory:
        data = Path(directory) / "data"
        data.mkdir()
        shutil.copyfile(SITE / "data/library.json", data / "library.json")
        parts = SITE / "data/library-parts"
        if parts.is_dir():
            shutil.copytree(parts, data / parts.name)
        subprocess.run(["node", str(SITE / "tools/materialize-public-library.mjs"), directory], check=True)
        library = json.loads((data / "library.json").read_bytes())
        from synthesis_headings import write_synthesis_headings
        write_synthesis_headings(library, SITE / "tools/synthesis-headings.json")
        database = workspace / "care_library/care.db"
        _write_reading_views(SITE, library, db_path=database)
        from care_platform import published_kant_compare
        kant = next(work for work in library["works"] if work["id"] == published_kant_compare.WORK)
        published_kant_compare.export(SITE, kant, database)

    link_published_facsimiles()
    refresh_components(workspace)


def refresh_components(workspace: Path) -> None:
    for name in ("export_native_reader", "export_native_writing_editor", "export_native_draft_reader",
                 "export_native_studio_picker", "export_native_spotlight", "export_reader_material",
                 "export_desktop_rooms", "export_desktop_chrome"):
        command = [sys.executable, str(SITE / f"tools/{name}.py"), str(workspace)]
        if name == "export_desktop_chrome":
            command.append("--css-only")
        subprocess.run(command, cwd=SITE, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("desktop_workspace", type=Path)
    refresh(parser.parse_args().desktop_workspace)
