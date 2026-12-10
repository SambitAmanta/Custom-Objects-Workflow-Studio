import logging
from typing import Any

import pymongo
from apps.records.services import RecordService
from apps.schemas.services import SchemaRegistryService
from apps.workflows.services import WorkflowEngineService
from core.repository import TenantScopedRepository, get_mongo_client

logger = logging.getLogger(__name__)

DEFAULT_INVOICE_SCHEMA: dict[str, Any] = {
    "slug": "invoice",
    "name": "Customer Invoice",
    "description": "Multi-state billing invoice with unique numbering and confidential Tax ID masking",
    "fields": [
        {
            "name": "invoice_number",
            "label": "Invoice Number",
            "type": "text",
            "required": True,
            "unique": True,
            "ui_hints": {"placeholder": "e.g. INV-2026-001"},
        },
        {
            "name": "customer_name",
            "label": "Customer Name",
            "type": "text",
            "required": True,
        },
        {
            "name": "customer_email",
            "label": "Customer Email",
            "type": "text",
            "required": False,
            "validation_rules": {"pattern": r"^[^@\s]+@[^@\s]+\.[^@\s]+$"},
        },
        {
            "name": "amount",
            "label": "Total Amount ($)",
            "type": "number",
            "required": True,
            "validation_rules": {"minimum": 0},
        },
        {
            "name": "tax_id",
            "label": "Confidential Tax ID",
            "type": "text",
            "required": False,
        },
        {
            "name": "notes",
            "label": "Internal Memo / Notes",
            "type": "text",
            "required": False,
        },
    ],
    "permissions": {
        "field_permissions": {
            "tax_id": {
                "admin": "write",
                "editor": "masked",
                "viewer": "hidden",
            },
            "amount": {
                "admin": "write",
                "editor": "write",
                "viewer": "read",
            },
        }
    },
    "workflow": {
        "initial_state": "draft",
        "states": ["draft", "submitted", "approved", "rejected", "paid"],
        "transitions": [
            {
                "name": "submit",
                "from_state": "draft",
                "to_state": "submitted",
                "roles": ["admin", "editor"],
            },
            {
                "name": "approve",
                "from_state": "submitted",
                "to_state": "approved",
                "roles": ["admin"],
                "conditions": {"<=": [{"var": "data.amount"}, 10000]},
            },
            {
                "name": "reject",
                "from_state": "submitted",
                "to_state": "rejected",
                "roles": ["admin"],
            },
            {
                "name": "pay",
                "from_state": "approved",
                "to_state": "paid",
                "roles": ["admin"],
            },
        ],
    },
}

SAMPLE_INVOICE_RECORDS: list[dict[str, Any]] = [
    {
        "invoice_number": "INV-2026-001",
        "customer_name": "Stark Logistics",
        "customer_email": "billing@starklogistics.io",
        "amount": 2500,
        "tax_id": "US-99182746",
        "notes": "Annual cloud enterprise tier subscription.",
    },
    {
        "invoice_number": "INV-2026-002",
        "customer_name": "Wayne Technologies",
        "customer_email": "accounts@waynetech.com",
        "amount": 14500,
        "tax_id": "US-88271635",
        "notes": "Hardware rack delivery - exceeds $10k auto-approve limit.",
    },
    {
        "invoice_number": "INV-2026-003",
        "customer_name": "Cyberdyne Systems",
        "customer_email": "finance@cyberdyne.ai",
        "amount": 750,
        "tax_id": "US-77362514",
        "notes": "Initial consulting sprint.",
    },
    {
        "invoice_number": "INV-2026-004",
        "customer_name": "Oscorp Global",
        "customer_email": "payables@oscorp.org",
        "amount": 4200,
        "tax_id": "US-66453423",
        "notes": "Lab consumables procurement.",
    },
    {
        "invoice_number": "INV-2026-005",
        "customer_name": "Massive Dynamic",
        "customer_email": "billing@massivedynamic.com",
        "amount": 9200,
        "tax_id": "US-55544332",
        "notes": "Quarterly analytics license.",
    },
]


def seed_tenant_workspace(
    tenant_id: str,
    principal_id: str = "system",
    mongo_client: pymongo.MongoClient | None = None,
) -> dict[str, Any]:
    """Seeds the default 'invoice' schema and 5 sample records into an isolated tenant namespace."""
    client = mongo_client or get_mongo_client()
    repo = TenantScopedRepository(tenant_id=str(tenant_id), mongo_client=client)
    schema_service = SchemaRegistryService(repo)
    record_service = RecordService(repo)
    workflow_service = WorkflowEngineService(repo)

    schema_doc = schema_service.get_latest_published("invoice")
    if not schema_doc:
        schema_service.save_draft(DEFAULT_INVOICE_SCHEMA)
        schema_doc = schema_service.publish_draft("invoice", allow_breaking=False)

    created_count = 0
    seeded_ids: dict[str, str] = {}
    for inv in SAMPLE_INVOICE_RECORDS:
        inv_num = inv["invoice_number"]
        try:
            rec, replayed = record_service.create_record(
                type_slug="invoice",
                data=inv,
                principal_id=principal_id,
                role="admin",
                idempotency_key=f"seed-{tenant_id}-{inv_num}",
                request_hash=f"hash-{tenant_id}-{inv_num}",
            )
            seeded_ids[inv_num] = rec["id"]
            if not replayed:
                created_count += 1
        except Exception as exc:
            logger.debug("Demo seed note for %s: %s", inv_num, exc)

    # Advance select sample invoices so all demo states appear in UI
    if "INV-2026-002" in seeded_ids:
        try:
            workflow_service.execute_transition(
                "invoice",
                seeded_ids["INV-2026-002"],
                "submit",
                principal_id=principal_id,
                role="admin",
            )
        except Exception:
            pass

    if "INV-2026-003" in seeded_ids:
        try:
            workflow_service.execute_transition(
                "invoice",
                seeded_ids["INV-2026-003"],
                "submit",
                principal_id=principal_id,
                role="admin",
            )
            workflow_service.execute_transition(
                "invoice",
                seeded_ids["INV-2026-003"],
                "approve",
                principal_id=principal_id,
                role="admin",
            )
        except Exception:
            pass

    return {
        "schema_slug": schema_doc["slug"],
        "schema_version": schema_doc["version"],
        "records_created": created_count,
    }
