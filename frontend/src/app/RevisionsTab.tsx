"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchRevisions,
  postAuditEvent,
  RevisionMetric,
  RevisionPart,
  RevisionsResponse,
  RevisionUpload,
} from "@/lib/api";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const nf = new Intl.NumberFormat("en-IN");

const METRICS: { key: RevisionMetric; label: string; bar: string }[] = [
  { key: "schedule", label: "Customer schedule", bar: "bg-slate-400" },
  { key: "commitment", label: "IFB commitment", bar: "bg-blue-500" },
  { key: "dispatch", label: "Dispatched", bar: "bg-emerald-500" },
];
type Scope =
  | { type: "all" }
  | { type: "company"; company: string }
  | { type: "plant"; company: string; customer: string }
  | { type: "part"; company: string; customer: string; partNo: string };
type PartFilter = "all" | "up" | "down" | "new" | "same";
type SortKey = "change" | "revisions" | "name";
type Status = "up" | "down" | "same" | "new";

function fmt(n: number | null | undefined): string {
  return n === null || n === undefined ? "–" : nf.format(n);
}

function signed(n: number): string {
  return n > 0 ? `+${nf.format(n)}` : nf.format(n);
}

function monthLabel(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split("-").map(Number);
  return `${SHORT_MONTHS[m - 1]}'${String(y).slice(-2)}`;
}

function getPlantLabel(customer: string, company: string): string {
  const raw = (customer || "").replace(/\s+/g, " ").trim();
  if (raw.toLowerCase().startsWith(company.toLowerCase())) {
    const rest = raw.slice(company.length).replace(/^[,\s\-]+/, "").trim();
    return rest || "Main / unspecified";
  }
  const parts = raw.split(",");
  return parts.length > 1 ? parts.slice(1).join(",").trim() || raw : raw;
}

function plantName(customer: string, company: string): string {
  return getPlantLabel(customer, company) === "Main / unspecified"
    ? `${customer} (main plant, no plant name)`
    : customer;
}

function uploadDate(d: string): string {
  const t = new Date(`${d}T00:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

function uploadTime(iso: string): string {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? "" : t.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function shortName(filename: string): string {
  return filename.replace(/\.(xlsx|xls|csv)$/i, "");
}

function uploadOption(u: RevisionUpload, i: number): string {
  return `Upload ${i + 1} · ${shortName(u.filename)} (${uploadDate(u.snapshotDate)})`;
}

function tone(n: number | null): string {
  if (n === null || n === 0) return "text-slate-500";
  return n > 0 ? "text-emerald-700" : "text-red-700";
}

function Delta({ value, base }: { value: number | null; base?: number | null }) {
  if (value === null) return <span className="text-slate-400">–</span>;
  const arrow = value > 0 ? "▲" : value < 0 ? "▼" : "●";
  const pct = base ? ` (${value > 0 ? "+" : ""}${((value / base) * 100).toFixed(1)}%)` : "";
  return (
    <span className={`font-bold ${tone(value)}`}>
      {arrow} {value === 0 ? "0" : signed(value)}
      {pct}
    </span>
  );
}

// Change from upload `b` to upload `a` for one series of per-upload values
function compare(values: (number | null)[], a: number, b: number): { A: number; B: number; delta: number; status: Status } {
  const va = values[a] ?? null;
  const vb = values[b] ?? null;
  const A = va ?? 0;
  const B = vb ?? 0;
  const delta = A - B;
  const status: Status = vb === null && va !== null ? "new" : delta > 0 ? "up" : delta < 0 ? "down" : "same";
  return { A, B, delta, status };
}

function History({ values, labels }: { values: (number | null)[]; labels: string[] }) {
  const present = values.map((v, i) => ({ v, i })).filter((x) => x.v !== null);
  const last = present.slice(-4);
  const title = present.map((x) => `${labels[x.i]}: ${nf.format(x.v as number)}`).join("\n");
  return (
    <span title={title} className="font-mono text-[11px] whitespace-nowrap text-slate-600">
      {present.length > last.length && <span className="text-slate-400">… → </span>}
      {last.map((x, k) => (
        <span key={x.i}>
          {k > 0 && <span className="text-slate-400"> → </span>}
          <span className={k === last.length - 1 ? "font-bold text-slate-900" : ""}>{nf.format(x.v as number)}</span>
        </span>
      ))}
    </span>
  );
}

function RevisionsBody({
  data,
  aIdx,
  bIdx,
  onPickNew,
  onPickOld,
  onSwap,
  onPickMonth,
}: {
  data: RevisionsResponse;
  aIdx: number;
  bIdx: number;
  onPickNew: (id: string) => void;
  onPickOld: (id: string) => void;
  onSwap: () => void;
  onPickMonth: (month: string) => void;
}) {
  const [filter, setFilter] = useState<PartFilter>("all");
  const [search, setSearch] = useState<string>("");
  const [companyFilter, setCompanyFilter] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("change");
  const [plantFilter, setPlantFilter] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const summary = data.summary!;
  const uploads = data.uploads;
  const ua = uploads[aIdx];
  const ub = uploads[bIdx];
  const metric = METRICS.find((m) => m.key === data.metric) ?? METRICS[0];
  const labels = uploads.map((u, i) => `Upload ${i + 1} · ${shortName(u.filename)} (${uploadDate(u.snapshotDate)})`);
  const totalsBy = data.metricTotals ?? { [data.metric]: summary.totals };

  // everything below is measured from upload b to upload a
  const total = compare(summary.totals, aIdx, bIdx);
  const partRows = data.parts.map((p) => ({ p, ...compare(p.values, aIdx, bIdx) }));
  const companyRows = data.companies
    .map((c) => {
      const inCo = partRows.filter((r) => r.p.company === c.company);
      return {
        c, ...compare(c.values, aIdx, bIdx),
        up: inCo.filter((r) => r.status === "up").length,
        down: inCo.filter((r) => r.status === "down").length,
        added: inCo.filter((r) => r.status === "new").length,
      };
    })
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.c.company.localeCompare(y.c.company));
  const maxCoDelta = Math.max(1, ...companyRows.map((r) => Math.abs(r.delta)));
  const plantMap = new Map<
    string,
    { company: string; customer: string; values: (number | null)[]; parts: number; up: number; down: number; added: number }
  >();
  for (const r of partRows) {
    const k = `${r.p.company}||${r.p.customer}`;
    let pl = plantMap.get(k);
    if (!pl) {
      pl = { company: r.p.company, customer: r.p.customer, values: uploads.map(() => null), parts: 0, up: 0, down: 0, added: 0 };
      plantMap.set(k, pl);
    }
    const cur = pl;
    cur.parts += 1;
    r.p.values.forEach((v, i) => {
      if (v !== null) cur.values[i] = (cur.values[i] ?? 0) + v;
    });
    if (r.status === "up") cur.up += 1;
    else if (r.status === "down") cur.down += 1;
    else if (r.status === "new") cur.added += 1;
  }
  const plantsByCompany = new Map<string, (ReturnType<typeof compare> & { pl: NonNullable<ReturnType<typeof plantMap.get>> })[]>();
  for (const pl of plantMap.values()) {
    const list = plantsByCompany.get(pl.company) ?? [];
    list.push({ pl, ...compare(pl.values, aIdx, bIdx) });
    plantsByCompany.set(pl.company, list);
  }
  for (const list of plantsByCompany.values()) {
    list.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.pl.customer.localeCompare(y.pl.customer));
  }
  const plantsOf = (co: string) => plantsByCompany.get(co) ?? [];
  const expandableCompanies = companyRows.filter((r) => plantsOf(r.c.company).length > 1).map((r) => r.c.company);
  const allExpanded = expandableCompanies.length > 0 && expandableCompanies.every((co) => expanded.has(co));
  const toggleExpand = (co: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(co)) next.delete(co);
      else next.add(co);
      return next;
    });
  const counts = {
    up: partRows.filter((r) => r.status === "up").length,
    down: partRows.filter((r) => r.status === "down").length,
    added: partRows.filter((r) => r.status === "new").length,
    same: partRows.filter((r) => r.status === "same").length,
  };

  const inCompany = partRows.filter(
    (r) => (!companyFilter || r.p.company === companyFilter) && (!plantFilter || r.p.customer === plantFilter)
  );
  const pillCounts = {
    all: inCompany.length,
    up: inCompany.filter((r) => r.status === "up").length,
    down: inCompany.filter((r) => r.status === "down").length,
    new: inCompany.filter((r) => r.status === "new").length,
    same: inCompany.filter((r) => r.status === "same").length,
  };
  const q = search.trim().toLowerCase();
  const filteredParts = inCompany
    .filter((r) => {
      if (filter !== "all" && r.status !== filter) return false;
      if (!q) return true;
      return `${r.p.customer} ${r.p.partNo} ${r.p.line}`.toLowerCase().includes(q);
    })
    .sort((x, y) => {
      if (sortKey === "name") return x.p.customer.localeCompare(y.p.customer) || x.p.partNo.localeCompare(y.p.partNo);
      if (sortKey === "revisions") return y.p.changes - x.p.changes || Math.abs(y.delta) - Math.abs(x.delta);
      return Math.abs(y.delta) - Math.abs(x.delta) || y.p.changes - x.p.changes;
    });

  const mostRevised = [...data.months]
    .filter((m) => m.changedParts > 0)
    .sort((x, y) => y.changedParts - x.changedParts || (x.month < y.month ? 1 : -1))
    .slice(0, 6);
  const maxRevised = Math.max(1, ...mostRevised.map((m) => m.changedParts));
  const maxChart = Math.max(1, ...METRICS.flatMap((m) => (totalsBy[m.key] ?? []).map((t) => t ?? 0)));
  const focusTotals = totalsBy[data.metric] ?? summary.totals;

  function exportCsv(rows: typeof filteredParts) {
    const quote = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const header = [
      "Customer", "Company", "Part No", "Line",
      ...uploads.map((u, i) => `Upload ${i + 1} (${u.filename})`),
      `Change from Upload ${bIdx + 1} to Upload ${aIdx + 1}`, "Times revised", "Status",
    ];
    const lines = rows.map((r) =>
      [
        quote(r.p.customer), quote(r.p.company), quote(r.p.partNo), quote(r.p.line),
        ...r.p.values.map((v) => (v === null ? "" : v)),
        r.delta, r.p.changes, r.status,
      ].join(",")
    );
    const csv = [header.map(quote).join(","), ...lines].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `IFB_Revisions_${data.selectedMonth}_${data.metric}.csv`;
    postAuditEvent("EXPORT", "Exported revisions CSV", "export").catch(() => {});
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-5">
      {mostRevised.length > 0 && (
        <div className="ifb-panel">
          <h3 className="text-base font-bold">Most revised months</h3>
          <p className="mb-3 text-xs text-slate-500">
            Months where the most parts ended up different from the first time they were requested. Click one to look at it.
          </p>
          <div className="grid grid-cols-1 gap-x-8 gap-y-2 md:grid-cols-2">
            {mostRevised.map((m) => (
              <button
                key={m.month}
                type="button"
                onClick={() => onPickMonth(m.month)}
                className={`flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left text-xs hover:bg-slate-50 ${
                  m.month === data.selectedMonth ? "bg-sky-50 ring-1 ring-sky-300" : ""
                }`}
              >
                <span className="w-14 font-bold text-slate-800">{monthLabel(m.month)}</span>
                <span className="h-2.5 flex-1 rounded-full bg-slate-100">
                  <span className="block h-full rounded-full bg-amber-500" style={{ width: `${(m.changedParts / maxRevised) * 100}%` }} />
                </span>
                <span className="w-24 text-right font-semibold text-slate-700">{m.changedParts} parts</span>
                <span className="w-20 text-right"><Delta value={m.netChange} /></span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="ifb-panel">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold">Every upload side by side · {monthLabel(data.selectedMonth)}</h3>
            <p className="text-xs text-slate-500">
              All three measures for each uploaded file. The bold one is the measure you are tracking; the chip is its change since the upload before. Click an upload to compare the tables below with it.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
            {METRICS.map((m) => (
              <span key={m.key} className={`inline-flex items-center gap-1.5 ${m.key === data.metric ? "font-bold text-slate-900" : ""}`}>
                <i className={`inline-block h-2.5 w-2.5 rounded-sm ${m.bar}`} />
                {m.label}
              </span>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto pb-2">
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${uploads.length}, minmax(124px, 1fr))` }}>
            {uploads.map((u, i) => {
              const t = focusTotals[i] ?? null;
              const prev = i > 0 ? focusTotals[i - 1] ?? null : null;
              let chip: React.ReactNode = <span className="text-slate-300">first upload</span>;
              if (i > 0) {
                if (t === null) chip = <span className="text-slate-400">not in this upload</span>;
                else if (prev === null) chip = <span className="font-bold text-sky-700">first request</span>;
                else chip = <Delta value={t - prev} base={prev} />;
              }
              const tip = [u.filename, ...METRICS.map((m) => `${m.label}: ${fmt((totalsBy[m.key] ?? [])[i])}`)].join("\n");
              return (
                <div
                  key={u.snapshotId}
                  title={`${tip}\nClick to compare with this upload`}
                  onClick={() => {
                    if (i === aIdx || i === bIdx) return;
                    if (i < aIdx) onPickOld(u.snapshotId);
                    else onPickNew(u.snapshotId);
                  }}
                  className="flex cursor-pointer flex-col items-center rounded-lg px-1 py-2 text-center hover:bg-slate-50"
                >
                  <div className="text-xs font-bold tabular-nums">{fmt(t)}</div>
                  <div className="flex h-28 w-full items-end justify-center gap-1">
                    {METRICS.map((m) => {
                      const v = (totalsBy[m.key] ?? [])[i];
                      if (v === null || v === undefined) return <div key={m.key} className="w-4" />;
                      return (
                        <div
                          key={m.key}
                          className={`w-4 rounded-t ${m.bar} ${m.key === data.metric ? "" : "opacity-40"}`}
                          style={{ height: `${v > 0 ? Math.max(3, (v / maxChart) * 100) : 0}%` }}
                        />
                      );
                    })}
                  </div>
                  <div className="mt-1 text-xs font-semibold text-slate-700">Upload {i + 1}</div>
                  <div className="line-clamp-2 w-full text-[10px] leading-tight break-all text-slate-600">{shortName(u.filename)}</div>
                  <div className="text-[10px] text-slate-400">
                    {uploadDate(u.snapshotDate)}
                    {uploadTime(u.uploadedAt) ? ` · ${uploadTime(u.uploadedAt)}` : ""}
                  </div>
                  <div className="mt-1 text-[11px]">{chip}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {summary.totals[bIdx] === null && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs font-semibold text-sky-900">
          {monthLabel(data.selectedMonth)} was not in Upload {bIdx + 1} ({ub.filename}), so everything in it counts as new.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="ifb-panel border-l-4 border-l-sky-500">
          <div className="text-[11px] font-bold text-slate-500 uppercase">NEWER · Upload {aIdx + 1}</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums">{fmt(summary.totals[aIdx])}</div>
          <div className="truncate text-xs text-slate-500" title={ua.filename}>{ua.filename}</div>
        </div>
        <div className="ifb-panel border-l-4 border-l-violet-500">
          <div className="text-[11px] font-bold text-slate-500 uppercase">OLDER · Upload {bIdx + 1}</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums">{fmt(summary.totals[bIdx])}</div>
          <div className="truncate text-xs text-slate-500" title={ub.filename}>{ub.filename}</div>
        </div>
        <div className="ifb-panel">
          <div className="text-[11px] font-bold text-slate-500 uppercase">CHANGE · {monthLabel(data.selectedMonth)}</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums">
            <Delta value={total.delta} base={summary.totals[bIdx] ?? 0} />
          </div>
          <div className="text-xs text-slate-500">{metric.label}, Upload {bIdx + 1} → Upload {aIdx + 1}</div>
        </div>
        <div className="ifb-panel">
          <div className="text-[11px] font-bold text-slate-500 uppercase">PARTS CHANGED</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 text-lg font-extrabold tabular-nums">
            <span className="text-emerald-700">▲ {counts.up}</span>
            <span className="text-red-700">▼ {counts.down}</span>
            <span className="text-sky-700">+{counts.added} new</span>
          </div>
          <div className="text-xs text-slate-500">
            {counts.same} unchanged · {summary.inactiveParts} never scheduled for this month
          </div>
        </div>
      </div>

      <div className="ifb-panel flex flex-wrap items-center gap-3 py-3 text-xs">
        <span className="font-bold text-slate-700">Compare</span>
        <select
          value={ua.snapshotId}
          onChange={(e) => onPickNew(e.target.value)}
          aria-label="Newer upload"
          className="max-w-[300px] rounded-md border border-sky-300 bg-sky-50 px-2.5 py-1.5 font-semibold text-slate-900 focus:ring-2 focus:ring-sky-300/40 focus:outline-none"
        >
          {uploads.map((u, i) => (
            <option key={u.snapshotId} value={u.snapshotId} disabled={i === bIdx}>{uploadOption(u, i)}</option>
          ))}
        </select>
        <span className="text-slate-500">with</span>
        <select
          value={ub.snapshotId}
          onChange={(e) => onPickOld(e.target.value)}
          aria-label="Older upload"
          className="max-w-[300px] rounded-md border border-violet-300 bg-violet-50 px-2.5 py-1.5 font-semibold text-slate-900 focus:ring-2 focus:ring-violet-300/40 focus:outline-none"
        >
          {uploads.map((u, i) => (
            <option key={u.snapshotId} value={u.snapshotId} disabled={i === aIdx}>{uploadOption(u, i)}</option>
          ))}
        </select>
        <button type="button" onClick={onSwap} className="cursor-pointer rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
          ⇄ Swap
        </button>
        <span className="ml-auto text-slate-500">
          Changes below are measured from <strong>Upload {bIdx + 1}</strong> to <strong>Upload {aIdx + 1}</strong>
        </span>
      </div>

      <div className="ifb-panel">
        <h3 className="text-base font-bold">By company</h3>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500">
            Change from Upload {bIdx + 1} to Upload {aIdx + 1}, biggest first. Click ▶ to see plants. Click a company or plant to list only its parts below.
          </p>
          {expandableCompanies.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(allExpanded ? new Set() : new Set(expandableCompanies))}
              className="cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              {allExpanded ? "▲ Collapse all" : "▼ Expand all"}
            </button>
          )}
        </div>
        <div className="max-h-[320px] overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 uppercase shadow-[inset_0_-1px_0_#e2e8f0]">
              <tr>
                <th className="px-3 py-2.5">Company</th>
                <th className="px-3 py-2.5 text-right">Parts</th>
                <th className="px-3 py-2.5 text-right" title={ub.filename}>Upload {bIdx + 1}</th>
                <th className="px-3 py-2.5 text-right" title={ua.filename}>Upload {aIdx + 1}</th>
                <th className="px-3 py-2.5 text-right">Change</th>
                <th className="px-3 py-2.5 text-right">▲ / ▼ / new</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {companyRows.map((r) => {
                const plants = plantsOf(r.c.company);
                const expandable = plants.length > 1;
                const open = expandable && expanded.has(r.c.company);
                return (
                  <Fragment key={r.c.company}>
                    <tr
                      onClick={() => {
                        setCompanyFilter(companyFilter === r.c.company && !plantFilter ? null : r.c.company);
                        setPlantFilter(null);
                        setFilter("all");
                      }}
                      className={`cursor-pointer transition-colors hover:bg-slate-50/80 ${
                        companyFilter === r.c.company && !plantFilter ? "bg-sky-50" : ""
                      }`}
                    >
                      <td className="px-3 py-2 font-bold whitespace-nowrap text-slate-900">
                        <span
                          onClick={(e) => {
                            e.stopPropagation();
                            if (expandable) toggleExpand(r.c.company);
                          }}
                          className={`inline-block w-5 text-[10px] text-slate-400 ${expandable ? "cursor-pointer hover:text-slate-700" : ""}`}
                        >
                          {expandable ? (open ? "▼" : "▶") : ""}
                        </span>
                        {r.c.company}
                        {expandable && (
                          <span className="ml-1.5 text-[10px] font-medium text-slate-400">{plants.length} plants</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">{r.c.parts}</td>
                      <td className="px-3 py-2 text-right">{fmt(r.B)}</td>
                      <td className="px-3 py-2 text-right font-semibold">{fmt(r.A)}</td>
                      <td className="px-3 py-2 text-right">
                        <Delta value={r.delta} base={r.B} />
                        <span className="mt-1 ml-auto block h-1 w-24 rounded-full bg-slate-100">
                          <span
                            className={`block h-full rounded-full ${r.delta > 0 ? "bg-emerald-500" : "bg-red-500"}`}
                            style={{ width: `${(Math.abs(r.delta) / maxCoDelta) * 100}%` }}
                          />
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right text-slate-600">{r.up} / {r.down} / {r.added}</td>
                    </tr>

                    {open &&
                      plants.map((pr) => (
                        <tr
                          key={`${r.c.company}||${pr.pl.customer}`}
                          onClick={() => {
                            setCompanyFilter(r.c.company);
                            setPlantFilter(plantFilter === pr.pl.customer ? null : pr.pl.customer);
                            setFilter("all");
                          }}
                          className={`cursor-pointer text-[11px] transition-colors hover:bg-slate-100/80 ${
                            plantFilter === pr.pl.customer ? "bg-sky-50" : "bg-slate-50"
                          }`}
                        >
                          <td className="py-1.5 pr-3 pl-9 font-medium whitespace-nowrap text-slate-600">
                            {getPlantLabel(pr.pl.customer, r.c.company)}
                          </td>
                          <td className="px-3 py-1.5 text-right text-slate-500">{pr.pl.parts}</td>
                          <td className="px-3 py-1.5 text-right">{fmt(pr.B)}</td>
                          <td className="px-3 py-1.5 text-right font-semibold">{fmt(pr.A)}</td>
                          <td className="px-3 py-1.5 text-right">
                            <Delta value={pr.delta} base={pr.B} />
                            <span className="mt-1 ml-auto block h-1 w-24 rounded-full bg-slate-200">
                              <span
                                className={`block h-full rounded-full ${pr.delta > 0 ? "bg-emerald-500" : "bg-red-500"}`}
                                style={{ width: `${(Math.abs(pr.delta) / maxCoDelta) * 100}%` }}
                              />
                            </span>
                          </td>
                          <td className="px-3 py-1.5 text-right text-slate-500">{pr.pl.up} / {pr.pl.down} / {pr.pl.added}</td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ifb-panel">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-base font-bold">
              Part-wise revisions · {monthLabel(data.selectedMonth)}
              {companyFilter && (
                <span className="ml-2 rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
                  {companyFilter}
                  <button type="button" aria-label="Clear company filter" onClick={() => { setCompanyFilter(null); setPlantFilter(null); }} className="ml-1.5 cursor-pointer text-sky-700 hover:text-sky-900">✕</button>
                </span>
              )}
              {plantFilter && companyFilter && (
                <span className="ml-2 rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-semibold text-violet-800">
                  {getPlantLabel(plantFilter, companyFilter)}
                  <button
                    type="button"
                    aria-label="Clear plant filter"
                    onClick={() => setPlantFilter(null)}
                    className="ml-1.5 cursor-pointer text-violet-700 hover:text-violet-900"
                  >
                    ✕
                  </button>
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500">
              History shows the request at each upload (hover for the files). Showing {filteredParts.length} of {data.parts.length} parts.
            </p>
          </div>
          <button type="button" onClick={() => exportCsv(filteredParts)} data-export className="cursor-pointer rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
            📥 Export CSV
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 p-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="🔍 Search customer, part no, line..."
              className="w-64 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
            />
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              Sort by
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                aria-label="Sort parts"
                className="rounded border border-slate-300 bg-white px-2 py-1.5 font-semibold text-slate-800"
              >
                <option value="change">Biggest change</option>
                <option value="revisions">Most revisions</option>
                <option value="name">Customer</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: `All (${pillCounts.all})` },
                { key: "up", label: `Increased (${pillCounts.up})` },
                { key: "down", label: `Decreased (${pillCounts.down})` },
                { key: "new", label: `New (${pillCounts.new})` },
                { key: "same", label: `Unchanged (${pillCounts.same})` },
              ] as { key: PartFilter; label: string }[]
            ).map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() => setFilter(pill.key)}
                className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold ${filter === pill.key ? "bg-[#123b63] text-white" : "border border-slate-300 bg-white text-slate-600"}`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <div className="max-h-[460px] overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 uppercase shadow-[inset_0_-1px_0_#e2e8f0]">
              <tr>
                <th className="px-2 py-2.5">Customer</th>
                <th className="px-2 py-2.5">Part No.</th>
                <th className="px-2 py-2.5">Line</th>
                <th className="px-2 py-2.5">History</th>
                <th className="px-2 py-2.5 text-right" title={ub.filename}>Upload {bIdx + 1}</th>
                <th className="px-2 py-2.5 text-right" title={ua.filename}>Upload {aIdx + 1}</th>
                <th className="px-2 py-2.5 text-right">Change</th>
                <th className="px-2 py-2.5 text-right">Revised</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredParts.map((r) => (
                <tr key={`${r.p.customer}-${r.p.partNo}-${r.p.line}`} className="transition-colors hover:bg-slate-50/80">
                  <td className="px-2 py-2 font-semibold">{r.p.customer}</td>
                  <td className="px-2 py-2"><span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono">{r.p.partNo}</span></td>
                  <td className="px-2 py-2">{r.p.line || "–"}</td>
                  <td className="px-2 py-2"><History values={r.p.values} labels={labels} /></td>
                  <td className="px-2 py-2 text-right">{r.status === "new" ? "–" : fmt(r.B)}</td>
                  <td className="px-2 py-2 text-right font-semibold">{fmt(r.A)}</td>
                  <td className="px-2 py-2 text-right">
                    {r.status === "new" ? <span className="font-bold text-sky-700">new {signed(r.A)}</span> : <Delta value={r.delta} base={r.B} />}
                  </td>
                  <td className="px-2 py-2 text-right">
                    {r.p.changes > 0 ? (
                      <span className={`rounded-full px-2 py-0.5 font-bold ${r.p.changes >= 2 ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}`}>
                        {r.p.changes}×
                      </span>
                    ) : (
                      <span className="text-slate-400">–</span>
                    )}
                  </td>
                </tr>
              ))}
              {filteredParts.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-400">No parts match these filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function RevisionsTab({
  snapshotId,
  month,
  onMonthChange,
  onOpenUpload,
  resetToken = 0,
}: {
  snapshotId: string;
  month: string;
  onMonthChange: (month: string) => void;
  onOpenUpload: () => void;
  resetToken?: number;
}) {
  const [metric, setMetric] = useState<RevisionMetric>("schedule");
  const [reloadToken, setReloadToken] = useState<number>(0);
  const [newId, setNewId] = useState<string | null>(null); // null = the latest upload
  const [oldId, setOldId] = useState<string | null>(null); // null = the upload before it
  const [result, setResult] = useState<{ key: string; data: RevisionsResponse } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  const [scope, setScope] = useState<Scope>({ type: "all" });
  const [scopeText, setScopeText] = useState<string>("");
  const [scopeOpen, setScopeOpen] = useState<boolean>(false);
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const [seenReset, setSeenReset] = useState<number>(resetToken);
  if (seenReset !== resetToken) {
    setSeenReset(resetToken);
    setMetric("schedule");
    setScope({ type: "all" });
    setScopeText("");
    setScopeOpen(false);
    setNewId(null);
    setOldId(null);
  }

  const sCompany = scope.type === "all" ? "" : scope.company;
  const sPlant = scope.type === "plant" || scope.type === "part" ? scope.customer : "";
  const sPart = scope.type === "part" ? scope.partNo : "";

  const key = `${snapshotId}|${month}|${metric}|${reloadToken}|${sCompany}|${sPlant}|${sPart}`;

  useEffect(() => {
    let cancelled = false;
    fetchRevisions({
      snapshotId,
      month: month || undefined,
      metric,
      company: sCompany || undefined,
      plant: sPlant || undefined,
      partNo: sPart || undefined,
    })
      .then((data) => {
        if (!cancelled) setResult({ key, data });
      })
      .catch((err: unknown) => {
        if (!cancelled) setFailure({ key, message: err instanceof Error ? err.message : "Could not load revisions." });
      });
    return () => {
      cancelled = true;
    };
  }, [key, snapshotId, month, metric, sCompany, sPlant, sPart]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (scopeRef.current && !scopeRef.current.contains(e.target as Node)) setScopeOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

    const scopeMenu = useMemo(() => {
    const all = result?.data.scopeOptions ?? [];
    const ctx = scope.type === "all" ? all : all.filter((p) => p.company === scope.company);
    const tokens = scope.type === "all" ? scopeText.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
    const match = (h: string) => tokens.length === 0 || tokens.every((t) => h.toLowerCase().includes(t));

    const coMap = new Map<string, { plants: Set<string>; parts: number }>();
    const plMap = new Map<string, { company: string; customer: string; parts: number }>();
    for (const p of ctx) {
      const c = coMap.get(p.company) || { plants: new Set<string>(), parts: 0 };
      c.plants.add(p.customer);
      c.parts += 1;
      coMap.set(p.company, c);
      const pk = `${p.company}||${p.customer}`;
      const pl = plMap.get(pk) || { company: p.company, customer: p.customer, parts: 0 };
      pl.parts += 1;
      plMap.set(pk, pl);
    }
    const showPlants = scope.type !== "all" || tokens.length > 0;
    return {
      total: all.length,
      companies:
        scope.type === "all"
          ? [...coMap.entries()]
              .map(([company, v]) => ({ company, plants: v.plants.size, parts: v.parts }))
              .filter((c) => match(c.company))
              .sort((a, b) => a.company.localeCompare(b.company))
          : [],
      plants: showPlants
        ? [...plMap.values()]
            .filter((p) => match(p.customer))
            .sort((a, b) => a.company.localeCompare(b.company) || a.customer.localeCompare(b.customer))
        : [],
      parts: ctx
        .filter((p) => match(`${p.company} ${p.customer} ${p.partNo} ${p.line}`))
        .sort((a, b) => a.customer.localeCompare(b.customer) || a.partNo.localeCompare(b.partNo)),
    };
  }, [result, scope, scopeText]);

  function pickScope(next: Scope, text: string) {
    setScope(next);
    setScopeText(text);
    setScopeOpen(false);
    setNewId(null);
    setOldId(null);
  }

  const current = result && result.key === key ? result.data : null;
  const shown = current ?? result?.data ?? null; // keep the previous result on screen while the next one loads
  const error = failure && failure.key === key ? failure.message : "";
  const loading = !current && !error;

  // which two uploads are being compared
  const n = shown?.uploads.length ?? 0;
  const indexOf = (id: string | null, fallback: number) => {
    const i = id && shown ? shown.uploads.findIndex((u) => u.snapshotId === id) : -1;
    return i >= 0 ? i : fallback;
  };
  const aIdx = indexOf(newId, n - 1);
  let bIdx = indexOf(oldId, n - 2);
  if (bIdx === aIdx) bIdx = aIdx > 0 ? aIdx - 1 : Math.min(1, n - 1);

  return (
    <>
      <div className="ifb-panel flex flex-wrap items-center justify-between gap-4 py-3">
        <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-600">
          <label className="flex items-center gap-2">
            Month:
            <select
              value={shown?.selectedMonth ?? ""}
              onChange={(e) => onMonthChange(e.target.value)}
              disabled={!shown || shown.months.length === 0}
              className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
            >
              {(shown?.months ?? []).map((m) => (
                <option key={m.month} value={m.month}>
                  {monthLabel(m.month)}
                  {m.changedParts > 0 ? ` · ${m.changedParts} changed` : ""}
                </option>
              ))}
            </select>
          </label>
          <div ref={scopeRef} className="relative flex items-center gap-2">
            <span>Company / Plant / Part:</span>
            <div className="relative">
              <input
                type="text"
                value={scopeText}
                data-shortcut-search="revisions"
                onKeyDown={(e) => { if (e.key === "Escape") pickScope({ type: "all" }, ""); }}
                onFocus={(e) => {
                  setScopeOpen(true);
                  if (scope.type !== "all") e.currentTarget.select();
                }}
                onMouseUp={(e) => {
                  if (scope.type !== "all") e.preventDefault();
                }}
                onClick={() => setScopeOpen(true)}
                onChange={(e) => {
                  setScope({ type: "all" });
                  setScopeText(e.target.value);
                  setScopeOpen(true);
                }}
                placeholder="All companies, plants & parts..."
                className="w-72 rounded-md border border-slate-300 bg-slate-50 py-1.5 pr-7 pl-2.5 text-xs font-normal text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
              />
              {(scopeText || scope.type !== "all") && (
                <button
                  type="button"
                  title="Clear filter"
                  onClick={() => pickScope({ type: "all" }, "")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  ✕
                </button>
              )}
            </div>

            {scopeOpen && (
              <div className="absolute top-full left-0 z-50 mt-1 max-h-80 w-[420px] overflow-y-auto rounded-lg border border-slate-200 bg-white font-normal shadow-xl">
                <div className="border-b border-slate-100 px-3 py-1.5 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                  {scope.type === "all" ? "RESET / ALL" : "BACK"}
                </div>
                <button
                  type="button"
                  onClick={() => pickScope({ type: "all" }, "")}
                  className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                >
                  <span>{scope.type === "all" ? "All Companies & All Parts" : "← All Companies & All Parts"}</span>
                  <span className="text-[11px] text-slate-400">{scopeMenu.total} parts</span>
                </button>
                {scope.type === "company" && (
                  <div className="bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700">
                    ✓ All {scope.company} plants &amp; parts
                  </div>
                )}
                {(scope.type === "plant" || scope.type === "part") && (
                  <button
                    type="button"
                    onClick={() => pickScope({ type: "company", company: scope.company }, scope.company)}
                    className="flex w-full cursor-pointer items-center px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                  >
                    ← All {scope.company} plants &amp; parts
                  </button>
                )}
                {scope.type === "part" && (
                  <button
                    type="button"
                    onClick={() =>
                      pickScope({ type: "plant", company: scope.company, customer: scope.customer }, scope.customer)
                    }
                    className="flex w-full cursor-pointer items-center px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                  >
                    ← All parts of {scope.customer}
                  </button>
                )}

                {scopeMenu.companies.length > 0 && (
                  <>
                    <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                      COMPANIES
                    </div>
                    {scopeMenu.companies.map((c) => (
                      <button
                        key={c.company}
                        type="button"
                        onClick={() => pickScope({ type: "company", company: c.company }, c.company)}
                        className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                      >
                        <span>{c.company}</span>
                        <span className="text-[11px] text-slate-400">
                          {c.plants} {c.plants === 1 ? "plant" : "plants"} · {c.parts} parts
                        </span>
                      </button>
                    ))}
                  </>
                )}

                {scopeMenu.plants.length > 0 && (
                  <>
                    <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                      {scope.type === "all" ? "PLANTS" : `PLANTS OF ${scope.company.toUpperCase()}`}
                    </div>
                    {scopeMenu.plants.map((pl) => {
                      const isCurrent = (scope.type === "plant" || scope.type === "part") && scope.customer === pl.customer;
                      return (
                        <button
                          key={`${pl.company}-${pl.customer}`}
                          type="button"
                          onClick={() =>
                            pickScope({ type: "plant", company: pl.company, customer: pl.customer }, pl.customer)
                          }
                          className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                        >
                          <span>
                            {isCurrent ? "✓ " : ""}
                            {plantName(pl.customer, pl.company)}
                          </span>
                          <span className="text-[11px] text-slate-400">{pl.parts} parts</span>
                        </button>
                      );
                    })}
                  </>
                )}

                {scopeMenu.parts.length > 0 && (
                  <>
                    <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold tracking-wider text-slate-500 uppercase">
                      {scope.type === "all" ? `PARTS (${scopeMenu.parts.length})` : `PARTS OF ${scope.company.toUpperCase()} (${scopeMenu.parts.length})`}
                    </div>
                    {scopeMenu.parts.slice(0, 60).map((p) => {
                      const isCurrent =
                        scope.type === "part" && scope.customer === p.customer && scope.partNo === p.partNo;
                      return (
                        <button
                          key={`${p.customer}-${p.partNo}`}
                          type="button"
                          onClick={() =>
                            pickScope(
                              { type: "part", company: p.company, customer: p.customer, partNo: p.partNo },
                              `${p.customer} · ${p.partNo}`
                            )
                          }
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50"
                        >
                          <span>
                            <span className="font-mono font-bold text-slate-900">
                              {isCurrent ? "✓ " : ""}
                              {p.partNo}
                            </span>
                            <span className="ml-2 font-medium text-slate-700">{p.customer}</span>
                          </span>
                          <span className="shrink-0 text-[11px] text-slate-400">{p.line}</span>
                        </button>
                      );
                    })}
                  </>
                )}

                {scopeMenu.companies.length === 0 && scopeMenu.plants.length === 0 && scopeMenu.parts.length === 0 && (
                  <div className="px-3 py-4 text-center text-xs text-slate-400">No matches</div>
                )}
              </div>
            )}
          </div>
          <span className="flex items-center gap-2">
            Track
            <span className="inline-flex rounded-md border border-slate-300 bg-slate-100 p-0.5 font-semibold">
              {METRICS.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setMetric(m.key)}
                  className={`cursor-pointer rounded px-2.5 py-1 ${metric === m.key ? "bg-white text-blue-800 shadow-xs" : "text-slate-600"}`}
                >
                  {m.label}
                </button>
              ))}
            </span>
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          {shown && shown.uploads.length > 0 && <span>{shown.uploads.length} upload{shown.uploads.length === 1 ? "" : "s"} compared</span>}
          <button type="button" onClick={() => setReloadToken((t) => t + 1)} data-refresh className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
            🔄 Refresh
          </button>
        </div>
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700">{error}</div>}

      {!shown && loading && <div className="ifb-panel text-xs text-slate-500">Loading revisions…</div>}

      {shown && shown.uploads.length === 0 && (
        <div className="ifb-panel text-center text-xs text-slate-500">
          No schedule uploaded yet.{" "}
          <button type="button" onClick={onOpenUpload} className="cursor-pointer font-semibold text-blue-700 underline">Upload one</button>
        </div>
      )}

      {shown && shown.uploads.length === 1 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <strong>Only one upload so far, so there are no changes to show yet.</strong> When the customer&apos;s next schedule is uploaded it is merged into this one, and
          every change to their request appears here.{" "}
          <button type="button" onClick={onOpenUpload} className="cursor-pointer font-semibold underline">Go to Upload</button>
        </div>
      )}

      {shown && shown.uploads.length > 1 && !shown.summary && (
        <div className="ifb-panel text-center text-xs text-slate-500">No data found for {METRICS.find((m) => m.key === shown.metric)?.label.toLowerCase()} in this chain of uploads.</div>
      )}

      {shown && shown.uploads.length > 1 && shown.summary && (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          {shown.summary.totals.every((t) => !t) && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-900">
              No quantity for this selection in {monthLabel(shown.selectedMonth)}. Try another month, or pick a
              different plant.
            </div>
          )}
          <RevisionsBody
            key={`${shown.selectedMonth}|${shown.metric}|${sCompany}|${sPlant}|${sPart}|${resetToken}`}
            data={shown}
            aIdx={aIdx}
            bIdx={bIdx}
            onPickNew={(id) => setNewId(id)}
            onPickOld={(id) => setOldId(id)}
            onSwap={() => {
              setNewId(shown.uploads[bIdx].snapshotId);
              setOldId(shown.uploads[aIdx].snapshotId);
            }}
            onPickMonth={onMonthChange}
          />
        </div>
      )}
    </>
  );
}