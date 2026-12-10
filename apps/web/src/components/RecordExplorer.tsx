import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  getFieldPermission,
  isFieldVisible,
  ObjectSchema,
  RecordItem,
  SchemaForm,
  SchemaTable,
  UserRole,
  WorkflowActions,
  WorkflowTransition,
} from "@schemaloom/schema-renderer";
import { api, AuditEventItem } from "../api/client";

interface RecordExplorerProps {
  schema: ObjectSchema;
  role: UserRole;
  availableSchemas?: ObjectSchema[];
  onAskCopilot?: (prompt: string) => void;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
}

const FINAL_STATES = new Set([
  "approved",
  "paid",
  "completed",
  "resolved",
  "rejected",
  "cancelled",
  "closed",
]);
const CURRENCY_HINT_RE = /(amount|price|total|cost|budget|fee|salary|revenue|\$)/i;

function formatStateLabel(state: string): string {
  return (state || "draft")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function describeCondition(conditions?: Record<string, any>): string | null {
  if (!conditions || Object.keys(conditions).length === 0) return null;
  const ops: Array<[string, string]> = [
    ["<=", "≤"],
    [">=", "≥"],
    ["<", "<"],
    [">", ">"],
    ["==", "="],
    ["!=", "≠"],
  ];
  for (const [opKey, symbol] of ops) {
    const pair = conditions[opKey];
    if (Array.isArray(pair) && pair.length === 2) {
      const varNode = pair[0];
      const threshold = pair[1];
      const fieldName = typeof varNode === "object" && varNode?.var ? String(varNode.var) : null;
      if (fieldName) {
        const prettyField = fieldName.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        return `Requires ${prettyField} ${symbol} ${String(threshold)}`;
      }
    }
  }
  return "Conditional approval rule applies";
}

function getRecordTitle(schema: ObjectSchema, record: RecordItem, role: UserRole): string {
  const visible = schema.fields.filter((f) => isFieldVisible(schema, f.name, role));
  const parts: string[] = [];
  for (const f of visible.slice(0, 2)) {
    const val = record.data?.[f.name];
    if (val !== undefined && val !== null && val !== "" && val !== "***MASKED***") {
      parts.push(String(val));
    }
  }
  return parts.length > 0 ? parts.join(" · ") : `${schema.name} Entry`;
}

export const RecordExplorer: React.FC<RecordExplorerProps> = ({
  schema,
  role,
  availableSchemas = [],
  onAskCopilot,
  onToast,
}) => {
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [referenceOptions, setReferenceOptions] = useState<
    Record<string, Array<{ id: string; label: string }>>
  >({});
  const [referenceLabels, setReferenceLabels] = useState<Record<string, Record<string, string>>>(
    {}
  );
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([]);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [hasNext, setHasNext] = useState(false);

  const [sortField, setSortField] = useState<string>("");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [csvExported, setCsvExported] = useState(false);

  const [selectedRecord, setSelectedRecord] = useState<RecordItem | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"details" | "activity">("details");
  const [activityEvents, setActivityEvents] = useState<AuditEventItem[]>([]);
  const [isLoadingActivity, setIsLoadingActivity] = useState(false);
  const [transitions, setTransitions] = useState<WorkflowTransition[]>([]);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const fetchRecords = useCallback(
    async (cursor?: string, stateOverride?: string) => {
      setIsLoading(true);
      setError(null);
      const activeState = stateOverride ?? statusFilter;
      try {
        const res = await api.listRecords(schema.slug, cursor, {
          state: activeState !== "all" ? activeState : undefined,
        });
        setRecords(res.records || []);
        setNextCursor(res.next_cursor);
        setHasNext(Boolean(res.has_next && res.next_cursor));
      } catch (err: any) {
        setError(err?.message || "Unable to load entries");
      } finally {
        setIsLoading(false);
      }
    },
    [schema.slug, statusFilter]
  );

  useEffect(() => {
    setSelectedRecord(null);
    setInspectorTab("details");
    setActivityEvents([]);
    setSearchQuery("");
    setStatusFilter("all");
    setCursorStack([]);
    setCurrentCursor(undefined);
    void fetchRecords(undefined, "all");
  }, [schema.slug, role]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const targetSlugs = Array.from(
      new Set(
        schema.fields
          .filter((f) => f.type === "reference" && f.target_type)
          .map((f) => String(f.target_type))
      )
    );
    if (targetSlugs.length === 0) {
      setReferenceOptions({});
      setReferenceLabels({});
      return;
    }

    let cancelled = false;
    const loadRefs = async () => {
      const nextOpts: Record<string, Array<{ id: string; label: string }>> = {};
      const nextLabels: Record<string, Record<string, string>> = {};
      await Promise.all(
        targetSlugs.map(async (targetSlug) => {
          try {
            const targetSchema = availableSchemas.find((s) => s.slug === targetSlug);
            const res = await api.listRecords(targetSlug);
            const items = res.records || [];
            const opts: Array<{ id: string; label: string }> = [];
            const labelsMap: Record<string, string> = {};
            for (const rec of items) {
              const title = targetSchema
                ? getRecordTitle(targetSchema, rec, role)
                : String(Object.values(rec.data || {})[0] || rec.id);
              opts.push({ id: rec.id, label: title });
              labelsMap[rec.id] = title;
            }
            nextOpts[targetSlug] = opts;
            nextLabels[targetSlug] = labelsMap;
          } catch {
            nextOpts[targetSlug] = [];
            nextLabels[targetSlug] = {};
          }
        })
      );
      if (!cancelled) {
        setReferenceOptions(nextOpts);
        setReferenceLabels(nextLabels);
      }
    };

    void loadRefs();
    return () => {
      cancelled = true;
    };
  }, [schema.fields, availableSchemas, role]);

  const handleNextPage = () => {
    if (!nextCursor) return;
    setCursorStack((prev) => [...prev, currentCursor]);
    setCurrentCursor(nextCursor);
    fetchRecords(nextCursor);
  };

  const handlePrevPage = () => {
    if (cursorStack.length === 0) return;
    const prevCursor = cursorStack[cursorStack.length - 1];
    setCursorStack((prev) => prev.slice(0, -1));
    setCurrentCursor(prevCursor);
    fetchRecords(prevCursor);
  };

  const loadTransitions = async (recId: string) => {
    try {
      const list = await api.listAvailableTransitions(schema.slug, recId);
      setTransitions(list);
    } catch {
      setTransitions([]);
    }
  };

  const loadActivity = async (recId: string) => {
    setIsLoadingActivity(true);
    try {
      const items = await api.listRecordActivity(schema.slug, recId);
      setActivityEvents(items);
    } catch {
      setActivityEvents([]);
    } finally {
      setIsLoadingActivity(false);
    }
  };

  const handleRowClick = async (rec: RecordItem) => {
    setSelectedRecord(rec);
    setInspectorTab("details");
    setInspectorError(null);
    setConfirmDelete(false);
    await Promise.all([loadTransitions(rec.id), loadActivity(rec.id)]);
  };

  const handleStatusFilterChange = (nextStatus: string) => {
    setStatusFilter(nextStatus);
    setCursorStack([]);
    setCurrentCursor(undefined);
    void fetchRecords(undefined, nextStatus);
  };

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDirection((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const visibleFields = useMemo(
    () => schema.fields.filter((f) => isFieldVisible(schema, f.name, role)),
    [schema, role]
  );

  const allStatuses = useMemo(() => {
    const stateSet = new Set<string>(schema.workflow?.states || []);
    for (const r of records) {
      if (r.state) stateSet.add(r.state);
    }
    return Array.from(stateSet);
  }, [schema.workflow?.states, records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = records.filter((rec) => {
      if (statusFilter !== "all" && (rec.state || "").toLowerCase() !== statusFilter.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      if ((rec.state || "").toLowerCase().includes(q)) return true;
      return visibleFields.some((f) => {
        const perm = getFieldPermission(schema, f.name, role);
        if (perm === "masked") return false;
        const val = rec.data?.[f.name];
        if (val === undefined || val === null) return false;
        return String(val).toLowerCase().includes(q);
      });
    });

    if (!sortField) return list;
    return [...list].sort((a, b) => {
      const va = a.data?.[sortField];
      const vb = b.data?.[sortField];
      if (va === vb) return 0;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      const cmp =
        typeof va === "number" && typeof vb === "number"
          ? va - vb
          : String(va).localeCompare(String(vb));
      return sortDirection === "asc" ? cmp : -cmp;
    });
  }, [records, statusFilter, searchQuery, visibleFields, schema, role, sortField, sortDirection]);

  // Smart KPI cards
  const kpis = useMemo(() => {
    const pendingCount = records.filter(
      (r) => !FINAL_STATES.has((r.state || "draft").toLowerCase())
    ).length;

    const numericField = visibleFields.find(
      (f) => f.type === "number" && getFieldPermission(schema, f.name, role) !== "masked"
    );
    let metricLabel = "Workflow Stages";
    let metricValue = String(schema.workflow?.states?.length || 1);

    if (numericField) {
      let sum = 0;
      let count = 0;
      for (const rec of filteredRecords) {
        const val = rec.data?.[numericField.name];
        if (typeof val === "number" && !Number.isNaN(val)) {
          sum += val;
          count += 1;
        }
      }
      if (count > 0 || records.length === 0) {
        const isCurrency =
          CURRENCY_HINT_RE.test(numericField.name) ||
          CURRENCY_HINT_RE.test(numericField.label || "");
        metricLabel = `Total ${numericField.label || numericField.name}`;
        metricValue = isCurrency
          ? new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: sum % 1 === 0 ? 0 : 2,
          }).format(sum)
          : new Intl.NumberFormat("en-US").format(sum);
      }
    }

    return {
      totalCount: filteredRecords.length,
      pendingCount,
      metricLabel,
      metricValue,
    };
  }, [records, filteredRecords, visibleFields, schema, role]);

  const handleExportCsv = () => {
    const headers = [...visibleFields.map((f) => f.label || f.name), "Status", "Updated"];
    const escapeCell = (v: unknown) => {
      const str = v === null || v === undefined ? "" : String(v);
      return `"${str.replace(/"/g, '""')}"`;
    };

    const rows = filteredRecords.map((rec) => {
      const cols = visibleFields.map((f) => {
        const perm = getFieldPermission(schema, f.name, role);
        if (perm === "masked") return "***MASKED***";
        const val = rec.data?.[f.name];
        return Array.isArray(val) ? val.join("; ") : val;
      });
      return [...cols, formatStateLabel(rec.state), rec.updated_at?.slice(0, 10) || ""]
        .map(escapeCell)
        .join(",");
    });

    const csvContent = [headers.map(escapeCell).join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${schema.slug}-${role}-export.csv`;
    a.click();
    URL.revokeObjectURL(url);

    setCsvExported(true);
    setTimeout(() => setCsvExported(false), 1800);
  };

  const handleCreateSubmit = async (data: Record<string, any>) => {
    setIsCreating(true);
    setCreateError(null);
    try {
      await api.createRecord(schema.slug, data);
      setIsCreateOpen(false);
      await fetchRecords(currentCursor);
      onToast?.("success", `${schema.name} created.`);
    } catch (err: any) {
      setCreateError(err?.message || "Could not create entry. Please review your fields.");
    } finally {
      setIsCreating(false);
    }
  };

  const handleUpdateSubmit = async (data: Record<string, any>) => {
    if (!selectedRecord) return;
    setIsSavingEdit(true);
    setInspectorError(null);
    try {
      const updated = await api.updateRecord(
        schema.slug,
        selectedRecord.id,
        selectedRecord.version,
        data
      );
      setSelectedRecord(updated);
      await fetchRecords(currentCursor);
      await Promise.all([loadTransitions(updated.id), loadActivity(updated.id)]);
      onToast?.("success", `${schema.name} changes saved.`);
    } catch (err: any) {
      if (String(err?.message || "").includes("412")) {
        setInspectorError(
          "This entry was updated by someone else while you had it open. Refresh the list to get the latest details."
        );
      } else {
        setInspectorError(err?.message || "Could not save changes.");
      }
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleTransition = async (transitionName: string) => {
    if (!selectedRecord) return;
    setIsTransitioning(true);
    setInspectorError(null);
    try {
      const updated = await api.executeTransition(
        schema.slug,
        selectedRecord.id,
        transitionName
      );
      setSelectedRecord(updated);
      await fetchRecords(currentCursor);
      await Promise.all([loadTransitions(updated.id), loadActivity(updated.id)]);
      onToast?.("success", `Stage moved to ${formatStateLabel(updated.state)}.`);
    } catch (err: any) {
      setInspectorError(err?.message || `Action "${transitionName}" is blocked by a rule or role.`);
    } finally {
      setIsTransitioning(false);
    }
  };

  const handleDeleteRecord = async () => {
    if (!selectedRecord) return;
    setIsDeleting(true);
    setInspectorError(null);
    try {
      await api.deleteRecord(schema.slug, selectedRecord.id, selectedRecord.version);
      setSelectedRecord(null);
      setConfirmDelete(false);
      await fetchRecords(currentCursor);
      onToast?.("info", `${schema.name} entry deleted.`);
    } catch (err: any) {
      setInspectorError(err?.message || "Failed to delete entry.");
    } finally {
      setIsDeleting(false);
    }
  };

  const workflowStates = schema.workflow?.states || [];
  const activeStepIdx = selectedRecord
    ? workflowStates.findIndex((s) => s.toLowerCase() === (selectedRecord.state || "").toLowerCase())
    : -1;
  const conditionHints = transitions
    .map((t) => ({ name: t.name, hint: describeCondition(t.conditions) }))
    .filter((item) => Boolean(item.hint));

  return (
    <div className="flex flex-col gap-4 lg:h-full lg:min-h-0">
      {/* Compact KPI Summary Strip */}
      <div className="grid shrink-0 grid-cols-1 gap-3.5 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Showing Entries
            </span>
            <Layers className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
          </div>
          <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums text-slate-900 dark:text-white">
            {kpis.totalCount}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Pending / In Progress
            </span>
            <span className="h-2.5 w-2.5 rounded-full bg-amber-400 ring-4 ring-amber-400/20" />
          </div>
          <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums text-slate-900 dark:text-white">
            {kpis.pendingCount}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {kpis.metricLabel}
            </span>
            <ShieldCheck className="h-4 w-4 text-emerald-500 dark:text-emerald-400" />
          </div>
          <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums text-slate-900 dark:text-white">
            {kpis.metricValue}
          </p>
        </div>
      </div>

      {/* Filter & Actions Toolbar */}
      <div className="flex shrink-0 flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${schema.name.toLowerCase()}s...`}
              className="w-full rounded-lg border border-slate-300 bg-slate-50/70 py-1.5 pr-8 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-950"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchRecords(currentCursor)}
              title="Refresh entries"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredRecords.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {csvExported ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                  <span>Exported</span>
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  <span>Export CSV</span>
                </>
              )}
            </button>

            {role !== "viewer" ? (
              <button
                type="button"
                onClick={() => {
                  setCreateError(null);
                  setIsCreateOpen(true);
                }}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Entry</span>
              </button>
            ) : (
              <span className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                View-only role
              </span>
            )}
          </div>
        </div>

        {/* Server-Backed Status Filter Pills */}
        {allStatuses.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800/80">
            <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Stage:
            </span>
            <button
              type="button"
              onClick={() => handleStatusFilterChange("all")}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${statusFilter === "all"
                ? "bg-indigo-600 text-white dark:bg-indigo-500"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                }`}
            >
              All
            </button>
            {allStatuses.map((st) => {
              const active = statusFilter.toLowerCase() === st.toLowerCase();
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => handleStatusFilterChange(st)}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${active
                    ? "bg-indigo-600 text-white dark:bg-indigo-500"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                    }`}
                >
                  {formatStateLabel(st)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          {onAskCopilot && (
            <button
              type="button"
              onClick={() => onAskCopilot(`Help me inspect ${schema.name} records`)}
              className="font-semibold underline"
            >
              Ask AI
            </button>
          )}
        </div>
      )}

      {/* Main Dynamic Table */}
      <SchemaTable
        className="lg:min-h-0 lg:flex-1"
        schema={schema}
        records={filteredRecords}
        role={role}
        referenceLabels={referenceLabels}
        isLoading={isLoading}
        sortField={sortField}
        sortDirection={sortDirection}
        onSort={handleSort}
        hasNextPage={hasNext}
        hasPrevPage={cursorStack.length > 0}
        onNextPage={handleNextPage}
        onPrevPage={handlePrevPage}
        onRowClick={handleRowClick}
      />

      {/* Slide-Over Record Inspector Sheet */}
      {selectedRecord && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            type="button"
            aria-label="Close entry inspector"
            className="fixed inset-0 cursor-default bg-slate-950/45 backdrop-blur-[2px]"
            onClick={() => setSelectedRecord(null)}
          />
          <div className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#0D1322]">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  {schema.name} Details
                </p>
                <h3 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
                  {getRecordTitle(schema, selectedRecord, role)}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50/60 px-6 py-2 dark:border-slate-800 dark:bg-slate-900/40">
              <button
                type="button"
                onClick={() => setInspectorTab("details")}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  inspectorTab === "details"
                    ? "bg-white text-indigo-700 shadow-2xs dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                Details &amp; Fields
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab("activity")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  inspectorTab === "activity"
                    ? "bg-white text-indigo-700 shadow-2xs dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                <span>Activity History</span>
                {activityEvents.length > 0 && (
                  <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                    {activityEvents.length}
                  </span>
                )}
              </button>
            </div>

            {inspectorTab === "activity" ? (
              <div className="flex-1 space-y-3 overflow-y-auto px-6 py-5">
                {isLoadingActivity ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                    <span>Loading audit trail...</span>
                  </div>
                ) : activityEvents.length === 0 ? (
                  <p className="py-10 text-center text-xs font-normal text-slate-500 dark:text-slate-400">
                    No activity recorded for this entry yet.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {activityEvents.map((ev) => (
                      <div
                        key={ev.event_id || ev.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/60"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium capitalize text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                              {ev.action}
                            </span>
                            {ev.version ? (
                              <span className="font-mono text-[11px] text-slate-500">
                                v{ev.version}
                              </span>
                            ) : null}
                          </div>
                          <span className="inline-flex items-center gap-1 text-[11px] font-normal text-slate-400">
                            <Clock className="h-3 w-3" />
                            {ev.timestamp ? new Date(ev.timestamp).toLocaleString() : "—"}
                          </span>
                        </div>
                        {ev.from_state && ev.to_state && (
                          <p className="mt-2 font-medium text-slate-700 dark:text-slate-200">
                            {formatStateLabel(ev.from_state)} → {formatStateLabel(ev.to_state)}
                          </p>
                        )}
                        {ev.changed_fields && ev.changed_fields.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {ev.changed_fields.map((fname) => (
                              <span
                                key={fname}
                                className="rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                              >
                                {fname}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {/* Visual Workflow Stepper */}
              {workflowStates.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70">
                  <p className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Progress
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {workflowStates.map((st, idx) => {
                      const isCurrent =
                        st.toLowerCase() === (selectedRecord.state || "").toLowerCase();
                      const isCompleted = activeStepIdx >= 0 && idx < activeStepIdx;
                      return (
                        <React.Fragment key={st}>
                          <div
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${isCurrent
                              ? "bg-indigo-600 text-white shadow-xs ring-2 ring-indigo-500/30 dark:bg-indigo-500"
                              : isCompleted
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                                : "bg-white text-slate-500 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700"
                              }`}
                          >
                            {isCompleted && <CheckCircle2 className="h-3.5 w-3.5" />}
                            <span>{formatStateLabel(st)}</span>
                          </div>
                          {idx < workflowStates.length - 1 && (
                            <span className="text-slate-300 dark:text-slate-600">→</span>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Workflow Stage Actions */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Stage Actions
                </p>
                <WorkflowActions
                  currentState={selectedRecord.state}
                  availableTransitions={transitions}
                  role={role}
                  isTransitioning={isTransitioning}
                  onTransition={handleTransition}
                />
                {conditionHints.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {conditionHints.map((c) => (
                      <p key={c.name} className="text-[11px] text-slate-500 dark:text-slate-400">
                        <strong className="capitalize">{c.name.replace(/_/g, " ")}:</strong>{" "}
                        {c.hint}
                      </p>
                    ))}
                  </div>
                )}
              </div>

              {inspectorError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {inspectorError}
                </div>
              )}

              {/* Editable Fields Form */}
              <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
                <h4 className="mb-3.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Entry Fields
                </h4>
                <SchemaForm
                  schema={schema}
                  initialData={selectedRecord.data}
                  role={role}
                  referenceOptions={referenceOptions}
                  isSubmitting={isSavingEdit}
                  onSubmit={handleUpdateSubmit}
                  onCancel={() => setSelectedRecord(null)}
                />
              </div>

              {/* Danger Zone Delete */}
              {(role === "admin" || role === "editor") && (
                <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                  {!confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete Entry</span>
                    </button>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/80 p-3 dark:border-rose-500/30 dark:bg-rose-950/30">
                      <span className="text-xs font-medium text-rose-800 dark:text-rose-200">
                        Permanently remove this entry?
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(false)}
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={handleDeleteRecord}
                          className="rounded-md bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {isDeleting ? "Deleting..." : "Confirm Delete"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            )}
          </div>
        </div>
      )}

      {/* Create Entry Slide-Over Sheet */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            type="button"
            aria-label="Close create entry panel"
            className="fixed inset-0 cursor-default bg-slate-950/45 backdrop-blur-[2px]"
            onClick={() => setIsCreateOpen(false)}
          />
          <div className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#0D1322]">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  {schema.name}
                </p>
                <h3 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
                  Create New Entry
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {createError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                  {createError}
                </div>
              )}
              <SchemaForm
                schema={schema}
                role={role}
                referenceOptions={referenceOptions}
                isSubmitting={isCreating}
                submitLabel={`Create ${schema.name}`}
                onSubmit={handleCreateSubmit}
                onCancel={() => setIsCreateOpen(false)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
