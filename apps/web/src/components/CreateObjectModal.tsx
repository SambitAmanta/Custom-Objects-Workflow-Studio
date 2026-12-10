import React, { useState } from "react";
import { Layers, Loader2, Plus, Trash2, X } from "lucide-react";
import { FieldDefinition, FieldType, ObjectSchema } from "@schemaloom/schema-renderer";
import { api } from "../api/client";

interface CreateObjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingSchemas: ObjectSchema[];
  onCreated: (created: ObjectSchema) => Promise<void> | void;
}

interface DraftFieldRow {
  label: string;
  type: FieldType;
  required: boolean;
  unique: boolean;
  options: string;
  targetType: string;
}

function slugifyIdentifier(raw: string, fallback: string): string {
  let cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  while (cleaned.startsWith("_")) cleaned = cleaned.slice(1);
  while (cleaned.endsWith("_")) cleaned = cleaned.slice(0, -1);
  if (!cleaned) return fallback;
  return /^[a-z]/.test(cleaned) ? cleaned.slice(0, 48) : `obj_${cleaned}`.slice(0, 48);
}

export const CreateObjectModal: React.FC<CreateObjectModalProps> = ({
  isOpen,
  onClose,
  existingSchemas,
  onCreated,
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [stagesText, setStagesText] = useState("Draft, In Review, Approved");
  const [fields, setFields] = useState<DraftFieldRow[]>([
    { label: "Title", type: "text", required: true, unique: false, options: "", targetType: "" },
    { label: "Status Notes", type: "text", required: false, unique: false, options: "", targetType: "" },
  ]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const updateField = (idx: number, patch: Partial<DraftFieldRow>) => {
    setFields((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const addEmptyField = () => {
    setFields((prev) => [
      ...prev,
      { label: "", type: "text", required: false, unique: false, options: "", targetType: "" },
    ]);
  };

  const removeField = (idx: number) => {
    if (fields.length <= 1) return;
    setFields((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanName = name.trim();
    if (!cleanName) {
      setError("Object name is required.");
      return;
    }

    let slug = slugifyIdentifier(cleanName, "custom_object");
    let suffix = 2;
    while (existingSchemas.some((s) => s.slug === slug)) {
      slug = `${slugifyIdentifier(cleanName, "custom_object").slice(0, 40)}_${suffix}`;
      suffix += 1;
    }

    const compiledFields: FieldDefinition[] = [];
    const seenKeys = new Set<string>();
    for (const row of fields) {
      const labelClean = row.label.trim();
      if (!labelClean) continue;
      let key = slugifyIdentifier(labelClean, "field");
      let kIdx = 2;
      while (seenKeys.has(key)) {
        key = `${slugifyIdentifier(labelClean, "field").slice(0, 40)}_${kIdx}`;
        kIdx += 1;
      }
      seenKeys.add(key);

      const f: FieldDefinition = {
        name: key,
        label: labelClean,
        type: row.type,
        required: row.required,
        unique: row.unique,
      };
      if (row.type === "enum") {
        const opts = row.options
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        f.options = opts.length > 0 ? opts : ["Low", "Medium", "High"];
      }
      if (row.type === "list") {
        f.item_type = "text";
      }
      if (row.type === "reference") {
        const target = row.targetType || existingSchemas[0]?.slug || "";
        if (!target) {
          setError(`Select a linked object for "${labelClean}".`);
          return;
        }
        f.target_type = target;
      }
      compiledFields.push(f);
    }

    if (compiledFields.length === 0) {
      setError("Add at least one named field.");
      return;
    }

    const rawStages = stagesText
      .split(",")
      .map((s) => slugifyIdentifier(s, ""))
      .filter(Boolean);
    const states = Array.from(new Set(rawStages.length > 0 ? rawStages : ["draft", "approved"]));
    const transitions =
      states.length > 1
        ? states.slice(0, -1).map((fromState, idx) => ({
            name: `move_to_${states[idx + 1]}`,
            from_state: fromState,
            to_state: states[idx + 1],
            roles: ["admin", "editor"],
          }))
        : [];

    setIsSaving(true);
    try {
      await api.saveDraftSchema({
        slug,
        name: cleanName,
        description: description.trim(),
        fields: compiledFields,
        workflow: {
          initial_state: states[0],
          states,
          transitions,
        },
        permissions: { field_permissions: {} },
      });
      const published = await api.publishDraftSchema(slug, true);
      setName("");
      setDescription("");
      await onCreated(published);
      onClose();
    } catch (err: any) {
      setError(err?.message || "Failed to create custom object.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="Close new object panel"
        className="fixed inset-0 cursor-default bg-slate-950/45 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#0D1322]">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
              <Layers className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                New Custom Object
              </h3>
              <p className="text-xs font-normal text-slate-500 dark:text-slate-400">
                Define fields and workflow stages directly without AI
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                {error}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="new-obj-name"
                  className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Object Name
                </label>
                <input
                  id="new-obj-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Support Ticket, Vendor Contract, Asset"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="new-obj-desc"
                  className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Description
                </label>
                <input
                  id="new-obj-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional short note on what this object tracks"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="new-obj-stages"
                  className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Workflow Stages (comma-separated)
                </label>
                <input
                  id="new-obj-stages"
                  type="text"
                  value={stagesText}
                  onChange={(e) => setStagesText(e.target.value)}
                  placeholder="Draft, In Review, Approved"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Fields ({fields.length})
                </span>
                <button
                  type="button"
                  onClick={addEmptyField}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Field
                </button>
              </div>

              {fields.map((row, idx) => (
                <div
                  key={`draft-field-${idx}`}
                  className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/60"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      required
                      aria-label={`Field ${idx + 1} label`}
                      value={row.label}
                      onChange={(e) => updateField(idx, { label: e.target.value })}
                      placeholder="Field label"
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/80 dark:text-slate-100"
                    />
                    <select
                      aria-label={`Field ${idx + 1} type`}
                      value={row.type}
                      onChange={(e) => updateField(idx, { type: e.target.value as FieldType })}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/80 dark:text-slate-100"
                    >
                      <option value="text">Text</option>
                      <option value="number">Number</option>
                      <option value="enum">Dropdown</option>
                      <option value="date">Date</option>
                      <option value="boolean">Yes / No</option>
                      <option value="list">Tag List</option>
                      {existingSchemas.length > 0 && <option value="reference">Link to Object</option>}
                    </select>
                    {fields.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeField(idx)}
                        aria-label={`Remove field ${idx + 1}`}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {row.type === "enum" && (
                    <input
                      type="text"
                      aria-label={`Field ${idx + 1} dropdown choices`}
                      value={row.options}
                      onChange={(e) => updateField(idx, { options: e.target.value })}
                      placeholder="Choices: Low, Medium, High"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/80 dark:text-slate-100"
                    />
                  )}

                  {row.type === "reference" && (
                    <select
                      aria-label={`Field ${idx + 1} target object`}
                      value={row.targetType || existingSchemas[0]?.slug || ""}
                      onChange={(e) => updateField(idx, { targetType: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/80 dark:text-slate-100"
                    >
                      {existingSchemas.map((s) => (
                        <option key={s.slug} value={s.slug}>
                          Link to: {s.name}
                        </option>
                      ))}
                    </select>
                  )}

                  <div className="flex gap-4 pt-0.5">
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={row.required}
                        onChange={(e) => updateField(idx, { required: e.target.checked })}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                      />
                      <span>Required</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={row.unique}
                        onChange={(e) => updateField(idx, { unique: e.target.checked })}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                      />
                      <span>Unique</span>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 px-6 py-4 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || !name.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{isSaving ? "Creating..." : "Create & Publish"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
