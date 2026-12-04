"""Prepare chapter ranges and reading titles for legacy published sheets."""
import json
import re

from care_platform.library_identity import sheet_identity
from care_platform.synthesis_titles import clean_synthesis_title, synthesis_reading_title


def reading_title(unit, reading):
    saved = reading.get("reading_title") or reading.get("title") or ""
    address = re.sub(r"[^\w]", "", saved).replace("_", "").casefold()
    unit_code = unit["id"].split("_", 1)[-1].replace("_", "").casefold()
    if address not in {unit_code, unit["id"].replace("_", "").casefold()}:
        title = clean_synthesis_title(saved)
        if title:
            return title
    items = [
        {"section_number": section.get("number"), "item_text": item.get("text")}
        for section in reading.get("sections", []) for item in section["items"]
    ]
    return synthesis_reading_title(unit["layer"], unit["id"],
                                  {"care_unit": {"care_unit_id": unit["id"]}, "items": items},
                                  sha256=reading.get("sha256", ""))


def write_synthesis_headings(library, destination):
    books = {}
    for work in library["works"]:
        sources = {src.get("chapter_id"): src for src in work["sources"]}
        units = {u["id"]: {**sources.get(u["id"], {}), **u,
                           "care_unit_id": u["id"], "unit_type": u["layer"],
                           "sequence_number": u.get("order"), "parent_ids": u.get("parents", [])}
                 for u in work["units"]}
        headings = {}
        for unit in work["units"]:
            if unit["layer"] not in {"CL", "MC"}:
                continue
            identity = sheet_identity(units[unit["id"]], work_title=work["title"], units_by_id=units)
            headings[unit["id"]] = {
                "sha256": unit["sha256"], "range": identity["range_label"],
                "title": reading_title(unit, unit),
                "translations": {v["sha256"]: reading_title(unit, v) for v in unit.get("translations", [])
                                 if v.get("sha256") and v.get("source_sha256") == unit["sha256"]},
            }
        books[work["id"]] = {"seal": work["seal"], "sheets": headings}
    destination.write_text(json.dumps(books, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
