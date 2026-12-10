import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, GitBranch, Lock, Plus, Save, ShieldAlert, Trash2, X } from "lucide-react";
import { ObjectSchema, UserRole, WorkflowDefinition, WorkflowTransition } from "@schemaloom/schema-renderer";
import { api } from "../api/client";
import { MermaidRenderer } from "./MermaidRenderer";

interface WorkflowEditorProps {
  schema: ObjectSchema;
  role: UserRole;
  isDark?: boolean;
  onSaved: (updated: ObjectSchema) => Promise<void> | void;
}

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
        return `${formatStateLabel(fieldName)} ${symbol} ${String(threshold)}`;
      }
    }
  }
  return "Custom rule";
}

export const WorkflowEditor: React.FC<WorkflowEditorProps> = ({
  schema,
  role,
  isDark = false,
  onSaved,
}) => {
  const initialWf: WorkflowDefinition = schema.workflow || {
    initial_state: "draft",
    states: ["draft"],
    transitions: [],
  };

  const [states, setStates] = useState<string[]>(initialWf.states || ["draft"]);
  const [initialState, setInitialState] = useState<string>(initialWf.initial_state || "draft");
  const [transitions, setTransitions] = useState<WorkflowTransition[]>(initialWf.transitions || []);

  const [newStateInput, setNewStateInput] = useState("");
  const [newRuleName, setNewRuleName] = useState("");
  const [newFrom, setNewFrom] = useState(initialWf.initial_state || "draft");
  const [newTo, setNewTo] = useState((initialWf.states || [])[1] || initialWf.initial_state || "draft");
  const [newRoles, setNewRoles] = useState<UserRole[]>(["admin"]);

  // Optional numeric/text condition builder
  const [condField, setCondField] = useState<string>("");
  const [condOp, setCondOp] = useState<"<=" | ">=" | "==">("<=");
  const [condValue, setCondValue] = useState<string>("");

  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const wf = schema.workflow || { initial_state: "draft", states: ["draft"], transitions: [] };
    setStates(wf.states || ["draft"]);
    setInitialState(wf.initial_state || "draft");
    setTransitions(wf.transitions || []);
    setNewFrom(wf.initial_state || "draft");
    setNewTo((wf.states || [])[1] || wf.initial_state || "draft");
    setIsDirty(false);
    setSaveMessage(null);
    setSaveError(null);
  }, [schema]);

  const canEdit = role === "admin";

  const mermaidChart = useMemo(() => {
    if (!states.length) return "flowchart LR\n  draft([Draft])";
    const lines: string[] = ["flowchart LR"];
    for (const st of states) {
      const safeId = st.replace(/[^a-zA-Z0-9_]/g, "_");
      const label = formatStateLabel(st);
      if (st === initialState) {
        lines.push(`  ${safeId}(["${label} (Start)"])`);
      } else {
        lines.push(`  ${safeId}["${label}"]`);
      }
    }
    for (const t of transitions) {
      const fromId = (t.from_state || "").replace(/[^a-zA-Z0-9_]/g, "_");
      const toId = (t.to_state || "").replace(/[^a-zA-Z0-9_]/g, "_");
      const label = formatStateLabel(t.name);
      if (fromId && toId) {
        lines.push(`  ${fromId} -->|"${label}"| ${toId}`);
      }
    }
    return lines.join("\n");
  }, [states, initialState, transitions]);

  const slugifyToken = (input: string): string => {
    let cleaned = input.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
    while (cleaned.startsWith("_")) cleaned = cleaned.slice(1);
    while (cleaned.endsWith("_")) cleaned = cleaned.slice(0, -1);
    return cleaned;
  };

  const handleAddStage = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = slugifyToken(newStateInput);
    if (!raw || states.includes(raw)) return;
    setStates((prev) => [...prev, raw]);
    setNewStateInput("");
    setIsDirty(true);
  };

  const handleRemoveStage = (st: string) => {
    if (st === initialState || states.length <= 1) return;
    setStates((prev) => prev.filter((s) => s !== st));
    setTransitions((prev) => prev.filter((t) => t.from_state !== st && t.to_state !== st));
    setIsDirty(true);
  };

  const toggleRole = (r: UserRole) => {
    setNewRoles((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]));
  };

  const handleAddTransition = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = slugifyToken(newRuleName);
    if (!cleanName || !newFrom || !newTo || newRoles.length === 0) return;

    let conditions: Record<string, any> | undefined;
    if (condField && condValue.trim() !== "") {
      const fieldMeta = schema.fields.find((f) => f.name === condField);
      const valParsed = fieldMeta?.type === "number" ? Number(condValue) : condValue.trim();
      conditions = {
        [condOp]: [{ var: condField }, valParsed],
      };
    }

    const nextTransition: WorkflowTransition = {
      name: cleanName,
      from_state: newFrom,
      to_state: newTo,
      roles: newRoles,
      ...(conditions ? { conditions } : {}),
    };

    setTransitions((prev) => [...prev, nextTransition]);
    setNewRuleName("");
    setCondField("");
    setCondValue("");
    setIsDirty(true);
  };

  const handleRemoveTransition = (idx: number) => {
    setTransitions((prev) => prev.filter((_, i) => i !== idx));
    setIsDirty(true);
  };

  const handleSaveWorkflow = async () => {
    setIsSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      await api.saveDraftSchema({
        slug: schema.slug,
        name: schema.name,
        description: schema.description || "",
        fields: schema.fields,
        workflow: {
          initial_state: initialState,
          states,
          transitions,
        },
        permissions: schema.permissions,
      });
      const published = await api.publishDraftSchema(schema.slug, true);
      setIsDirty(false);
      setSaveMessage("Approval workflow updated and live.");
      await onSaved(published);
    } catch (err: any) {
      setSaveError(err?.message || "Failed to publish workflow changes.");
    } finally {
      setIsSaving(false);
    }
  };

  const conditionFields = schema.fields.filter((f) => f.type === "number" || f.type === "text" || f.type === "enum");

  return (
    <div className="space-y-5">
      {!canEdit && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>
            Viewing approval workflow as <strong>{role}</strong>. Switch to <strong>Admin</strong> in
            the sidebar to add stages or rules.
          </span>
        </div>
      )}

      {/* Header Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
            <GitBranch className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              {schema.name} Approval Flow
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Define stages, role permissions, and conditional checks between transitions.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {isDirty && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              Unsaved changes
            </span>
          )}
          {canEdit && (
            <button
              type="button"
              disabled={!isDirty || isSaving}
              onClick={handleSaveWorkflow}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{isSaving ? "Publishing..." : "Save & Publish Flow"}</span>
            </button>
          )}
        </div>
      </div>

      {saveMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {saveError}
        </div>
      )}

      {/* Stages Strip */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
              Stages:
            </span>
            {states.map((st) => (
              <span
                key={st}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  st === initialState
                    ? "bg-indigo-600 text-white dark:bg-indigo-500"
                    : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                }`}
              >
                <span>{formatStateLabel(st)}</span>
                {st === initialState && (
                  <span className="text-[10px] font-normal opacity-80">(Start)</span>
                )}
                {canEdit && st !== initialState && (
                  <button
                    type="button"
                    onClick={() => handleRemoveStage(st)}
                    className="rounded-full p-0.5 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                    title="Remove stage"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </div>

          {canEdit && (
            <form onSubmit={handleAddStage} className="flex items-center gap-2">
              <input
                type="text"
                value={newStateInput}
                onChange={(e) => setNewStateInput(e.target.value)}
                placeholder="New stage (e.g. Paid)"
                className="w-40 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={!newStateInput.trim()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Stage
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Main Split: Transitions + Live Diagram */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Transition Rules */}
        <div className="space-y-4 lg:col-span-5">
          <div className="space-y-2.5">
            {transitions.map((t, idx) => {
              const condText = describeCondition(t.conditions);
              return (
                <div
                  key={`${t.name}-${idx}`}
                  className="flex items-start justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs dark:border-slate-800 dark:bg-slate-900/90"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                      <span>{formatStateLabel(t.name)}</span>
                      <span className="font-normal text-slate-400">·</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                        {formatStateLabel(t.from_state)}
                      </span>
                      <ArrowRight className="h-3 w-3 text-indigo-500" />
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                        {formatStateLabel(t.to_state)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(t.roles || []).map((r) => (
                        <span
                          key={r}
                          className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {r}
                        </span>
                      ))}
                      {condText && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                          <Lock className="h-2.5 w-2.5" />
                          {condText}
                        </span>
                      )}
                    </div>
                  </div>

                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => handleRemoveTransition(idx)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                      title="Delete transition rule"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {canEdit && (
            <form
              onSubmit={handleAddTransition}
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/90"
            >
              <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                Add Action Rule
              </h4>

              <div>
                <label
                  htmlFor="wf-rule-label"
                  className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Action Button Label
                </label>
                <input
                  id="wf-rule-label"
                  type="text"
                  required
                  value={newRuleName}
                  onChange={(e) => setNewRuleName(e.target.value)}
                  placeholder="e.g. Mark as Paid, Escalate"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="wf-from-stage"
                    className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    From Stage
                  </label>
                  <select
                    id="wf-from-stage"
                    value={newFrom}
                    onChange={(e) => setNewFrom(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  >
                    {states.map((s) => (
                      <option key={s} value={s}>
                        {formatStateLabel(s)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="wf-to-stage"
                    className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    To Stage
                  </label>
                  <select
                    id="wf-to-stage"
                    value={newTo}
                    onChange={(e) => setNewTo(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  >
                    {states.map((s) => (
                      <option key={s} value={s}>
                        {formatStateLabel(s)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Allowed Roles
                </span>
                <div className="flex gap-2">
                  {(["admin", "editor", "viewer"] as UserRole[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => toggleRole(r)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold capitalize transition-colors ${
                        newRoles.includes(r)
                          ? "bg-indigo-600 text-white dark:bg-indigo-500"
                          : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              {conditionFields.length > 0 && (
                <div>
                  <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Optional Condition Rule
                  </span>
                  <div className="grid grid-cols-12 gap-1.5">
                    <select
                      value={condField}
                      onChange={(e) => setCondField(e.target.value)}
                      className="col-span-5 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                    >
                      <option value="">No condition</option>
                      {conditionFields.map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.label || f.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={condOp}
                      onChange={(e) => setCondOp(e.target.value as "<=" | ">=" | "==")}
                      disabled={!condField}
                      className="col-span-3 rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-xs text-slate-900 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                    >
                      <option value="<=">&le;</option>
                      <option value=">=">&ge;</option>
                      <option value="==">=</option>
                    </select>
                    <input
                      type="text"
                      disabled={!condField}
                      value={condValue}
                      onChange={(e) => setCondValue(e.target.value)}
                      placeholder="Value"
                      className="col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={!newRuleName.trim() || newRoles.length === 0}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-45 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Rule
              </button>
            </form>
          )}
        </div>

        {/* Right: Visual State Machine Diagram */}
        <div className="lg:col-span-7">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
            <div className="mb-3 flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Visual Approval Map
              </h4>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                Live state transitions
              </span>
            </div>
            <MermaidRenderer chart={mermaidChart} isDark={isDark} />
          </div>
        </div>
      </div>
    </div>
  );
};
