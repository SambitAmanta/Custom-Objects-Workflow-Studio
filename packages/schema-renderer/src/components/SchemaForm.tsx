import React, { useEffect, useState } from "react";
import { AlertCircle, KeyRound, Loader2, Lock, Plus, X } from "lucide-react";
import { FieldDefinition, ObjectSchema, UserRole } from "../types";
import { getFieldPermission, isFieldEditable, isFieldVisible } from "../utils/permissions";
import { validateRecordData } from "../utils/validation";

export interface SchemaFormProps {
  schema: ObjectSchema;
  initialData?: Record<string, any>;
  role?: UserRole;
  onSubmit: (data: Record<string, any>) => void | Promise<void>;
  onCancel?: () => void;
  isSubmitting?: boolean;
  submitLabel?: string;
  referenceOptions?: Record<string, Array<{ id: string; label: string }>>;
}

const INPUT_CLASS =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-indigo-400 dark:focus:ring-indigo-400/20 dark:disabled:bg-slate-900/60 dark:disabled:text-slate-500";

export const SchemaForm: React.FC<SchemaFormProps> = ({
  schema,
  initialData = {},
  role = "viewer",
  onSubmit,
  onCancel,
  isSubmitting = false,
  submitLabel,
  referenceOptions,
}) => {
  const [formData, setFormData] = useState<Record<string, any>>(() => {
    const initial: Record<string, any> = { ...initialData };
    for (const f of schema.fields) {
      if (initial[f.name] === undefined && f.default !== undefined) {
        initial[f.name] = f.default;
      }
    }
    return initial;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [listInput, setListInput] = useState<Record<string, string>>({});

  useEffect(() => {
    const next: Record<string, any> = { ...initialData };
    for (const f of schema.fields) {
      if (next[f.name] === undefined && f.default !== undefined) {
        next[f.name] = f.default;
      }
    }
    setFormData(next);
    setErrors({});
  }, [initialData, schema]);

  const visibleFields = schema.fields.filter((f) => isFieldVisible(schema, f.name, role));

  const setFieldValue = (fieldName: string, value: any) => {
    setFormData((prev) => ({ ...prev, [fieldName]: value }));
    if (errors[fieldName]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[fieldName];
        return next;
      });
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate only editable fields with non-masked values
    const fieldsToValidate: FieldDefinition[] = [];
    const payloadToSubmit: Record<string, any> = {};

    for (const f of visibleFields) {
      if (!isFieldEditable(schema, f.name, role)) {
        continue;
      }
      fieldsToValidate.push(f);
      const val = formData[f.name];
      if (val !== undefined && val !== "") {
        payloadToSubmit[f.name] = f.type === "number" ? Number(val) : val;
      } else if (f.type === "boolean") {
        payloadToSubmit[f.name] = Boolean(val);
      }
    }

    const validationErrors = validateRecordData(fieldsToValidate, payloadToSubmit);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }

    await onSubmit(payloadToSubmit);
  };

  const handleAddListItem = (fieldName: string, itemType?: string) => {
    const raw = (listInput[fieldName] || "").trim();
    if (!raw) return;
    const parsed = itemType === "number" ? Number(raw) : raw;
    if (itemType === "number" && Number.isNaN(parsed)) return;

    const current = Array.isArray(formData[fieldName]) ? formData[fieldName] : [];
    setFieldValue(fieldName, [...current, parsed]);
    setListInput((prev) => ({ ...prev, [fieldName]: "" }));
  };

  const handleRemoveListItem = (fieldName: string, idx: number) => {
    const current = Array.isArray(formData[fieldName]) ? formData[fieldName] : [];
    setFieldValue(
      fieldName,
      current.filter((_, i) => i !== idx)
    );
  };

  const hasEditableFields = visibleFields.some((f) => isFieldEditable(schema, f.name, role));

  return (
    <form onSubmit={handleFormSubmit} className="space-y-4">
      {visibleFields.map((field) => {
        const perm = getFieldPermission(schema, field.name, role);
        const editable = isFieldEditable(schema, field.name, role);
        const isMasked = perm === "masked";
        const val = formData[field.name];
        const err = errors[field.name];
        const placeholder = field.ui_hints?.placeholder || `Enter ${(field.label || field.name).toLowerCase()}`;

        return (
          <div key={field.name} className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={`field-${field.name}`}
                className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <span>{field.label || field.name}</span>
                {field.required && editable && (
                  <span className="text-rose-500" title="Required">
                    *
                  </span>
                )}
              </label>

              <div className="flex items-center gap-1.5">
                {field.unique && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                    <KeyRound className="h-2.5 w-2.5" />
                    Unique
                  </span>
                )}
                {isMasked && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                    <Lock className="h-2.5 w-2.5" />
                    Masked
                  </span>
                )}
                {!editable && !isMasked && (
                  <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    Read only
                  </span>
                )}
              </div>
            </div>

            {isMasked ? (
              <input
                id={`field-${field.name}`}
                type="text"
                readOnly
                disabled
                value="***MASKED***"
                className={INPUT_CLASS}
              />
            ) : field.type === "boolean" ? (
              <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-sm text-slate-800 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-200">
                <input
                  id={`field-${field.name}`}
                  type="checkbox"
                  checked={Boolean(val)}
                  disabled={!editable}
                  onChange={(e) => setFieldValue(field.name, e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-slate-600 dark:bg-slate-900"
                />
                <span>{Boolean(val) ? "Enabled" : "Disabled"}</span>
              </label>
            ) : field.type === "enum" ? (
              <select
                id={`field-${field.name}`}
                value={val ?? ""}
                disabled={!editable}
                onChange={(e) => setFieldValue(field.name, e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">Select an option...</option>
                {(field.options || field.validation_rules?.options || []).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            ) : field.type === "reference" &&
              (referenceOptions?.[field.target_type || ""]?.length || 0) > 0 ? (
              <select
                id={`field-${field.name}`}
                value={val ?? ""}
                disabled={!editable}
                onChange={(e) => setFieldValue(field.name, e.target.value)}
                className={INPUT_CLASS}
              >
                <option value="">Select linked {field.target_type || "entry"}...</option>
                {(referenceOptions?.[field.target_type || ""] || []).map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ) : field.type === "date" ? (
              <input
                id={`field-${field.name}`}
                type="date"
                value={val ? String(val).slice(0, 10) : ""}
                disabled={!editable}
                onChange={(e) => setFieldValue(field.name, e.target.value)}
                className={INPUT_CLASS}
              />
            ) : field.type === "number" ? (
              <input
                id={`field-${field.name}`}
                type="number"
                step="any"
                value={val ?? ""}
                disabled={!editable}
                placeholder={placeholder}
                onChange={(e) =>
                  setFieldValue(field.name, e.target.value === "" ? "" : Number(e.target.value))
                }
                className={`${INPUT_CLASS} tabular-nums`}
              />
            ) : field.type === "list" ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {(Array.isArray(val) ? val : []).map((item, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                    >
                      <span>{String(item)}</span>
                      {editable && (
                        <button
                          type="button"
                          onClick={() => handleRemoveListItem(field.name, idx)}
                          className="rounded hover:text-indigo-900 dark:hover:text-white"
                          aria-label={`Remove ${String(item)}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
                {editable && (
                  <div className="flex gap-2">
                    <input
                      id={`field-${field.name}`}
                      type={field.item_type === "number" ? "number" : "text"}
                      value={listInput[field.name] || ""}
                      onChange={(e) =>
                        setListInput((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddListItem(field.name, field.item_type);
                        }
                      }}
                      placeholder={`Add ${field.item_type || "item"} and press Enter`}
                      className={INPUT_CLASS}
                    />
                    <button
                      type="button"
                      onClick={() => handleAddListItem(field.name, field.item_type)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add
                    </button>
                  </div>
                )}
              </div>
            ) : field.ui_hints?.widget === "textarea" ? (
              <textarea
                id={`field-${field.name}`}
                rows={3}
                value={val ?? ""}
                disabled={!editable}
                placeholder={placeholder}
                onChange={(e) => setFieldValue(field.name, e.target.value)}
                className={INPUT_CLASS}
              />
            ) : (
              <input
                id={`field-${field.name}`}
                type="text"
                value={val ?? ""}
                disabled={!editable}
                placeholder={placeholder}
                onChange={(e) => setFieldValue(field.name, e.target.value)}
                className={INPUT_CLASS}
              />
            )}

            {field.ui_hints?.help_text && !err && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {field.ui_hints.help_text}
              </p>
            )}

            {err && (
              <p className="flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{err}</span>
              </p>
            )}
          </div>
        );
      })}

      {(onCancel || hasEditableFields) && (
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
          )}
          {hasEditableFields && (
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {isSubmitting
                  ? "Saving..."
                  : submitLabel || (Object.keys(initialData).length > 0 ? "Save Changes" : "Create Entry")}
              </span>
            </button>
          )}
        </div>
      )}
    </form>
  );
};
