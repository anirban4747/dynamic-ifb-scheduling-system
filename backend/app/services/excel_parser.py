from datetime import date, datetime
import csv
from io import BytesIO, StringIO
import re
from typing import Any

import pandas as pd

MONTH_MAP = {
    "jan": "01", "feb": "02", "mar": "03", "apr": "04",
    "may": "05", "jun": "06", "jul": "07", "aug": "08",
    "sep": "09", "oct": "10", "nov": "11", "dec": "12",
}

# Finds things like: Apr'26, Jun 26, Nov-2026, September 2026
MONTH_TEXT_RE = re.compile(r"([A-Za-z]{3,9})[\s'\u2019/\-_.]*(\d{4}|\d{2})(?!\d)")


def _is_blank(v: Any) -> bool:
    if v is None:
        return True
    try:
        return bool(pd.isna(v))
    except (TypeError, ValueError):
        return False


def clean_text(v: Any) -> str:
    """Turn any cell into tidy text. 40001394.0 becomes '40001394'."""
    if _is_blank(v):
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return re.sub(r"\s+", " ", str(v)).strip()


def norm_header(v: Any) -> str:
    """'Customer Part No.' -> 'customerpartno' (for forgiving header matching)."""
    return re.sub(r"[^a-z0-9]", "", clean_text(v).lower())


def month_from_text(text: str) -> str | None:
    t = clean_text(text)
    if not t:
        return None
    if re.fullmatch(r"\d{4}-\d{2}(-\d{2})?([ T].*)?", t):
        return t[:7]
    for m in MONTH_TEXT_RE.finditer(t):
        month_num = MONTH_MAP.get(m.group(1)[:3].lower())
        if month_num:
            yr = m.group(2)
            year_str = f"20{yr}" if len(yr) == 2 else yr
            return f"{year_str}-{month_num}"
    return None


def month_from_cell(v: Any) -> str | None:
    if _is_blank(v):
        return None
    if isinstance(v, (datetime, date, pd.Timestamp)):
        return v.strftime("%Y-%m")
    return month_from_text(str(v))


# Kept so other code that imports it still works
def normalize_month_key(col_name: Any) -> str | None:
    return month_from_cell(col_name)


def classify_header(text: str) -> str | None:
    """
    Decide what a month column holds from its header text.
      'Actual customer scheule'  -> schedule    (customer demand)
      "Apr'26 schedule"          -> commit      (IFB commitment)
      'Dispatch QTY'             -> dispatch    (actual dispatch)
    """
    low = clean_text(text).lower()
    if not low:
        return None
    if "dispatch" in low or "despatch" in low or "shipped" in low:
        return "dispatch"
    if "actual" in low or "customer" in low or "demand" in low:
        return "schedule"
    if "commit" in low or "schedule" in low or "plan" in low:
        return "commit"
    return None


def to_number(val: Any) -> int:
    if _is_blank(val):
        return 0
    if isinstance(val, bool):
        return int(val)
    if isinstance(val, (int, float)):
        return int(round(val))
    cleaned = re.sub(r"[^\d.\-]", "", str(val).strip())
    if not cleaned or cleaned in {"-", ".", "-."}:
        return 0
    try:
        return int(round(float(cleaned)))
    except ValueError:
        return 0

MAX_SHEET_ROWS = 50_000  # rows read per sheet; a sheet formatted down to row 1,048,576 would otherwise crawl

try:  # fast Excel reader: far quicker than openpyxl on style-heavy workbooks (also reads old .xls)
    import python_calamine  # noqa: F401

    _HAS_CALAMINE = True
except ImportError:
    _HAS_CALAMINE = False


class ScheduleFileError(ValueError):
    """A problem with the uploaded file that can be explained to the user."""


def _month_label(mk: str) -> str:
    names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    y, m = mk.split("-")
    return f"{names[int(m) - 1]}-{y[2:]}"


def _read_csv(file_bytes: bytes) -> pd.DataFrame:
    """Tolerates a BOM, Windows encodings and rows of different lengths (e.g. a one-cell title line)."""
    text = None
    for enc in ("utf-8-sig", "cp1252"):
        try:
            text = file_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = file_bytes.decode("utf-8", errors="replace")
    rows = list(csv.reader(StringIO(text)))[:MAX_SHEET_ROWS]
    width = max((len(r) for r in rows), default=0)
    if width == 0:
        raise ScheduleFileError("The CSV file is empty.")
    df = pd.DataFrame([r + [""] * (width - len(r)) for r in rows], dtype=object)
    return df.mask(df == "", pd.NA)


def _read_all_sheets(file_bytes: bytes, filename: str) -> list[tuple[str, pd.DataFrame]]:
    """Read every sheet with no header and no type guessing."""
    if not file_bytes:
        raise ScheduleFileError("The file is empty.")
    if filename.lower().endswith(".csv"):
        return [("csv", _read_csv(file_bytes))]

    engines: list[str | None] = ["calamine", None] if _HAS_CALAMINE else [None]
    last_error: Exception | None = None
    for engine in engines:
        try:
            kwargs: dict[str, Any] = {
                "header": None, "dtype": object, "sheet_name": None, "nrows": MAX_SHEET_ROWS,
            }
            if engine:
                kwargs["engine"] = engine
            sheets = pd.read_excel(BytesIO(file_bytes), **kwargs)
            return [(str(name), df) for name, df in sheets.items()]
        except Exception as exc:  # fall back to the next reader
            last_error = exc
    raise ScheduleFileError(
        "This file could not be read as an Excel workbook. It may be corrupted, password-protected, "
        "or not really an .xlsx/.xls file. Try opening it in Excel and saving it again."
    ) from last_error


def _find_header_row(raw: pd.DataFrame) -> int | None:
    for idx in range(min(len(raw), 30)):
        row_text = " ".join(clean_text(v).lower() for v in raw.iloc[idx].values if not _is_blank(v))
        if "part" in row_text and ("customer" in row_text or "line" in row_text):
            return idx
    return None


def _parse_sheet(raw: pd.DataFrame, strict: bool) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Parse one sheet. Returns (rows, info). Sheets that are not schedules come back as 'skipped'."""
    info: dict[str, Any] = {
        "status": "read", "reason": "", "months": [], "truncated": len(raw) >= MAX_SHEET_ROWS,
    }
    raw = raw.dropna(how="all").reset_index(drop=True)
    if raw.empty:
        info.update(status="skipped", reason="Sheet is empty")
        return [], info

    header_idx = _find_header_row(raw)
    if header_idx is None:
        if strict:
            info.update(status="skipped", reason='No header row containing "Customer" and "Part No" was found')
            return [], info
        header_idx = 0
    headers = list(raw.iloc[header_idx].values)
    ncols = len(headers)

    # Row just above the headers may hold a month per merged group (e.g. "Apr-2026" over 3 columns)
    group_months: list[str | None] = [None] * ncols
    if header_idx > 0:
        current = None
        for j in range(ncols):
            mk = month_from_cell(raw.iat[header_idx - 1, j])
            if mk:
                current = mk
            group_months[j] = current

    keys = [norm_header(h) for h in headers]

    def pick(*names: str, contains: tuple[str, ...] = (), exclude: tuple[str, ...] = ()) -> int | None:
        for n in names:
            if n in keys:
                return keys.index(n)
        for j, k in enumerate(keys):
            if not k or any(x in k for x in exclude):
                continue
            if any(c in k for c in contains):
                return j
        return None

    c_sl = pick("slno", "sno", "serialno", "serial", "sl")
    c_cust = pick("customer", "customername", contains=("customername",))
    c_grp = pick("customergroup", "group")
    c_code = pick("customercode", "custcode", contains=("customercode",))
    c_part = pick("partno", "partnumber", "ifbpartno", contains=("partno",), exclude=("customer", "cust"))
    c_cpart = pick("customerpartno", "custpartno", contains=("customerpart", "custpart"))
    c_line = pick("line", "prodline", "productionline")
    c_desc = pick("description", "desc", "productdescription")

    month_cols: list[tuple[int, str, str]] = []  # (column index, "YYYY-MM", kind)
    for j in range(ncols):
        text = clean_text(headers[j])
        mk = group_months[j] or month_from_text(text)
        if not mk:
            continue
        kind = classify_header(text)
        if kind is None:
            kind = "schedule" if month_from_text(text) else None
        if kind:
            month_cols.append((j, mk, kind))

    if not month_cols:
        info.update(status="skipped", reason="No month columns (e.g. Apr'26 schedule / Dispatch QTY) were found")
        return [], info
    info["months"] = sorted({mk for _, mk, _ in month_cols})
    commit_months = {mk for _, mk, kind in month_cols if kind == "commit"}

    values = raw.to_numpy(dtype=object)

    def cell(row, j):
        return row[j] if j is not None and j < len(row) else None

    parsed: list[dict[str, Any]] = []
    for r in range(header_idx + 1, len(values)):
        row = values[r]
        customer = clean_text(cell(row, c_cust))
        part_no = clean_text(cell(row, c_part))
        if not customer and not part_no:
            continue  # blank line or the grand-total row at the bottom
        if customer.lower().startswith("total") or part_no.lower().startswith("total"):
            continue

        schedules: dict[str, int] = {}
        commitments: dict[str, int] = {}
        dispatches: dict[str, int] = {}
        buckets = {"schedule": schedules, "commit": commitments, "dispatch": dispatches}
        blanks: dict[str, set[str]] = {"schedule": set(), "commit": set(), "dispatch": set()}
        for j, mk, kind in month_cols:
            b = buckets[kind]
            b[mk] = b.get(mk, 0) + to_number(row[j])
            if _is_blank(row[j]) or clean_text(row[j]) in ("", "-"):
                blanks[kind].add(mk)  # remembered so a later merge never treats an empty cell as a real 0
            else:
                blanks[kind].discard(mk)

        # If a sheet has no separate commitment columns, commitment = schedule
        for mk, v in schedules.items():
            if mk not in commitments:
                commitments[mk] = v
                if mk not in commit_months:
                    blanks["commit"].add(mk)  # stand-in value, not a real commitment

        sl = clean_text(cell(row, c_sl)) or str(r - header_idx)
        parsed.append({
            "serial_no": sl,
            "customer": customer,
            "customer_group": clean_text(cell(row, c_grp)) or customer,
            "customer_code": clean_text(cell(row, c_code)),
            "part_no": part_no,
            "customer_part_no": clean_text(cell(row, c_cpart)),
            "line": clean_text(cell(row, c_line)),
            "product_description": clean_text(cell(row, c_desc)),
            "monthly_schedules": schedules,
            "monthly_commitments": commitments,
            "monthly_dispatches": dispatches,
            "blank_cells": {k: sorted(v) for k, v in blanks.items()},
        })

    return parsed, info


def parse_schedule_workbook_with_report(
    file_bytes: bytes, filename: str
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Read every sheet and merge them: one row per (customer, part), months from all sheets combined.
    Also returns a report describing what was read, what was skipped and anything suspicious."""
    sheets = _read_all_sheets(file_bytes, filename)
    strict = len(sheets) > 1

    merged: dict[tuple[str, str, int], dict[str, Any]] = {}
    order: list[tuple[str, str, int]] = []
    sheet_reports: list[dict[str, Any]] = []
    warnings: list[str] = []
    month_sheets: dict[str, list[str]] = {}

    for sheet_name, raw in sheets:
        rows, info = _parse_sheet(raw, strict)
        sheet_reports.append({
            "name": sheet_name, "status": info["status"], "rows": len(rows),
            "months": info["months"], "reason": info["reason"],
        })
        if info["status"] == "skipped":
            if info["reason"] != "Sheet is empty":
                warnings.append(f"Sheet '{sheet_name}' was skipped: {info['reason']}.")
            continue
        if info["truncated"]:
            warnings.append(
                f"Sheet '{sheet_name}' has more than {MAX_SHEET_ROWS:,} rows; only the first {MAX_SHEET_ROWS:,} were read."
            )
        for mk in info["months"]:
            month_sheets.setdefault(mk, []).append(sheet_name)

        seen: dict[tuple[str, str], int] = {}
        for item in rows:
            base = (item["customer"].lower(), item["part_no"].lower())
            n = seen.get(base, 0)  # a part listed twice on one sheet stays two rows
            seen[base] = n + 1
            key = (base[0], base[1], n)

            if key not in merged:
                merged[key] = item
                order.append(key)
                continue

            cur = merged[key]
            # if two sheets contain the same month, the later sheet wins; other months are kept
            for field in ("monthly_schedules", "monthly_commitments", "monthly_dispatches"):
                cur[field].update(item[field])
            for field in ("customer", "customer_group", "customer_code",
                          "customer_part_no", "line", "product_description"):
                if item[field]:
                    cur[field] = item[field]
            # blank-cell markers: months this sheet supplies replace the earlier sheet's markers
            nb = item.get("blank_cells", {})
            cb = cur.setdefault("blank_cells", {"schedule": [], "commit": [], "dispatch": []})
            for kind, field in (("schedule", "monthly_schedules"), ("commit", "monthly_commitments"),
                                ("dispatch", "monthly_dispatches")):
                cb[kind] = sorted((set(cb.get(kind, [])) - set(item[field])) | set(nb.get(kind, [])))

    result = [merged[k] for k in order]
    for i, item in enumerate(result, 1):
        item["serial_no"] = str(i)

    for mk, names in sorted(month_sheets.items()):
        if len(names) > 1:
            warnings.append(
                f"{_month_label(mk)} appears on {len(names)} sheets ({', '.join(names)}); "
                "the values from the last of them were used."
            )
    no_part = sum(1 for r in result if not r["part_no"])
    no_cust = sum(1 for r in result if not r["customer"])
    if no_part:
        warnings.append(f"{no_part} row(s) have no Part No.")
    if no_cust:
        warnings.append(f"{no_cust} row(s) have no Customer name.")

    report = {
        "sheets": sheet_reports,
        "rows": len(result),
        "months": sorted(month_sheets.keys()),
        "warnings": warnings,
    }
    return result, report


def parse_schedule_workbook(file_bytes: bytes, filename: str) -> list[dict[str, Any]]:
    return parse_schedule_workbook_with_report(file_bytes, filename)[0]