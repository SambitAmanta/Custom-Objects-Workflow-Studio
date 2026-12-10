import React from "react";
import { ArrowRight, Loader2, ShieldAlert } from "lucide-react";
import { UserRole, WorkflowTransition } from "../types";

export interface WorkflowActionsProps {
  currentState: string;
  transitions?: WorkflowTransition[];
  availableTransitions?: WorkflowTransition[];
  role?: UserRole;
  onTransition: (transitionName: string) => void | Promise<void>;
  isTransitioning?: boolean;
  loading?: boolean;
  disabled?: boolean;
}

function getTransitionButtonStyle(name: string, toState: string): string {
  const token = `${name} ${toState}`.toLowerCase();
  if (/(approve|accept|pay|complete|resolve|publish)/.test(token)) {
    return "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25";
  }
  if (/(reject|decline|cancel|void|close|fail)/.test(token)) {
    return "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/25";
  }
  return "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25";
}

function formatStateName(state: string): string {
  return (state || "draft")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export const WorkflowActions: React.FC<WorkflowActionsProps> = ({
  currentState,
  transitions,
  availableTransitions,
  role,
  onTransition,
  isTransitioning = false,
  loading = false,
  disabled = false,
}) => {
  const sourceList = availableTransitions ?? transitions ?? [];
  const roleLower = role?.toLowerCase();

  const matching = sourceList.filter((t) => {
    const matchesFrom = !t.from_state || t.from_state === currentState || t.from_state === "*";
    const allowedRoles = (t.roles || []).map((r) => r.toLowerCase());
    const matchesRole = !roleLower || allowedRoles.length === 0 || allowedRoles.includes(roleLower);
    return matchesFrom && matchesRole;
  });

  const busy = isTransitioning || loading;

  if (matching.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span>
          No actions available from{" "}
          <strong className="font-semibold text-slate-700 dark:text-slate-200">
            {formatStateName(currentState)}
          </strong>
          {role ? ` for role (${role})` : ""}.
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {matching.map((t) => {
        const styleClass = getTransitionButtonStyle(t.name, t.to_state);
        return (
          <button
            key={t.name}
            type="button"
            disabled={disabled || busy}
            onClick={() => onTransition(t.name)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50 ${styleClass}`}
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ArrowRight className="h-3.5 w-3.5" />
            )}
            <span className="capitalize">{t.name.replace(/_/g, " ")}</span>
            <span className="text-[11px] font-normal opacity-75">
              → {formatStateName(t.to_state)}
            </span>
          </button>
        );
      })}
    </div>
  );
};
