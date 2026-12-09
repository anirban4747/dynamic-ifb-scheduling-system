"use client";

import { useEffect, useState } from "react";
import {
  fetchRevisions,
  postAuditEvent,
  RevisionMetric,
  RevisionPart,
  RevisionsResponse,
} from "@/lib/api";

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const nf = new Intl.NumberFormat("en-IN");

const METRICS: { key: RevisionMetric; label: string; bar: string }[] = [
  { key: "schedule", label: "Customer schedule", bar: "bg-slate-400" },
  { key: "commitment", label: "IFB commitment", bar: "bg-blue-500" },
  { key: "dispatch", label: "Dispatched", bar: "bg-emerald-500" },
];

type PartFilter = "all" | "up" | "down" | "new" | "same";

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

function uploadDate(d: string): string {
  const t = new Date(`${d}T00:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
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

function RevisionsBody({ data }: { data: RevisionsResponse }) {
  const [filter, setFilter] = useState<PartFilter>("all");
  const [search, setSearch] = useState<string>("");
  const [companyFilter, setCompanyFilter] = useState<string | null>(null);

  const summary = data.summary!;
  const n = data.uploads.length;
  const metric = METRICS.find((m) => m.key === data.metric) ?? METRICS[0];
  const labels = data.uploads.map((u, i) => `Upload ${i + 1} (${uploadDate(u.snapshotDate)})`);

  const inCompany = data.parts.filter((p) => !companyFilter || p.company === companyFilter);
  const counts = {
    all: inCompany.length,
    up: inCompany.filter((p) => p.status === "up").length,
    down: inCompany.filter((p) => p.status === "down").length,
    new: inCompany.filter((p) => p.status === "new").length,
    same: inCompany.filter((p) => p.status === "same").length,
  };
  const q = search.trim().toLowerCase();
  const filteredParts = inCompany.filter((p) => {
    if (filter !== "all" && p.status !== filter) return false;
    if (!q) return true;
    return `${p.customer} ${p.partNo} ${p.line}`.toLowerCase().includes(q);
  });

  const maxTotal = Math.max(1, ...summary.totals.map((t) => t ?? 0));

  function exportCsv(rows: RevisionPart[]) {
    const quote = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const header = [
      "Customer", "Company", "Part No", "Line",
      ...data.uploads.map((_, i) => `Upload ${i + 1}`),
      "Previous", "Latest", "Change vs previous", "Change vs first", "Times revised", "Status",
    ];
    const lines = rows.map((p) =>
      [
        quote(p.customer), quote(p.company), quote(p.partNo), quote(p.line),
        ...p.values.map((v) => (v === null ? "" : v)),
        p.previous ?? "", p.latest, p.deltaPrev ?? "", p.deltaFirst ?? "", p.changes, p.status,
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

  const lastUpload = data.uploads[n - 1];

  return (
    <div className="space-y-5">
      {summary.isNewMonth && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs font-semibold text-sky-900">
          {monthLabel(data.selectedMonth)} first appeared in the latest upload, so there is no earlier request to compare with.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="ifb-panel">
          <div className="text-[11px] font-bold text-slate-500 uppercase">LATEST · {monthLabel(data.selectedMonth)}</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums">{fmt(summary.latest)}</div>
          <div className="truncate text-xs text-slate-500" title={lastUpload.filename}>
            After upload {n}: {lastUpload.filename}
          </div>
        </div>
        <div className="ifb-panel border-l-4 border-l-sky-600">
          <div className="text-[11px] font-bold text-slate-500 uppercase">VS PREVIOUS UPLOAD</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums">
            <Delta value={summary.deltaPrev} base={summary.previous} />
          </div>
          <div className="text-xs text-slate-500">
            {summary.previous === null ? "Only one upload so far" : `${fmt(summary.previous)} → ${fmt(summary.latest)}`}
          </div>
        </div>
        <div className="ifb-panel border-l-4 border-l-violet-600">
          <div className="text-[11px] font-bold text-slate-500 uppercase">VS FIRST REQUEST</div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums">
            <Delta value={summary.deltaFirst} base={summary.first} />
          </div>
          <div className="text-xs text-slate-500">
            First seen in upload {summary.firstUpload + 1}: {fmt(summary.first)}
          </div>
        </div>
        <div className="ifb-panel">
          <div className="text-[11px] font-bold text-slate-500 uppercase">PARTS CHANGED VS PREVIOUS</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 text-lg font-extrabold tabular-nums">
            <span className="text-emerald-700">▲ {summary.partsUp}</span>
            <span className="text-red-700">▼ {summary.partsDown}</span>
            <span className="text-sky-700">+{summary.partsNew} new</span>
          </div>
          <div className="text-xs text-slate-500">
            {summary.partsSame} unchanged · {summary.inactiveParts} never scheduled for this month
          </div>
        </div>
      </div>

      <div className="ifb-panel">
        <h3 className="text-base font-bold">{metric.label} by upload · {monthLabel(data.selectedMonth)}</h3>
        <p className="mb-3 text-xs text-slate-500">
          How the total for this month moved each time a new file was uploaded. The chip is the change since the upload before it.
        </p>
        <div className="overflow-x-auto pb-2">
          <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${n}, minmax(96px, 1fr))` }}>
            {data.uploads.map((u, i) => {
              const t = summary.totals[i];
              const prev = i > 0 ? summary.totals[i - 1] : null;
              const height = t ? Math.max(4, (t / maxTotal) * 100) : 0;
              let chip: React.ReactNode = <span className="text-slate-300">first upload</span>;
              if (i > 0) {
                if (t === null) chip = <span className="text-slate-400">not in this upload</span>;
                else if (prev === null) chip = <span className="font-bold text-sky-700">first request</span>;
                else chip = <Delta value={t - prev} base={prev} />;
              }
              return (
                <div key={u.snapshotId} className="flex flex-col items-center text-center" title={u.filename}>
                  <div className="text-xs font-bold tabular-nums">{fmt(t)}</div>
                  <div className="flex h-28 w-full items-end justify-center">
                    {t !== null && <div className={`w-8 rounded-t ${metric.bar}`} style={{ height: `${height}%` }} />}
                  </div>
                  <div className="mt-1 text-xs font-semibold text-slate-700">Upload {i + 1}</div>
                  <div className="text-[11px] text-slate-400">{uploadDate(u.snapshotDate)}</div>
                  <div className="mt-1 text-[11px]">{chip}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="ifb-panel">
        <h3 className="text-base font-bold">By company</h3>
        <p className="mb-3 text-xs text-slate-500">Click a company to list only its parts below. Sorted by the biggest change since the previous upload.</p>
        <div className="max-h-[320px] overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500 uppercase shadow-[inset_0_-1px_0_#e2e8f0]">
              <tr>
                <th className="px-3 py-2.5">Company</th>
                <th className="px-3 py-2.5 text-right">Parts</th>
                <th className="px-3 py-2.5 text-right">Previous</th>
                <th className="px-3 py-2.5 text-right">Latest</th>
                <th className="px-3 py-2.5 text-right">Change vs previous</th>
                <th className="px-3 py-2.5 text-right">Change vs first</th>
                <th className="px-3 py-2.5 text-right">▲ / ▼ / new</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.companies.map((c) => (
                <tr
                  key={c.company}
                  onClick={() => {
                    setCompanyFilter(companyFilter === c.company ? null : c.company);
                    setFilter("all");
                  }}
                  className={`cursor-pointer transition-colors hover:bg-slate-50/80 ${companyFilter === c.company ? "bg-sky-50" : ""}`}
                >
                  <td className="px-3 py-2 font-bold text-slate-900">{c.company}</td>
                  <td className="px-3 py-2 text-right text-slate-600">{c.parts}</td>
                  <td className="px-3 py-2 text-right">{fmt(c.previous)}</td>
                  <td className="px-3 py-2 text-right font-semibold">{fmt(c.latest)}</td>
                  <td className="px-3 py-2 text-right"><Delta value={c.deltaPrev} base={c.previous} /></td>
                  <td className="px-3 py-2 text-right"><Delta value={c.deltaFirst} base={c.first} /></td>
                  <td className="px-3 py-2 text-right text-slate-600">{c.partsUp} / {c.partsDown} / {c.partsNew}</td>
                </tr>
              ))}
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
                  <button type="button" aria-label="Clear company filter" onClick={() => setCompanyFilter(null)} className="ml-1.5 cursor-pointer text-sky-700 hover:text-sky-900">✕</button>
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500">History shows the request at each upload (hover for the details). Showing {filteredParts.length} of {data.parts.length} parts.</p>
          </div>
          <button type="button" onClick={() => exportCsv(filteredParts)} className="cursor-pointer rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
            📥 Export to CSV
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 p-2.5">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 Search customer, part no, line..."
            className="w-72 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
          />
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: `All (${counts.all})` },
                { key: "up", label: `Increased (${counts.up})` },
                { key: "down", label: `Decreased (${counts.down})` },
                { key: "new", label: `New (${counts.new})` },
                { key: "same", label: `Unchanged (${counts.same})` },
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
                <th className="px-2 py-2.5 text-right">Previous</th>
                <th className="px-2 py-2.5 text-right">Latest</th>
                <th className="px-2 py-2.5 text-right">Change vs previous</th>
                <th className="px-2 py-2.5 text-right">Change vs first</th>
                <th className="px-2 py-2.5 text-right">Revised</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredParts.map((p) => (
                <tr key={`${p.customer}-${p.partNo}-${p.line}`} className="transition-colors hover:bg-slate-50/80">
                  <td className="px-2 py-2 font-semibold">{p.customer}</td>
                  <td className="px-2 py-2"><span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono">{p.partNo}</span></td>
                  <td className="px-2 py-2">{p.line || "–"}</td>
                  <td className="px-2 py-2"><History values={p.values} labels={labels} /></td>
                  <td className="px-2 py-2 text-right">{p.status === "new" ? "–" : fmt(p.previous)}</td>
                  <td className="px-2 py-2 text-right font-semibold">{fmt(p.latest)}</td>
                  <td className="px-2 py-2 text-right">
                    {p.status === "new" ? <span className="font-bold text-sky-700">new {signed(p.latest)}</span> : <Delta value={p.deltaPrev} base={p.previous} />}
                  </td>
                  <td className="px-2 py-2 text-right"><Delta value={p.deltaFirst} base={p.first} /></td>
                  <td className="px-2 py-2 text-right text-slate-600">{p.changes > 0 ? `${p.changes}×` : "–"}</td>
                </tr>
              ))}
              {filteredParts.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-6 text-center text-slate-400">No parts match these filters.</td>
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
}: {
  snapshotId: string;
  month: string;
  onMonthChange: (month: string) => void;
  onOpenUpload: () => void;
}) {
  const [metric, setMetric] = useState<RevisionMetric>("schedule");
  const [reloadToken, setReloadToken] = useState<number>(0);
  const [result, setResult] = useState<{ key: string; data: RevisionsResponse } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  const key = `${snapshotId}|${month}|${metric}|${reloadToken}`;

  useEffect(() => {
    let cancelled = false;
    fetchRevisions({ snapshotId, month: month || undefined, metric })
      .then((data) => {
        if (!cancelled) setResult({ key, data });
      })
      .catch((err: unknown) => {
        if (!cancelled) setFailure({ key, message: err instanceof Error ? err.message : "Could not load revisions." });
      });
    return () => {
      cancelled = true;
    };
  }, [key, snapshotId, month, metric]);

  const current = result && result.key === key ? result.data : null;
  const shown = current ?? result?.data ?? null; // keep the previous result on screen while the next one loads
  const error = failure && failure.key === key ? failure.message : "";
  const loading = !current && !error;
  const mostRevised = shown ? [...shown.months].filter((m) => m.changedParts > 0).sort((a, b) => b.changedParts - a.changedParts).slice(0, 4) : [];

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
          <div className="inline-flex rounded-md border border-slate-300 bg-slate-100 p-0.5 font-semibold">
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
          </div>
          {mostRevised.length > 0 && (
            <span className="flex flex-wrap items-center gap-1.5 font-medium text-slate-500">
              Most revised:
              {mostRevised.map((m) => (
                <button
                  key={m.month}
                  type="button"
                  onClick={() => onMonthChange(m.month)}
                  className="cursor-pointer rounded-full border border-slate-300 bg-white px-2.5 py-0.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {monthLabel(m.month)} · {m.changedParts}
                </button>
              ))}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          {shown && shown.uploads.length > 0 && <span>{shown.uploads.length} upload{shown.uploads.length === 1 ? "" : "s"} compared</span>}
          <button type="button" onClick={() => setReloadToken((t) => t + 1)} className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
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

      {shown && shown.uploads.length > 0 && !shown.summary && (
        <div className="ifb-panel text-center text-xs text-slate-500">No data found for {METRICS.find((m) => m.key === shown.metric)?.label.toLowerCase()} in this chain of uploads.</div>
      )}

      {shown && shown.summary && (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <RevisionsBody key={`${shown.selectedMonth}|${shown.metric}`} data={shown} />
        </div>
      )}
    </>
  );
}