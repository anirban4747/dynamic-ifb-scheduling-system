"""Revision tracking: how the customer's schedule (and IFB's commitment / dispatch) changed from upload to upload.

Every upload is stored as a full snapshot, and a merged upload remembers the snapshot it was merged into
(parent_id). Following parent_id gives the chain of uploads; comparing the values in consecutive snapshots
gives the revisions.
"""
import re
import time
from datetime import timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import ScheduleRow, ScheduleSnapshot
from app.routers.auth_audit import get_current_user

router = APIRouter(prefix="/api/schedules", tags=["revisions"], dependencies=[Depends(get_current_user)])

MAX_UPLOADS = 24  # how many uploads of one chain are compared
METRICS = ("schedule", "commitment", "dispatch")
MONTH_RE = re.compile(r"^\d{4}-\d{2}$")
_LOAD_CACHE: dict[str, tuple[float, dict]] = {}
_CACHE_TTL = 120


def invalidate_revisions_cache() -> None:
    _LOAD_CACHE.clear()

# keep in step with COMPANY_ALIASES / getCompany() in the frontend
_ALIASES = [(re.compile(rf"^{p}\b", re.I), label) for p, label in
            (("ifbapl", "IFBAPL"), ("ttr", "TTR"), ("mats", "MATS"), ("subros", "Subros"))]


def _company(name: str) -> str:
    raw = " ".join((name or "").split())
    if not raw:
        return "Unknown"
    for pat, label in _ALIASES:
        if pat.match(raw):
            return label
    return raw.split(",")[0].strip() or raw


def _to_int(v: Any) -> int:
    try:
        f = float(str(v).replace(",", "").strip())
        return 0 if f != f else int(f)
    except (TypeError, ValueError, OverflowError):
        return 0


def _iso(dt) -> str:
    if not dt:
        return ""
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()


def _lineage(db: Session, head: ScheduleSnapshot) -> list[ScheduleSnapshot]:
    """The chain of uploads that led to `head`, oldest first."""
    chain = [head]
    seen = {head.id}
    cur = head
    while cur.parent_id and cur.parent_id not in seen:
        parent = db.query(ScheduleSnapshot).filter(ScheduleSnapshot.id == cur.parent_id).first()
        if not parent:
            break
        chain.append(parent)
        seen.add(parent.id)
        cur = parent
    chain.reverse()
    return chain[-MAX_UPLOADS:]


def _load(db: Session, snapshot_id: str) -> dict[tuple[str, str, int], tuple]:
    now = time.monotonic()
    hit = _LOAD_CACHE.get(snapshot_id)
    if hit and now - hit[0] < _CACHE_TTL:
        return hit[1]
    data = _load_uncached(db, snapshot_id)
    if len(_LOAD_CACHE) >= 64:
        _LOAD_CACHE.clear()
    _LOAD_CACHE[snapshot_id] = (now, data)
    return data


def _load_uncached(db: Session, snapshot_id: str) -> dict[tuple[str, str, int], tuple]:
    rows = (
        db.query(
            ScheduleRow.customer, ScheduleRow.customer_group, ScheduleRow.part_no, ScheduleRow.line,
            ScheduleRow.monthly_schedules, ScheduleRow.monthly_commitments, ScheduleRow.monthly_dispatches,
        )
        .filter(ScheduleRow.snapshot_id == snapshot_id)
        .order_by(ScheduleRow.id.asc())
        .all()
    )
    seen: dict[tuple[str, str], int] = {}
    out: dict[tuple[str, str, int], tuple] = {}
    for cust, grp, part, line, sched, commit, disp in rows:
        base = ((cust or "").strip().lower(), (part or "").strip().lower())  # same key the merge uses
        n = seen.get(base, 0)
        seen[base] = n + 1
        name = " ".join((grp or cust or "Unknown").split())
        out[(*base, n)] = (name, part or "-", line or "", sched or {}, commit or {}, disp or {})
    return out

def _scope_options(data: list[dict]) -> list[dict[str, str]]:
    """Every (company, plant, part) seen in the chain, for the scope dropdown."""
    seen: dict[tuple[str, str], dict[str, str]] = {}
    for snap in data:
        for rec in snap.values():
            name, part, line = rec[0], rec[1], rec[2]
            seen[(name, part)] = {"company": _company(name), "customer": name, "partNo": part, "line": line}
    return sorted(seen.values(), key=lambda p: (p["company"], p["customer"], p["partNo"]))


def _scope_keys(data: list[dict], company: str | None, plant: str | None, part_no: str | None):
    """Row keys that match the chosen scope, or None when no scope is chosen."""
    if not (company or plant or part_no):
        return None
    allowed = set()
    for snap in data:
        for key, rec in snap.items():
            name = rec[0]
            if company and _company(name) != company:
                continue
            if plant and name != plant:
                continue
            if part_no and rec[1] != part_no:
                continue
            allowed.add(key)
    return allowed

def _val(rec: tuple, metric: str, month: str) -> int | None:
    _name, _part, _line, sched, commit, disp = rec
    if metric == "schedule":
        v = sched.get(month)
    elif metric == "commitment":
        v = commit[month] if month in commit else sched.get(month)  # same fallback the analytics use
    else:
        v = disp.get(month)
    return None if v is None else _to_int(v)


def _series(data: list[dict], metric: str, month: str) -> dict[tuple[str, str, int], list[int | None]]:
    n = len(data)
    series: dict[tuple[str, str, int], list[int | None]] = {}
    for i, snap in enumerate(data):
        for key, rec in snap.items():
            arr = series.get(key)
            if arr is None:
                arr = series[key] = [None] * n
            arr[i] = _val(rec, metric, month)
    return series


def _sum(values: list[int | None]) -> int | None:
    present = [v for v in values if v is not None]
    return sum(present) if present else None


def _changes(values: list[int | None]) -> tuple[int, int | None]:
    """How many times the value was revised, and the size of the most recent revision."""
    prev: int | None = None
    count = 0
    last: int | None = None
    for v in values:
        if v is None:
            continue
        if prev is not None and v != prev:
            count += 1
            last = v - prev
        prev = v
    return count, last


def _deltas(values: list[int | None], first_idx: int | None) -> dict[str, Any]:
    n = len(values)
    z = [v or 0 for v in values]
    latest = z[-1]
    previous = z[-2] if n >= 2 else None
    first = z[first_idx] if first_idx is not None else 0
    return {
        "first": first,
        "previous": previous,
        "latest": latest,
        "deltaPrev": (latest - previous) if previous is not None else None,
        "deltaFirst": (latest - first) if first_idx is not None and first_idx < n - 1 else None,
    }


@router.get("/revisions")
def get_revisions(
    snapshotId: str = "__ALL__",
    month: str | None = None,
    metric: str = "schedule",
    company: str | None = None,
    plant: str | None = None,
    partNo: str | None = None,
    db: Session = Depends(get_db),
):
    if metric not in METRICS:
        raise HTTPException(status_code=400, detail="metric must be schedule, commitment or dispatch.")

    if snapshotId and snapshotId != "__ALL__":
        head = db.query(ScheduleSnapshot).filter(ScheduleSnapshot.id == snapshotId).first()
        if not head:
            raise HTTPException(status_code=404, detail="Snapshot not found.")
    else:
        head = db.query(ScheduleSnapshot).order_by(ScheduleSnapshot.uploaded_at.desc()).first()
    empty = {"metric": metric, "head": None, "uploads": [], "months": [], "selectedMonth": "",
             "summary": None, "companies": [], "parts": [], "scopeOptions": []}
    if head is None:
        return empty

    chain = _lineage(db, head)
    data = [_load(db, s.id) for s in chain]
    scope_options = _scope_options(data)  # always the full list, so the dropdown never shrinks
    allowed = _scope_keys(data, company, plant, partNo)
    if allowed is not None:
        data = [{k: v for k, v in snap.items() if k in allowed} for snap in data]
    n = len(chain)

    head_months = sorted({
        m for rec in data[-1].values() for part in rec[3:6] for m in part if MONTH_RE.match(m)
    })

    # one pass per month: totals per upload, and how many parts ended up different from the first upload
    month_stats = []
    for m in head_months:
        series = _series(data, metric, m)
        totals = [_sum([arr[i] for arr in series.values()]) for i in range(n)]
        first_idx = next((i for i, t in enumerate(totals) if t is not None), None)
        if first_idx is None:
            continue
        changed = sum(1 for arr in series.values()
                      if first_idx < n - 1 and (arr[-1] or 0) != (arr[first_idx] or 0))
        month_stats.append({
            "month": m, "firstUpload": first_idx, "changedParts": changed,
            "netChange": (totals[-1] or 0) - (totals[first_idx] or 0),
        })

    uploads = [{"snapshotId": s.id, "filename": s.filename, "snapshotDate": s.snapshot_date,
                "uploadedAt": _iso(s.uploaded_at)} for s in chain]
    base = {"metric": metric, "head": {"snapshotId": head.id, "filename": head.filename}, "uploads": uploads,
            "months": month_stats, "scopeOptions": scope_options}
    if not month_stats:
        return {**empty, **base}

    valid = {s["month"] for s in month_stats}
    if month in valid:
        selected = month
    else:  # default: the month whose request changed for the most parts, latest first on ties
        selected = max(month_stats, key=lambda s: (s["changedParts"], s["month"]))["month"]

    series = _series(data, metric, selected)
    totals = [_sum([arr[i] for arr in series.values()]) for i in range(n)]
    first_idx = next(i for i, t in enumerate(totals) if t is not None)

    # totals of all three measures per upload, so the chart can show them together
    metric_totals = {}
    for mt in METRICS:
        ser = series if mt == metric else _series(data, mt, selected)
        metric_totals[mt] = [_sum([arr[i] for arr in ser.values()]) for i in range(n)]

    parts = []
    for key, values in series.items():
        if not any(values):
            continue  # never scheduled: leave out of the list
        name, part_no, line, *_ = data[-1].get(key) or next(d[key] for d in reversed(data) if key in d)
        d = _deltas(values, first_idx)
        changes, last_change = _changes(values)
        is_new = n >= 2 and values[-2] is None and values[-1] is not None
        dp = d["deltaPrev"] or 0
        parts.append({
            "customer": name, "company": _company(name), "partNo": part_no, "line": line,
            "values": values, **d, "changes": changes, "lastChange": last_change,
            "status": "new" if is_new else ("up" if dp > 0 else "down" if dp < 0 else "same"),
        })
    parts.sort(key=lambda p: (-abs(p["deltaPrev"] or 0), -abs(p["deltaFirst"] or 0), p["customer"], p["partNo"]))

    companies = []
    for co in sorted({p["company"] for p in parts}):
        group = [p for p in parts if p["company"] == co]
        vals = [_sum([p["values"][i] for p in group]) for i in range(n)]
        companies.append({
            "company": co, "parts": len(group), "values": vals, **_deltas(vals, first_idx),
            "partsUp": sum(p["status"] == "up" for p in group),
            "partsDown": sum(p["status"] == "down" for p in group),
            "partsNew": sum(p["status"] == "new" for p in group),
        })
    companies.sort(key=lambda c: (-abs(c["deltaPrev"] or 0), -abs(c["deltaFirst"] or 0), c["company"]))

    summary = {
        **_deltas(totals, first_idx), "totals": totals, "firstUpload": first_idx,
        "isNewMonth": first_idx == n - 1 and n >= 2,
        "partsUp": sum(p["status"] == "up" for p in parts),
        "partsDown": sum(p["status"] == "down" for p in parts),
        "partsNew": sum(p["status"] == "new" for p in parts),
        "partsSame": sum(p["status"] == "same" for p in parts),
        "inactiveParts": len(series) - len(parts),
    }
    for u, t in zip(uploads, totals):
        u["total"] = t
    return {**base, "selectedMonth": selected, "summary": summary, "metricTotals": metric_totals,
            "companies": companies, "parts": parts}