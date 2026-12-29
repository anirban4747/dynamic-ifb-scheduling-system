"use client";

import { Fragment, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import RevisionsTab from "./RevisionsTab";
import {
  AnalyticsResponse,
  AuditLogItem,
  createUser,
  deleteScheduleSnapshot,
  deleteUser,
  downloadSnapshot,
  postAuditEvent,
  fetchAnalytics,
  AuditSessionItem,
  deleteScheduleRow,
  fetchAuditLogs,
  fetchAuditSessions,
  fetchScheduleRows,
  ScheduleRowItem,
  fetchCurrentUser,
  fetchSnapshots,
  fetchUsers,
  logoutUser,
  pingSession,
  PortalUserInfo,
  SnapshotItem,
  uploadScheduleWorkbook,
  UploadReport,
  UploadMerge,
  updateScheduleRow,
  updateUser,
} from "@/lib/api";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

type TabKey = "dashboard" | "analysis" | "revisions" | "records" | "upload" | "users" | "logs";

type AnalysisScope =
  | { type: "all" }
  | { type: "line"; line: string; label: string }
  | { type: "company"; company: string; label: string }
  | { type: "plant"; company: string; customer: string; label: string }
  | { type: "part"; company: string; customer: string; partNo: string; line: string; label: string };

type AuditScope = { user: string | null; action: string | null };

function humanizeAction(a: string): string {
  const s = (a || "").replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function auditScopeText(s: AuditScope): string {
  return `${s.user ?? "All users"} · ${s.action ? humanizeAction(s.action) : "All activity"}`;
}

type CmpSortKey =
  | "customer"
  | "partNo"
  | "line"
  | "demand"
  | "commitment"
  | "dispatched"
  | "diff"
  | "achievementRate"
  | "compareDelta"
  | "status";

function formatNumber(n: number | null | undefined) {
  if (n === null || n === undefined || Number.isNaN(n)) return "0";
  return new Intl.NumberFormat("en-IN").format(Number(n));
}

let companyByName = new Map<string, string>();
function getCompany(name: string): string {
  return companyByName.get(normCust(name)) ?? normCust(name);
}

// "MATS, Pune1" -> "Pune1", "IFBAPL Door BLR" -> "Door BLR", "MATS" -> "Main / unspecified"
function normCust(v: string | null | undefined): string {
  const s = (v || "").replace(/\s+/g, " ").trim();
  return s || "Unknown";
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

// Financial year runs April to March. "2026-08" -> "2026", "2027-02" -> "2026"
function fyStartOf(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym.slice(0, 4);
  const [y, m] = ym.split("-").map(Number);
  return String(m >= 4 ? y : y - 1);
}

function fyLabelOf(startYear: string): string {
  const y = Number(startYear);
  return `FY ${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}

function currentMonthKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonthKey(ym: string, offset: number): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatShortMonth(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split("-").map(Number);
  return `${SHORT_MONTHS[m - 1]}'${String(y).slice(-2)}`;
}

function formatAxisTick(n: number): string {
  if (n === 0) return "0";
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

function deltaToneClass(text: string): string {
  if (text.startsWith("▲")) return "text-emerald-700";
  if (text.startsWith("▼")) return "text-red-700";
  return "text-slate-500";
}

const SHORTCUT_GROUPS: { title: string; items: { keys: string[]; desc: string }[] }[] = [
  {
    title: "Navigation",
    items: [
      { keys: ["1"], desc: "Dashboard" },
      { keys: ["2"], desc: "Analysis" },
      { keys: ["3"], desc: "Revisions" },
      { keys: ["4"], desc: "Records" },
      { keys: ["5"], desc: "Upload" },
      { keys: ["6"], desc: "Users (admin)" },
      { keys: ["7"], desc: "Logs (admin)" },
      { keys: ["["], desc: "Previous month" },
      { keys: ["]"], desc: "Next month" },
      { keys: ["T"], desc: "Jump to latest month" },
    ],
  },
  {
    title: "Search & focus",
    items: [
      { keys: ["/"], desc: "Focus the search box" },
      { keys: ["↑↓"], desc: "Move through suggestions (Customer / Part / Line box)" },
      { keys: ["Enter"], desc: "Pick the highlighted suggestion" },
      { keys: ["Esc"], desc: "Clear search, close menus / this popup" },
    ],
  },
  {
    title: "Actions",
    items: [
      { keys: ["E"], desc: "Export CSV (Analysis, Records, Logs, Revisions)" },
      { keys: ["U"], desc: "Choose a file to upload" },
      { keys: ["R"], desc: "Refresh data" },
      { keys: ["C"], desc: "Reset all filters to default" },
      { keys: ["M"], desc: "Matrix: Fill % ⇄ Shortfall units" },
      { keys: ["?"], desc: "Show / hide this cheat sheet" },
    ],
  },
  {
    title: "Analysis tab",
    items: [
      { keys: ["Shift", "1"], desc: "Parts filter: All" },
      { keys: ["Shift", "2"], desc: "Parts filter: Above commitment" },
      { keys: ["Shift", "3"], desc: "Parts filter: Shortfall" },
      { keys: ["Shift", "4"], desc: "Parts filter: Met" },
      { keys: ["Shift", "5"], desc: "Parts filter: Chronic short" },
    ],
  },
];

const SUPPORTED_EXCEL_COLUMNS = [
  "Sl No", "Customer", "Customer Code", "PART No.", "Helper", "Customer Part No",
  "Line", "Description", "Oct-26 / Nov-26 / Dec-26 month columns", "Application",
  "Schedule Received Date", "Schedule Start Month", "Schedule End Month",
  "Schedule Version", "Delivery Month (e.g. Oct-26)", "Original Customer Schedule",
  "Current Customer Schedule", "Actual Production Qty", "Actual Dispatch Qty",
  "Dispatch Date", "Variance Reason", "Net Customer Revision",
  "Final Schedule Variance", "Achievement", "Backlog",
];

function EditableQty({
  value,
  onSave,
  title,
}: {
  value: number;
  onSave: (next: number) => Promise<void>;
  title?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const finishedRef = useRef(false);

  function parseDraft(): number | null {
    const cleaned = draft.replace(/[,\s]/g, "");
    if (!/^\d+$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isSafeInteger(n) ? n : null;
  }

  function startEdit() {
    finishedRef.current = false;
    setDraft(String(value));
    setInvalid(false);
    setEditing(true);
  }

  function cancel() {
    finishedRef.current = true;
    setInvalid(false);
    setEditing(false);
  }

  async function commit(fromBlur: boolean) {
    if (finishedRef.current) return;
    const n = parseDraft();
    if (n === null) {
      if (fromBlur) cancel();
      else setInvalid(true);
      return;
    }
    finishedRef.current = true;
    if (n === value) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(n);
    } finally {
      setSaving(false);
      setEditing(false);
    }
  }

  if (saving) return <span className="text-slate-400">Saving…</span>;

  if (!editing) {
    return (
      <button
        type="button"
        title={title ?? "Click to edit"}
        onClick={startEdit}
        className="min-w-14 cursor-text rounded border border-transparent px-1.5 py-0.5 text-right tabular-nums hover:border-blue-300 hover:bg-blue-50"
      >
        {formatNumber(value)}
      </button>
    );
  }

  return (
    <input
      autoFocus
      inputMode="numeric"
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => commit(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit(false);
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      }}
      className={`w-20 rounded border px-1.5 py-0.5 text-right text-xs tabular-nums focus:ring-2 focus:outline-none ${
        invalid ? "border-red-400 focus:ring-red-200" : "border-blue-400 focus:ring-blue-200"
      }`}
    />
  );
}

function Clock() {
  const [text, setText] = useState<string>("--:--:--");
  useEffect(() => {
    const tick = () => setText(new Date().toLocaleTimeString("en-IN", { hour12: false }));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return <div className="rounded bg-black/25 px-3 py-1 font-mono text-xs text-slate-200">{text}</div>;
}

function mergeSummary(m: UploadMerge | undefined): string {
  if (!m) return "";
  if (!m.applied) return m.reason ? ` ${m.reason}` : "";
  const parts = [`${m.added ?? 0} new parts`, `${m.matched ?? 0} updated`];
  if (m.carried) parts.push(`${m.carried} not in this file (kept)`);
  return ` Merged into current data: ${parts.join(", ")}.`;
}

export default function Home() {
  const [activeTab, setActiveTab] = useState<TabKey>("dashboard");
  const router = useRouter();
  const [authReady, setAuthReady] = useState<boolean>(false);

  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [selectedSource, setSelectedSource] = useState<string>("__ALL__");
  const [selectedCustomer, setSelectedCustomer] = useState<string>("ALL");
  const [selectedYear, setSelectedYear] = useState<string>("2026");
  const [selectedMonth, setSelectedMonth] = useState<string>("");
  const [targetPercent, setTargetPercent] = useState<number>(80);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    if (!statusMessage) return;
    const timer = setTimeout(() => setStatusMessage(""), 9000);
    return () => clearTimeout(timer);
  }, [statusMessage]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(""), 9000);
    return () => clearTimeout(timer);
  }, [error]);

// Analysis tab controls
  const [analysisScope, setAnalysisScope] = useState<AnalysisScope>({ type: "all" });
  const [analysisScopeText, setAnalysisScopeText] = useState<string>("");
  const [scopeDropdownOpen, setScopeDropdownOpen] = useState<boolean>(false);
  const scopeDropdownRef = useRef<HTMLDivElement | null>(null);
  const [compareMode, setCompareMode] = useState<string>("PREV");
  const [trendRange, setTrendRange] = useState<"6" | "12" | "all">("6");
  const [cmpSearch, setCmpSearch] = useState<string>("");
  const [cmpFilter, setCmpFilter] = useState<"all" | "increased" | "decreased" | "unchanged" | "chronic">("all");
  const [cmpSortKey, setCmpSortKey] = useState<CmpSortKey>("diff");
  const [cmpSortDir, setCmpSortDir] = useState<"asc" | "desc">("asc");

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (scopeDropdownRef.current && !scopeDropdownRef.current.contains(e.target as Node)) {
        setScopeDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  // Records tab controls
  const [recordsSearch, setRecordsSearch] = useState<string>("");
  const [recordsCustomer, setRecordsCustomer] = useState<string>("ALL");
  const [showAllColumns, setShowAllColumns] = useState<boolean>(false);
  const [hideZeroActivity, setHideZeroActivity] = useState<boolean>(false);

  // Upload tab controls
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [snapshotDate, setSnapshotDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadReport, setUploadReport] = useState<UploadReport | null>(null);
  const [mergeMode, setMergeMode] = useState<"auto" | "merge" | "fresh">("auto");

  // Auth / Users / Logs state
  const [currentUser, setCurrentUser] = useState<PortalUserInfo | null>(null);

  const [usersList, setUsersList] = useState<PortalUserInfo[]>([]);
  const [newName, setNewName] = useState<string>("");
  const [newUsername, setNewUsername] = useState<string>("");
  const [newPassword, setNewPassword] = useState<string>("");
  const [newRole, setNewRole] = useState<"planner" | "admin">("planner");
  const [editUser, setEditUser] = useState<PortalUserInfo | null>(null);
  const [editName, setEditName] = useState<string>("");
  const [editRole, setEditRole] = useState<"planner" | "admin">("planner");
  const [editPassword, setEditPassword] = useState<string>("");
  const [editActive, setEditActive] = useState<boolean>(true);
  const [editSaving, setEditSaving] = useState<boolean>(false);

  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditView, setAuditView] = useState<"logs" | "sessions">("logs");
  const [auditCategory, setAuditCategory] = useState<string>("all");
  const [auditSearch, setAuditSearch] = useState<string>("");
  const [auditScope, setAuditScope] = useState<AuditScope>({ user: null, action: null });
  const [auditDropdownOpen, setAuditDropdownOpen] = useState<boolean>(false);
  const [auditActiveIdx, setAuditActiveIdx] = useState<number>(-1);
  const auditDropdownRef = useRef<HTMLDivElement | null>(null);

  const [scheduleRows, setScheduleRows] = useState<ScheduleRowItem[]>([]);
  const [auditSessions, setAuditSessions] = useState<AuditSessionItem[]>([]);
  const [activeSessionsCount, setActiveSessionsCount] = useState<number>(1);
  const [inspectSession, setInspectSession] = useState<AuditSessionItem | null>(null);
  const [trendYear, setTrendYear] = useState<string>("2026");
  const [lineSortKey, setLineSortKey] = useState<"line" | "commitment" | "dispatched" | "fillRate" | "shortfall">("fillRate");
  const [lineSortDir, setLineSortDir] = useState<"asc" | "desc">("desc");
  const [matrixMetric, setMatrixMetric] = useState<"fill" | "shortfall">("fill");
  const [expandedCompanies, setExpandedCompanies] = useState<Set<string>>(new Set());
  const [trendAnchor, setTrendAnchor] = useState<string | null>(null);
  const [scopeActiveIdx, setScopeActiveIdx] = useState<number>(-1);
  const [showShortcuts, setShowShortcuts] = useState<boolean>(false);
  const [revisionsResetKey, setRevisionsResetKey] = useState<number>(0);


  const loadAdminUsers = useCallback(async (userArg?: PortalUserInfo | null) => {
    const u = userArg ?? currentUser;
    if (!u || u.role !== "admin") return;
    try {
      const list = await fetchUsers();
      setUsersList(list);
    } catch {
      // Ignore unauthorized
    }
  }, [currentUser]);

  const loadAuditDashboard = useCallback(async (userArg?: PortalUserInfo | null) => {
    const u = userArg ?? currentUser;
    if (!u || u.role !== "admin") return;
    try {
      const [logs, sessRes] = await Promise.all([
        fetchAuditLogs(250),
        fetchAuditSessions(100),
      ]);
      setAuditLogs(logs);
      setAuditSessions(sessRes.sessions);
      setActiveSessionsCount(sessRes.activeCount);
    } catch {
      // Ignore unauthorized
    }
  }, [currentUser]);

  const requestRef = useRef(0);
  const rowsSourceRef = useRef<string | null>(null); // which sheet the loaded rows belong to

  const refreshData = useCallback(
    async (opts?: {
      preferredSource?: string;
      preferredMonth?: string;
      preferredCustomer?: string;
      preferredTarget?: number;
      resetCustomer?: boolean;
    }) => {
      setLoading(true);
      setError("");
      const requestId = ++requestRef.current;
      try {
        const baseSrc = opts?.preferredSource ?? selectedSource;
        const wantCust = opts?.resetCustomer ? "ALL" : (opts?.preferredCustomer ?? selectedCustomer);
        const wantMonth = opts?.preferredMonth !== undefined ? opts.preferredMonth : selectedMonth;
        const wantTarget = opts?.preferredTarget ?? targetPercent;

        // The sheet list and the rows only change when the sheet changes or on an explicit refresh.
        // Picking a month or customer needs only the analytics, so skip the other two calls.
        const reloadSheet = !opts || opts.preferredSource !== undefined || rowsSourceRef.current !== baseSrc;

        const [firstData, snaps, firstRows] = await Promise.all([
          fetchAnalytics({ snapshotId: baseSrc, customer: wantCust, month: wantMonth || undefined, target: wantTarget }),
          reloadSheet ? fetchSnapshots() : Promise.resolve(null),
          reloadSheet ? fetchScheduleRows(baseSrc) : Promise.resolve(null),
        ]);

        let data = firstData;
        let rows = firstRows;
        let src = baseSrc;
        let cust = wantCust;
        if (snaps && src !== "__ALL__" && !snaps.some((s) => s.snapshotId === src)) {
          // the chosen sheet no longer exists: fall back to the latest one
          src = "__ALL__";
          cust = "ALL";
          [data, rows] = await Promise.all([
            fetchAnalytics({ snapshotId: src, customer: cust, month: wantMonth || undefined, target: wantTarget }),
            fetchScheduleRows(src),
          ]);
        }

        if (requestId !== requestRef.current) return;
        if (snaps) setSnapshots(snaps);
        setSelectedSource(src);
        setSelectedCustomer(cust);
        setAnalytics(data);
        if (rows) {
          companyByName = new Map(rows.map((r) => [normCust(r.customerGroup || r.customer), r.company]));
          setScheduleRows(rows);
          rowsSourceRef.current = src;
        }
        setSelectedMonth(data.selectedMonth);
        if (opts?.preferredMonth !== undefined) {
          // picking a month re-centres the chart on it; the C reset passes "" to go back to the default
          setTrendAnchor(opts.preferredMonth ? data.selectedMonth : null);
        } else if (opts?.preferredSource !== undefined && opts.preferredSource !== selectedSource) {
          // switching or uploading a sheet goes back to the latest 6 months
          setTrendAnchor(null);
        }
        setSelectedYear(fyStartOf(data.selectedMonth));
        setTrendYear(fyStartOf(data.selectedMonth));
      } catch (err: unknown) {
        if (requestId === requestRef.current){
          setError(err instanceof Error ? err.message : "Failed to load schedule data.");
        }
      } finally {
        if (requestId === requestRef.current) {
          setLoading(false);
        }
      }
    },
    [selectedSource, selectedCustomer, selectedMonth, targetPercent]
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const u = await fetchCurrentUser();
        if (!alive) return;
        if (!u) {
          router.replace("/login");
          return;
        }
        setCurrentUser(u);
        setAuthReady(true);
        await refreshData({ preferredSource: "__ALL__", resetCustomer: true });
      } catch {
        if (alive) router.replace("/login");
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  function switchTab(tab: TabKey) {
    const isAdmin = String(currentUser?.role || "").toLowerCase() === "admin";
    if ((tab === "users" || tab === "logs") && !isAdmin) {
      setActiveTab("dashboard");
      return;
    }
    setActiveTab(tab);
    const labelMap: Record<TabKey, string> = {
      dashboard: "Dashboard",
      analysis: "Analysis",
      revisions: "Revisions",
      records: "Records",
      upload: "Upload",
      users: "Users",
      logs: "Logs",
    };
    postAuditEvent("TAB_VIEW", `Opened ${labelMap[tab]} tab`, "dashboard").catch(() => {});
    if (tab === "users") loadAdminUsers();
    if (tab === "logs") loadAuditDashboard();
  }

  useEffect(() => {
    if (!authReady) return;
    const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
    const HEARTBEAT_MS = 5 * 60 * 1000;     // keep backend session alive every 5 min while active

    let lastActivity = Date.now();
    let lastPing = Date.now();
    let timedOut = false;
    const KEY = "ifb_last_activity";
    localStorage.setItem(KEY, String(lastActivity));
    const sync = () => { lastActivity = Math.max(lastActivity, Number(localStorage.getItem(KEY) || 0)); };

    const triggerTimeout = async () => {
      if (timedOut) return;
      timedOut = true;
      await logoutUser("timeout");
      setCurrentUser(null);
      setUsersList([]);
      setAuditLogs([]);
      router.replace("/login?reason=timeout");
    };

    const markActivity = () => {
      if (timedOut) return;
      sync();
      const now = Date.now();
      if (now - lastActivity >= IDLE_TIMEOUT_MS) {
        triggerTimeout();
        return;
      }
      lastActivity = now;
      localStorage.setItem(KEY, String(now));
    };

    const activityEvents: (keyof WindowEventMap)[] = [
      "mousedown",
      "mousemove",
      "keydown",
      "scroll",
      "touchstart",
      "click",
    ];
    activityEvents.forEach((ev) => window.addEventListener(ev, markActivity, { passive: true }));

    const handleVisibility = () => {
      sync();
      if (document.visibilityState === "visible" && Date.now() - lastActivity >= IDLE_TIMEOUT_MS) {
        triggerTimeout();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    const interval = setInterval(() => {
      sync();
      const now = Date.now();
      if (now - lastActivity >= IDLE_TIMEOUT_MS) {
        triggerTimeout();
        return;
      }
      if (now - lastPing >= HEARTBEAT_MS && lastActivity > lastPing) {
        lastPing = now;
        pingSession().catch(() => {});
      }
    }, 15_000);

    return () => {
      clearInterval(interval);
      activityEvents.forEach((ev) => window.removeEventListener(ev, markActivity));
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [authReady, router]);

  async function logoutPortal() {
    await logoutUser();
    setCurrentUser(null);
    setUsersList([]);
    setAuditLogs([]);
    router.replace("/login");
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] || null;
    setSelectedFile(f);
    setStatusMessage("");
  }

  async function uploadExcel(fileOverride?: File) {
    if (uploading) return; // ignore a second drop or click while one upload is running
    const targetFile = fileOverride || selectedFile;
    if (!targetFile) {
      setError("Please choose or drop an Excel file first.");
      return;
    }
    if (!/\.(xlsx|xls|csv)$/i.test(targetFile.name)) {
      setError("Only .xlsx, .xls or .csv files are supported.");
      return;
    }
    if (targetFile.size > 15 * 1024 * 1024) {
      setError("This file is larger than 15 MB. Remove unused sheets or formatting, or split it, and try again.");
      return;
    }
    setUploading(true);
    setError("");
    setStatusMessage("");
    setUploadReport(null);
    try {
      const uploaded = await uploadScheduleWorkbook(targetFile, snapshotDate, mergeMode);
      const rep = uploaded.report;
      const range =
        rep.months.length > 0
          ? ` (${formatShortMonth(rep.months[0])} to ${formatShortMonth(rep.months[rep.months.length - 1])})`
          : "";
      setStatusMessage(`Uploaded "${uploaded.filename}": ${uploaded.rowCount} rows in total, ${rep.months.length} months in this file${range}.${mergeSummary(rep.merge)}`);
      setSelectedFile(null);
      await refreshData({ preferredSource: uploaded.snapshotId, preferredMonth: "", resetCustomer: true });
      if (currentUser?.role === "admin") await loadAuditDashboard(currentUser);
      if (rep.warnings.length > 0) {
        setUploadReport(rep); // stay on this tab so the warnings can be read
      } else {
        switchTab("dashboard");
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleDeleteSnapshot(snapshotId: string, filename: string) {
    if (!window.confirm(`Delete "${filename}"? This cannot be undone.`)) return;
    try {
      await deleteScheduleSnapshot(snapshotId);
      setStatusMessage("Workbook & snapshot deleted successfully");
      await refreshData({
        preferredSource: selectedSource === snapshotId ? "__ALL__" : selectedSource,
        resetCustomer: true,
      });
      if (currentUser?.role === "admin") await loadAuditDashboard(currentUser);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    }
  }


  const monthsForYear = useMemo(() => {
    const months = analytics?.availableMonths || [];
    return months.filter((m) => fyStartOf(m) === selectedYear);
  }, [analytics, selectedYear]);

  const availableFYs = useMemo(() => {
    const months = analytics?.availableMonths || [];
    return [...new Set(months.map((m) => fyStartOf(m)))].sort();
  }, [analytics]);

  // Schedule trio totals across monthlyTrend or partRows
  const scheduleTrio = useMemo(() => {
    const sel = analytics?.selectedMonth || "";
    const prev = sel ? shiftMonthKey(sel, -1) : "";
    const prev2 = sel ? shiftMonthKey(sel, -2) : "";
    const next = sel ? shiftMonthKey(sel, 1) : "";
    const trendByMonth = new Map((analytics?.monthlyTrend || []).map((t) => [t.month, t]));

    const getDemand = (mk: string) => {
      if (!mk) return null;
      if (mk === sel && analytics) return analytics.summary.totalDemand;
      const pt = trendByMonth.get(mk);
      return pt && pt.hasData ? pt.demand : null;
    };

    const prevVal = getDemand(prev);
    const prev2Val = getDemand(prev2);
    const selVal = getDemand(sel);
    const nextVal = getDemand(next);

    const deltaText = (curr: number | null, base: number | null, baseLabel: string) => {
      if (curr === null) return "Not in this sheet";
      if (!base || base <= 0) return "No earlier month to compare";
      const diff = curr - base;
      const pct = (diff / base) * 100;
      const sign = diff > 0 ? "+" : "";
      const arrow = diff > 0 ? "▲" : diff < 0 ? "▼" : "●";
      return `${arrow} ${sign}${pct.toFixed(1)}% (${sign}${formatNumber(diff)}) vs ${baseLabel}`;
    };

    return {
      prevLabel: formatShortMonth(prev),
      prevVal,
      prevDelta: deltaText(prevVal, prev2Val, formatShortMonth(prev2)),
      selLabel: formatShortMonth(sel),
      selVal,
      selDelta: deltaText(selVal, prevVal, formatShortMonth(prev)),
      nextLabel: formatShortMonth(next),
      nextVal,
      nextDelta: deltaText(nextVal, selVal, formatShortMonth(sel)),
    };
  }, [analytics]);

  const topShortfallParts = useMemo(() => {
    if (analytics && analytics.summary.totalDispatched === 0 && analytics.selectedMonth >= currentMonthKey()) return [];
    return (analytics?.partRows || [])
      .filter((r) => r.commitment > 0 && r.diff < 0)
      .sort((a, b) => a.diff - b.diff);
  }, [analytics]);

const dashboardExtras = useMemo(() => {
    const demand = analytics?.summary.totalDemand || 0;
    const commitment = analytics?.summary.totalCommitment || 0;
    const planCoveragePct = demand > 0 ? Math.round((commitment / demand) * 1000) / 10 : null;

    let zeroDispatchCount = 0;
    let zeroDispatchQty = 0;
    for (const r of analytics?.partRows || []) {
      if (r.commitment > 0 && r.dispatched === 0) {
        zeroDispatchCount += 1;
        zeroDispatchQty += r.commitment;
      }
    }

    return { planCoveragePct, zeroDispatchCount, zeroDispatchQty };
  }, [analytics]);

  const uploadSheetHealth = useMemo(() => {
    const total = scheduleRows.length;
    let activeRows = 0;
    let numericOrBlankLines = 0;

    for (const r of scheduleRows) {
      const hasAnyQty = [
        ...Object.values(r.monthlySchedules || {}),
        ...Object.values(r.monthlyCommitments || {}),
        ...Object.values(r.monthlyDispatches || {}),
      ].some((val) => Number(val || 0) !== 0);
      if (hasAnyQty) activeRows += 1;

      const ln = (r.line || "").trim();
      if (!ln || ln === "-" || /^\d+$/.test(ln)) {
        numericOrBlankLines += 1;
      }
    }

    return {
      total,
      activeRows,
      zeroActivityRows: Math.max(0, total - activeRows),
      numericOrBlankLines,
    };
  }, [scheduleRows]);

const analysisAvailableMonths = useMemo(() => {
    const set = new Set<string>(analytics?.availableMonths || []);
    for (const r of scheduleRows) {
      Object.keys(r.monthlySchedules || {}).forEach((m) => /^\d{4}-\d{2}$/.test(m) && set.add(m));
      Object.keys(r.monthlyCommitments || {}).forEach((m) => /^\d{4}-\d{2}$/.test(m) && set.add(m));
      Object.keys(r.monthlyDispatches || {}).forEach((m) => /^\d{4}-\d{2}$/.test(m) && set.add(m));
    }
    return [...set].sort();
  }, [scheduleRows, analytics]);

  // months that actually have dispatch data (planned future months have none yet)
  const dispatchMonths = useMemo(() => {
    const set = new Set<string>();
    for (const r of scheduleRows) {
      for (const [m, v] of Object.entries(r.monthlyDispatches || {})) {
        if (Number(v || 0) > 0) set.add(m);
      }
    }
    return [...set].sort();
  }, [scheduleRows]);
  const latestDispatchMonth = dispatchMonths.length
    ? dispatchMonths[dispatchMonths.length - 1]
    : (analysisAvailableMonths[analysisAvailableMonths.length - 1] ?? "");

  const compareMonthKey = useMemo(() => {
    if (compareMode === "NONE" || !selectedMonth) return "";
    if (compareMode === "PREV") return shiftMonthKey(selectedMonth, -1);
    if (analysisAvailableMonths.includes(compareMode) && compareMode !== selectedMonth) {
      return compareMode;
    }
    return shiftMonthKey(selectedMonth, -1);
  }, [compareMode, selectedMonth, analysisAvailableMonths]);
  const deferredScopeText = useDeferredValue(analysisScopeText);
  const deferredCmpSearch = useDeferredValue(cmpSearch);
  // Options for the Customer / Part / Line searchable dropdown
  const scopeMenuData = useMemo(() => {
    type PartInfo = {
      company: string;
      customer: string;
      partNo: string;
      customerPartNo: string;
      line: string;
      description: string;
    };
    const uniq = new Map<string, PartInfo>();
    for (const r of scheduleRows) {
      const customer = normCust(r.customerGroup || r.customer);
      const partNo = (r.partNo || "-").trim();
      const rawLine = (r.line || "").trim();
      const line = !rawLine || /^\d+$/.test(rawLine) ? "Uncategorized" : rawLine;
      const pkey = `${customer}||${partNo}`;
      if (!uniq.has(pkey)) {
        uniq.set(pkey, {
          company: getCompany(customer),
          customer,
          partNo,
          customerPartNo: (r.customerPartNo || "").trim(),
          line,
          description: (r.productDescription || "").trim(),
        });
      }
    }
    const allParts = [...uniq.values()];

    // Which parts the menu is about: everything, one line, or the selected company
    let ctxParts = allParts;
    if (analysisScope.type === "line") {
      const ln = analysisScope.line;
      ctxParts = allParts.filter((p) => p.line === ln);
    } else if (analysisScope.type !== "all") {
      const co = analysisScope.company;
      ctxParts = allParts.filter((p) => p.company === co);
    }

    const tokens =
      analysisScope.type === "all"
        ? deferredScopeText.trim().toLowerCase().split(/\s+/).filter(Boolean)
        : [];
    const match = (h: string) =>
      tokens.length === 0 || tokens.every((t) => h.toLowerCase().includes(t));

    const lineMap = new Map<string, { companies: Set<string>; parts: number }>();
    for (const p of allParts) {
      const l = lineMap.get(p.line) || { companies: new Set<string>(), parts: 0 };
      l.companies.add(p.company);
      l.parts += 1;
      lineMap.set(p.line, l);
    }

    const coMap = new Map<string, { plants: Set<string>; parts: number }>();
    const plMap = new Map<string, { company: string; customer: string; parts: number }>();
    for (const p of ctxParts) {
      const c = coMap.get(p.company) || { plants: new Set<string>(), parts: 0 };
      c.plants.add(p.customer);
      c.parts += 1;
      coMap.set(p.company, c);

      const pk = `${p.company}||${p.customer}`;
      const pl = plMap.get(pk) || { company: p.company, customer: p.customer, parts: 0 };
      pl.parts += 1;
      plMap.set(pk, pl);
    }

    const inCompanyScope =
      analysisScope.type === "company" || analysisScope.type === "plant" || analysisScope.type === "part";
    const showLines = analysisScope.type === "all" || analysisScope.type === "line";
    const showCompanies = showLines;
    const showPlants = inCompanyScope || tokens.length > 0;

    return {
      totalParts: allParts.length,
      lines: showLines
        ? [...lineMap.entries()]
            .map(([line, v]) => ({ line, companies: v.companies.size, parts: v.parts }))
            .filter((l) => match(l.line))
            .sort((a, b) => a.line.localeCompare(b.line))
        : [],
      companies: showCompanies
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
      parts: ctxParts
        .filter((p) =>
          match(`${p.company} ${p.customer} ${p.partNo} ${p.customerPartNo} ${p.line} ${p.description}`)
        )
        .sort((a, b) => a.customer.localeCompare(b.customer) || a.partNo.localeCompare(b.partNo)),
    };
  }, [scheduleRows, analysisScope, deferredScopeText]);

  const analysisScopeLabel = useMemo(() => {
    if (analysisScope.type === "line") return `All customers · ${analysisScope.line}`;
    if (analysisScope.type === "company") return `${analysisScope.company} · All plants & parts`;
    if (analysisScope.type === "plant") return `${analysisScope.customer} · All parts`;
    if (analysisScope.type === "part") return `${analysisScope.customer} · ${analysisScope.partNo}`;
    if (analysisScopeText.trim()) return `Filter: "${analysisScopeText.trim()}"`;
    return "All customers · All parts";
  }, [analysisScope, analysisScopeText]);

  // All Analysis tab metrics computed live from the scoped rows
  const analysisComputed = useMemo(() => {
    const tokens =
      analysisScope.type === "all"
        ? deferredScopeText.trim().toLowerCase().split(/\s+/).filter(Boolean)
        : [];

    const scopedRows = scheduleRows.filter((r) => {
      const customer = normCust(r.customerGroup || r.customer);
      const partNo = (r.partNo || "-").trim();
      const rawLine = (r.line || "").trim();
      const line = !rawLine || /^\d+$/.test(rawLine) ? "Uncategorized" : rawLine;

      if (analysisScope.type === "line") return line === analysisScope.line;
      if (analysisScope.type === "company") return getCompany(customer) === analysisScope.company;
      if (analysisScope.type === "plant") return customer === analysisScope.customer;
      if (analysisScope.type === "part") {
        return customer === analysisScope.customer && partNo === analysisScope.partNo;
      }
      if (tokens.length > 0) {
        const hay = `${r.customer} ${r.customerGroup} ${r.customerCode} ${r.partNo} ${r.customerPartNo} ${r.line} ${r.productDescription}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      }
      return true;
    });

    const getSched = (r: ScheduleRowItem, mk: string) =>
      mk ? Number(r.monthlySchedules?.[mk] || 0) : 0;
    const getCommit = (r: ScheduleRowItem, mk: string) => {
      if (!mk) return 0;
      const cm = r.monthlyCommitments || {};
      return Object.prototype.hasOwnProperty.call(cm, mk)
        ? Number(cm[mk] || 0)
        : Number(r.monthlySchedules?.[mk] || 0);
    };
    const getDisp = (r: ScheduleRowItem, mk: string) =>
      mk ? Number(r.monthlyDispatches?.[mk] || 0) : 0;

    // 1) Monthly Trend for scoped rows
    const monthlyTrend = analysisAvailableMonths.map((m) => {
      let demand = 0;
      let commitment = 0;
      let dispatched = 0;
      let hasData = false;
      for (const r of scopedRows) {
        const d = getSched(r, m);
        const c = getCommit(r, m);
        const p = getDisp(r, m);
        if (d || c || p) hasData = true;
        demand += d;
        commitment += c;
        dispatched += p;
      }
      return {
        month: m,
        label: formatShortMonth(m),
        demand,
        commitment,
        dispatched,
        fillRate: commitment > 0 ? Math.round((dispatched / commitment) * 1000) / 10 : null,
        hasData,
      };
    });

    // 2) Aggregate by customer + partNo for selectedMonth and compareMonthKey
    let totalDemand = 0;
    let totalCommitment = 0;
    let totalDispatched = 0;
    let grossShortfall = 0;
    let grossSurplus = 0;
    let partsShortfall = 0;
    let partsOnTarget = 0;
    let partsScheduled = 0;

    const partAgg = new Map<
      string,
      {
        customer: string;
        partNo: string;
        line: string;
        demand: number;
        commitment: number;
        dispatched: number;
        compareDemand: number;
      }
    >();

    for (const r of scopedRows) {
      const customer = normCust(r.customerGroup || r.customer);
      const partNo = (r.partNo || "-").trim();
      const line = (r.line || "-").trim() || "-";
      const pkey = `${customer}||${partNo}`;

      const dQty = getSched(r, selectedMonth);
      const cQty = getCommit(r, selectedMonth);
      const pQty = getDisp(r, selectedMonth);
      const cmpQty = compareMonthKey ? getSched(r, compareMonthKey) : 0;

      if (!partAgg.has(pkey)) {
        partAgg.set(pkey, {
          customer,
          partNo,
          line,
          demand: 0,
          commitment: 0,
          dispatched: 0,
          compareDemand: 0,
        });
      }
      const item = partAgg.get(pkey)!;
      item.demand += dQty;
      item.commitment += cQty;
      item.dispatched += pQty;
      item.compareDemand += cmpQty;
    }

    let totalCompareDemand = 0;
    let partsUp = 0;
    let partsDown = 0;
    let aboveCount = 0;
    let shortfallCount = 0;
    let metCount = 0;
    let chronicShortCount = 0;

    const custPerfMap = new Map<
      string,
      {
        customer: string;
        partsSet: Set<string>;
        demand: number;
        commitment: number;
        dispatched: number;
        shortfall: number;
      }
    >();

    const allParts: {
      customer: string;
      partNo: string;
      line: string;
      demand: number;
      commitment: number;
      dispatched: number;
      diff: number;
      achievementRate: number | null;
      compareDemand: number;
      compareDelta: number;
      shortMonths: number;
      activeMonths: number;
      isChronic: boolean;
      status: "shortfall" | "met" | "above" | "no_plan";
    }[] = [];

    const scopedForPair = new Map<string, ScheduleRowItem[]>();
    for (const r of scopedRows) {
      const customer = normCust(r.customerGroup || r.customer);
      const partNo = (r.partNo || "-").trim();
      const pkey = `${customer}||${partNo}`;
      if (!scopedForPair.has(pkey)) scopedForPair.set(pkey, []);
      scopedForPair.get(pkey)!.push(r);
    }

    for (const item of partAgg.values()) {
      totalDemand += item.demand;
      totalCommitment += item.commitment;
      totalDispatched += item.dispatched;
      totalCompareDemand += item.compareDemand;

      if (compareMonthKey) {
        if (item.demand > item.compareDemand) partsUp += 1;
        else if (item.demand < item.compareDemand) partsDown += 1;
      }

      const diff = item.dispatched - item.commitment;
      const ach =
        item.commitment > 0
          ? Math.round((item.dispatched / item.commitment) * 1000) / 10
          : null;

      if (item.commitment > 0) {
        partsScheduled += 1;
        if (ach !== null && ach >= targetPercent) partsOnTarget += 1;
        if (diff < 0) {
          grossShortfall += Math.abs(diff);
          partsShortfall += 1;
        } else if (diff > 0) {
          grossSurplus += diff;
        }
      }

      // Multi-month chronic shortfall streak across available sheet months
      const pkey = `${item.customer}||${item.partNo}`;
      const pairRows = scopedForPair.get(pkey) || [];
      let shortMonths = 0;
      let activeMonths = 0;
      for (const mk of analysisAvailableMonths) {
        let mComm = 0;
        let mDisp = 0;
        for (const pr of pairRows) {
          mComm += getCommit(pr, mk);
          mDisp += getDisp(pr, mk);
        }
        if (mComm > 0 && mk < currentMonthKey()) {
          activeMonths += 1;
          if (mDisp < mComm) shortMonths += 1;
        }
      }
      const isChronic = shortMonths >= 3;
      if (isChronic) chronicShortCount += 1;

      if (!custPerfMap.has(item.customer)) {
        custPerfMap.set(item.customer, {
          customer: item.customer,
          partsSet: new Set(),
          demand: 0,
          commitment: 0,
          dispatched: 0,
          shortfall: 0,
        });
      }
      const cPerf = custPerfMap.get(item.customer)!;
      cPerf.partsSet.add(item.partNo);
      cPerf.demand += item.demand;
      cPerf.commitment += item.commitment;
      cPerf.dispatched += item.dispatched;
      if (item.commitment > 0 && diff < 0) {
        cPerf.shortfall += diff;
      }

      if (item.demand === 0 && item.commitment === 0 && item.dispatched === 0) {
        continue;
      }

      const status: "shortfall" | "met" | "above" | "no_plan" =
        item.commitment <= 0
          ? "no_plan"
          : diff < 0
            ? "shortfall"
            : diff > 0
              ? "above"
              : "met";

      if (status === "above") aboveCount += 1;
      else if (status === "shortfall") shortfallCount += 1;
      else if (status === "met") metCount += 1;

      allParts.push({
        ...item,
        diff,
        achievementRate: ach,
        compareDelta: item.demand - item.compareDemand,
        shortMonths,
        activeMonths,
        isChronic,
        status,
      });
    }

    const totalCustComm = [...custPerfMap.values()].reduce((s, c) => s + c.commitment, 0);
    const customerConcentration = [...custPerfMap.values()]
      .filter((c) => c.commitment > 0 || c.dispatched > 0 || c.demand > 0)
      .map((c) => ({
        customer: c.customer,
        partsCount: c.partsSet.size,
        demand: c.demand,
        commitment: c.commitment,
        dispatched: c.dispatched,
        shortfall: c.shortfall,
        sharePct: totalCustComm > 0 ? Math.round((c.commitment / totalCustComm) * 1000) / 10 : null,
        fillRate: c.commitment > 0 ? Math.round((c.dispatched / c.commitment) * 1000) / 10 : null,
      }))
      .sort((a, b) => b.commitment - a.commitment);

    const momDiff = totalDemand - totalCompareDemand;
    const momPct = totalCompareDemand > 0 ? (momDiff / totalCompareDemand) * 100 : null;
    const fulfillmentRate =
      totalCommitment > 0 ? Math.round((totalDispatched / totalCommitment) * 1000) / 10 : null;

    return {
      monthlyTrend,
      summary: {
        totalDemand,
        totalCommitment,
        totalDispatched,
        fulfillmentRate,
        grossShortfall,
        grossSurplus,
        netDiff: totalDispatched - totalCommitment,
        partsShortfall,
        partsOnTarget,
        partsScheduled,
      },
      counts: {
        all: allParts.length,
        above: aboveCount,
        shortfall: shortfallCount,
        met: metCount,
        partsUp,
        partsDown,
        chronicShort: chronicShortCount,
        momDiff,
        momPct,
      },
      parts: allParts,
      customerConcentration,
    };
  }, [scheduleRows, analysisScope, deferredScopeText, analysisAvailableMonths, selectedMonth, compareMonthKey, targetPercent]);

  function pickScope(scope: AnalysisScope, text: string) {
    setAnalysisScope(scope);
    setAnalysisScopeText(text);
    setScopeDropdownOpen(false);
    setScopeActiveIdx(-1);
  }

    function toggleCmpSort(key: CmpSortKey) {
    if (cmpSortKey === key) {
      setCmpSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setCmpSortKey(key);
      const ascDefault =
        key === "customer" || key === "partNo" || key === "line" || key === "status" || key === "diff";
      setCmpSortDir(ascDefault ? "asc" : "desc");
    }
  }

  const filteredComparisonRows = useMemo(() => {
    const q = deferredCmpSearch.trim().toLowerCase();
    const statusOrder = { shortfall: 0, no_plan: 1, met: 2, above: 3 };
    const list = analysisComputed.parts.filter((r) => {
      if (cmpFilter === "increased" && r.status !== "above") return false;
      if (cmpFilter === "decreased" && r.status !== "shortfall") return false;
      if (cmpFilter === "unchanged" && r.status !== "met") return false;
      if (cmpFilter === "chronic" && !r.isChronic) return false;
      if (!q) return true;
      return (
        r.customer.toLowerCase().includes(q) ||
        r.partNo.toLowerCase().includes(q) ||
        r.line.toLowerCase().includes(q)
      );
    });

    const dir = cmpSortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (cmpSortKey === "customer") return a.customer.localeCompare(b.customer) * dir;
      if (cmpSortKey === "partNo") return a.partNo.localeCompare(b.partNo) * dir;
      if (cmpSortKey === "line") return a.line.localeCompare(b.line) * dir;
      if (cmpSortKey === "status") return (statusOrder[a.status] - statusOrder[b.status]) * dir;
      if (cmpSortKey === "achievementRate") {
        const av = a.achievementRate ?? -1;
        const bv = b.achievementRate ?? -1;
        return (av - bv) * dir;
      }
      return (a[cmpSortKey] - b[cmpSortKey]) * dir;
    });
  }, [analysisComputed.parts, deferredCmpSearch, cmpFilter, cmpSortKey, cmpSortDir]);

  const productLineSummary = useMemo(() => {
    const map = new Map<string, { line: string; commitment: number; dispatched: number; shortfall: number }>();
    for (const r of analysisComputed.parts) {
      const lineName = !r.line || r.line === "-" || /^\d+$/.test(r.line) ? "Uncategorized" : r.line;
      const cur = map.get(lineName) || { line: lineName, commitment: 0, dispatched: 0, shortfall: 0 };
      cur.commitment += r.commitment;
      cur.dispatched += r.dispatched;
      if (r.commitment > 0 && r.diff < 0) {
        cur.shortfall += r.diff;
      }
      map.set(lineName, cur);
    }
    const items = [...map.values()]
      .filter((x) => x.commitment > 0 || x.dispatched > 0)
      .map((x) => ({
        ...x,
        fillRate: x.commitment > 0 ? Math.round((x.dispatched / x.commitment) * 1000) / 10 : null,
      }));

    items.sort((a, b) => {
      const dir = lineSortDir === "asc" ? 1 : -1;
      if (lineSortKey === "line") return a.line.localeCompare(b.line) * dir;
      const av = a[lineSortKey] ?? -1;
      const bv = b[lineSortKey] ?? -1;
      return (Number(av) - Number(bv)) * dir;
    });

    const totalCommitment = items.reduce((s, x) => s + x.commitment, 0);
    const totalDispatched = items.reduce((s, x) => s + x.dispatched, 0);
    const totalShortfall = items.reduce((s, x) => s + x.shortfall, 0);
    const totalFillRate = totalCommitment > 0 ? Math.round((totalDispatched / totalCommitment) * 1000) / 10 : null;
    return { items, totalCommitment, totalDispatched, totalShortfall, totalFillRate };
  }, [analysisComputed.parts, lineSortKey, lineSortDir]);

  const companyLineMatrix = useMemo(() => {
    type MCell = { commitment: number; dispatched: number; shortfall: number };
    const blank = (): MCell => ({ commitment: 0, dispatched: 0, shortfall: 0 });
    const cells = new Map<string, MCell>();
    const rowTot = new Map<string, MCell>();
    const colTot = new Map<string, MCell>();
    const plantCells = new Map<string, MCell>(); // company||customer||line
    const plantTot = new Map<string, MCell>(); // company||customer
    const plantsByCompany = new Map<string, Set<string>>();
    const grand = blank();

    const addTo = (m: Map<string, MCell>, key: string, p: MCell) => {
      const cur = m.get(key) || blank();
      cur.commitment += p.commitment;
      cur.dispatched += p.dispatched;
      cur.shortfall += p.shortfall;
      m.set(key, cur);
    };

    for (const p of analysisComputed.parts) {
      if (p.commitment <= 0 && p.dispatched <= 0) continue;
      const company = getCompany(p.customer);
      const line = !p.line || p.line === "-" || /^\d+$/.test(p.line) ? "Uncategorized" : p.line;
      const item = {
        commitment: p.commitment,
        dispatched: p.dispatched,
        shortfall: p.commitment > 0 && p.diff < 0 ? p.diff : 0,
      };
      addTo(cells, `${company}||${line}`, item);
      addTo(rowTot, company, item);
      addTo(colTot, line, item);
      addTo(plantCells, `${company}||${p.customer}||${line}`, item);
      addTo(plantTot, `${company}||${p.customer}`, item);
      if (!plantsByCompany.has(company)) plantsByCompany.set(company, new Set());
      plantsByCompany.get(company)!.add(p.customer);
      grand.commitment += item.commitment;
      grand.dispatched += item.dispatched;
      grand.shortfall += item.shortfall;
    }

    const companies = [...rowTot.entries()]
      .sort((a, b) => b[1].commitment - a[1].commitment)
      .map(([k]) => k);
    const lines = [...colTot.entries()]
      .sort((a, b) => b[1].commitment - a[1].commitment)
      .map(([k]) => k);

    // Plants per company, biggest commitment first
    const companyPlants = new Map<string, string[]>();
    for (const [co, set] of plantsByCompany.entries()) {
      companyPlants.set(
        co,
        [...set].sort(
          (a, b) =>
            (plantTot.get(`${co}||${b}`)?.commitment ?? 0) - (plantTot.get(`${co}||${a}`)?.commitment ?? 0)
        )
      );
    }

    return { companies, lines, cells, rowTot, colTot, grand, plantCells, plantTot, companyPlants };
  }, [analysisComputed.parts]);

  function toggleCompany(co: string) {
    setExpandedCompanies((prev) => {
      const next = new Set(prev);
      if (next.has(co)) next.delete(co);
      else next.add(co);
      return next;
    });
  }

  function matrixTone(commitment: number, dispatched: number): string {
    if (commitment <= 0 && dispatched <= 0) return "text-slate-300";
    if (commitment <= 0) return "bg-sky-50 text-sky-700";
    const fill = (dispatched / commitment) * 100;
    if (fill >= targetPercent) return "bg-emerald-100 text-emerald-800";
    if (fill >= targetPercent - 10) return "bg-amber-100 text-amber-800";
    return "bg-red-100 text-red-800";
  }

  function renderMatrixValue(c: { commitment: number; dispatched: number; shortfall: number } | undefined) {
    if (!c || (c.commitment <= 0 && c.dispatched <= 0)) return <span>–</span>;
    if (c.commitment <= 0) {
      return (
        <>
          <div className="font-bold">No plan</div>
          <div className="text-[10px] font-normal opacity-80">{formatNumber(c.dispatched)} shipped</div>
        </>
      );
    }
    const fill = Math.round((c.dispatched / c.commitment) * 1000) / 10;
    if (matrixMetric === "shortfall") {
      return (
        <>
          <div className="font-bold">{c.shortfall < 0 ? formatNumber(c.shortfall) : "0"}</div>
          <div className="text-[10px] font-normal opacity-80">{fill.toFixed(1)}%</div>
        </>
      );
    }
    return (
      <>
        <div className="font-bold">{fill.toFixed(1)}%</div>
        <div className="text-[10px] font-normal opacity-80">
          {formatNumber(c.dispatched)} / {formatNumber(c.commitment)}
        </div>
      </>
    );
  }

  const companyMonthHeatmap = useMemo(() => {
    type HCell = { commitment: number; dispatched: number };
    const cells = new Map<string, HCell>(); // company||month
    const colTot = new Map<string, HCell>(); // month
    const ytd = new Map<string, HCell>(); // company
    const ytdTotal: HCell = { commitment: 0, dispatched: 0 };
    const out = {
      months: [] as string[],
      companies: [] as string[],
      cells,
      colTot,
      ytd,
      ytdTotal,
      fyLabel: "",
    };

    const sel = selectedMonth || analysisAvailableMonths[analysisAvailableMonths.length - 1] || "";
    if (!/^\d{4}-\d{2}$/.test(sel)) return out;

    // Indian financial year: April to March
    const [sy, sm] = sel.split("-").map(Number);
    const fyStartYear = sm >= 4 ? sy : sy - 1;
    const fyStart = `${fyStartYear}-04`;
    const fyEnd = `${fyStartYear + 1}-03`;
    out.fyLabel = `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)}`;

    const add = (m: Map<string, HCell>, key: string, c: number, d: number) => {
      const cur = m.get(key) || { commitment: 0, dispatched: 0 };
      cur.commitment += c;
      cur.dispatched += d;
      m.set(key, cur);
    };

    const companySet = new Set<string>();
    for (const r of scheduleRows) {
      const company = getCompany(normCust(r.customerGroup || r.customer));
      const sched = r.monthlySchedules || {};
      const commits = r.monthlyCommitments || {};
      const disps = r.monthlyDispatches || {};
      const keys = new Set([...Object.keys(sched), ...Object.keys(commits), ...Object.keys(disps)]);
      for (const mk of keys) {
        if (mk < fyStart || mk > fyEnd) continue;
        const c = Object.prototype.hasOwnProperty.call(commits, mk)
          ? Number(commits[mk] || 0)
          : Number(sched[mk] || 0);
        const d = Number(disps[mk] || 0);
        if (!c && !d) continue;
        companySet.add(company);
        add(cells, `${company}||${mk}`, c, d);
        add(colTot, mk, c, d);
      }
    }

    // Only months where something has actually been dispatched (skips future planned months)
    out.months = [...colTot.entries()]
      .filter(([, v]) => v.dispatched > 0)
      .map(([k]) => k)
      .sort();

    // FY year-to-date: from April up to the selected month
    const ytdMonths = out.months; // whole financial year
    for (const co of companySet) {
      for (const mk of ytdMonths) {
        const c = cells.get(`${co}||${mk}`);
        if (!c) continue;
        add(ytd, co, c.commitment, c.dispatched);
        ytdTotal.commitment += c.commitment;
        ytdTotal.dispatched += c.dispatched;
      }
    }

    out.companies = [...companySet]
      .filter((co) => out.months.some((mk) => cells.has(`${co}||${mk}`)))
      .sort((a, b) => (ytd.get(b)?.commitment ?? 0) - (ytd.get(a)?.commitment ?? 0));

    return out;
  }, [scheduleRows, selectedMonth, analysisAvailableMonths]);

  function toggleLineSort(key: "line" | "commitment" | "dispatched" | "fillRate" | "shortfall") {
    if (lineSortKey === key) {
      setLineSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setLineSortKey(key);
      setLineSortDir(key === "line" ? "asc" : "desc");
    }
  }

  const filteredRecordsRows = useMemo(() => {
    const q = recordsSearch.trim().toLowerCase();
    return scheduleRows.filter((r) => {
      const cname = (r.customerGroup || r.customer || "").trim();
      if (recordsCustomer !== "ALL" && cname !== recordsCustomer) return false;
      if (hideZeroActivity) {
        const hasAnyQty = [
          ...Object.values(r.monthlySchedules || {}),
          ...Object.values(r.monthlyCommitments || {}),
          ...Object.values(r.monthlyDispatches || {}),
        ].some((val) => Number(val || 0) !== 0);
        if (!hasAnyQty) return false;
      }
      if (!q) return true;
      return [
        r.serialNo,
        r.customer,
        r.customerGroup,
        r.customerCode,
        r.partNo,
        r.helper,
        r.customerPartNo,
        r.line,
        r.productDescription,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [scheduleRows, recordsSearch, recordsCustomer, hideZeroActivity]);

  async function saveRowQty(
    rowId: number,
    month: string,
    field: "commitment" | "dispatched",
    value: number,
    partNo: string
  ) {
    try {
      const payload = field === "commitment" ? { month, commitment: value } : { month, dispatched: value };
      const res = await updateScheduleRow(rowId, payload);
      setScheduleRows((prev) =>
        prev.map((r) =>
          r.id !== rowId
            ? r
            : {
                ...r,
                monthlyCommitments:
                  field === "commitment" ? { ...r.monthlyCommitments, [month]: res.commitment } : r.monthlyCommitments,
                monthlyDispatches:
                  field === "dispatched" ? { ...r.monthlyDispatches, [month]: res.dispatched } : r.monthlyDispatches,
              }
        )
      );
      if (res.changed) {
        setStatusMessage(`Updated ${field === "commitment" ? "commitment" : "dispatch"} for part ${partNo}`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not save change.");
      return;
    }
    // Refresh dashboard numbers without touching the rows you are editing
    try {
      const data = await fetchAnalytics({
        snapshotId: selectedSource,
        customer: selectedCustomer,
        month: selectedMonth || undefined,
        target: targetPercent,
      });
      setAnalytics(data);
    } catch {
      // ignore, the next refresh will catch up
    }
  }

  function openEditUser(u: PortalUserInfo) {
    setEditUser(u);
    setEditName(u.name || "");
    setEditRole(u.role === "admin" ? "admin" : "planner");
    setEditPassword("");
    setEditActive(u.isActive !== false);
  }

  async function saveEditUser() {
    if (!editUser) return;
    const payload: Parameters<typeof updateUser>[1] = {};
    if (editName.trim() !== (editUser.name || "")) payload.name = editName.trim();
    if (editRole !== editUser.role) payload.role = editRole;
    if (editPassword) payload.password = editPassword;
    if ((editUser.isActive !== false) !== editActive) payload.isActive = editActive;
    if (Object.keys(payload).length === 0) {
      setEditUser(null);
      return;
    }
    if (payload.password && payload.password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    setEditSaving(true);
    try {
      await updateUser(editUser.id, payload);
      setStatusMessage(`Updated user ${editUser.username}`);
      setEditUser(null);
      await loadAdminUsers();
      await loadAuditDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not update user.");
    } finally {
      setEditSaving(false);
    }
  }

  async function unlockUser(u: PortalUserInfo) {
    try {
      await updateUser(u.id, { unlock: true });
      setStatusMessage(`Unlocked ${u.username}`);
      await loadAdminUsers();
      await loadAuditDashboard();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not unlock user.");
    }
  }

  async function handleDeleteRow(rowId: number, partNo: string) {
    if (!window.confirm(`Delete schedule row for part "${partNo}"?`)) return;
    try {
      await deleteScheduleRow(rowId);
      setStatusMessage(`Deleted row for part ${partNo}.`);
      await refreshData();
      if (currentUser?.role === "admin") await loadAuditDashboard(currentUser);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not delete row.");
    }
  }

  function exportComparisonToCSV() {
    const headers = ["Customer", "Part No", "Line", "Customer schedule", "IFB Commitment", "Dispatched", "Difference", "Fill rate %", "Status"];
    const csv = [
      headers.join(","),
      ...filteredComparisonRows.map((r) => {
        const status = r.commitment <= 0 ? "No plan" : r.diff === 0 ? "Met" : r.diff > 0 ? "Above" : "Shortfall";
        return [
          `"${String(r.customer).replace(/"/g, '""')}"`,
          `"${String(r.partNo).replace(/"/g, '""')}"`,
          `"${String(r.line).replace(/"/g, '""')}"`,
          r.demand,
          r.commitment,
          r.dispatched,
          r.diff,
          r.achievementRate ?? "",
          status,
        ].join(",");
      }),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `IFB_Analysis_${selectedMonth || "export"}.csv`;
    postAuditEvent("EXPORT", "Exported analysis CSV", "export").catch(() => {});
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportRecordsToCSV() {
    const m1Key = selectedMonth || "2026-09";
    const m2Key = shiftMonthKey(m1Key, 1);
    const m3Key = shiftMonthKey(m1Key, 2);
    const headers = [
      "Sl No", "Customer", "Customer Code", "Part No", "Helper", "Customer Part No",
      "Line", "Description", formatShortMonth(m1Key), formatShortMonth(m2Key),
      formatShortMonth(m3Key), "IFB Commitment", "Dispatched", "Backlog",
    ];
    const csv = [
      headers.join(","),
      ...filteredRecordsRows.map((r) => {
        const q1 = Number(r.monthlySchedules?.[m1Key] || 0);
        const q2 = Number(r.monthlySchedules?.[m2Key] || 0);
        const q3 = Number(r.monthlySchedules?.[m3Key] || 0);
        const disp = Number(r.monthlyDispatches?.[m1Key] || 0);
        return [
          `"${String(r.serialNo).replace(/"/g, '""')}"`,
          `"${String(r.customer).replace(/"/g, '""')}"`,
          `"${String(r.customerCode).replace(/"/g, '""')}"`,
          `"${String(r.partNo).replace(/"/g, '""')}"`,
          `"${String(r.helper).replace(/"/g, '""')}"`,
          `"${String(r.customerPartNo).replace(/"/g, '""')}"`,
          `"${String(r.line).replace(/"/g, '""')}"`,
          `"${String(r.productDescription).replace(/"/g, '""')}"`,
          q1, q2, q3, Number(r.monthlyCommitments?.[m1Key] ?? q1), disp, q1 - disp,
        ].join(",");
      }),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `IFB_Records_${m1Key}.csv`;
    postAuditEvent("EXPORT", "Exported records CSV", "export").catch(() => {});
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportAuditLogsToCSV() {
    const headers = ["Time", "User", "Role", "Category", "Action", "Activity"];
    const csv = [
      headers.join(","),
      ...visibleAuditLogs.map((l) =>
        [
          `"${l.at ? new Date(l.at).toLocaleString("en-IN") : ""}"`,
          `"${String(l.username).replace(/"/g, '""')}"`,
          `"${String(l.role).replace(/"/g, '""')}"`,
          `"${String(l.category).replace(/"/g, '""')}"`,
          `"${String(l.action).replace(/"/g, '""')}"`,
          `"${String(l.summary).replace(/"/g, '""')}"`,
        ].join(",")
      ),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `IFB_Audit_Logs_${new Date().toISOString().slice(0, 10)}.csv`;
    postAuditEvent("EXPORT", "Exported audit logs CSV", "export").catch(() => {});
    a.click();
    URL.revokeObjectURL(url);
  }

  function renderTrendChart(
    points = analytics?.monthlyTrend || [],
    range: "6" | "12" | "all" = trendRange,
    showSummaryStrip = false
  ) {
    const byMonth = new Map(points.map((p) => [p.month, p]));
    let visiblePoints = points;
    if (range === "12") {
      visiblePoints = Array.from({ length: 12 }, (_, idx) => {
        const mk = shiftMonthKey(`${trendYear}-04`, idx);
        return (
          byMonth.get(mk) || {
            month: mk,
            label: formatShortMonth(mk),
            demand: 0,
            commitment: 0,
            dispatched: 0,
            fillRate: null,
            hasData: false,
          }
        );
      });
    } else if (range === "6") {
      const WINDOW = 6;
      const anchorMonth = trendAnchor ?? analytics?.selectedMonth;
      const anchorIdx = points.findIndex((p) => p.month === anchorMonth);
      if (anchorIdx < 0 || points.length <= WINDOW) {
        // default (or fewer than 6 months in the sheet): latest months, however many exist
        visiblePoints = points.slice(-WINDOW);
      } else {
        // chosen month becomes the 4th bar; near either end of the sheet the window stops at the first/last month
        const start = Math.min(Math.max(0, anchorIdx - 3), points.length - WINDOW);
        visiblePoints = points.slice(start, start + WINDOW);
      }
    }

    const rawMax = Math.max(1, ...visiblePoints.flatMap((p) => [p.demand, p.commitment, p.dispatched]));
    const step = 10 ** Math.floor(Math.log10(rawMax));
    const axisMax = Math.ceil(rawMax / step) * step;
    const axisMid = Math.round(axisMax / 2);
    const selectedPt = visiblePoints.find((p) => p.month === analytics?.selectedMonth);
    const colMin = range === "all" && visiblePoints.length > 12 ? 68 : 52;
    const chartMinWidth = Math.max(640, 56 + visiblePoints.length * (colMin + 6));

    return (
      <div>
        <div className="mb-3 flex flex-wrap gap-5 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <i className="bar-demand inline-block h-2.5 w-2.5 rounded-sm" />
            Customer schedule
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="bar-commit inline-block h-2.5 w-2.5 rounded-sm" />
            IFB commitment
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="bar-disp inline-block h-2.5 w-2.5 rounded-sm" />
            Dispatched
          </span>
        </div>

        <div className="overflow-x-auto pb-3" data-trend-scroll>
          <div className="relative flex items-stretch gap-3 pt-2" style={{ minWidth: chartMinWidth }}>
            {/* Y-Axis ticks */}
            <div className="sticky left-0 z-20 bg-white flex h-44 w-11 shrink-0 flex-col justify-between pb-1 text-right text-[11px] font-medium text-slate-400">
              <span>{formatAxisTick(axisMax)}</span>
              <span>{formatAxisTick(axisMid)}</span>
              <span>0</span>
            </div>

            {/* Plot area */}
            <div className="relative flex-1">
              <div className="pointer-events-none absolute inset-x-0 top-0 flex h-44 flex-col justify-between">
                <div className="border-t border-slate-100" />
                <div className="border-t border-slate-100" />
                <div className="border-t border-slate-200" />
              </div>

              <div
                className="relative grid gap-1.5"
                style={{ gridTemplateColumns: `repeat(${Math.max(1, visiblePoints.length)}, minmax(${colMin}px, 1fr))` }}
              >
                {visiblePoints.map((pt, idx) => {
                  const dPct = pt.demand > 0 ? Math.max(3, Math.min(100, (pt.demand / axisMax) * 100)) : 0;
                  const cPct = pt.commitment > 0 ? Math.max(3, Math.min(100, (pt.commitment / axisMax) * 100)) : 0;
                  const pPct = pt.dispatched > 0 ? Math.max(3, Math.min(100, (pt.dispatched / axisMax) * 100)) : 0;
                  const isSel = pt.month === analytics?.selectedMonth;
                  const fyStart = range === "all" && pt.month.slice(5) === "04";
                  const fill = pt.fillRate;
                  const pending = pt.hasData && pt.dispatched === 0 && pt.month >= currentMonthKey();
                  const chipClass = pending ? "bg-sky-100 text-sky-700" :
                    fill === null
                      ? "bg-slate-100 text-slate-400"
                      : fill >= targetPercent
                        ? "bg-emerald-100 text-emerald-700"
                        : fill >= targetPercent - 10
                          ? "bg-amber-100 text-amber-700"
                          : "bg-red-100 text-red-700";

                  const tooltipPos =
                    idx === 0
                      ? "left-0"
                      : idx === visiblePoints.length - 1
                        ? "right-0"
                        : "left-1/2 -translate-x-1/2";

                  return (
                    <button
                      key={pt.month}
                      type="button"
                      disabled={!pt.hasData}
                      data-trend-sel={isSel ? "true" : undefined}
                      onClick={() => pt.hasData && refreshData({ preferredMonth: pt.month })}
                      className={`group relative flex flex-col items-center rounded-lg px-1 pt-0 pb-2 text-center transition  ${
                        isSel
                          ? "bg-sky-50/90"
                          : pt.hasData
                            ? "hover:bg-slate-50 cursor-pointer"
                            : "cursor-default"
                      }`}
                    >
                      {pt.hasData && (
                        <div
                          className={`pointer-events-none absolute top-1 z-30 w-48 rounded-lg bg-slate-900/95 px-3 py-2 text-left text-[11px] text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 ${tooltipPos}`}
                        >
                          <div className="mb-1.5 flex items-center justify-between border-b border-slate-700 pb-1 font-bold">
                            <span>{formatShortMonth(pt.month)}</span>
                            <span className="text-emerald-300">
                              {pending ? "Planned" : fill !== null ? `${fill.toFixed(1)}%` : "–"}
                            </span>
                          </div>
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-slate-300">
                                <i className="bar-demand inline-block h-2 w-2 rounded-xs" />
                                Customer schedule
                              </span>
                              <span className="font-mono font-semibold">{formatNumber(pt.demand)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-slate-300">
                                <i className="bar-commit inline-block h-2 w-2 rounded-xs" />
                                IFB commitment
                              </span>
                              <span className="font-mono font-semibold">{formatNumber(pt.commitment)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-slate-300">
                                <i className="bar-disp inline-block h-2 w-2 rounded-xs" />
                                Dispatched
                              </span>
                              <span className="font-mono font-semibold">{formatNumber(pt.dispatched)}</span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 border-t border-slate-700 pt-1">
                              <span className="text-slate-300">Fill Rate</span>
                              <span className="font-mono font-bold text-emerald-300">
                                {pending ? "Planned" : fill !== null ? `${fill.toFixed(1)}%` : "–"}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}

                      {fyStart && idx > 0 && (
                        <span
                          aria-hidden
                          className="pointer-events-none absolute top-2 bottom-1 left-0 w-px bg-slate-300"
                        />
                      )}

                      <div className="flex h-44 items-end justify-center gap-1">
                        {pt.hasData && (
                          <>
                            <div className="bar-demand w-2.5 sm:w-3 rounded-t" style={{ height: `${dPct}%` }} />
                            <div className="bar-commit w-2.5 sm:w-3 rounded-t" style={{ height: `${cPct}%` }} />
                            {pending
                                ? <div className="w-2.5 sm:w-3 rounded-t border border-dashed border-emerald-400" style={{ height: `${cPct}%` }} />
                                : <div className="bar-disp w-2.5 sm:w-3 rounded-t" style={{ height: `${pPct}%` }} />
                            }
                          </>
                        )}
                      </div>
                      <span className={`mt-2 text-xs ${isSel ? "font-bold text-[#123b63]" : "font-medium text-slate-600"}`}>
                        {formatShortMonth(pt.month)}
                      </span>
                      <span className={`mt-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${chipClass}`}>
                        {pending ? "Planned" : fill !== null ? `${fill.toFixed(1)}%` : "–"}
                      </span>
                      {range === "all" && (fyStart || idx === 0) && (
                        <span className="mt-1.5 text-[9px] font-bold tracking-wide text-slate-400">
                          {fyLabelOf(fyStartOf(pt.month))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {showSummaryStrip && selectedPt && (
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
            <span className="font-bold text-[#123b63]">{formatShortMonth(selectedPt.month)}</span>
            <span>Customer schedule <strong className="text-slate-900">{formatNumber(selectedPt.demand)}</strong></span>
            <span>IFB commitment <strong className="text-slate-900">{formatNumber(selectedPt.commitment)}</strong></span>
            <span>Dispatched <strong className="text-slate-900">{formatNumber(selectedPt.dispatched)}</strong></span>
            <span>Fill rate <strong className="text-slate-900">{selectedPt.fillRate !== null ? `${selectedPt.fillRate.toFixed(1)}%` : "–"}</strong></span>
          </div>
        )}
      </div>
    );
  }

  const rate = analytics?.summary.fulfillmentRate ?? null;
  const isAboveTarget = rate !== null && rate >= targetPercent;
  const isPending = !!analytics && analytics.summary.totalDispatched === 0 && analytics.selectedMonth >= currentMonthKey();
  const isAnalysisPending = analysisComputed.summary.totalDispatched === 0 && selectedMonth >= currentMonthKey();
  const m1 = analytics?.selectedMonth || "2026-09";
  const m2 = shiftMonthKey(m1, 1);
  const m3 = shiftMonthKey(m1, 2);

  const auditScopeActive = auditScope.user !== null || auditScope.action !== null;

  const auditTokens = auditScopeActive
    ? []
    : auditSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const visibleAuditLogs = auditLogs.filter((l) => {
    if (inspectSession) {
      if (l.username !== inspectSession.username) return false;
      const t = l.at ? new Date(l.at).getTime() : 0;
      const start = new Date(inspectSession.signedInAt).getTime() - 2000;
      const end =
        inspectSession.status === "active"
          ? Infinity
          : new Date(inspectSession.lastActiveAt).getTime() + 5000;
      if (t < start || t > end) return false;
    }
    if (auditScope.user !== null && l.username !== auditScope.user) return false;
    if (auditScope.action !== null && l.action !== auditScope.action) return false;
    if (auditCategory !== "all" && l.category.toLowerCase() !== auditCategory) return false;
    if (auditTokens.length === 0) return true;
    const hay = `${l.username} ${l.role} ${l.category} ${l.action} ${humanizeAction(l.action)} ${l.summary}`.toLowerCase();
    return auditTokens.every((t) => hay.includes(t));
  });

  // Options for the Logs search dropdown
  const auditMenuData = useMemo(() => {
    const tokens = auditScopeActive
      ? []
      : auditSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const match = (h: string) => tokens.length === 0 || tokens.every((t) => h.toLowerCase().includes(t));

    // Users are listed for the chosen activity, activities for the chosen user
    const forUsers = auditScope.action !== null ? auditLogs.filter((l) => l.action === auditScope.action) : auditLogs;
    const forActions = auditScope.user !== null ? auditLogs.filter((l) => l.username === auditScope.user) : auditLogs;

    const userMap = new Map<string, { username: string; role: string; count: number }>();
    for (const l of forUsers) {
      const u = userMap.get(l.username) || { username: l.username, role: l.role, count: 0 };
      u.count += 1;
      userMap.set(l.username, u);
    }
    const actionMap = new Map<string, { action: string; category: string; count: number }>();
    for (const l of forActions) {
      const a = actionMap.get(l.action) || { action: l.action, category: l.category, count: 0 };
      a.count += 1;
      actionMap.set(l.action, a);
    }

    return {
      total: auditLogs.length,
      users: [...userMap.values()]
        .filter((u) => match(`${u.username} ${u.role}`))
        .sort((a, b) => b.count - a.count || a.username.localeCompare(b.username)),
      actions: [...actionMap.values()]
        .filter((a) => match(`${a.action} ${humanizeAction(a.action)} ${a.category}`))
        .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action)),
    };
  }, [auditLogs, auditScope, auditScopeActive, auditSearch]);

  function pickAuditScope(next: AuditScope) {
    setAuditScope(next);
    setAuditSearch(next.user === null && next.action === null ? "" : auditScopeText(next));
    setAuditDropdownOpen(false);
    setAuditActiveIdx(-1);
  }

    function downloadTemplate() {
    const now = new Date();
    const startKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const months = Array.from({ length: 6 }, (_, i) => shiftMonthKey(startKey, i));

    const esc = (v: string | number) => {
      const s = String(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const info = ["Sl No", "Customer", "Customer code", "PART No.", "Helper", "Customer Part No", "Line", "Description"];

    // Row 1: one month label over each 3-column group (same layout as the IFB sheet)
    const monthRow = [...info.map(() => ""), ...months.flatMap((mk) => [`${mk}-01`, "", ""])];

    // Row 2: column headers
    const headerRow = [
      ...info,
      ...months.flatMap((mk) => {
        const [y, m] = mk.split("-").map(Number);
        return ["Actual customer schedule", `${SHORT_MONTHS[m - 1]}'${String(y).slice(-2)} schedule`, "Dispatch QTY"];
      }),
    ];

    const example = (
      sl: number, cust: string, code: string, part: string,
      cpart: string, line: string, desc: string
    ) => [sl, cust, code, part, `${code}${part}`, cpart, line, desc, ...months.flatMap(() => [1000, 800, 0])];

    const rows = [
      monthRow,
      headerRow,
      example(1, "Example Customer, Plant1", "100001", "40000001", "AB123001", "Radiator", "Example radiator - delete this row"),
      example(2, "Example Customer, Plant2", "100002", "40000002", "AB123002", "IFB Blower", "Example blower - delete this row"),
    ];

    const csv = rows.map((r) => r.map(esc).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "IFB_Schedule_Template.csv";
    postAuditEvent("EXPORT", "Downloaded upload template", "export").catch(() => {});
    a.click();
    URL.revokeObjectURL(url);
  }

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (auditDropdownRef.current && !auditDropdownRef.current.contains(e.target as Node)) {
        setAuditDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  useEffect(() => {
    const root = auditDropdownRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLButtonElement>("[data-audit-menu] button").forEach((el, i) => {
      if (i === auditActiveIdx) {
        el.style.backgroundColor = "#bfdbfe";
        el.style.boxShadow = "inset 4px 0 0 #2563eb";
        el.style.fontWeight = "700";
        el.scrollIntoView({ block: "nearest" });
      } else {
        el.style.backgroundColor = "";
        el.style.boxShadow = "";
        el.style.fontWeight = "";
      }
    });
  }, [auditActiveIdx, auditDropdownOpen, auditMenuData]);

  // Keep the selected month in view when the trend chart is wider than its panel
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      document.querySelectorAll<HTMLElement>("[data-trend-scroll]").forEach((box) => {
        if (box.scrollWidth <= box.clientWidth + 1) return;
        const sel = box.querySelector<HTMLElement>("[data-trend-sel]");
        if (!sel) return;
        const b = box.getBoundingClientRect();
        const s = sel.getBoundingClientRect();
        box.scrollTo({
          left: box.scrollLeft + (s.left - b.left) - (b.width / 2 - s.width / 2),
          behavior: "smooth",
        });
      });
    });
    return () => cancelAnimationFrame(id);
  }, [selectedMonth, trendRange, activeTab, analysisAvailableMonths.length]);

  // Highlight the arrow-selected suggestion in the scope dropdown
  useEffect(() => {
    const root = scopeDropdownRef.current;
    if (!root) return;
    const items = root.querySelectorAll<HTMLButtonElement>("[data-scope-menu] button");
    items.forEach((el, i) => {
      if (i === scopeActiveIdx) {
        el.style.backgroundColor = "#bfdbfe";
        el.style.boxShadow = "inset 4px 0 0 #2563eb";
        el.style.fontWeight = "700";
        el.scrollIntoView({ block: "nearest" });
      } else {
        el.style.backgroundColor = "";
        el.style.boxShadow = "";
        el.style.fontWeight = "";
      }
    });
  }, [scopeActiveIdx, scopeDropdownOpen, scopeMenuData]);

    function resetAllFilters() {
    setRevisionsResetKey((k) => k + 1);
    setTargetPercent(80);
    // Analysis
    setAnalysisScope({ type: "all" });
    setAnalysisScopeText("");
    setScopeDropdownOpen(false);
    setScopeActiveIdx(-1);
    setCompareMode("PREV");
    setTrendRange("6");
    setCmpSearch("");
    setCmpFilter("all");
    setCmpSortKey("diff");
    setCmpSortDir("asc");
    setLineSortKey("fillRate");
    setLineSortDir("desc");
    setMatrixMetric("fill");
    setExpandedCompanies(new Set());
    // Records
    setRecordsSearch("");
    setRecordsCustomer("ALL");
    setShowAllColumns(false);
    setHideZeroActivity(false);
    // Upload
    setSelectedFile(null);
    setSnapshotDate(new Date().toISOString().slice(0, 10));
    setMergeMode("auto");
    if (fileInputRef.current) fileInputRef.current.value = "";
    // Users form
    setNewName("");
    setNewUsername("");
    setNewPassword("");
    setNewRole("planner");
    // Logs
    setAuditView("logs");
    setAuditCategory("all");
    setAuditScope({ user: null, action: null });
    setAuditDropdownOpen(false);
    setAuditActiveIdx(-1);
    setAuditSearch("");
    setInspectSession(null);
    // Data filters: latest sheet, all customers, default month, 80% target
    refreshData({
      preferredSource: "__ALL__",
      preferredCustomer: "ALL",
      preferredMonth: "",
      preferredTarget: 80,
      resetCustomer: true,
    });
    setStatusMessage("All filters reset to default");
    postAuditEvent("FILTER_CHANGE", "Reset all filters to default", "dashboard").catch(() => {});
  }

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    const onChange = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (t && t.tagName === "SELECT") (t as HTMLSelectElement).blur();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("change", onChange);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("change", onChange);
    };
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    if (!authReady) return;

    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      const el = e.target as HTMLElement | null;
      const tag = el?.tagName || "";
      const inputType = tag === "INPUT" ? (el as HTMLInputElement).type : "";
      const isTyping =
        tag === "TEXTAREA" ||
        !!el?.isContentEditable ||
        (tag === "INPUT" && !["checkbox", "radio", "button", "submit", "file"].includes(inputType));
      const isAdmin = String(currentUser?.role || "").toLowerCase() === "admin";

      // A focused dropdown shouldn't swallow shortcuts, and shortcut keys shouldn't change its value
      if (tag === "SELECT" && /^[certum0-9/?\[\]]$/i.test(e.key)) {
        e.preventDefault();
      }

      // Esc works everywhere, even while typing
      if (e.key === "Escape" && editUser && !showShortcuts) {
        if (!editSaving) setEditUser(null);
        return;
      }
      if (e.key === "Escape") {
        if (showShortcuts) {
          setShowShortcuts(false);
          return;
        }
        setScopeDropdownOpen(false);
        setAuditDropdownOpen(false);
        const kind = el?.getAttribute?.("data-shortcut-search");
        if (kind === "scope") {
          setAnalysisScope({ type: "all" });
          setAnalysisScopeText("");
        } else if (kind === "cmp") {
          setCmpSearch("");
        } else if (kind === "records") {
          setRecordsSearch("");
        } else if (kind === "audit") {
          setAuditSearch("");
          setAuditScope({ user: null, action: null });
        }
        if (isTyping) el?.blur();
        return;
      }

      if (isTyping) return;

      if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((p) => !p);
        return;
      }
      if (showShortcuts || editUser) return;

      // Digits: tabs (plain) and part filters (Shift, Analysis only)
      const digitMatch = /^Digit([1-9])$/.exec(e.code);
      if (digitMatch) {
        const n = Number(digitMatch[1]);
        if (e.shiftKey) {
          if (activeTab === "analysis" && n <= 5) {
            e.preventDefault();
            setCmpFilter((["all", "increased", "decreased", "unchanged", "chronic"] as const)[n - 1]);
          }
          return;
        }
        const tabOrder: TabKey[] = ["dashboard", "analysis", "revisions", "records", "upload", "users", "logs"];
        if (n <= 7) {
          const target = tabOrder[n - 1];
          if ((target === "users" || target === "logs") && !isAdmin) return;
          e.preventDefault();
          switchTab(target);
        }
        return;
      }

      // Month navigation
      if (e.key === "[" || e.key === "]") {
        const months = analysisAvailableMonths;
        const i = months.indexOf(selectedMonth);
        if (i < 0) return;
        const next = months[i + (e.key === "]" ? 1 : -1)];
        if (next) {
          e.preventDefault();
          refreshData({ preferredMonth: next });
        }
        return;
      }

      if (e.shiftKey) return;

      switch (e.key.toLowerCase()) {
        case "/": {
          const field = document.querySelector<HTMLInputElement>("[data-shortcut-search]");
          if (field) {
            e.preventDefault();
            field.focus();
            field.select?.();
          }
          break;
        }
        case "t": {
          const latest = latestDispatchMonth;
          if (latest && latest !== selectedMonth) refreshData({ preferredMonth: latest });
          break;
        }
        case "u":
          switchTab("upload");
          fileInputRef.current?.click();
          break;
        case "r":
          document.querySelector<HTMLButtonElement>("[data-refresh]")?.click();
          refreshData();
          if (activeTab === "logs") loadAuditDashboard();
          if (activeTab === "users") loadAdminUsers();
          break;
        case "e":
          if (activeTab === "revisions") document.querySelector<HTMLButtonElement>("[data-export]")?.click();
          if (activeTab === "analysis") exportComparisonToCSV();
          else if (activeTab === "records") exportRecordsToCSV();
          else if (activeTab === "logs" && isAdmin && auditView === "logs") exportAuditLogsToCSV();
          break;
        case "m":
          if (activeTab === "analysis") {
            setMatrixMetric((p) => (p === "fill" ? "shortfall" : "fill"));
          }
          break;
        case "c":
          resetAllFilters();
          break;
        default:
          break;
      }
    };

    keyHandlerRef.current = handler;
  });

  if (!authReady) return null;
  const navItems: { key: TabKey; icon: string; label: string }[] = [
    { key: "dashboard", icon: "📊", label: "Dashboard" },
    { key: "analysis", icon: "📈", label: "Analysis" },
    { key: "revisions", icon: "🔄", label: "Revisions" },
    { key: "records", icon: "📋", label: "Records" },
    { key: "upload", icon: "📤", label: "Upload" },
  ];
  if (currentUser?.role === "admin") {
    navItems.push(
      { key: "users", icon: "👥", label: "Users" },
      { key: "logs", icon: "🕒", label: "Logs" }
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f1f5f9] text-[#0f172a]">
      {/* TOP HEADER */}
      <header className="ifb-header">
        <div className="flex items-center gap-3.5">
          <div className="ifb-logo">IFB</div>
          <div>
            <h1 className="text-lg font-bold leading-tight">IFB Manufacturing Solutions</h1>
            <p className="text-xs text-slate-300">Real-Time Production, Delivery Schedule &amp; Performance Portal</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            <span>{loading ? "Syncing..." : "System Online | Connected"}</span>
          </div>
            <button
            type="button"
            title="Keyboard shortcuts (?)"
            onClick={() => setShowShortcuts(true)}
            className="rounded border border-white/20 bg-white/10 px-2.5 py-1 font-mono text-xs font-bold text-slate-100 hover:bg-white/20 cursor-pointer"
          >
            ?
          </button>
          <Clock />
          {currentUser && (
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 py-1 pr-1.5 pl-3 text-xs font-medium">
              <span>
                {currentUser.name} ({currentUser.username})
              </span>
              <button
                type="button"
                onClick={logoutPortal}
                className="rounded-full bg-[#e11d48] px-3 py-0.5 text-xs font-bold text-white hover:bg-[#be123c] cursor-pointer"
              >
                Logout
              </button>
            </div>
          )}
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        onChange={handleFileSelect}
        className="hidden"
      />
      {/* KEYBOARD SHORTCUTS CHEAT SHEET */}
      {showShortcuts && (
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setShowShortcuts(false)}
        >
          <div
            role="dialog"
            aria-label="Keyboard shortcuts"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-[#123b63]">Keyboard Shortcuts</h2>
                <p className="text-xs text-slate-500">
                  Shortcuts are paused while you are typing in a box or using a dropdown. Press Esc to leave it.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close shortcuts"
                onClick={() => setShowShortcuts(false)}
                className="rounded px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {SHORTCUT_GROUPS.map((g) => (
                <div key={g.title}>
                  <h3 className="mb-2 border-b border-slate-200 pb-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    {g.title}
                  </h3>
                  <ul className="space-y-1.5">
                    {g.items.map((it) => (
                      <li key={it.desc} className="flex items-center justify-between gap-3 text-xs">
                        <span className="text-slate-700">{it.desc}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {it.keys.map((k, i) => (
                            <span key={k} className="flex items-center gap-1">
                              {i > 0 && <span className="text-slate-400">+</span>}
                              <kbd className="min-w-6 rounded border border-slate-300 border-b-2 bg-slate-50 px-1.5 py-0.5 text-center font-mono text-[11px] font-semibold text-slate-800">
                                {k}
                              </kbd>
                            </span>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* EDIT USER MODAL */}
      {editUser && (
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => !editSaving && setEditUser(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              saveEditUser();
            }}
            className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 text-xs shadow-2xl"
          >
            <div>
              <h2 className="text-lg font-bold text-[#123b63]">Edit user</h2>
              <p className="text-slate-500">
                Username: <span className="font-mono font-semibold text-slate-700">{editUser.username}</span>
              </p>
            </div>

            {editUser.locked && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                <span>This account is locked after too many failed sign-ins.</span>
                <button
                  type="button"
                  onClick={async () => {
                    await unlockUser(editUser);
                    setEditUser(null);
                  }}
                  className="shrink-0 rounded border border-amber-300 bg-white px-2.5 py-1 font-semibold hover:bg-amber-100"
                >
                  Unlock
                </button>
              </div>
            )}

            <label className="flex flex-col gap-1 font-semibold">
              Full name
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="rounded border border-slate-300 px-2.5 py-2 font-normal focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1 font-semibold">
              Role
              <select
                value={editRole}
                disabled={editUser.id === currentUser?.id}
                onChange={(e) => setEditRole(e.target.value as "planner" | "admin")}
                className="rounded border border-slate-300 px-2.5 py-2 font-normal focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
              >
                <option value="planner">Planner</option>
                <option value="admin">Admin</option>
              </select>
              {editUser.id === currentUser?.id && (
                <span className="font-normal text-slate-400">You cannot change your own role.</span>
              )}
            </label>

            <label className="flex flex-col gap-1 font-semibold">
              New password
              <input
                type="password"
                autoComplete="new-password"
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="Leave blank to keep the current password"
                className="rounded border border-slate-300 px-2.5 py-2 font-normal focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
              />
              <span className="font-normal text-slate-400">
                Min 6 characters. Resetting signs the user out of their other sessions.
              </span>
            </label>

            <label
              className={`flex items-center gap-2 font-semibold ${editUser.id === currentUser?.id ? "opacity-50" : "cursor-pointer"}`}
            >
              <input
                type="checkbox"
                checked={editActive}
                disabled={editUser.id === currentUser?.id}
                onChange={(e) => setEditActive(e.target.checked)}
              />
              Account active (can sign in)
            </label>
            {!editActive && (
              <p className="rounded bg-slate-100 px-3 py-2 text-slate-600">
                Saving will disable this account and sign the user out immediately.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditUser(null)}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 font-semibold hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="rounded-md bg-[#123b63] px-4 py-2 font-semibold text-white hover:bg-[#0c2844] disabled:opacity-60"
              >
                {editSaving ? "Saving..." : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SIDEBAR + MAIN SHELL */}
      <div className="ifb-shell">
        <aside className="ifb-sidebar">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              title={item.label}
              onClick={() => switchTab(item.key)}
              className={`ifb-nav-btn ${activeTab === item.key ? "active" : ""}`}
            >
              <span className="ifb-nav-icon">{item.icon}</span>
              <span className="ifb-nav-label">{item.label}</span>
            </button>
          ))}
        </aside>

        <main className="ifb-main space-y-5">
          {(statusMessage || error) && (
            <div className="fixed top-3 right-4 z-[200] flex flex-col gap-2">
              {statusMessage && (
                <div
                  role="status"
                  className="flex items-center gap-2.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-xl"
                >
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-sm bg-white text-[11px] font-black text-emerald-700">
                    ✓
                  </span>
                  <span>{statusMessage}</span>
                  <button
                    type="button"
                    aria-label="Close notification"
                    onClick={() => setStatusMessage("")}
                    className="ml-2 rounded px-1 text-white/80 hover:bg-white/15 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              )}
              {error && (
                <div
                  role="alert"
                  className="flex items-center gap-2.5 rounded-lg bg-red-600 px-4 py-2.5 text-xs font-bold text-white shadow-xl"
                >
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-sm bg-white text-[11px] font-black text-red-700">
                    !
                  </span>
                  <span>{error}</span>
                  <button
                    type="button"
                    aria-label="Close error"
                    onClick={() => setError("")}
                    className="ml-2 rounded px-1 text-white/80 hover:bg-white/15 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          )}

          {/* TAB 1: DASHBOARD */}
          {activeTab === "dashboard" && (
            <>
              <div className="ifb-panel flex flex-wrap items-center justify-between gap-4 py-3">
                <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-600">
                  <label className="flex items-center gap-2">
                    Customer:
                    <select
                      value={selectedCustomer}
                      onChange={(e) => refreshData({ preferredCustomer: e.target.value })}
                      className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                    >
                      <option value="ALL">All Customers (Consolidated)</option>
                      {(analytics?.customers || []).map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>

                  <label className="flex items-center gap-2">
                    Sheet:
                    <select
                      value={selectedSource}
                      onChange={(e) => refreshData({ preferredSource: e.target.value, resetCustomer: true })}
                      className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                    >
                      <option value="__ALL__">Latest Uploaded Sheet</option>
                      {snapshots.map((s) => (
                        <option key={s.snapshotId} value={s.snapshotId}>
                          {s.filename} ({s.snapshotDate})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex items-center gap-2">
                    Year:
                    <select
                      value={selectedYear}
                      onChange={(e) => {
                        const y = e.target.value;
                        setSelectedYear(y);
                        const match = (analytics?.availableMonths || []).filter((m) => fyStartOf(m) === y);
                        const withData = match.filter((m) => dispatchMonths.includes(m));
                        const pool = withData.length ? withData : match;
                        if (pool.length) refreshData({ preferredMonth: pool[pool.length - 1] });
                      }}
                      className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                    >
                      {availableFYs.length ? (
                        availableFYs.map((y) => <option key={y} value={y}>{fyLabelOf(y)}</option>)
                      ) : (
                        <option value="2026">FY 2026-27</option>
                      )}
                    </select>
                  </label>

                  <label className="flex items-center gap-2">
                    Month:
                    <select
                      value={selectedMonth}
                      onChange={(e) => refreshData({ preferredMonth: e.target.value })}
                      className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                    >
                      {monthsForYear.length ? (
                        monthsForYear.map((m) => (
                          <option key={m} value={m}>{MONTH_NAMES[Number(m.slice(5, 7)) - 1] || m}</option>
                        ))
                      ) : (
                        <option value="">No Month</option>
                      )}
                    </select>
                  </label>

                  <label className="flex items-center gap-1.5">
                    Target:
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={targetPercent}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (v >= 1 && v <= 100) {
                          setTargetPercent(v);
                          
                        }
                      }}
                      className="w-14 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                    />
                    <span>%</span>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => switchTab("upload")}
                  className="rounded-md bg-[#123b63] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0c2844]"
                >
                  + Upload Schedule
                </button>
              </div>

              <div>
                <h2 className="text-lg font-bold text-[#123b63]">
                  {selectedCustomer === "ALL" ? "All customers" : selectedCustomer} · {formatShortMonth(selectedMonth)}
                </h2>
                <p className="text-xs text-slate-500">
                  Sheet: {selectedSource === "__ALL__" ? "Latest Uploaded Sheet" : snapshots.find((s) => s.snapshotId === selectedSource)?.filename || selectedSource}
                </p>
              </div>

              {/* Schedule Trio */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="ifb-panel">
                  <div className="text-[11px] font-bold uppercase text-slate-500">PREVIOUS · {scheduleTrio.prevLabel || "–"}</div>
                  <div className="mt-1 text-3xl font-extrabold tabular-nums">{scheduleTrio.prevVal !== null ? formatNumber(scheduleTrio.prevVal) : "–"}</div>
                  <div className={`mt-1 text-xs font-semibold ${deltaToneClass(scheduleTrio.prevDelta)}`}>{scheduleTrio.prevDelta}</div>
                </div>
                <div className="ifb-panel border-t-4 border-t-sky-600">
                  <div className="text-[11px] font-bold uppercase text-slate-500">SELECTED · {scheduleTrio.selLabel || "–"}</div>
                  <div className="mt-1 text-3xl font-extrabold text-sky-700 tabular-nums">{scheduleTrio.selVal !== null ? formatNumber(scheduleTrio.selVal) : "–"}</div>
                  <div className={`mt-1 text-xs font-semibold ${deltaToneClass(scheduleTrio.selDelta)}`}>{scheduleTrio.selDelta}</div>
                </div>
                <div className="ifb-panel">
                  <div className="text-[11px] font-bold uppercase text-slate-500">UPCOMING · {scheduleTrio.nextLabel || "–"}</div>
                  <div className="mt-1 text-3xl font-extrabold tabular-nums">{scheduleTrio.nextVal !== null ? formatNumber(scheduleTrio.nextVal) : "–"}</div>
                  <div className={`mt-1 text-xs font-semibold ${deltaToneClass(scheduleTrio.nextDelta)}`}>{scheduleTrio.nextDelta}</div>
                </div>
              </div>

              {/* 3 KPI Cards */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="ifb-panel border-t-4 border-t-[#123b63] flex items-start gap-3.5">
                  <span className="rounded bg-slate-100 p-2 text-xl">🚚</span>
                  <div>
                    <div className="text-[11px] font-bold uppercase text-slate-500">DISPATCHED</div>
                    <div className="text-2xl font-extrabold text-[#123b63] tabular-nums">{formatNumber(analytics?.summary.totalDispatched)}</div>
                    <div className="text-xs text-slate-500">
                      of {formatNumber(analytics?.summary.totalCommitment)} committed · Plan cov{" "}
                      <strong className="text-slate-700">
                        {dashboardExtras.planCoveragePct !== null ? `${dashboardExtras.planCoveragePct.toFixed(1)}%` : "–"}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="ifb-panel border-t-4 border-t-emerald-600 flex items-start gap-3.5">
                  <span className="rounded bg-slate-100 p-2 text-xl">✅</span>
                  <div className="flex-1">
                    <div className="text-[11px] font-bold uppercase text-slate-500">FILL RATE</div>
                    <div className={`text-2xl font-extrabold tabular-nums ${isPending ? "text-slate-500" : isAboveTarget ? "text-emerald-600" : "text-red-600"}`}>
                      {isPending ? "Not started" : rate !== null ? `${rate.toFixed(1)}%` : "–"}
                    </div>
                    <div className="mt-1.5 h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${isAboveTarget ? "bg-emerald-500" : "bg-red-500"}`}
                        style={{ width: `${Math.min(100, Math.max(0, rate ?? 0))}%` }}
                      />
                    </div>
                    <div className="mt-1 text-xs text-slate-500">Target {targetPercent}% · {isPending ? "No dispatch yet" : isAboveTarget ? "On target" : "Below target"}</div>
                  </div>
                </div>

                <div className="ifb-panel border-t-4 border-t-violet-600 flex items-start gap-3.5">
                  <span className="rounded bg-slate-100 p-2 text-xl">⚠️</span>
                  <div>
                    <div className="text-[11px] font-bold uppercase text-slate-500">SHORTFALL</div>
                    <div className="text-2xl font-extrabold text-violet-700 tabular-nums">
                      {isPending ? "–" : (analytics?.summary.grossShortfall || 0) > 0 ? `-${formatNumber(analytics?.summary.grossShortfall)}` : "0"}
                    </div>
                    <div className="text-xs text-slate-500">
                      {isPending ? 0 : analytics?.summary.partsShortfall || 0} parts short · {formatNumber(analytics?.summary.grossSurplus || 0)} above plan
                    </div>
                    {!isPending && (
                      <div className="mt-0.5 text-[11px] font-medium text-amber-700">
                        {dashboardExtras.zeroDispatchCount} committed parts with 0 dispatch ({formatNumber(dashboardExtras.zeroDispatchQty)} units)
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* 6-Month Trend */}
              <div className="ifb-panel">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h3 className="text-base font-bold">6-Month Trend</h3>
                    <p className="text-xs text-slate-500">Shows 6 months around the selected month. Click a month to select it and centre the chart on it. The chip is dispatched ÷ commitment.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => switchTab("analysis")}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50"
                  >
                    Open Analysis →
                  </button>
                </div>
                {renderTrendChart(undefined, "6")}
              </div>

              {/* Company × Month Fill Heatmap */}
              <div className="ifb-panel">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold">Company Fill Rate by Month</h3>
                    <p className="text-xs text-slate-500">
                      {companyMonthHeatmap.fyLabel || "Financial year"} (April to March), showing only the months present in the selected sheet. FY YTD is total dispatched ÷ total committed across those months. Change the Year at the top to view another financial year. Small arrows show the change vs the previous month.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                    <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-200" /> ≥ {targetPercent}%</span>
                    <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-200" /> within 10 pts</span>
                    <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-red-200" /> below</span>
                    <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-sky-100" /> shipped, no plan</span>
                  </div>
                </div>

                {companyMonthHeatmap.months.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-xs text-slate-500">
                    No dispatch data found for this financial year yet.
                  </div>
                ) : (
                  <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-200">
                    <table className="w-full border-separate border-spacing-0 text-center text-xs">
                      <thead>
                        <tr className="text-[11px] uppercase text-slate-500">
                          <th className="sticky top-0 left-0 z-30 border-b border-slate-200 bg-slate-50 px-3 py-2.5 text-left">
                            Company
                          </th>
                          {companyMonthHeatmap.months.map((mk) => (
                            <th
                              key={mk}
                              onClick={() => mk !== selectedMonth && refreshData({ preferredMonth: mk })}
                              title={`Switch dashboard to ${formatShortMonth(mk)}`}
                              className={`sticky top-0 z-20 cursor-pointer whitespace-nowrap border-b px-3 py-2.5 hover:text-slate-900 ${
                                mk === selectedMonth
                                  ? "border-b-2 border-sky-600 bg-sky-50 font-bold text-[#123b63]"
                                  : "border-slate-200 bg-slate-50"
                              }`}
                            >
                              {formatShortMonth(mk)}
                            </th>
                          ))}
                          <th className="sticky top-0 z-20 whitespace-nowrap border-b border-l border-slate-200 bg-slate-100 px-3 py-2.5">
                            FY YTD
                            <div className="text-[9px] font-medium normal-case text-slate-400">
                              {formatShortMonth(companyMonthHeatmap.months[0])}–{formatShortMonth(companyMonthHeatmap.months[companyMonthHeatmap.months.length - 1])}
                            </div>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {companyMonthHeatmap.companies.map((co) => {
                          const y = companyMonthHeatmap.ytd.get(co);
                          const isMine = selectedCustomer !== "ALL" && getCompany(selectedCustomer) === co;
                          return (
                            <tr key={co}>
                              <td
                                className={`sticky left-0 z-10 whitespace-nowrap border-b border-slate-100 px-3 py-2 text-left font-bold text-slate-900 ${
                                  isMine ? "bg-sky-50" : "bg-white"
                                }`}
                              >
                                {co}
                              </td>
                              {companyMonthHeatmap.months.map((mk, idx) => {
                                const c = companyMonthHeatmap.cells.get(`${co}||${mk}`);
                                const fill = c && c.commitment > 0 ? (c.dispatched / c.commitment) * 100 : null;
                                const prevCell = idx > 0 ? companyMonthHeatmap.cells.get(`${co}||${companyMonthHeatmap.months[idx - 1]}`) : undefined;
                                const prevFill = prevCell && prevCell.commitment > 0 ? (prevCell.dispatched / prevCell.commitment) * 100 : null;
                                const delta = fill !== null && prevFill !== null ? fill - prevFill : null;
                                return (
                                  <td
                                    key={mk}
                                    title={
                                      c
                                        ? `${co} · ${formatShortMonth(mk)}\nIFB commitment ${formatNumber(c.commitment)}\nDispatched ${formatNumber(c.dispatched)}`
                                        : ""
                                    }
                                    className={`border-b border-l border-white px-3 py-2 ${matrixTone(c?.commitment ?? 0, c?.dispatched ?? 0)} ${
                                      mk === selectedMonth ? "ring-2 ring-inset ring-sky-500/60" : ""
                                    }`}
                                  >
                                    {!c ? (
                                      <span>–</span>
                                    ) : c.commitment <= 0 ? (
                                      <div className="font-bold">No plan</div>
                                    ) : (
                                      <>
                                        <div className="font-bold">{fill!.toFixed(1)}%</div>
                                        {delta !== null && Math.abs(delta) >= 0.05 && (
                                          <div className={`text-[10px] font-semibold ${delta > 0 ? "text-emerald-700" : "text-red-700"}`}>
                                            {delta > 0 ? "▲" : "▼"} {Math.abs(delta).toFixed(1)}
                                          </div>
                                        )}
                                      </>
                                    )}
                                  </td>
                                );
                              })}
                              <td
                                title={y ? `IFB commitment ${formatNumber(y.commitment)}\nDispatched ${formatNumber(y.dispatched)}` : ""}
                                className={`border-b border-l border-slate-200 px-3 py-2 font-bold ${matrixTone(y?.commitment ?? 0, y?.dispatched ?? 0)}`}
                              >
                                {y && y.commitment > 0 ? `${((y.dispatched / y.commitment) * 100).toFixed(1)}%` : "–"}
                              </td>
                            </tr>
                          );
                        })}

                        <tr className="font-bold">
                          <td className="sticky left-0 z-10 border-t border-slate-200 bg-slate-100 px-3 py-2 text-left">All companies</td>
                          {companyMonthHeatmap.months.map((mk) => {
                            const t = companyMonthHeatmap.colTot.get(mk);
                            return (
                              <td
                                key={mk}
                                className={`border-t border-l border-white px-3 py-2 ${matrixTone(t?.commitment ?? 0, t?.dispatched ?? 0)}`}
                              >
                                {t && t.commitment > 0 ? `${((t.dispatched / t.commitment) * 100).toFixed(1)}%` : "–"}
                              </td>
                            );
                          })}
                          <td
                            className={`border-t border-l border-slate-200 px-3 py-2 ${matrixTone(
                              companyMonthHeatmap.ytdTotal.commitment,
                              companyMonthHeatmap.ytdTotal.dispatched
                            )}`}
                          >
                            {companyMonthHeatmap.ytdTotal.commitment > 0
                              ? `${((companyMonthHeatmap.ytdTotal.dispatched / companyMonthHeatmap.ytdTotal.commitment) * 100).toFixed(1)}%`
                              : "–"}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Top Shortfall Parts */}
              <div className="ifb-panel">
                <h3 className="text-base font-bold">Top Shortfall Parts</h3>
                <p className="mb-3 text-xs text-slate-500">
                  Showing {Math.min(5, topShortfallParts.length)} of {topShortfallParts.length} short parts · {formatShortMonth(selectedMonth)}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="py-2 pr-3">Part No.</th>
                        <th className="py-2 pr-3">Customer</th>
                        <th className="py-2 pr-3 text-right">IFB commitment</th>
                        <th className="py-2 pr-3 text-right">Dispatched</th>
                        <th className="py-2 pr-3 text-right">Short</th>
                        <th className="py-2">Fill Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {topShortfallParts.slice(0, 5).map((r) => (
                        <tr key={`${r.customer}-${r.partNo}`} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2 pr-3"><span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono">{r.partNo}</span></td>
                          <td className="py-2 pr-3 font-medium">{r.customer}</td>
                          <td className="py-2 pr-3 text-right">{formatNumber(r.commitment)}</td>
                          <td className="py-2 pr-3 text-right">{formatNumber(r.dispatched)}</td>
                          <td className="py-2 pr-3 text-right font-bold text-red-600">{formatNumber(r.diff)}</td>
                          <td className="py-2 font-semibold">{r.achievementRate !== null ? `${r.achievementRate.toFixed(1)}%` : "–"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {/* TAB 2: SCHEDULE ANALYSIS & COMPARISON */}
          {activeTab === "analysis" && (
            <>
              <div className="ifb-panel grid grid-cols-1 gap-4 md:grid-cols-5">
                <label className="flex flex-col gap-1 text-xs font-bold">
                  Sheet:
                  <select
                    value={selectedSource}
                    onChange={(e) => {
                      setAnalysisScope({ type: "all" });
                      setAnalysisScopeText("");
                      setCompareMode("PREV");
                      refreshData({ preferredSource: e.target.value, resetCustomer: true });
                    }}
                    className="rounded-md border border-slate-300 px-2.5 py-2 font-semibold transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                  >
                    <option value="__ALL__">Latest Uploaded Sheet</option>
                    {snapshots.map((s) => (
                      <option key={s.snapshotId} value={s.snapshotId}>{s.snapshotDate} · {s.filename}</option>
                    ))}
                  </select>
                </label>

                <div ref={scopeDropdownRef} className="relative flex flex-col gap-1 text-xs font-bold md:col-span-2">
                  <span>Customer / Part / Line:</span>
                  <div className="relative">
                    <input
                      type="text"
                      value={analysisScopeText}
                      onFocus={(e) => {
                        setScopeDropdownOpen(true);
                        setScopeActiveIdx(-1);
                        if (analysisScope.type !== "all") e.currentTarget.select();
                      }}
                      onMouseUp={(e) => {
                        if (analysisScope.type !== "all") e.preventDefault();
                      }}
                      onClick={() => setScopeDropdownOpen(true)}
                      onChange={(e) => {
                        setAnalysisScope({ type: "all" });
                        setAnalysisScopeText(e.target.value);
                        setScopeDropdownOpen(true);
                        setScopeActiveIdx(-1);
                      }}
                      onKeyDown={(e) => {
                        const root = scopeDropdownRef.current;
                        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                          e.preventDefault();
                          const down = e.key === "ArrowDown";
                          if (!scopeDropdownOpen) {
                            setScopeDropdownOpen(true);
                            setScopeActiveIdx(0);
                            return;
                          }
                          const count = root?.querySelectorAll("[data-scope-menu] button").length ?? 0;
                          if (count === 0) return;
                          setScopeActiveIdx((i) => (down ? Math.min(i + 1, count - 1) : Math.max(i - 1, 0)));
                        } else if (e.key === "Enter" && scopeDropdownOpen && scopeActiveIdx >= 0) {
                          const btn = root?.querySelectorAll<HTMLButtonElement>("[data-scope-menu] button")[scopeActiveIdx];
                          if (btn) {
                            e.preventDefault();
                            btn.click();
                          }
                        }
                      }}
                      data-shortcut-search="scope"
                      placeholder="All customers & parts — type company, part, or line (e.g. blower)..."
                      className="w-full rounded-md border border-slate-300 py-2 pr-8 pl-2.5 font-normal transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                    />
                    {(analysisScopeText || analysisScope.type !== "all") && (
                      <button
                        type="button"
                        title="Clear filter"
                        onClick={() => {
                          setAnalysisScope({ type: "all" });
                          setAnalysisScopeText("");
                          setScopeDropdownOpen(false);
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  {scopeDropdownOpen && (
                    <div
                      data-scope-menu
                      className="absolute top-full left-0 right-0 z-50 mt-1 max-h-80 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl"
                    >
                      <div className="border-b border-slate-100 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        {analysisScope.type === "all" ? "RESET / ALL" : "BACK"}
                      </div>
                      <button
                        type="button"
                        onClick={() => pickScope({ type: "all" }, "")}
                        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                      >
                        <span>{analysisScope.type === "all" ? "All Companies & All Parts" : "← All Companies & All Parts"}</span>
                        <span className="text-[11px] text-slate-400">{scopeMenuData.totalParts} parts</span>
                      </button>
                      {analysisScope.type === "company" && (
                        <div className="bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700">
                          ✓ All {analysisScope.company} plants &amp; parts
                        </div>
                      )}
                      {(analysisScope.type === "plant" || analysisScope.type === "part") && (
                        <button
                          type="button"
                          onClick={() =>
                            pickScope(
                              { type: "company", company: analysisScope.company, label: analysisScope.company },
                              analysisScope.company
                            )
                          }
                          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                        >
                          <span>← All {analysisScope.company} plants &amp; parts</span>
                        </button>
                      )}

                      {analysisScope.type === "part" && (
                        <button
                          type="button"
                          onClick={() =>
                            pickScope(
                              {
                                type: "plant",
                                company: analysisScope.company,
                                customer: analysisScope.customer,
                                label: analysisScope.customer,
                              },
                              analysisScope.customer
                            )
                          }
                          className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                        >
                          <span>← All parts of {analysisScope.customer}</span>
                        </button>
                      )}

                      {scopeMenuData.lines.length > 0 && (
                        <>
                          <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            PRODUCT LINES (ALL COMPANIES)
                          </div>
                          {scopeMenuData.lines.map((ln) => (
                            <button
                              key={ln.line}
                              type="button"
                              onClick={() =>
                                pickScope(
                                  { type: "line", line: ln.line, label: `All companies · ${ln.line}` },
                                  `All companies · ${ln.line}`
                                )
                              }
                              className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                            >
                              <span>
                                {analysisScope.type === "line" && analysisScope.line === ln.line ? "✓ " : ""}
                                All companies · {ln.line}
                              </span>
                              <span className="text-[11px] text-slate-400">
                                {ln.companies} companies · {ln.parts} parts
                              </span>
                            </button>
                          ))}
                        </>
                      )}

                      {scopeMenuData.companies.length > 0 && (
                        <>
                          <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            COMPANIES
                          </div>
                          {scopeMenuData.companies.map((c) => (
                            <button
                              key={c.company}
                              type="button"
                              onClick={() => pickScope({ type: "company", company: c.company, label: c.company }, c.company)}
                              className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                            >
                              <span>{c.company}</span>
                              <span className="text-[11px] text-slate-400">
                                {c.plants} {c.plants === 1 ? "plant" : "plants"} · {c.parts} parts
                              </span>
                            </button>
                          ))}
                        </>
                      )}

                      {scopeMenuData.plants.length > 0 && (
                        <>
                          <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            {analysisScope.type === "all" || analysisScope.type === "line"
                              ? "PLANTS"
                              : `PLANTS OF ${analysisScope.company.toUpperCase()}`}
                          </div>
                          {scopeMenuData.plants.map((pl) => {
                            const isCurrent =
                              (analysisScope.type === "plant" || analysisScope.type === "part") &&
                              analysisScope.customer === pl.customer;
                            return (
                              <button
                                key={`${pl.company}-${pl.customer}`}
                                type="button"
                                onClick={() =>
                                  pickScope(
                                    { type: "plant", company: pl.company, customer: pl.customer, label: pl.customer },
                                    pl.customer
                                  )
                                }
                                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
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

                      {scopeMenuData.parts.length > 0 && (
                        <>
                          <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            {analysisScope.type === "company" || analysisScope.type === "plant" || analysisScope.type === "part"
                              ? `PARTS OF ${analysisScope.company.toUpperCase()} (${scopeMenuData.parts.length})`
                              : `PARTS (${scopeMenuData.parts.length})`}
                          </div>
                          {scopeMenuData.parts.slice(0, 60).map((p) => {
                            const isCurrent =
                              analysisScope.type === "part" &&
                              analysisScope.customer === p.customer &&
                              analysisScope.partNo === p.partNo;
                            return (
                              <button
                                key={`${p.customer}-${p.partNo}`}
                                type="button"
                                onClick={() =>
                                  pickScope(
                                    {
                                      type: "part",
                                      company: p.company,
                                      customer: p.customer,
                                      partNo: p.partNo,
                                      line: p.line,
                                      label: `${p.customer} · ${p.partNo}`,
                                    },
                                    `${p.customer} · ${p.partNo}`
                                  )
                                }
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50"
                              >
                                <div className="min-w-0">
                                  <span className="font-mono font-bold text-slate-900">
                                    {isCurrent ? "✓ " : ""}
                                    {p.partNo}
                                  </span>
                                  <span className="ml-2 font-medium text-slate-700">{p.customer}</span>
                                  {p.description && (
                                    <div className="truncate text-[11px] font-normal text-slate-400">{p.description}</div>
                                  )}
                                </div>
                                <span className="shrink-0 text-[11px] font-normal text-slate-400">{p.line}</span>
                              </button>
                            );
                          })}
                        </>
                      )}

                      {scopeMenuData.lines.length === 0 &&
                        scopeMenuData.companies.length === 0 &&
                        scopeMenuData.plants.length === 0 &&
                        scopeMenuData.parts.length === 0 && (
                          <div className="px-3 py-4 text-center text-xs text-slate-400">No matches</div>
                        )}
                    </div>
                  )}
                </div>

                <label className="flex flex-col gap-1 text-xs font-bold">
                  Month:
                  <select
                    value={selectedMonth}
                    onChange={(e) => refreshData({ preferredMonth: e.target.value })}
                    className="rounded-md border border-slate-300 px-2.5 py-2 font-semibold"
                  >
                    {analysisAvailableMonths.map((m) => (
                      <option key={m} value={m}>{formatShortMonth(m)} ({m})</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-xs font-bold">
                  Compare with:
                  <select
                    value={compareMode}
                    onChange={(e) => setCompareMode(e.target.value)}
                    className="rounded-md border border-slate-300 px-2.5 py-2 font-semibold"
                  >
                    <option value="PREV">
                      Previous month{selectedMonth ? ` (${formatShortMonth(shiftMonthKey(selectedMonth, -1))})` : ""}
                    </option>
                    <option value="NONE">No comparison</option>
                    {analysisAvailableMonths.filter((m) => m !== selectedMonth).length > 0 && (
                      <optgroup label="Months in selected sheet">
                        {analysisAvailableMonths
                          .filter((m) => m !== selectedMonth)
                          .map((m) => (
                            <option key={m} value={m}>
                              {formatShortMonth(m)} ({m})
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="ifb-panel">
                  <div className="text-[11px] font-bold uppercase text-slate-500">IFB COMMITMENT</div>
                  <div className="mt-1 text-2xl font-extrabold">{formatNumber(analysisComputed.summary.totalCommitment)}</div>
                  <div className="text-xs text-slate-500">Committed Units ({formatShortMonth(selectedMonth)})</div>
                </div>
                <div className="ifb-panel">
                  <div className="text-[11px] font-bold uppercase text-slate-500">DISPATCHED</div>
                  <div className="mt-1 text-2xl font-extrabold">{formatNumber(analysisComputed.summary.totalDispatched)}</div>
                  <div className="text-xs text-slate-500">Shipped Units ({formatShortMonth(selectedMonth)})</div>
                </div>
                <div className="ifb-panel border-l-4 border-l-blue-600">
                  <div className="text-[11px] font-bold uppercase text-slate-500">SHORTFALL VS COMMITMENT</div>
                  <div className="mt-1 text-2xl font-extrabold">
                    {isAnalysisPending ? "–" : analysisComputed.summary.grossShortfall > 0
                      ? `- ${formatNumber(analysisComputed.summary.grossShortfall)}`
                      : "0"}
                  </div>
                  <div className="text-xs text-slate-500">
                    {analysisComputed.summary.partsShortfall} parts short · {formatNumber(analysisComputed.summary.grossSurplus)} shipped above plan · net {formatNumber(analysisComputed.summary.netDiff)}
                  </div>
                </div>
                <div className="ifb-panel border-l-4 border-l-emerald-600">
                  <div className="text-[11px] font-bold uppercase text-slate-500">FILL RATE</div>
                  <div className="mt-1 text-2xl font-extrabold">
                    {isAnalysisPending ? "Not started" : analysisComputed.summary.fulfillmentRate !== null
                      ? `${analysisComputed.summary.fulfillmentRate.toFixed(1)}%`
                      : "0%"}
                  </div>
                  <div className="text-xs text-slate-500">
                    {analysisComputed.summary.partsOnTarget} of {analysisComputed.summary.partsScheduled} scheduled parts on target
                  </div>
                </div>
              </div>

              <div className="ifb-panel">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold">Monthly Trend</h3>
                    <p className="text-xs text-slate-500">
                      {analysisScopeLabel} ·{" "}
                      {trendRange === "12"
                        ? `Apr'${trendYear.slice(-2)} to Mar'${String((Number(trendYear) + 1) % 100).padStart(2, "0")}`
                        : trendRange === "all"
                          ? "All uploaded months, scroll sideways for more"
                          : "6-month window"}
                      . Hover a month for details; click to select it.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <div className="inline-flex rounded-md border border-slate-300 bg-slate-100 p-0.5 font-semibold">
                      {(["6", "12", "all"] as const).map((rng) => (
                        <button
                          key={rng}
                          type="button"
                          onClick={() => setTrendRange(rng)}
                          className={`rounded px-2.5 py-1 ${trendRange === rng ? "bg-white text-blue-800 shadow-xs" : "text-slate-600"}`}
                        >
                          {rng === "6" ? "6 months" : rng === "12" ? "1 year" : "All"}
                        </button>
                      ))}
                    </div>
                    <select
                      value={trendYear}
                      onChange={(e) => {
                        setTrendYear(e.target.value);
                        setTrendRange("12");
                      }}
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-800"
                    >
                      {(availableFYs.length ? availableFYs : ["2026"]).map((y) => (
                        <option key={y} value={y}>{fyLabelOf(y)}</option>
                      ))}
                    </select>
                    <label className="font-semibold text-slate-600">
                      Target{" "}
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={targetPercent}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (v >= 1 && v <= 100) {
                            setTargetPercent(v);
                            
                          }
                        }}
                        className="w-14 rounded border border-slate-300 px-2 py-1 text-slate-900 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                      />{" "}
                      %
                    </label>
                  </div>
                </div>
                {renderTrendChart(analysisComputed.monthlyTrend, trendRange, true)}
              </div>

              {/* Product Line × Company Matrix */}
              <div className="ifb-panel">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold">Product Line × Company · {formatShortMonth(selectedMonth)}</h3>
                    <p className="text-xs text-slate-500">
                      Dispatched ÷ commitment for each company and product line in the selected scope. Plants of the same company (e.g. MATS Pune1, Pune2, Chennai) are combined.
                    </p>
                  </div>
                  <div className="inline-flex rounded-md border border-slate-300 bg-slate-100 p-0.5 text-xs font-semibold">
                    {(
                      [
                        { key: "fill", label: "Fill %" },
                        { key: "shortfall", label: "Shortfall units" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setMatrixMetric(m.key)}
                        className={`rounded px-2.5 py-1 ${matrixMetric === m.key ? "bg-white text-blue-800 shadow-xs" : "text-slate-600"}`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mb-3 flex flex-wrap items-center gap-4 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-200" /> ≥ {targetPercent}%</span>
                  <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-200" /> within 10 pts of target</span>
                  <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-red-200" /> below</span>
                  {(() => {
                    const expandableCompanies = companyLineMatrix.companies.filter(
                      (co) => (companyLineMatrix.companyPlants.get(co)?.length || 0) > 1
                    );
                    if (expandableCompanies.length === 0) return null;
                    const allExpanded = expandableCompanies.every((co) => expandedCompanies.has(co));
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCompanies(allExpanded ? new Set() : new Set(expandableCompanies))
                        }
                        className="ml-auto rounded border border-slate-300 bg-white px-2.5 py-0.5 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {allExpanded ? "▲ Collapse all" : "▼ Expand all"}
                      </button>
                    );
                  })()}
                </div>

                <div className="max-h-[480px] overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full border-separate border-spacing-0 text-center text-xs">
                    <thead>
                      <tr className="text-[11px] uppercase text-slate-500">
                        <th className="sticky top-0 left-0 z-30 border-b border-slate-200 bg-slate-50 px-3 py-2.5 text-left">
                          Company
                        </th>
                        {companyLineMatrix.lines.map((ln) => (
                          <th key={ln} className="sticky top-0 z-20 whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3 py-2.5">
                            {ln}
                          </th>
                        ))}
                        <th className="sticky top-0 z-20 whitespace-nowrap border-b border-l border-slate-200 bg-slate-100 px-3 py-2.5">
                          Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {companyLineMatrix.companies.map((co) => {
                        const tot = companyLineMatrix.rowTot.get(co);
                        const plants = companyLineMatrix.companyPlants.get(co) || [];
                        const expandable = plants.length > 1;
                        const open = expandable && expandedCompanies.has(co);
                        return (
                          <Fragment key={co}>
                            <tr
                              onClick={expandable ? () => toggleCompany(co) : undefined}
                              className={expandable ? "cursor-pointer" : ""}
                            >
                              <td className="sticky left-0 z-10 whitespace-nowrap border-b border-slate-100 bg-white px-3 py-2 text-left font-bold text-slate-900">
                                <span className="inline-block w-4 text-[10px] text-slate-400">
                                  {expandable ? (open ? "▼" : "▶") : ""}
                                </span>
                                {co}
                                {expandable && (
                                  <span className="ml-1.5 text-[10px] font-medium text-slate-400">
                                    {plants.length} plants
                                  </span>
                                )}
                              </td>
                              {companyLineMatrix.lines.map((ln) => {
                                const c = companyLineMatrix.cells.get(`${co}||${ln}`);
                                return (
                                  <td
                                    key={ln}
                                    title={
                                      c
                                        ? `${co} · ${ln}\nIFB commitment ${formatNumber(c.commitment)}\nDispatched ${formatNumber(c.dispatched)}`
                                        : ""
                                    }
                                    className={`border-b border-l border-white px-3 py-2 ${matrixTone(c?.commitment ?? 0, c?.dispatched ?? 0)}`}
                                  >
                                    {renderMatrixValue(c)}
                                  </td>
                                );
                              })}
                              <td className={`border-b border-l border-slate-200 px-3 py-2 ${matrixTone(tot?.commitment ?? 0, tot?.dispatched ?? 0)}`}>
                                {renderMatrixValue(tot)}
                              </td>
                            </tr>

                            {open &&
                              plants.map((pl) => {
                                const pTot = companyLineMatrix.plantTot.get(`${co}||${pl}`);
                                return (
                                  <tr key={`${co}||${pl}`} className="text-[11px]">
                                    <td className="sticky left-0 z-10 whitespace-nowrap border-b border-slate-100 bg-slate-50 py-1.5 pr-3 pl-9 text-left font-medium text-slate-600">
                                      {getPlantLabel(pl, co)}
                                    </td>
                                    {companyLineMatrix.lines.map((ln) => {
                                      const c = companyLineMatrix.plantCells.get(`${co}||${pl}||${ln}`);
                                      return (
                                        <td
                                          key={ln}
                                          title={
                                            c
                                              ? `${pl} · ${ln}\nIFB commitment ${formatNumber(c.commitment)}\nDispatched ${formatNumber(c.dispatched)}`
                                              : ""
                                          }
                                          className={`border-b border-l border-white px-3 py-1.5 ${matrixTone(c?.commitment ?? 0, c?.dispatched ?? 0)}`}
                                        >
                                          {renderMatrixValue(c)}
                                        </td>
                                      );
                                    })}
                                    <td className={`border-b border-l border-slate-200 px-3 py-1.5 ${matrixTone(pTot?.commitment ?? 0, pTot?.dispatched ?? 0)}`}>
                                      {renderMatrixValue(pTot)}
                                    </td>
                                  </tr>
                                );
                              })}
                          </Fragment>
                        );
                      })}
                      <tr className="font-bold">
                        <td className="sticky left-0 z-10 border-t border-slate-200 bg-slate-100 px-3 py-2 text-left">Total</td>
                        {companyLineMatrix.lines.map((ln) => {
                          const c = companyLineMatrix.colTot.get(ln);
                          return (
                            <td key={ln} className={`border-t border-l border-white px-3 py-2 ${matrixTone(c?.commitment ?? 0, c?.dispatched ?? 0)}`}>
                              {renderMatrixValue(c)}
                            </td>
                          );
                        })}
                        <td className={`border-t border-l border-slate-200 px-3 py-2 ${matrixTone(companyLineMatrix.grand.commitment, companyLineMatrix.grand.dispatched)}`}>
                          {renderMatrixValue(companyLineMatrix.grand)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="ifb-panel">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div>
                    <h3 className="text-base font-bold">Part-wise Schedule Comparison · {formatShortMonth(selectedMonth)}</h3>
                    <p className="text-xs text-slate-500">
                      {analysisScopeLabel}
                      {compareMonthKey && (
                        <>
                          {" "}· Customer schedule {formatShortMonth(selectedMonth)} vs {formatShortMonth(compareMonthKey)}:{" "}
                          {analysisComputed.counts.momDiff >= 0 ? "+" : ""}
                          {formatNumber(analysisComputed.counts.momDiff)} units
                          {analysisComputed.counts.momPct !== null
                            ? ` (${analysisComputed.counts.momDiff >= 0 ? "+" : ""}${analysisComputed.counts.momPct.toFixed(1)}%)`
                            : ""}
                          , {analysisComputed.counts.partsUp} parts up, {analysisComputed.counts.partsDown} down
                        </>
                      )}
                    </p>
                  </div>
                  <button type="button" onClick={exportComparisonToCSV} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
                    📥 Export CSV
                  </button>
                </div>

                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded bg-slate-50 p-2.5 border border-slate-200">
                  <input
                    type="text"
                    value={cmpSearch}
                    onChange={(e) => setCmpSearch(e.target.value)}
                    data-shortcut-search="cmp"
                    placeholder="🔍 Search customer, part no, line..."
                    className="w-72 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { key: "all", label: `All (${analysisComputed.counts.all})` },
                        { key: "increased", label: `Above commitment (${analysisComputed.counts.above})` },
                        { key: "decreased", label: `Shortfall (${analysisComputed.counts.shortfall})` },
                        { key: "unchanged", label: `Met (${analysisComputed.counts.met})` },
                        { key: "chronic", label: `Chronic short ≥3m (${analysisComputed.counts.chronicShort})` },
                      ] as const
                    ).map((pill) => (
                      <button
                        key={pill.key}
                        type="button"
                        onClick={() => setCmpFilter(pill.key)}
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${cmpFilter === pill.key ? "bg-[#123b63] text-white" : "bg-white border border-slate-300 text-slate-600"}`}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="max-h-[420px] overflow-x-auto overflow-y-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 shadow-[inset_0_-1px_0_#e2e8f0] select-none">
                      <tr>
                        {(
                          [
                            { key: "customer", label: "Customer", align: "text-left" },
                            { key: "partNo", label: "Part No.", align: "text-left" },
                            { key: "line", label: "Line", align: "text-left" },
                            { key: "demand", label: "Customer schedule", align: "text-right" },
                            { key: "commitment", label: "IFB Commitment", align: "text-right text-blue-700" },
                            { key: "dispatched", label: "Dispatched", align: "text-right" },
                            { key: "diff", label: "Difference", align: "text-right" },
                            { key: "achievementRate", label: "Fill rate %", align: "text-right" },
                          ] as { key: CmpSortKey; label: string; align: string }[]
                        ).map((col) => (
                          <th
                            key={col.key}
                            onClick={() => toggleCmpSort(col.key)}
                            className={`cursor-pointer py-2.5 px-2 hover:text-slate-900 ${col.align}`}
                          >
                            {col.label}
                            {cmpSortKey === col.key && (
                              <span className="ml-1 text-[10px]">{cmpSortDir === "asc" ? "▲" : "▼"}</span>
                            )}
                          </th>
                        ))}
                        {compareMonthKey && (
                          <th
                            onClick={() => toggleCmpSort("compareDelta")}
                            className="cursor-pointer py-2.5 px-2 text-right hover:text-slate-900"
                          >
                            Schedule Δ vs {formatShortMonth(compareMonthKey)}
                            {cmpSortKey === "compareDelta" && (
                              <span className="ml-1 text-[10px]">{cmpSortDir === "asc" ? "▲" : "▼"}</span>
                            )}
                          </th>
                        )}
                        <th
                          onClick={() => toggleCmpSort("status")}
                          className="cursor-pointer py-2.5 px-2 text-center hover:text-slate-900"
                        >
                          Status
                          {cmpSortKey === "status" && (
                            <span className="ml-1 text-[10px]">{cmpSortDir === "asc" ? "▲" : "▼"}</span>
                          )}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredComparisonRows.map((r) => {
                        const achColor =
                          r.achievementRate === null
                            ? "text-slate-400"
                            : r.achievementRate >= targetPercent
                              ? "text-emerald-600"
                              : r.achievementRate >= targetPercent - 10
                                ? "text-amber-600"
                                : "text-red-600";
                        const statusBadge =
                          r.status === "no_plan"
                            ? { text: "No plan", cls: "bg-slate-100 text-slate-500" }
                            : r.status === "met"
                              ? { text: "Met ✓", cls: "bg-emerald-100 text-emerald-700" }
                              : r.status === "above"
                                ? { text: "Above", cls: "bg-sky-100 text-sky-700" }
                                : { text: "Shortfall", cls: "bg-red-100 text-red-700" };
                        return (
                          <tr key={`${r.customer}-${r.partNo}-${r.line}`} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-2 px-2 font-semibold">{r.customer}</td>
                            <td className="py-2 px-2"><span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono">{r.partNo}</span></td>
                            <td className="py-2 px-2">
                              {r.line}
                              {r.shortMonths > 0 && (
                                <span
                                  title={`Short in ${r.shortMonths} of ${r.activeMonths} committed months`}
                                  className={`ml-1.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                    r.isChronic ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"
                                  }`}
                                >
                                  {r.shortMonths}m short
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-2 text-right">{formatNumber(r.demand)}</td>
                            <td className="py-2 px-2 text-right">{formatNumber(r.commitment)}</td>
                            <td className="py-2 px-2 text-right">{formatNumber(r.dispatched)}</td>
                            <td className={`py-2 px-2 text-right font-bold ${r.diff < 0 ? "text-red-600" : r.diff > 0 ? "text-emerald-600" : "text-slate-500"}`}>
                              {r.diff > 0 ? `+${formatNumber(r.diff)}` : formatNumber(r.diff)}
                            </td>
                            <td className={`py-2 px-2 text-right font-bold ${achColor}`}>
                              {r.achievementRate !== null ? `${r.achievementRate.toFixed(1)}%` : "–"}
                            </td>
                            {compareMonthKey && (
                              <td className={`py-2 px-2 text-right font-bold ${r.compareDelta > 0 ? "text-emerald-600" : r.compareDelta < 0 ? "text-red-600" : "text-slate-400"}`}>
                                {r.compareDemand > 0 || r.demand > 0 ? `${r.compareDelta > 0 ? "+" : ""}${formatNumber(r.compareDelta)}` : "–"}
                              </td>
                            )}
                            <td className="py-2 px-2 text-center">
                              <span className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${statusBadge.cls}`}>
                                {statusBadge.text}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Fill Rate by Product Line */}
              <div className="ifb-panel">
                <div className="mb-3">
                  <h3 className="text-base font-bold">Fill Rate by Product Line</h3>
                  <p className="text-xs text-slate-500">For the selected month. Click a heading to sort.</p>
                </div>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500 select-none">
                      <tr>
                        <th className="cursor-pointer py-2.5 px-3 hover:text-slate-900" onClick={() => toggleLineSort("line")}>
                          Product Line{lineSortKey === "line" && <span className="ml-1 text-[10px]">{lineSortDir === "asc" ? "▲" : "▼"}</span>}
                        </th>
                        <th className="cursor-pointer py-2.5 px-3 text-right hover:text-slate-900" onClick={() => toggleLineSort("commitment")}>
                          IFB commitment{lineSortKey === "commitment" && <span className="ml-1 text-[10px]">{lineSortDir === "asc" ? "▲" : "▼"}</span>}
                        </th>
                        <th className="cursor-pointer py-2.5 px-3 text-right hover:text-slate-900" onClick={() => toggleLineSort("dispatched")}>
                          Dispatched{lineSortKey === "dispatched" && <span className="ml-1 text-[10px]">{lineSortDir === "asc" ? "▲" : "▼"}</span>}
                        </th>
                        <th className="cursor-pointer py-2.5 px-3 hover:text-slate-900" onClick={() => toggleLineSort("fillRate")}>
                          Fill Rate{lineSortKey === "fillRate" && <span className="ml-1 text-[10px]">{lineSortDir === "asc" ? "▲" : "▼"}</span>}
                        </th>
                        <th className="cursor-pointer py-2.5 px-3 text-right hover:text-slate-900" onClick={() => toggleLineSort("shortfall")}>
                          Shortfall{lineSortKey === "shortfall" && <span className="ml-1 text-[10px]">{lineSortDir === "asc" ? "▲" : "▼"}</span>}
                        </th>
                        <th className="py-2.5 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {productLineSummary.items.map((ln) => {
                        const fr = ln.fillRate ?? 0;
                        const isOn = ln.fillRate !== null && fr >= targetPercent;
                        const isClose = ln.fillRate !== null && !isOn && fr >= targetPercent - 10;
                        const barCls = isOn ? "bg-emerald-500" : isClose ? "bg-amber-500" : "bg-red-500";
                        const badgeCls = isOn
                          ? "bg-emerald-100 text-emerald-700"
                          : isClose
                            ? "bg-amber-100 text-amber-700"
                            : "bg-red-100 text-red-700";
                        const statusTxt = isOn ? "On target" : isClose ? "Close" : "Below target";
                        return (
                          <tr key={ln.line} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-2.5 px-3 font-bold text-slate-900">{ln.line}</td>
                            <td className="py-2.5 px-3 text-right">{formatNumber(ln.commitment)}</td>
                            <td className="py-2.5 px-3 text-right">{formatNumber(ln.dispatched)}</td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-3">
                                <span className="w-12 text-right font-semibold">
                                  {ln.fillRate !== null ? `${ln.fillRate.toFixed(1)}%` : "–"}
                                </span>
                                <div className="h-2 w-40 rounded-full bg-slate-200 overflow-hidden">
                                  <div className={`h-full rounded-full ${barCls}`} style={{ width: `${Math.min(100, Math.max(0, fr))}%` }} />
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold text-red-600">
                              {ln.shortfall < 0 ? formatNumber(ln.shortfall) : "–"}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${badgeCls}`}>
                                {statusTxt}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                      <tr className="bg-slate-50 font-bold border-t border-slate-200">
                        <td className="py-2.5 px-3">Total</td>
                        <td className="py-2.5 px-3 text-right">{formatNumber(productLineSummary.totalCommitment)}</td>
                        <td className="py-2.5 px-3 text-right">{formatNumber(productLineSummary.totalDispatched)}</td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-3">
                            <span className="w-12 text-right">
                              {productLineSummary.totalFillRate !== null ? `${productLineSummary.totalFillRate.toFixed(1)}%` : "–"}
                            </span>
                            <div className="h-2 w-40 rounded-full bg-slate-200 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${(productLineSummary.totalFillRate ?? 0) >= targetPercent ? "bg-emerald-500" : "bg-red-500"}`}
                                style={{ width: `${Math.min(100, Math.max(0, productLineSummary.totalFillRate ?? 0))}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {productLineSummary.totalShortfall < 0 ? formatNumber(productLineSummary.totalShortfall) : "–"}
                        </td>
                        <td className="py-2.5 px-3" />
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
          {/* REVISIONS TAB */}
          {activeTab === "revisions" && (
            <RevisionsTab
              resetToken={revisionsResetKey}
              snapshotId={selectedSource}
              month={selectedMonth}
              onMonthChange={(m) => refreshData({ preferredMonth: m })}
              onOpenUpload={() => switchTab("upload")}
            />
          )}
          {/* TAB 3: MASTER PRODUCTION SCHEDULE RECORDS */}
          {activeTab === "records" && (
            <div className="ifb-panel">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h2 className="text-lg font-bold">Master Production Schedule Records</h2>
                  <p className="text-xs text-slate-500">
                    Monthly Plan: {formatShortMonth(m1)} (FIRM) and (TENTATIVE 2 months) · Click a commitment or dispatch value to edit it. Enter saves, Esc cancels, and every change is logged.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={exportRecordsToCSV} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
                    📥 Export CSV
                  </button>
                  <button type="button" onClick={() => switchTab("upload")} className="rounded-md bg-[#123b63] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0c2844]">
                    + Upload Schedule
                  </button>
                </div>
              </div>

              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded bg-slate-50 p-2.5 border border-slate-200 text-xs">
                <input
                  type="text"
                  value={recordsSearch}
                  onChange={(e) => setRecordsSearch(e.target.value)}
                  data-shortcut-search="records"
                  placeholder="🔍 Search customer, part, line, description, or source..."
                  className="w-64 rounded border border-slate-300 bg-white px-3 py-1.5 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                />
                <label className="flex items-center gap-1.5 font-medium">
                  Customer:
                  <select
                    value={recordsCustomer}
                    onChange={(e) => setRecordsCustomer(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                  >
                    <option value="ALL">All Customers</option>
                    {(analytics?.customers || []).map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 font-medium">
                  Delivery month:
                  <select
                    value={selectedMonth}
                    onChange={(e) => refreshData({ preferredMonth: e.target.value })}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
                  >
                    {(analytics?.availableMonths || []).map((m) => (
                      <option key={m} value={m}>{formatShortMonth(m)} ({m})</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showAllColumns}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShowAllColumns(next);
                      postAuditEvent("FILTER_CHANGE", `Changed records showAllColumns to "${next ? "on" : "off"}"`, "dashboard").catch(() => {});
                    }}
                  />
                  Show all columns
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hideZeroActivity}
                    onChange={(e) => setHideZeroActivity(e.target.checked)}
                  />
                  Hide zero-activity rows
                </label>
                <span className="text-slate-500">Showing {filteredRecordsRows.length} of {scheduleRows.length} records</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="text-center text-[11px] font-bold">
                      <th colSpan={showAllColumns ? 8 : 4} className="bg-slate-100 py-1.5 text-slate-700">PART &amp; CUSTOMER INFORMATION</th>
                      <th className="bg-sky-100 py-1.5 text-sky-800">FIRM</th>
                      <th colSpan={2} className="bg-yellow-100 py-1.5 text-yellow-800">TENTATIVE QTY</th>
                      <th colSpan={4} className="bg-slate-100 py-1.5 text-slate-700">PERFORMANCE &amp; STATUS</th>
                    </tr>
                    <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500 bg-slate-50">
                      {showAllColumns && <th className="py-2 px-2">Sl No</th>}
                      <th className="py-2 px-2">Customer</th>
                      {showAllColumns && <th className="py-2 px-2">Customer Code</th>}
                      <th className="py-2 px-2">Part No.</th>
                      {showAllColumns && <th className="py-2 px-2">Helper</th>}
                      {showAllColumns && <th className="py-2 px-2">Customer Part No</th>}
                      <th className="py-2 px-2">Line</th>
                      <th className="py-2 px-2">Description</th>
                      <th className="py-2 px-2 text-right">{formatShortMonth(m1)}</th>
                      <th className="py-2 px-2 text-right bg-yellow-50 text-yellow-800">{formatShortMonth(m2)}</th>
                      <th className="py-2 px-2 text-right bg-yellow-50 text-yellow-800">{formatShortMonth(m3)}</th>
                      <th className="py-2 px-2 text-right text-blue-700">IFB Commitment ✎</th>
                      <th className="py-2 px-2 text-right">Dispatched ✎</th>
                      <th className="py-2 px-2 text-right">Backlog</th>
                      <th className="py-2 px-2 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecordsRows.map((r) => {
                      const q1 = Number(r.monthlySchedules?.[m1] || 0);
                      const q2 = Number(r.monthlySchedules?.[m2] || 0);
                      const q3 = Number(r.monthlySchedules?.[m3] || 0);
                      const disp = Number(r.monthlyDispatches?.[m1] || 0);
                      const commit1 = Object.prototype.hasOwnProperty.call(r.monthlyCommitments || {}, m1)
                        ? Number(r.monthlyCommitments[m1] || 0)
                        : q1;
                      return (
                        <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                          {showAllColumns && <td className="py-2 px-2 text-slate-500">{r.serialNo}</td>}
                          <td className="py-2 px-2 font-semibold whitespace-nowrap">{r.customer}</td>
                          {showAllColumns && <td className="py-2 px-2 font-mono text-slate-600">{r.customerCode || "–"}</td>}
                          <td className="py-2 px-2"><span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono">{r.partNo}</span></td>
                          {showAllColumns && <td className="py-2 px-2 font-mono text-slate-600">{r.helper || "–"}</td>}
                          {showAllColumns && <td className="py-2 px-2 font-mono text-slate-600">{r.customerPartNo || "–"}</td>}
                          <td className="py-2 px-2 whitespace-nowrap">{r.line || "–"}</td>
                          <td className="py-2 px-2 max-w-[260px] truncate" title={r.productDescription}>{r.productDescription || "–"}</td>
                          <td className="py-2 px-2 text-right">{formatNumber(q1)}</td>
                          <td className="py-2 px-2 text-right bg-yellow-50/50 text-yellow-800">{formatNumber(q2)}</td>
                          <td className="py-2 px-2 text-right bg-yellow-50/50 text-yellow-800">{formatNumber(q3)}</td>
                          <td className="py-2 px-2 text-right">
                            <EditableQty
                              value={commit1}
                              title="Click to edit IFB commitment"
                              onSave={(v) => saveRowQty(r.id, m1, "commitment", v, r.partNo)}
                            />
                          </td>
                          <td className="py-2 px-2 text-right">
                            <EditableQty
                              value={disp}
                              title="Click to edit actual dispatch"
                              onSave={(v) => saveRowQty(r.id, m1, "dispatched", v, r.partNo)}
                            />
                          </td>
                          <td className="py-2 px-2 text-right font-bold">{formatNumber(q1 - disp)}</td>
                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              title="Delete row"
                              onClick={() => handleDeleteRow(r.id, r.partNo)}
                              className="rounded border border-red-200 bg-red-50 px-2 py-1 text-red-600 hover:bg-red-100"
                            >
                              🗑️
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: UPLOAD SCHEDULE DATA */}
          {activeTab === "upload" && (
            <>
              <div className="ifb-panel space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold">Upload Schedule Data</h2>
                    <p className="text-xs text-slate-500">Upload your schedule to view it on the dashboard and in records. Existing saved schedules remain available.</p>
                  </div>
                  <button
                    type="button"
                    onClick={downloadTemplate}
                    className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                  >
                    📄 Download Template
                  </button>
                </div>

                <div
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f) {
                      setSelectedFile(f);
                      uploadExcel(f);
                    }
                  }}
                  className="cursor-pointer rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 p-10 text-center hover:border-blue-500 hover:bg-blue-50/40"
                >
                  <div className="text-4xl">📂</div>
                  <h3 className="mt-2 text-base font-bold">Choose an Excel schedule file</h3>
                  <p className="mt-1 text-xs text-slate-500">Drag and drop a filled schedule file here, or browse your computer. Supports .xlsx, .xls, and .csv.</p>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}
                    className="mt-3 rounded-md bg-[#123b63] px-4 py-2 text-xs font-semibold text-white"
                  >
                    Browse Files on Computer
                  </button>
                  {selectedFile && (
                    <div className="mt-3 inline-block rounded-full bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800">
                      Selected: {selectedFile.name}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="font-bold">Merge with current data:</label>
                  <select
                    value={mergeMode}
                    onChange={(e) => setMergeMode(e.target.value as "auto" | "merge" | "fresh")}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-semibold transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                  >
                    <option value="auto">Automatic (recommended)</option>
                    <option value="merge">Always merge</option>
                    <option value="fresh">Start fresh (separate dataset)</option>
                  </select>
                  <span className="text-slate-500">
                    Automatic merges when at least half of the parts already exist. Otherwise it is saved separately.
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="font-bold">Schedule snapshot date:</label>
                  <input
                    type="date"
                    value={snapshotDate}
                    onChange={(e) => setSnapshotDate(e.target.value)}
                    className="rounded-md border border-slate-300 px-3 py-1.5 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                  />
                  <span className="text-slate-500">For an archived sheet, choose its plan/revision date. New uploads default to today.</span>
                </div>

                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => uploadExcel()}
                  className="rounded-md bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  🚀 {uploading ? "Uploading..." : "Upload & Process Spreadsheet"}
                </button>

                {uploading && (
                  <p className="text-xs text-slate-500">
                    Reading the file… if the server has been idle this can take up to a minute.
                  </p>
                )}

                {uploadReport && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-bold text-amber-900">Upload finished, but please check these points</div>
                        <p className="mt-0.5 text-amber-800">
                          {formatNumber(uploadReport.rows)} rows · {uploadReport.months.length} months
                          {uploadReport.months.length > 0 &&
                            ` (${formatShortMonth(uploadReport.months[0])} to ${formatShortMonth(uploadReport.months[uploadReport.months.length - 1])})`}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label="Dismiss"
                        onClick={() => setUploadReport(null)}
                        className="rounded px-1.5 text-amber-700 hover:bg-amber-100 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-amber-900">
                      {uploadReport.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                    {uploadReport.sheets.length > 1 && (
                      <ul className="mt-2 space-y-0.5 border-t border-amber-200 pt-2 text-amber-800">
                        {uploadReport.sheets.map((s) => (
                          <li key={s.name}>
                            <span className="font-semibold">{s.name}</span>:{" "}
                            {s.status === "read"
                              ? `${s.rows} rows, ${formatShortMonth(s.months[0])} to ${formatShortMonth(s.months[s.months.length - 1])}`
                              : `skipped (${s.reason})`}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs">
                  <div className="font-bold text-slate-800">Supported Excel columns, including the IFB monthly plan layout</div>
                  <p className="mt-0.5 text-slate-500">The header row is detected below title/revision rows; fields are matched by name:</p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {SUPPORTED_EXCEL_COLUMNS.map((col) => (
                      <span key={col} className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700">
                        {col}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="ifb-panel">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold">Imported Excel Files &amp; Snapshots</h3>
                    <p className="text-xs text-slate-500">Manage uploaded schedule workbooks. Download original spreadsheets or delete snapshots.</p>
                    {uploadSheetHealth.total > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] font-medium">
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-emerald-700">
                        {formatNumber(uploadSheetHealth.activeRows)} active rows
                      </span>
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-600">
                        {formatNumber(uploadSheetHealth.zeroActivityRows)} zero-activity rows
                      </span>
                      {uploadSheetHealth.numericOrBlankLines > 0 && (
                        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-amber-700">
                          {uploadSheetHealth.numericOrBlankLines} rows with numeric/blank Line
                        </span>
                      )}
                    </div>
                  )}
                  </div>
                  <button
                    type="button"
                    onClick={() => refreshData()}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50"
                  >
                    🔄 Refresh
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="py-2 px-2">#</th>
                        <th className="py-2 px-2">File Name</th>
                        <th className="py-2 px-2">Snapshot Date</th>
                        <th className="py-2 px-2">Imported At</th>
                        <th className="py-2 px-2">Records Count</th>
                        <th className="py-2 px-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {snapshots.map((s, idx) => (
                        <tr key={s.snapshotId} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-2.5 px-2 text-slate-500">{idx + 1}</td>
                          <td className="py-2.5 px-2 font-bold">📄 {s.filename}</td>
                          <td className="py-2.5 px-2">
                            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono">{s.snapshotDate}</span>
                          </td>
                          <td className="py-2.5 px-2 text-slate-600">
                            {s.uploadedAt ? new Date(s.uploadedAt).toLocaleString("en-IN") : "—"}
                          </td>
                          <td className="py-2.5 px-2">
                            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 font-semibold text-blue-700">
                              {formatNumber(s.rowCount)} rows
                            </span>
                          </td>
                          <td className="py-2.5 px-2 text-right">
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                title="Open in Analysis"
                                onClick={async () => {
                                  await refreshData({ preferredSource: s.snapshotId, resetCustomer: true });
                                  switchTab("analysis");
                                }}
                                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                              >
                                📈
                              </button>
                              <button
                                type="button"
                                title="Download original file"
                                onClick={() => downloadSnapshot(s.snapshotId, s.filename).catch((e) => setError(e instanceof Error ? e.message : "Download failed"))}
                                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                              >
                                📥
                              </button>
                              <button
                                type="button"
                                title="Delete snapshot"
                                onClick={() => handleDeleteSnapshot(s.snapshotId, s.filename)}
                                className="rounded border border-red-200 bg-red-50 px-2 py-1 text-red-700 hover:bg-red-100"
                              >
                                🗑️
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {/* TAB 5: USER MANAGEMENT */}
          {activeTab === "users" && currentUser?.role === "admin" && (
            <div className="ifb-panel space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold">User Management</h2>
                  <p className="text-xs text-slate-500">Add or remove portal accounts. Changes are saved to the server&apos;s user store.</p>
                </div>
                <button type="button" onClick={() => loadAdminUsers()} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold">
                  🔄 Refresh
                </button>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await createUser({ name: newName, username: newUsername, password: newPassword, role: newRole });
                  } catch (err: unknown) {
                    setError(err instanceof Error ? err.message : "Could not create user.");
                    return;
                  }
                  setNewName(""); setNewUsername(""); setNewPassword(""); setNewRole("planner");
                  await loadAdminUsers();
                }}
                className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 md:grid-cols-5 items-end text-xs"
              >
                <label className="flex flex-col gap-1 font-semibold">
                  Full Name
                  <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Ravi Kumar" className="rounded border border-slate-300 bg-white px-2.5 py-2 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none" />
                </label>
                <label className="flex flex-col gap-1 font-semibold">
                  Username *
                  <input value={newUsername} onChange={(e) => setNewUsername(e.target.value)} placeholder="e.g. rkumaar" required className="rounded border border-slate-300 bg-white px-2.5 py-2 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none" />
                </label>
                <label className="flex flex-col gap-1 font-semibold">
                  Password *
                  <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Min 6 characters" required className="rounded border border-slate-300 bg-white px-2.5 py-2 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none" />
                </label>
                <label className="flex flex-col gap-1 font-semibold">
                  Role
                  <select value={newRole} onChange={(e) => setNewRole(e.target.value as "planner" | "admin")} className="rounded border border-slate-300 bg-white px-2.5 py-2 transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none">
                    <option value="planner">Planner</option>
                    <option value="admin">Admin</option>
                  </select>
                </label>
                <button type="submit" className="rounded-md bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">
                  + Add User
                </button>
              </form>

              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="py-2">#</th>
                    <th className="py-2">Name</th>
                    <th className="py-2">Username</th>
                    <th className="py-2">Role</th>
                    <th className="py-2">Status</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersList.map((u, i) => {
                    const isSelf = u.id === currentUser.id;
                    const disabled = u.isActive === false;
                    return (
                      <tr key={u.id} className={`transition-colors hover:bg-slate-50/80 ${disabled ? "opacity-60" : ""}`}>
                        <td className="py-2.5">{i + 1}</td>
                        <td className="py-2.5 font-bold">
                          {u.name}
                          {isSelf && (
                            <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">You</span>
                          )}
                        </td>
                        <td className="py-2.5 font-mono">{u.username}</td>
                        <td className="py-2.5"><span className="rounded-full bg-blue-50 px-2.5 py-0.5 font-semibold text-blue-700">{u.role}</span></td>
                        <td className="py-2.5">
                          {disabled ? (
                            <span className="rounded-full bg-slate-200 px-2.5 py-0.5 font-semibold text-slate-600">Disabled</span>
                          ) : u.locked ? (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-800">
                              Locked until {u.lockedUntil ? new Date(u.lockedUntil).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }) : "—"}
                            </span>
                          ) : (
                            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-700">Active</span>
                          )}
                          {!disabled && !u.locked && (u.failedAttempts || 0) > 0 && (
                            <span className="ml-1.5 text-[10px] font-semibold text-amber-700">{u.failedAttempts} failed</span>
                          )}
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="inline-flex gap-1.5">
                            {u.locked && (
                              <button
                                type="button"
                                title="Unlock account"
                                onClick={() => unlockUser(u)}
                                className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-amber-800 hover:bg-amber-100"
                              >
                                🔓
                              </button>
                            )}
                            <button
                              type="button"
                              title="Edit user"
                              onClick={() => openEditUser(u)}
                              className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                            >
                              ✏️
                            </button>
                            {!isSelf && (
                              <button
                                type="button"
                                title="Delete user"
                                onClick={async () => {
                                  if (!window.confirm(`Delete user "${u.username}"?`)) return;
                                  try {
                                    await deleteUser(u.id);
                                    await loadAdminUsers();
                                  } catch (err: unknown) {
                                    setError(err instanceof Error ? err.message : "Delete failed.");
                                  }
                                }}
                                className="rounded border border-red-200 bg-red-50 px-2 py-1 text-red-700 hover:bg-red-100"
                              >
                                🗑️
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB 6: SESSION & ACTIVITY LOGS */}
          {activeTab === "logs" && currentUser?.role === "admin" && (
            <div className="ifb-panel space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold">Session &amp; Activity Logs</h2>
                  <p className="text-xs text-slate-500">Audit trail of sign-ins, idle timeouts, schedule updates, exports, and dashboard usage.</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => loadAuditDashboard()} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
                    🔄 Refresh
                  </button>
                  <button type="button" onClick={exportAuditLogsToCSV} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">
                    📥 Export CSV
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 text-xs">
                <div className="flex gap-1 rounded-md bg-slate-100 p-1 font-semibold">
                  <button
                    type="button"
                    onClick={() => setAuditView("logs")}
                    className={`rounded px-3 py-1 ${auditView === "logs" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500"}`}
                  >
                    Activity Feed <span className="ml-1 rounded-full bg-blue-50 px-1.5 text-blue-700">{auditLogs.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuditView("sessions")}
                    className={`rounded px-3 py-1 ${auditView === "sessions" ? "bg-white text-slate-900 shadow-xs" : "text-slate-500"}`}
                  >
                    Sessions <span className="ml-1 rounded-full bg-blue-50 px-1.5 text-blue-700">{auditSessions.length}</span>
                  </button>
                </div>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-emerald-700">
                  ● {activeSessionsCount} active now
                </span>
              </div>

              {auditView === "logs" ? (
                <>
                  {inspectSession && (
                    <div className="flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                      <span>
                        Inspecting session for <strong>{inspectSession.name}</strong> ({inspectSession.username}) started{" "}
                        {new Date(inspectSession.signedInAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setInspectSession(null)}
                        className="rounded border border-blue-300 bg-white px-2.5 py-0.5 font-semibold text-blue-800 hover:bg-blue-100"
                      >
                        Show all activity
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
                      {[
                        { key: "all", label: "All" },
                        { key: "change", label: "Changes" },
                        { key: "dashboard", label: "Dashboard" },
                        { key: "session", label: "Sessions" },
                        { key: "export", label: "Exports" },
                        { key: "admin", label: "Admin" },
                        { key: "security", label: "Security" },
                      ].map((cat) => (
                        <button
                          key={cat.key}
                          type="button"
                          onClick={() => setAuditCategory(cat.key)}
                          className={`rounded-full px-3 py-1 ${auditCategory === cat.key ? "bg-[#123b63] text-white" : "border border-slate-200 bg-white text-slate-600"}`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                    <div ref={auditDropdownRef} className="relative w-72">
                      <input
                        type="text"
                        value={auditSearch}
                        onFocus={(e) => {
                          setAuditDropdownOpen(true);
                          setAuditActiveIdx(-1);
                          if (auditScopeActive) e.currentTarget.select();
                        }}
                        onMouseUp={(e) => {
                          if (auditScopeActive) e.preventDefault();
                        }}
                        onClick={() => setAuditDropdownOpen(true)}
                        onChange={(e) => {
                          setAuditScope({ user: null, action: null });
                          setAuditSearch(e.target.value);
                          setAuditDropdownOpen(true);
                          setAuditActiveIdx(-1);
                        }}
                        onKeyDown={(e) => {
                          const root = auditDropdownRef.current;
                          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                            e.preventDefault();
                            const down = e.key === "ArrowDown";
                            if (!auditDropdownOpen) {
                              setAuditDropdownOpen(true);
                              setAuditActiveIdx(0);
                              return;
                            }
                            const count = root?.querySelectorAll("[data-audit-menu] button").length ?? 0;
                            if (count === 0) return;
                            setAuditActiveIdx((i) => (down ? Math.min(i + 1, count - 1) : Math.max(i - 1, 0)));
                          } else if (e.key === "Enter" && auditDropdownOpen) {
                            if (auditActiveIdx >= 0) {
                              const btn = root?.querySelectorAll<HTMLButtonElement>("[data-audit-menu] button")[auditActiveIdx];
                              if (btn) {
                                e.preventDefault();
                                btn.click();
                              }
                            } else {
                              setAuditDropdownOpen(false);
                            }
                          }
                        }}
                        data-shortcut-search="audit"
                        placeholder="Search user or activity (e.g. failed login)..."
                        className="w-full rounded-md border border-slate-300 py-1.5 pr-8 pl-3 text-xs transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 focus:outline-none"
                      />
                      {(auditSearch || auditScopeActive) && (
                        <button
                          type="button"
                          title="Clear search"
                          onClick={() => pickAuditScope({ user: null, action: null })}
                          className="absolute top-1/2 right-2 -translate-y-1/2 rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        >
                          ✕
                        </button>
                      )}

                      {auditDropdownOpen && (
                        <div
                          data-audit-menu
                          className="absolute top-full right-0 z-50 mt-1 max-h-80 w-80 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl"
                        >
                          <div className="border-b border-slate-100 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            {auditScopeActive ? "BACK" : "RESET / ALL"}
                          </div>
                          <button
                            type="button"
                            onClick={() => pickAuditScope({ user: null, action: null })}
                            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                          >
                            <span>{auditScopeActive ? "← All users & activity" : "All users & activity"}</span>
                            <span className="text-[11px] text-slate-400">{auditMenuData.total} events</span>
                          </button>

                          {auditScope.user !== null && auditScope.action !== null && (
                            <>
                              <button
                                type="button"
                                onClick={() => pickAuditScope({ user: auditScope.user, action: null })}
                                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                              >
                                <span>← All activity of {auditScope.user}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => pickAuditScope({ user: null, action: auditScope.action })}
                                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                              >
                                <span>← {humanizeAction(auditScope.action)} by all users</span>
                              </button>
                            </>
                          )}

                          {auditMenuData.users.length > 0 && (
                            <>
                              <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                {auditScope.action !== null ? `USERS WHO DID "${humanizeAction(auditScope.action).toUpperCase()}"` : "USERS"}
                              </div>
                              {auditMenuData.users.map((u) => (
                                <button
                                  key={u.username}
                                  type="button"
                                  onClick={() => pickAuditScope({ user: u.username, action: auditScope.action })}
                                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                                >
                                  <span>
                                    {auditScope.user === u.username ? "✓ " : ""}
                                    {u.username}
                                    <span className="ml-1.5 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-sky-800">{u.role}</span>
                                  </span>
                                  <span className="text-[11px] font-normal text-slate-400">{u.count} events</span>
                                </button>
                              ))}
                            </>
                          )}

                          {auditMenuData.actions.length > 0 && (
                            <>
                              <div className="border-y border-slate-100 bg-slate-50 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                {auditScope.user !== null ? `ACTIVITY OF ${auditScope.user.toUpperCase()}` : "ACTIVITY TYPES"}
                              </div>
                              {auditMenuData.actions.map((a) => (
                                <button
                                  key={a.action}
                                  type="button"
                                  onClick={() => pickAuditScope({ user: auditScope.user, action: a.action })}
                                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-800 hover:bg-blue-50"
                                >
                                  <span>
                                    {auditScope.action === a.action ? "✓ " : ""}
                                    {humanizeAction(a.action)}
                                    <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold capitalize text-slate-600">{a.category}</span>
                                  </span>
                                  <span className="text-[11px] font-normal text-slate-400">{a.count}</span>
                                </button>
                              ))}
                            </>
                          )}

                          {auditMenuData.users.length === 0 && auditMenuData.actions.length === 0 && (
                            <div className="px-3 py-4 text-center text-xs text-slate-400">
                              No matching user or activity. The table still searches the full text.
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Time</th>
                          <th className="py-2 px-3">User</th>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3">Activity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {visibleAuditLogs.map((l) => (
                          <tr key={l.id} className="hover:bg-slate-50/80 transition-colors">
                            <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                              {l.at ? new Date(l.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "—"}
                            </td>
                            <td className="py-2 px-3 font-semibold">
                              {l.username} <span className="ml-1 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] uppercase text-sky-800">{l.role}</span>
                            </td>
                            <td className="py-2 px-3">
                              <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-sky-800">{l.category}</span>
                            </td>
                            <td className="py-2 px-3">{l.summary}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3">User</th>
                        <th className="py-2.5 px-3">Signed In</th>
                        <th className="py-2.5 px-3">Last Active / Ended</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3 text-center">Events</th>
                        <th className="py-2.5 px-3">Client</th>
                        <th className="py-2.5 px-3 text-right">Activity</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {auditSessions.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-slate-500">
                            No tracked sessions yet. Sign out and sign back in to record your first session.
                          </td>
                        </tr>
                      ) : (
                        auditSessions.map((s) => {
                          const stBadge =
                            s.status === "active"
                              ? { text: "Active", cls: "bg-emerald-100 text-emerald-700" }
                              : s.status === "timed_out"
                                ? { text: "Timed Out", cls: "bg-amber-100 text-amber-700" }
                                : { text: "Signed Out", cls: "bg-slate-100 text-slate-600" };
                          return (
                            <tr key={s.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-slate-900">{s.name}</div>
                                <div className="text-[11px] text-slate-500">
                                  {s.username} · <span className="rounded bg-sky-100 px-1 py-0.5 text-[10px] font-bold uppercase text-sky-800">{s.role}</span>
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                                {s.signedInAt ? new Date(s.signedInAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "—"}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                                {s.lastActiveAt ? new Date(s.lastActiveAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "—"}
                              </td>
                              <td className="py-2.5 px-3">
                                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${stBadge.cls}`}>
                                  {stBadge.text}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-bold text-slate-700">{s.eventsCount}</span>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="font-semibold text-slate-800">{s.clientInfo}</div>
                                <div className="font-mono text-[11px] text-slate-400">{s.clientIp || "—"}</div>
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setInspectSession(s);
                                    setAuditView("logs");
                                  }}
                                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold hover:bg-slate-50"
                                >
                                  Inspect →
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}