import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, Database, Layers, ShieldCheck, X } from "lucide-react";
import { CopilotApprovalPayload } from "../../api/client";

interface ApprovalPreviewCardProps {
  payload: CopilotApprovalPayload;
  resolvedDecision?: "approve" | "reject";
  isBusy?: boolean;
  onDecision: (approved: boolean) => void;
}

export const ApprovalPreviewCard: React.FC<ApprovalPreviewCardProps> = ({
  payload,
  resolvedDecision,
  isBusy = false,
  onDecision,
}) => {
  const [showJson, setShowJson] = useState(false);

  const isSchemaProposal = payload.action === "propose_object_schema";
  const isResolved = Boolean(resolvedDecision);
  const proposedFields = payload.schema?.fields || [];
  const workflowStates = payload.schema?.workflow?.states || [];
  const proposedRecords = payload.records || [];

  return (
    <div
      className={`my-2 rounded-xl border p-3.5 shadow-xs transition-colors ${
        resolvedDecision === "approve"
          ? "border-emerald-300 bg-emerald-50/80 dark:border-emerald-500/40 dark:bg-emerald-950/30"
          : resolvedDecision === "reject"
            ? "border-slate-200 bg-slate-100/70 opacity-80 dark:border-slate-700 dark:bg-slate-900/60"
            : "border-amber-300 bg-amber-50/70 dark:border-amber-500/40 dark:bg-slate-900/95"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <div
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
              isSchemaProposal
                ? "bg-indigo-100 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300"
                : "bg-sky-100 text-sky-600 dark:bg-sky-500/20 dark:text-sky-300"
            }`}
          >
            {isSchemaProposal ? <Layers className="h-4 w-4" /> : <Database className="h-4 w-4" />}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                {payload.title ||
                  (isSchemaProposal
                    ? `Create "${payload.schema?.name || "Custom Object"}"`
                    : `Add ${proposedRecords.length} ${payload.schema_name || payload.object_type || ""} Entries`)}
              </span>
              {!isResolved && (
                <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  Confirmation Required
                </span>
              )}
            </div>
            {payload.schema?.description && (
              <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                {payload.schema.description}
              </p>
            )}
          </div>
        </div>
      </div>

      {isSchemaProposal && proposedFields.length > 0 && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {proposedFields.map((f) => (
              <span
                key={f.name}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-200"
              >
                <span className="font-medium">{f.label || f.name}</span>
                <span className="rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  {f.type}
                </span>
                {f.required && <span className="text-rose-500">*</span>}
                {(f.unique || payload.unique_keys?.includes(f.name)) && (
                  <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                    unique
                  </span>
                )}
              </span>
            ))}
          </div>

          {workflowStates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
              <span>Stages:</span>
              {workflowStates.map((st, idx) => (
                <React.Fragment key={st}>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {st.replace(/_/g, " ")}
                  </span>
                  {idx < workflowStates.length - 1 && <span>→</span>}
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      )}

      {!isSchemaProposal && proposedRecords.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {proposedRecords.slice(0, 3).map((rec, idx) => (
            <div
              key={idx}
              className="truncate rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-700 dark:border-slate-700/80 dark:bg-slate-950/70 dark:text-slate-200"
            >
              {Object.entries(rec)
                .map(([k, v]) => `${k}: ${String(v)}`)
                .join("  ·  ")}
            </div>
          ))}
          {proposedRecords.length > 3 && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              +{proposedRecords.length - 3} more entries ready to save
            </p>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setShowJson((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
        >
          {showJson ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          <span>{showJson ? "Hide details" : "View details"}</span>
        </button>

        {isResolved ? (
          <span
            className={`inline-flex items-center gap-1 text-xs font-semibold ${
              resolvedDecision === "approve"
                ? "text-emerald-700 dark:text-emerald-300"
                : "text-slate-500 dark:text-slate-400"
            }`}
          >
            {resolvedDecision === "approve" ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5" />
                Saved to Workspace
              </>
            ) : (
              <>
                <X className="h-3.5 w-3.5" />
                Cancelled
              </>
            )}
          </span>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onDecision(false)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onDecision(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Approve &amp; Save
            </button>
          </div>
        )}
      </div>

      {showJson && (
        <pre className="mt-2.5 max-h-48 overflow-auto rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-slate-200 dark:bg-slate-950">
          {JSON.stringify(payload, null, 2)}
        </pre>
      )}
    </div>
  );
};
