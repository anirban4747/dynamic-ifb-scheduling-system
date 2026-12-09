"""Merging a newly uploaded sheet into the current (most recent) dataset."""
from typing import Any

MIN_OVERLAP = 0.5  # in "auto" mode, merge when at least this share of the new file's parts already exist

_FIELDS = (
    ("monthly_schedules", "schedule"),
    ("monthly_commitments", "commit"),
    ("monthly_dispatches", "dispatch"),
)
_INFO_FIELDS = ("customer", "customer_group", "customer_code", "customer_part_no", "line", "product_description")


def _keyed(rows: list[dict[str, Any]]) -> tuple[dict[tuple[str, str, int], dict[str, Any]], list[tuple[str, str, int]]]:
    """Key rows by (customer, part no, occurrence), ignoring case and spacing."""
    seen: dict[tuple[str, str], int] = {}
    out: dict[tuple[str, str, int], dict[str, Any]] = {}
    order: list[tuple[str, str, int]] = []
    for r in rows:
        base = (r["customer"].strip().lower(), r["part_no"].strip().lower())
        n = seen.get(base, 0)
        seen[base] = n + 1
        key = (base[0], base[1], n)
        out[key] = r
        order.append(key)
    return out, order


def _copy(row: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in row.items() if k != "blank_cells"}
    for field, _kind in _FIELDS:
        out[field] = dict(row.get(field) or {})
    return out


def _months(rows: list[dict[str, Any]]) -> set[str]:
    return {m for r in rows for field, _ in _FIELDS for m in (r.get(field) or {})}


def overlap_ratio(base_rows: list[dict[str, Any]], new_rows: list[dict[str, Any]]) -> float:
    if not new_rows or not base_rows:
        return 0.0
    new_keys, _ = _keyed(new_rows)
    base_keys, _ = _keyed(base_rows)
    return len(set(new_keys) & set(base_keys)) / len(new_keys)


def merge_rows(
    base_rows: list[dict[str, Any]], new_rows: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Apply the new file on top of the current data.

    Rules, for every month that appears in the new file:
      * customer schedule and IFB commitment: the new value wins (a 0 is a real change, e.g. a cancelled order)
      * dispatch: the new value wins, except that a 0 never wipes an existing non-zero dispatch
      * a cell that is blank in the new file never overwrites anything
    Parts missing from the new file are kept unchanged; parts that are new are added.
    """
    base_map, base_order = _keyed(base_rows)
    new_map, new_order = _keyed(new_rows)

    merged: dict[tuple[str, str, int], dict[str, Any]] = {k: _copy(base_map[k]) for k in base_order}
    order = list(base_order)
    stats: dict[str, Any] = {
        "matched": 0, "added": 0, "carried": 0,
        "scheduleChanged": 0, "commitmentChanged": 0, "dispatchChanged": 0, "dispatchKept": 0,
    }
    changed_key = {"schedule": "scheduleChanged", "commit": "commitmentChanged", "dispatch": "dispatchChanged"}

    for key in new_order:
        item = new_map[key]
        if key not in merged:
            merged[key] = _copy(item)
            order.append(key)
            stats["added"] += 1
            continue
        stats["matched"] += 1
        cur = merged[key]
        blank = item.get("blank_cells") or {}
        for field, kind in _FIELDS:
            skip = set(blank.get(kind, ()))
            for month, value in (item.get(field) or {}).items():
                if month in skip:
                    continue
                old = cur[field].get(month)
                if kind == "dispatch" and value == 0 and (old or 0) > 0:
                    stats["dispatchKept"] += 1
                    continue
                if old is not None and old != value:
                    stats[changed_key[kind]] += 1
                cur[field][month] = value
        for f in _INFO_FIELDS:
            if item.get(f):
                cur[f] = item[f]

    stats["carried"] = sum(1 for k in base_order if k not in new_map)
    result = [merged[k] for k in order]
    for i, row in enumerate(result, 1):
        row["serial_no"] = str(i)
    stats["monthsInFile"] = sorted(_months(new_rows))
    stats["newMonths"] = sorted(_months(new_rows) - _months(base_rows))
    stats["monthsAfter"] = sorted(_months(result))
    return result, stats