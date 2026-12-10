import React, { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  Eye,
  Hash,
  KeyRound,
  Link2,
  List,
  Lock,
  Plus,
  Save,
  ShieldAlert,
  Tags,
  ToggleLeft,
  Trash2,
  Type,
} from "lucide-react";
import {
  FieldDefinition,
  FieldPermission,
  FieldType,
  ObjectSchema,
  SchemaForm,
  UserRole,
} from "@schemaloom/schema-renderer";
import { api } from "../api/client";

interface SchemaEditorProps {
  schema: ObjectSchema;
  role: UserRole;
  availableSchemas?: ObjectSchema[];
  onSaved: (updated: ObjectSchema) => Promise<void> | void;
  onArchived?: (slug: string) => Promise<void> | void;
  onToast?: (type: "success" | "error" | "info", text: string) => void;
}

const FIELD_TYPE_META: Record<FieldType, { label: string; icon: React.ReactNode }> = {
  text: { label: "Text", icon: <Type className="h-4 w-4" /> },
  number: { label: "Number", icon: <Hash className="h-4 w-4" /> },
  boolean: { label: "Yes / No", icon: <ToggleLeft className="h-4 w-4" /> },
  date: { label: "Date", icon: <Calendar className="h-4 w-4" /> },
  enum: { label: "Dropdown", icon: <List className="h-4 w-4" /> },
  reference: { label: "Link", icon: <Link2 className="h-4 w-4" /> },
  list: { label: "Tag List", icon: <Tags className="h-4 w-4" /> },
};

type PrivacyPreset = "standard" | "protected" | "admin_only";

function slugifyFieldKey(label: string): string {
  let cleaned = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  while (cleaned.startsWith("_")) cleaned = cleaned.slice(1);
  while (cleaned.endsWith("_")) cleaned = cleaned.slice(0, -1);
  if (!cleaned) return "custom_field";
  return /^[a-z]/.test(cleaned) ? cleaned.slice(0, 48) : `f_${cleaned}`.slice(0, 48);
}

function buildRulePills(field: FieldDefinition): string[] {
  const pills: string[] = [];
  if (field.required) pills.push("Required");
  if (field.unique) pills.push("Unique");
  const r = field.validation_rules || {};
  if (r.minimum !== undefined) pills.push(`Min: ${r.minimum}`);
  if (r.maximum !== undefined) pills.push(`Max: ${r.maximum}`);
  if (r.min_length !== undefined) pills.push(`Min len: ${r.min_length}`);
  if (r.max_length !== undefined) pills.push(`Max len: ${r.max_length}`);
  if (r.pattern) pills.push("Pattern");
  if (field.options && field.options.length > 0) {
    pills.push(`${field.options.length} choices`);
  }
  return pills;
}

export const SchemaEditor: React.FC<SchemaEditorProps> = ({
  schema,
  role,
  availableSchemas = [],
  onSaved,
  onArchived,
  onToast,
}) => {
  const [fields, setFields] = useState<FieldDefinition[]>(schema.fields || []);
  const [permissionsMap, setPermissionsMap] = useState<
    Record<string, Record<string, FieldPermission>>
  >(schema.permissions?.field_permissions || {});
  const [rightPanelMode, setRightPanelMode] = useState<"builder" | "preview">("builder");

  // Add Field form state
  const [newLabel, setNewLabel] = useState("");
  const [newType, setNewType] = useState<FieldType>("text");
  const [newRequired, setNewRequired] = useState(false);
  const [newUnique, setNewUnique] = useState(false);
  const [newOptions, setNewOptions] = useState("");
  const [newTargetType, setNewTargetType] = useState("");
  const [newMin, setNewMin] = useState("");
  const [newMax, setNewMax] = useState("");
  const [newMinLen, setNewMinLen] = useState("");
  const [newMaxLen, setNewMaxLen] = useState("");
  const [newPatternPreset, setNewPatternPreset] = useState<"none" | "email" | "code">("none");
  const [privacyPreset, setPrivacyPreset] = useState<PrivacyPreset>("standard");

  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setFields(schema.fields || []);
    setPermissionsMap(schema.permissions?.field_permissions || {});
    setIsDirty(false);
    setConfirmArchive(false);
    setSaveMessage(null);
    setSaveError(null);
  }, [schema]);

  const canEdit = role === "admin";

  const previewSchema: ObjectSchema = {
    ...schema,
    fields,
    permissions: {
      ...schema.permissions,
      field_permissions: permissionsMap,
    },
  };

  const moveField = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= fields.length) return;
    const copy = [...fields];
    const [removed] = copy.splice(idx, 1);
    copy.splice(target, 0, removed);
    setFields(copy);
    setIsDirty(true);
  };

  const removeField = (idx: number) => {
    const removed = fields[idx];
    setFields((prev) => prev.filter((_, i) => i !== idx));
    if (removed) {
      setPermissionsMap((prev) => {
        const copy = { ...prev };
        delete copy[removed.name];
        return copy;
      });
    }
    setIsDirty(true);
  };

  const handleAddField = (e: React.FormEvent) => {
    e.preventDefault();
    const labelClean = newLabel.trim();
    if (!labelClean) return;

    let keyCandidate = slugifyFieldKey(labelClean);
    let suffix = 2;
    while (fields.some((f) => f.name === keyCandidate)) {
      keyCandidate = `${slugifyFieldKey(labelClean)}_${suffix}`;
      suffix += 1;
    }

    const validation_rules: FieldDefinition["validation_rules"] = {};
    if (newType === "number") {
      if (newMin !== "" && !Number.isNaN(Number(newMin))) validation_rules.minimum = Number(newMin);
      if (newMax !== "" && !Number.isNaN(Number(newMax))) validation_rules.maximum = Number(newMax);
    }
    if (newType === "text") {
      if (newMinLen !== "" && !Number.isNaN(Number(newMinLen))) {
        validation_rules.min_length = Number(newMinLen);
      }
      if (newMaxLen !== "" && !Number.isNaN(Number(newMaxLen))) {
        validation_rules.max_length = Number(newMaxLen);
      }
      if (newPatternPreset === "email") {
        validation_rules.pattern = "^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\\.[a-zA-Z0-9-.]+$";
      } else if (newPatternPreset === "code") {
        validation_rules.pattern = "^[A-Z0-9-]+$";
      }
    }

    const fieldDef: FieldDefinition = {
      name: keyCandidate,
      label: labelClean,
      type: newType,
      required: newRequired,
      unique: newUnique,
      ...(Object.keys(validation_rules).length > 0 ? { validation_rules } : {}),
    };

    if (newType === "enum") {
      const parsedOpts = newOptions
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      fieldDef.options = parsedOpts.length > 0 ? parsedOpts : ["Option A", "Option B"];
    }
    if (newType === "reference") {
      const target = newTargetType || availableSchemas[0]?.slug || "";
      if (!target) {
        setSaveError("Select a target object to link.");
        return;
      }
      fieldDef.target_type = target;
    }
    if (newType === "list") {
      fieldDef.item_type = "text";
    }

    setFields((prev) => [...prev, fieldDef]);

    if (privacyPreset === "protected") {
      setPermissionsMap((prev) => ({
        ...prev,
        [keyCandidate]: { admin: "write", editor: "masked", viewer: "hidden" },
      }));
    } else if (privacyPreset === "admin_only") {
      setPermissionsMap((prev) => ({
        ...prev,
        [keyCandidate]: { admin: "write", editor: "hidden", viewer: "hidden" },
      }));
    }

    // Reset inputs
    setNewLabel("");
    setNewType("text");
    setNewRequired(false);
    setNewUnique(false);
    setNewOptions("");
    setNewTargetType("");
    setNewMin("");
    setNewMax("");
    setNewMinLen("");
    setNewMaxLen("");
    setNewPatternPreset("none");
    setPrivacyPreset("standard");
    setIsDirty(true);
  };

  const handleSaveAndPublish = async () => {
    setIsSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      await api.saveDraftSchema({
        slug: schema.slug,
        name: schema.name,
        description: schema.description || "",
        fields,
        workflow: schema.workflow,
        permissions: {
          ...schema.permissions,
          field_permissions: permissionsMap,
        },
      });
      const published = await api.publishDraftSchema(schema.slug, true);
      setIsDirty(false);
      setSaveMessage("All field changes are saved and live.");
      onToast?.("success", `${schema.name} schema published.`);
      await onSaved(published);
    } catch (err: any) {
      setSaveError(err?.message || "Could not save and publish field changes.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleArchiveObject = async () => {
    setIsArchiving(true);
    setSaveError(null);
    try {
      await api.archiveSchema(schema.slug);
      setConfirmArchive(false);
      onToast?.("info", `${schema.name} archived.`);
      await onArchived?.(schema.slug);
    } catch (err: any) {
      setSaveError(err?.message || "Could not archive custom object.");
    } finally {
      setIsArchiving(false);
    }
  };

  return (
    <div className="space-y-5">
      {!canEdit && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>
            You are previewing as <strong>{role}</strong>. Switch to <strong>Admin</strong> in the
            left sidebar to modify fields or privacy rules.
          </span>
        </div>
      )}

      {/* Header Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3.5 shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {schema.name} Fields ({fields.length})
          </h3>
          <p className="text-xs font-normal text-slate-500 dark:text-slate-400">
            Reorder columns, add validations, or control which roles can see sensitive fields.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isDirty && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              Unsaved changes
            </span>
          )}
          {canEdit && (
            <>
              {!confirmArchive ? (
                <button
                  type="button"
                  onClick={() => setConfirmArchive(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-rose-500/40 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Archive Object</span>
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 dark:border-rose-500/30 dark:bg-rose-950/30">
                  <span className="text-[11px] font-medium text-rose-700 dark:text-rose-300">
                    Archive {schema.name}?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmArchive(false)}
                    className="rounded px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-white dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isArchiving}
                    onClick={() => void handleArchiveObject()}
                    className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {isArchiving ? "Archiving..." : "Confirm"}
                  </button>
                </div>
              )}
              <button
                type="button"
                disabled={!isDirty || isSaving || fields.length === 0}
                onClick={handleSaveAndPublish}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{isSaving ? "Publishing..." : "Save & Publish Changes"}</span>
              </button>
            </>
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

      {/* Two-Column Designer Layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Configured Fields List */}
        <div className="space-y-2.5 lg:col-span-7">
          {fields.map((field, idx) => {
            const meta = FIELD_TYPE_META[field.type] || FIELD_TYPE_META.text;
            const rulePills = buildRulePills(field);
            const perm = permissionsMap[field.name] || {};
            const editorPerm = perm.editor || "write";
            const viewerPerm = perm.viewer || "read";

            return (
              <div
                key={field.name}
                className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900/90 dark:hover:border-slate-700"
              >
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                    {meta.icon}
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {field.label || field.name}
                      </span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {meta.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {rulePills.map((pill) => (
                        <span
                          key={pill}
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${pill === "Required"
                            ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                            : pill === "Unique"
                              ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                        >
                          {pill === "Unique" && <KeyRound className="h-2.5 w-2.5" />}
                          {pill}
                        </span>
                      ))}

                      {(editorPerm !== "write" || viewerPerm !== "read") && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                          <Lock className="h-2.5 w-2.5" />
                          {viewerPerm === "hidden"
                            ? "Hidden from Viewer"
                            : `Viewer: ${viewerPerm}`}
                          {editorPerm === "masked" ? " · Masked for Editor" : ""}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {canEdit && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveField(idx, -1)}
                      title="Move up"
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === fields.length - 1}
                      onClick={() => moveField(idx, 1)}
                      title="Move down"
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeField(idx)}
                      title="Remove field"
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Right: Field Designer / Live Form Preview */}
        <div className="lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex border-b border-slate-200 p-1.5 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setRightPanelMode("builder")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-colors ${rightPanelMode === "builder"
                  ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Custom Field</span>
              </button>
              <button
                type="button"
                onClick={() => setRightPanelMode("preview")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-colors ${rightPanelMode === "preview"
                  ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Live Form Preview</span>
              </button>
            </div>

            <div className="p-4">
              {rightPanelMode === "preview" ? (
                <div className="space-y-3">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Live preview showing how <strong>{role}</strong> users see this form:
                  </p>
                  <SchemaForm
                    schema={previewSchema}
                    role={role}
                    onSubmit={async () => { }}
                    submitLabel="Test Validations"
                  />
                </div>
              ) : (
                <form onSubmit={handleAddField} className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="schema-new-label"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Field Label
                    </label>
                    <input
                      id="schema-new-label"
                      type="text"
                      required
                      disabled={!canEdit}
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="e.g. Department, Cost Center, Priority"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="schema-new-type"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Field Type
                    </label>
                    <select
                      id="schema-new-type"
                      disabled={!canEdit}
                      value={newType}
                      onChange={(e) => setNewType(e.target.value as FieldType)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                    >
                      <option value="text">Text</option>
                      <option value="number">Number</option>
                      <option value="enum">Dropdown Choices</option>
                      <option value="date">Date</option>
                      <option value="boolean">Yes / No Checkbox</option>
                      <option value="list">Tag List</option>
                      {availableSchemas.length > 0 && (
                        <option value="reference">Link to Another Object</option>
                      )}
                    </select>
                  </div>

                  {/* Type-Specific Rules */}
                  {newType === "reference" && availableSchemas.length > 0 && (
                    <div>
                      <label
                        htmlFor="schema-new-target"
                        className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Linked Object
                      </label>
                      <select
                        id="schema-new-target"
                        disabled={!canEdit}
                        value={newTargetType || availableSchemas[0]?.slug || ""}
                        onChange={(e) => setNewTargetType(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                      >
                        {availableSchemas.map((s) => (
                          <option key={s.slug} value={s.slug}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {newType === "enum" && (
                    <div>
                      <label
                        htmlFor="schema-new-options"
                        className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Dropdown Choices (comma-separated)
                      </label>
                      <input
                        id="schema-new-options"
                        type="text"
                        disabled={!canEdit}
                        value={newOptions}
                        onChange={(e) => setNewOptions(e.target.value)}
                        placeholder="Low, Medium, High, Urgent"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                      />
                    </div>
                  )}

                  {newType === "number" && (
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor="schema-new-min"
                          className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                        >
                          Minimum Value
                        </label>
                        <input
                          id="schema-new-min"
                          type="number"
                          disabled={!canEdit}
                          value={newMin}
                          onChange={(e) => setNewMin(e.target.value)}
                          placeholder="0"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="schema-new-max"
                          className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                        >
                          Maximum Value
                        </label>
                        <input
                          id="schema-new-max"
                          type="number"
                          disabled={!canEdit}
                          value={newMax}
                          onChange={(e) => setNewMax(e.target.value)}
                          placeholder="100000"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                        />
                      </div>
                    </div>
                  )}

                  {newType === "text" && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label
                            htmlFor="schema-new-min-len"
                            className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                          >
                            Min Characters
                          </label>
                          <input
                            id="schema-new-min-len"
                            type="number"
                            min={0}
                            disabled={!canEdit}
                            value={newMinLen}
                            onChange={(e) => setNewMinLen(e.target.value)}
                            placeholder="Optional"
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="schema-new-max-len"
                            className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                          >
                            Max Characters
                          </label>
                          <input
                            id="schema-new-max-len"
                            type="number"
                            min={1}
                            disabled={!canEdit}
                            value={newMaxLen}
                            onChange={(e) => setNewMaxLen(e.target.value)}
                            placeholder="Optional"
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                          />
                        </div>
                      </div>
                      <div>
                        <label
                          htmlFor="schema-new-pattern"
                          className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400"
                        >
                          Format Validation
                        </label>
                        <select
                          id="schema-new-pattern"
                          disabled={!canEdit}
                          value={newPatternPreset}
                          onChange={(e) =>
                            setNewPatternPreset(e.target.value as "none" | "email" | "code")
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                        >
                          <option value="none">Any text</option>
                          <option value="email">Valid email address</option>
                          <option value="code">Uppercase tracking code (A-Z, 0-9, -)</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {/* Privacy Preset */}
                  <div>
                    <label
                      htmlFor="schema-new-privacy"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Role Privacy
                    </label>
                    <select
                      id="schema-new-privacy"
                      disabled={!canEdit}
                      value={privacyPreset}
                      onChange={(e) => setPrivacyPreset(e.target.value as PrivacyPreset)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                    >
                      <option value="standard">Visible to everyone (Default)</option>
                      <option value="protected">Masked for Editors · Hidden from Viewers</option>
                      <option value="admin_only">Admin Only (Hidden from Editors &amp; Viewers)</option>
                    </select>
                  </div>

                  {/* Checkboxes */}
                  <div className="flex flex-wrap gap-4 pt-1">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={newRequired}
                        onChange={(e) => setNewRequired(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                      <span>Required field</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        disabled={!canEdit}
                        checked={newUnique}
                        onChange={(e) => setNewUnique(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                      <span>Prevent duplicates</span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={!canEdit || !newLabel.trim()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Field to {schema.name}</span>
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
