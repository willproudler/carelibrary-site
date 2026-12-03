"""Read the published AQ concordance a single number at a time on web or Mac."""
from collections import defaultdict, deque
from functools import lru_cache
import gzip
import json
from pathlib import Path
from urllib.parse import urlencode

DATA = Path(__file__).parent / "data/numo_reference"
KINDS = {"all","text","word","phrase","sentence","title","research"}
SORTS = {"variety","source","alphabetical","shortest","longest","occurrences"}
RESEARCH = {"research_phrase","axiom_word","axiom_phrase"}
PAGE = 100


@lru_cache(maxsize=4)
def _index(path, revision):
    value = json.loads(path.read_bytes())
    if value["schema"] != "care-numo-reference/1":
        raise ValueError("Unsupported saved AQ index")
    return value


def index(folder=DATA):
    path = folder / "index.json"
    return _index(path, path.stat().st_mtime_ns)


def use_shared_library():
    from .db import ROOT
    import os
    return (DATA/"index.json").is_file() and (os.environ.get("CARE_PUBLIC_DESKTOP")=="1" or (ROOT/".care-web-preview").is_file())


@lru_cache(maxsize=2)
def saved_world(path, revision):
    return json.loads(gzip.decompress(path.read_bytes()))


def records(folder, meta, total):
    entry = meta["totals"].get(str(total))
    if entry is None:
        return []
    part, offset, length, count = entry
    with (folder / meta["chunks"][part]).open("rb") as f:
        f.seek(offset)
        rows = json.loads(gzip.decompress(f.read(length)))
    if len(rows) != count:
        raise ValueError("The AQ number is incomplete")
    return rows


def kind(row):
    source, field = row[1:3]
    if source in {"axiom_word","raw_word"}: return "word"
    if field == "sentence": return "sentence"
    if field == "title" or source=="raw_title": return "title"
    if source=="raw_document": return "document"
    return "phrase"


def factorization(total):
    result, divisor = [], 2
    while divisor*divisor <= total:
        exp=0
        while total % divisor==0:
            total//=divisor
            exp+=1
        if exp: result.append({"prime":divisor,"exponent":exp})
        divisor=3 if divisor==2 else divisor+2
    if total>1: result.append({"prime":total,"exponent":1})
    return result


def card(meta,total,row,full=False):
    identity, source, field, source_id, text, work, zone, label, reduction, prov, detail = row
    title, author = meta["works"].get(work, [prov.get("work_title",""),prov.get("author_name","")])
    evidence = dict(prov)
    for key in ("care_unit_id","care_item_id","raw_unit_id","section_name","local_id"):
        if "sample_"+key in prov: evidence.setdefault(key,prov["sample_"+key])
    result={"id":identity,"source_id":source_id or identity,"source_type":source,"source_field":field,
            "match_kind":"research" if source in RESEARCH else kind(row),"text":text if full else text[:480],
            "text_truncated":not full and len(text)>480,"aq_total":total,"zone":zone,"zone_label":label,
            "digital_reduction":reduction,"work_id":work,"work_title":title,"author":author,"provenance":evidence,
            "source_label":source.replace("_"," ").capitalize(),"source_layer":"research" if source in RESEARCH else "saved",
            "rules_version":"ccru-aq/1.0","demon_ids":[],"placements":[], **detail}
    if full:
        result["factorization"]=detail.get("factorization") or factorization(total)
        result["prime_status"]=detail.get("prime_status") or ("prime" if result["factorization"]==[{"prime":total,"exponent":1}] else "composite" if total>1 else "neither")
    return result


def lookup(folder,total,*,match_kind="all",sort="variety",offset=0,identity="",page_size=PAGE,source_type="",zone=None,demon_refs=None):
    meta=index(folder)
    rows=records(folder,meta,total)
    if identity:
        row=next((r for r in rows if r[0]==identity),None)
        return {"total":total,"id":identity,"status":"ok" if row else "not_found","record":card(meta,total,row,True) if row else None}
    def included(row):
        if source_type and source_type!=row[1] or zone is not None and zone!=row[6]: return False
        if demon_refs is not None and (row[1]!="care_item" or row[3] not in demon_refs): return False
        if match_kind=="all": return True
        if match_kind=="research": return row[1] in RESEARCH
        if match_kind=="text": return row[1] not in RESEARCH and row[1]!="raw_document" and any(c.isalpha() for c in row[4]) and not row[4].lstrip().lower().startswith("<!--care_pdf_page:")
        return kind(row)==match_kind
    filtered=[row for row in rows if included(row)]
    if sort=="variety":
        groups=defaultdict(deque)
        for row in filtered: groups[(row[5],kind(row))].append(row)
        queue=deque(groups.values())
        ordered=[]
        while queue:
            group=queue.popleft()
            ordered.append(group.popleft())
            if group: queue.append(group)
        filtered=ordered
    elif sort=="occurrences": filtered.sort(key=lambda row:(-(row[10].get("occurrence_count") or 1),row[0]))
    elif sort=="source": filtered.sort(key=lambda r:(r[5],r[1],r[3],r[0]))
    elif sort=="alphabetical": filtered.sort(key=lambda r:(r[4].casefold(),r[0]))
    else: filtered.sort(key=lambda r:(len(r[4]) if sort=="shortest" else -len(r[4]),r[0]))
    return {"status":"ok","request":{"query":str(total),"instrument":True,"offset":offset,"match_kind":match_kind,"sort":sort},
            "records":[card(meta,total,r) for r in filtered[offset:offset+page_size]],"index_count":len(rows),
            "total_count":len(filtered),"limit":page_size,"has_more":offset+page_size<len(filtered)}


def routes(folder=DATA,authorize=None):
    from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response
    from starlette.routing import Route
    folder=Path(folder)
    async def handle(request):
        if authorize:
            denied=await authorize(request)
            if denied is not None: return denied
        from starlette.concurrency import run_in_threadpool
        path=request.url.path
        if path.startswith("/numogram/aq/"):
            name=path.removeprefix("/numogram/aq/") or "index.html"
            if name not in {"index.html","reference.mjs","reference.css"}: return Response(status_code=404)
            asset = Path(__file__).parent / "numo_reference_ui" / name
            if name == "index.html" and authorize is None:
                return HTMLResponse(asset.read_text().replace("/library.html#view=numogram", "/?view=numo"))
            return FileResponse(asset,media_type={"index.html":"text/html","reference.mjs":"text/javascript","reference.css":"text/css"}[name])
        if not (folder/"index.json").is_file(): return JSONResponse({"error":"The saved NUMO reference is unavailable."},503)
        part=request.path_params["part"]
        if part in {"world","appearances"}:
            name="world.json.gz" if part=="world" else "appearances.json"
            return FileResponse(folder/name,media_type="application/json",headers={"Content-Encoding":"gzip"} if part=="world" else {})
        p=request.query_params
        if part=="reading":
            path=folder/"readings.json.gz"
            ref=p.get("id","")
            if len(ref)>180: return JSONResponse({"error":"Invalid saved reading."},400)
            def reading():
                return saved_world(path,path.stat().st_mtime_ns).get(ref)
            data=await run_in_threadpool(reading)
            return JSONResponse(data or {"error":"Unknown saved reading."},200 if data else 404)
        if part=="library":
            path=folder/"world.json.gz"
            def catalogue():
                world=saved_world(path,path.stat().st_mtime_ns)
                return {"demons":[{"id":d["id"],"name":d["name"]} for d in world["demons"]],
                        "runs":[{k:r.get(k) for k in ("id","title","author","host_title","version","is_latest","work_id")} for r in world["runs"]]}
            return JSONResponse(await run_in_threadpool(catalogue))
        if part=="numbers":
            meta=await run_in_threadpool(index,folder)
            start=p.get("start","0")
            if not start.isascii() or not start.isdecimal() or len(start)>12:return JSONResponse({"error":"Invalid AQ number"},400)
            lower = int(start)
            values=sorted((int(k),v[3]) for k,v in meta["totals"].items() if int(k)>=lower)
            return JSONResponse({"objects":meta["objects"],"count":len(meta["totals"]),"sources":meta["source_counts"],
                                 "numbers":values[:100],"next":values[100][0] if len(values)>100 else None})
        if part=="matches":
            value,skip=p.get("total",""),p.get("offset","0")
            typ,order=p.get("match_kind","all"),p.get("sort","variety")
            if (not value.isascii() or not value.isdecimal() or len(value)>12 or not skip.isascii()
                or not skip.isdecimal() or len(skip)>12 or typ not in KINDS or order not in SORTS or len(p.get("id",""))>128):
                return JSONResponse({"error":"Invalid AQ lookup"},400)
            return JSONResponse(await run_in_threadpool(lookup,folder,int(value),match_kind=typ,sort=order,offset=int(skip),identity=p.get("id","")))
        return Response(status_code=404)
    return [Route("/numogram/aq/",handle),Route("/numogram/aq/{asset}",handle),Route("/api/numo/reference/{part}",handle)]
