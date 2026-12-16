import uuid
from typing import Any

import jsonschema
from core.idempotency import IdempotencyManager
from core.permissions import FieldPermissionManager
from core.repository import TenantScopedRepository

from apps.authentication.models import RoleChoices
from apps.copilot.cache import CopilotSchemaCache
from apps.copilot.schemas import (
    CreateTenantRecordsInput,
    ProposeObjectSchemaInput,
    QueryTenantRecordsInput,
)
from apps.records.services import RecordService, UniqueConstraintError
from apps.schemas.compat_checker import CompatibilityChecker
from apps.schemas.compiler import compile_object_type_to_json_schema
from apps.schemas.services import SchemaRegistryService


class CopilotToolset:
    """Executes Copilot read and validated write tools through SchemaLoom's tenant-isolated services."""

    READ_TOOLS = {"get_tenant_schemas", "query_tenant_records"}
    WRITE_TOOLS = {"propose_object_schema", "create_tenant_records"}

    def __init__(self, tenant_id: str, principal_id: str, role: str, thread_id: str):
        self.tenant_id = str(tenant_id)
        self.principal_id = str(principal_id)
        self.role = str(role).lower()
        self.thread_id = str(thread_id)
        self.repo = TenantScopedRepository(tenant_id=self.tenant_id)
        self.schema_service = SchemaRegistryService(self.repo)
        self.record_service = RecordService(self.repo)

    def get_tenant_schemas(self) -> dict[str, Any]:
        """Lists custom object definitions visible to the tenant and role (O(1) version-cached)."""
        cached = CopilotSchemaCache.get_schemas(self.tenant_id, self.role)
        if cached is not None:
            return cached

        schemas = self.schema_service.list_latest_published()
        serialized: list[dict[str, Any]] = []
        for s in schemas:
            visible_fields = []
            for f in s.get("fields", []):
                perm = FieldPermissionManager.get_field_permission(s, f["name"], self.role)
                if perm == "hidden":
                    continue
                visible_fields.append(
                    {
                        "name": f.get("name"),
                        "label": f.get("label", f.get("name")),
                        "type": f.get("type"),
                        "required": bool(f.get("required", False)),
                        "unique": bool(f.get("unique", False)),
                        "options": f.get("options"),
                        "target_type": f.get("target_type"),
                        "validation_rules": f.get("validation_rules"),
                        "role_permission": perm,
                    }
                )
            serialized.append(
                {
                    "slug": s.get("slug"),
                    "name": s.get("name"),
                    "description": s.get("description", ""),
                    "version": s.get("version", 1),
                    "status": s.get("status", "published"),
                    "fields": visible_fields,
                    "unique_fields": [f["name"] for f in visible_fields if f["unique"]],
                    "workflow": s.get("workflow", {}),
                }
            )
        payload = {"object_types": serialized, "count": len(serialized)}
        CopilotSchemaCache.set_schemas(self.tenant_id, self.role, payload)
        return payload

    def query_tenant_records(self, raw_args: dict[str, Any]) -> dict[str, Any]:
        """Queries tenant records while strictly enforcing field RBAC and masking."""
        parsed = QueryTenantRecordsInput(**raw_args)
        schema = self.schema_service.get_latest_published(parsed.object_type)
        if not schema:
            raise ValueError(f"No published object type '{parsed.object_type}' found for tenant.")

        translated_filters: dict[str, Any] = {}
        declared_fields = {f["name"] for f in schema.get("fields", [])}

        for raw_key, raw_val in (parsed.filters or {}).items():
            if raw_key == "state":
                translated_filters["state"] = raw_val
                continue

            clean_key = raw_key[5:] if raw_key.startswith("data.") else raw_key
            op = "eq"
            if "__" in clean_key:
                field_name, op_candidate = clean_key.rsplit("__", 1)
                if op_candidate in {"eq", "gte", "lte", "in"}:
                    clean_key = field_name
                    op = op_candidate
            elif "[" in clean_key and clean_key.endswith("]"):
                clean_key, rest = clean_key.split("[", 1)
                op = rest[:-1]

            if clean_key not in declared_fields:
                raise ValueError(f"Unknown field '{clean_key}' on object '{parsed.object_type}'.")

            perm = FieldPermissionManager.get_field_permission(schema, clean_key, self.role)
            if perm in {"hidden", "masked"}:
                raise PermissionError(
                    f"Filtering on {perm} field '{clean_key}' is forbidden for role '{self.role}'."
                )

            if isinstance(raw_val, dict):
                for mongo_op, val in raw_val.items():
                    mapped_op = mongo_op.lstrip("$")
                    if mapped_op in {"gte", "lte", "in"}:
                        val_str = ",".join(map(str, val)) if isinstance(val, list) else val
                        translated_filters[f"data.{clean_key}[{mapped_op}]"] = val_str
                    elif mapped_op == "eq":
                        translated_filters[f"data.{clean_key}"] = val
            elif op == "eq":
                translated_filters[f"data.{clean_key}"] = raw_val
            else:
                val_str = ",".join(map(str, raw_val)) if isinstance(raw_val, list) else raw_val
                translated_filters[f"data.{clean_key}[{op}]"] = val_str

        sort_field = parsed.sort_by or "_id"
        if sort_field not in {"_id", "created_at", "updated_at", "state", "version"}:
            base_sort = sort_field[5:] if sort_field.startswith("data.") else sort_field
            if base_sort in declared_fields:
                sort_perm = FieldPermissionManager.get_field_permission(
                    schema, base_sort, self.role
                )
                if sort_perm in {"hidden", "masked"}:
                    raise PermissionError(
                        f"Sorting by {sort_perm} field '{base_sort}' is forbidden for role '{self.role}'."
                    )
                sort_field = f"data.{base_sort}"
            else:
                sort_field = "_id"

        sort_dir = -1 if parsed.sort_direction == "desc" else 1
        result = self.record_service.list_records(
            type_slug=parsed.object_type,
            filters=translated_filters,
            sort_field=sort_field,
            sort_dir=sort_dir,
            limit=parsed.limit,
            role=self.role,
        )

        sanitized_records = []
        for item in result["records"]:
            rec = dict(item)
            rec["id"] = str(rec.pop("_id", rec.get("id", "")))
            rec.pop("deleted_at", None)
            sanitized_records.append(rec)

        return {
            "object_type": parsed.object_type,
            "role": self.role,
            "count": len(sanitized_records),
            "records": sanitized_records,
            "has_next": result["has_next"],
        }

    def prepare_schema_proposal(self, raw_args: dict[str, Any]) -> dict[str, Any]:
        """Validates a schema proposal with Pydantic + RE2 + Draft-07 compilation prior to HITL."""
        if self.role != RoleChoices.ADMIN:
            raise PermissionError("Only Admin users can propose or create custom object schemas.")

        parsed = ProposeObjectSchemaInput(**raw_args)
        schema_doc: dict[str, Any] = {
            "slug": parsed.slug,
            "name": parsed.name,
            "description": parsed.description,
            "fields": [f.model_dump(exclude_none=True) for f in parsed.fields],
            "workflow": (
                parsed.workflow.model_dump(exclude_none=True)
                if parsed.workflow
                else {
                    "initial_state": "draft",
                    "states": ["draft", "submitted", "approved"],
                    "transitions": [],
                }
            ),
            "permissions": parsed.permissions or {},
        }

        # Verify Draft-07 compilation succeeds cleanly
        compile_object_type_to_json_schema(schema_doc)

        existing = self.schema_service.get_latest_published(parsed.slug)
        compatibility = {
            "is_update": bool(existing),
            "previous_version": existing.get("version") if existing else None,
            "is_compatible": True,
            "breaking_changes": [],
        }
        if existing:
            compat_result = CompatibilityChecker.check(existing, schema_doc)
            compatibility["is_compatible"] = compat_result.is_compatible
            compatibility["breaking_changes"] = compat_result.breaking_changes

        return {
            "action": "propose_object_schema",
            "title": f"Create Object Schema: {schema_doc['name']}",
            "schema": schema_doc,
            "unique_keys": [f["name"] for f in schema_doc["fields"] if f.get("unique")],
            "compatibility": compatibility,
        }

    def commit_schema_proposal(self, preview: dict[str, Any]) -> dict[str, Any]:
        """Saves and publishes an approved schema proposal through SchemaRegistryService."""
        if self.role != RoleChoices.ADMIN:
            raise PermissionError("Only Admin users can publish custom object schemas.")

        schema_doc = preview["schema"]
        self.schema_service.save_draft(schema_doc)
        allow_breaking = not preview.get("compatibility", {}).get("is_compatible", True)
        published = self.schema_service.publish_draft(
            schema_doc["slug"], allow_breaking=allow_breaking
        )
        return {
            "status": "published",
            "slug": published["slug"],
            "name": published["name"],
            "version": published["version"],
            "field_count": len(published.get("fields", [])),
            "mutation": {
                "type": "schema",
                "object_type": published["slug"],
                "version": published["version"],
            },
        }

    def prepare_records_creation(self, raw_args: dict[str, Any]) -> dict[str, Any]:
        """Validates proposed records against active schema and write RBAC prior to HITL."""
        if self.role == RoleChoices.VIEWER:
            raise PermissionError("Viewer role does not have permission to create records.")

        parsed = CreateTenantRecordsInput(**raw_args)
        schema = self.schema_service.get_latest_published(parsed.object_type)
        if not schema:
            raise ValueError(
                f"Object type '{parsed.object_type}' does not exist or is not published yet."
            )

        compiled_schema = compile_object_type_to_json_schema(schema)
        for idx, rec in enumerate(parsed.records):
            FieldPermissionManager.validate_write_permissions(schema, list(rec.keys()), self.role)
            try:
                jsonschema.validate(instance=rec, schema=compiled_schema)
            except jsonschema.ValidationError as e:
                raise ValueError(f"Record #{idx + 1} validation failed: {e.message}") from e

        return {
            "action": "create_tenant_records",
            "title": f"Insert {len(parsed.records)} {schema.get('name', parsed.object_type)} Record(s)",
            "object_type": parsed.object_type,
            "schema_name": schema.get("name", parsed.object_type),
            "records": parsed.records,
        }

    def commit_records_creation(
        self, preview: dict[str, Any], tool_call_id: str | None = None
    ) -> dict[str, Any]:
        """Inserts approved records through RecordService with idempotency keys and outbox events."""
        object_type = preview["object_type"]
        records = preview["records"]
        batch_key = tool_call_id or uuid.uuid4().hex[:12]

        created: list[dict[str, Any]] = []
        errors: list[dict[str, Any]] = []

        for idx, rec_data in enumerate(records):
            idem_key = f"copilot:{self.thread_id}:{batch_key}:{idx}"
            req_hash = IdempotencyManager.compute_request_hash(
                "POST", f"/api/v1/o/{object_type}/", rec_data
            )
            try:
                rec, replayed = self.record_service.create_record(
                    type_slug=object_type,
                    data=rec_data,
                    principal_id=self.principal_id,
                    role=self.role,
                    idempotency_key=idem_key,
                    request_hash=req_hash,
                )
                created.append(
                    {
                        "id": rec["id"],
                        "state": rec.get("state"),
                        "version": rec.get("version"),
                        "replayed": replayed,
                        "data": rec.get("data", {}),
                    }
                )
            except (UniqueConstraintError, ValueError, PermissionError) as exc:
                errors.append({"index": idx, "error": str(exc)})

        return {
            "status": "created" if created else "failed",
            "object_type": object_type,
            "created_count": len(created),
            "records": created,
            "errors": errors,
            "mutation": (
                {
                    "type": "records",
                    "object_type": object_type,
                    "created_count": len(created),
                }
                if created
                else None
            ),
        }
