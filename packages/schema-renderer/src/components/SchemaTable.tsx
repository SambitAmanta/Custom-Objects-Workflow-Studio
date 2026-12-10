import React from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Link2,
  Loader2,
  Lock,
} from "lucide-react";
import { FieldDefinition, ObjectSchema, RecordItem, UserRole } from "../types";
import { getFieldPermission, isFieldVisible } from "../utils/permissions";

export interface SchemaTableProps {
  schema: ObjectSchema;
  records: RecordItem[];
  role?: UserRole;
  onRowClick?: (record: RecordItem) => void;
  sortBy?: string;
  sortDir?: "asc" | "desc" | string;
  sortField?: string;
  sortDirection?: "asc" | "desc" | string;
  onSort?: (fieldName: string) => void;
  hasNextPage?: boolean;
  hasPrevPage?: boolean;
  onNextPage?: () => void;
  onPrevPage?: () => void;
  isLoading?: boolean;
  emptyMessage?: string;
  className?: string;
  referenceLabels?: Record<string, Record<string, string>>;
}

const CURRENCY_HINT_RE = /(amount|price|total|cost|budget|fee|salary|revenue|\$)/i;

function getStateBadgeStyle(state: string): {
  pill: string;
  dot: string;
} {
  const s = (state || "").toLowerCase();
  if (["approved", "active", "completed", "paid", "resolved", "published"].includes(s)) {
    return {
      pill: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/25",
      dot: "bg-emerald-500 dark:bg-emerald-400",
    };
  }
  if (["rejected", "cancelled", "failed", "closed", "archived"].includes(s)) {
    return {
      pill: "bg-rose-50 text-rose-700 ring-1 ring-rose-600/20 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/25",
      dot: "bg-rose-500 dark:bg-rose-400",
    };
  }
  if (["submitted", "pending", "pending_review", "in_review", "open", "in_progress"].includes(s)) {
    return {
      pill: "bg-amber-50 text-amber-700 ring-1 ring-amber-600/20 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/25",
      dot: "bg-amber-500 dark:bg-amber-400",
    };
  }
  return {
    pill: "bg-slate-100 text-slate-700 ring-1 ring-slate-600/15 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600/35",
    dot: "bg-slate-400 dark:bg-slate-500",
  };
}

function formatStateLabel(state: string): string {
  if (!state) return "Draft";
  return state
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatDateDisplay(val: any): string {
  if (!val) return "—";
  const parsed = new Date(val);
  if (Number.isNaN(parsed.getTime())) return String(val);
  return parsed.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function renderCellValue(
  field: FieldDefinition,
  value: any,
  isMasked: boolean,
  referenceLabels?: Record<string, Record<string, string>>
): React.ReactNode {
  if (isMasked || value === "***MASKED***") {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500 ring-1 ring-slate-200 dark:bg-slate-800/90 dark:text-slate-400 dark:ring-slate-700"
        title="Masked for your current role"
      >
        <Lock className="h-3 w-3 shrink-0" />
        <span>***MASKED***</span>
      </span>
    );
  }

  if (value === undefined || value === null || value === "") {
    return <span className="text-slate-400 dark:text-slate-600">—</span>;
  }

  if (field.type === "boolean") {
    const truthy = Boolean(value);
    return (
      <span
        className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${
          truthy
            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
        }`}
      >
        {truthy ? "Yes" : "No"}
      </span>
    );
  }

  if (field.type === "number" && typeof value === "number") {
    const isCurrency = CURRENCY_HINT_RE.test(field.name) || CURRENCY_HINT_RE.test(field.label || "");
    const formatted = isCurrency
      ? new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: "USD",
          maximumFractionDigits: value % 1 === 0 ? 0 : 2,
        }).format(value)
      : new Intl.NumberFormat("en-US").format(value);
    return (
      <span className="font-medium tabular-nums text-slate-900 dark:text-slate-100">
        {formatted}
      </span>
    );
  }

  if (field.type === "date") {
    return (
      <span className="tabular-nums text-slate-600 dark:text-slate-300">
        {formatDateDisplay(value)}
      </span>
    );
  }

  if (field.type === "list" && Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="text-slate-400 dark:text-slate-600">—</span>;
    }
    return (
      <div className="flex flex-wrap items-center gap-1">
        {value.slice(0, 3).map((item, idx) => (
          <span
            key={idx}
            className="inline-flex items-center rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
          >
            {String(item)}
          </span>
        ))}
        {value.length > 3 && (
          <span className="text-xs text-slate-500 dark:text-slate-400">+{value.length - 3}</span>
        )}
      </div>
    );
  }

  if (field.type === "enum") {
    return (
      <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
        {String(value)}
      </span>
    );
  }

  if (field.type === "reference") {
    const linkedLabel = referenceLabels?.[field.target_type || ""]?.[String(value)];
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
        <Link2 className="h-3 w-3 shrink-0" />
        <span>{linkedLabel || String(value)}</span>
      </span>
    );
  }

  return <span className="text-slate-700 dark:text-slate-200">{String(value)}</span>;
}

export const SchemaTable: React.FC<SchemaTableProps> = ({
  schema,
  records,
  role = "viewer",
  onRowClick,
  sortBy,
  sortDir,
  sortField,
  sortDirection,
  onSort,
  hasNextPage = false,
  hasPrevPage = false,
  onNextPage,
  onPrevPage,
  isLoading = false,
  emptyMessage = "No entries match your view yet. Click '+ New Entry' or ask SchemaLoom Assistant to add data.",
  className = "",
  referenceLabels,
}) => {
  const activeSortField = sortField ?? sortBy;
  const activeSortDirection = sortDirection ?? sortDir;
  const visibleFields = schema.fields.filter((f) => isFieldVisible(schema, f.name, role));

  if (isLoading && (!records || records.length === 0)) {
    return (
      <div className="flex items-center justify-center gap-2.5 rounded-xl border border-slate-200 bg-white py-14 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
        <span>Loading entries...</span>
      </div>
    );
  }

  if (!records || records.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white/70 px-6 py-14 text-center dark:border-slate-700/80 dark:bg-slate-900/50">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
          <Inbox className="h-5 w-5" />
        </div>
        <p className="max-w-sm text-sm font-medium text-slate-700 dark:text-slate-300">
          {emptyMessage}
        </p>
      </div>
    );
  }

  const showPaginationFooter = Boolean(onNextPage || onPrevPage || hasNextPage || hasPrevPage);

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900/90 ${className}`}
    >
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-collapse text-left text-sm">
          <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_rgba(226,232,240,0.95)] dark:bg-[#0D1322] dark:shadow-[0_1px_0_0_rgba(30,41,59,0.95)]">
            <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {visibleFields.map((field) => {
                const sortable = Boolean(onSort);
                const isSorted = activeSortField === field.name;
                return (
                  <th
                    key={field.name}
                    onClick={() => sortable && onSort?.(field.name)}
                    className={`whitespace-nowrap px-4 py-3 ${
                      sortable
                        ? "cursor-pointer select-none hover:text-slate-900 dark:hover:text-slate-100"
                        : ""
                    }`}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span>{field.label || field.name}</span>
                      {isSorted &&
                        (activeSortDirection === "asc" ? (
                          <ArrowUp className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
                        ))}
                    </span>
                  </th>
                );
              })}
              <th className="whitespace-nowrap px-4 py-3">Status</th>
              <th className="whitespace-nowrap px-4 py-3">Updated</th>
              {onRowClick && <th className="w-8 px-3 py-3" aria-label="Open entry" />}
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {records.map((record, rowIdx) => {
              const badge = getStateBadgeStyle(record.state);
              return (
                <tr
                  key={record.id || rowIdx}
                  onClick={() => onRowClick?.(record)}
                  className={`group transition-colors ${
                    onRowClick
                      ? "cursor-pointer hover:bg-indigo-50/50 dark:hover:bg-indigo-950/30"
                      : "hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                  }`}
                >
                  {visibleFields.map((field, fieldIdx) => {
                    const perm = getFieldPermission(schema, field.name, role);
                    const val = record.data?.[field.name];
                    return (
                      <td
                        key={field.name}
                        className={`px-4 py-3.5 align-middle ${
                          fieldIdx === 0 ? "font-medium text-slate-900 dark:text-slate-100" : ""
                        }`}
                      >
                        {renderCellValue(field, val, perm === "masked", referenceLabels)}
                      </td>
                    );
                  })}

                  <td className="whitespace-nowrap px-4 py-3.5 align-middle">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${badge.pill}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
                      <span>{formatStateLabel(record.state)}</span>
                    </span>
                  </td>

                  <td className="whitespace-nowrap px-4 py-3.5 align-middle text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {formatDateDisplay(record.updated_at)}
                  </td>

                  {onRowClick && (
                    <td className="px-3 py-3.5 text-right align-middle">
                      <ChevronRight className="inline-block h-4 w-4 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:text-indigo-500 dark:text-slate-600 dark:group-hover:text-indigo-400" />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {showPaginationFooter && (
        <div className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-slate-50/80 px-4 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/70 dark:text-slate-400">
          <span>
            Showing <strong className="font-semibold text-slate-700 dark:text-slate-200">{records.length}</strong>{" "}
            {records.length === 1 ? "entry" : "entries"}
          </span>

          {(hasPrevPage || hasNextPage) && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!hasPrevPage}
                onClick={onPrevPage}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>
              <button
                type="button"
                disabled={!hasNextPage}
                onClick={onNextPage}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
