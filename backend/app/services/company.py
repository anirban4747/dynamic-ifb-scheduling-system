# app/services/company.py
import re
from collections import Counter

OVERRIDES: dict[str, str] = {}  # exceptions only: "full name in lowercase" -> "Company"

def clean(name: str | None) -> str:
    return " ".join((name or "").split()) or "Unknown"

def company_map(names) -> dict[str, str]:
    names = {clean(n) for n in names}
    first = lambda n: re.split(r"[\s\-_/]+", n)[0]
    comma_heads = {n.split(",")[0].strip().lower() for n in names if "," in n}
    counts = Counter(w for w in (first(n).lower() for n in {x.lower() for x in names}) if w)
    display = {}
    out = {}
    for n in sorted(names):
        if n.lower() in OVERRIDES:
            out[n] = OVERRIDES[n.lower()]
            continue
        if "," in n:
            head = n.split(",")[0].strip()
        elif first(n).lower() in comma_heads or counts[first(n).lower()] > 1:
            head = first(n)
        else:
            head = n
        out[n] = display.setdefault(head.lower(), head)
    return out