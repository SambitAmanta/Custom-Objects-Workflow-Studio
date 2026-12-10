# SchemaLoom: Multi-Tenant Custom Objects & Workflow Studio

[![CI/CD](https://github.com/SambitAmanta/Custom-Objects-Workflow-Studio/actions/workflows/backend-ci.yml/badge.svg)](https://github.com/SambitAmanta/Custom-Objects-Workflow-Studio/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11](https://img.shields.io/badge/Python-3.11-brightgreen.svg)](https://www.python.org/)
[![Django 5.1](https://img.shields.io/badge/Django-5.1-092E20.svg)](https://www.djangoproject.com/)
[![MongoDB 7.0](https://img.shields.io/badge/MongoDB-7.0%2B%20ReplicaSet-green.svg)](https://www.mongodb.com/)
[![AWS SQS & S3](https://img.shields.io/badge/AWS-SQS%20%26%20S3%20(LocalStack)-orange.svg)](https://aws.amazon.com/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB.svg)](https://react.dev/)
[![TypeScript 5.7](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Tailwind CSS v4](https://img.shields.io/badge/Tailwind%20CSS-v4-06B6D4.svg)](https://tailwindcss.com/)
[![LangGraph + Gemini](https://img.shields.io/badge/AI%20Copilot-LangGraph%20%2B%20Gemini-8B5CF6.svg)](https://ai.google.dev/)
[![Redis 7](https://img.shields.io/badge/Redis-7-DC382D.svg)](https://redis.io/)

> **Tenants define their own polymorphic object types (fields, validation rules, relationships, state machines) via the Visual Studio or an embedded LangGraph + Gemini AI Copilot. The platform compiles that single schema into versioned, validated REST APIs, Tailwind UI forms, and tables—enforcing strict tenant isolation, single-transaction idempotency, optimistic concurrency, human-in-the-loop AI governance, and resilient asynchronous side effects.**

---

## 1. System Architecture

```
React Studio App (apps/web + Tailwind CSS v4) + @schemaloom/schema-renderer
                 │          │
                 │          └─▶ SSE Stream (/api/v1/copilot/*) ──▶ LangGraph StateGraph + Google GenAI
                 │                                                   • TenantScopedMongoCheckpointer
                 ▼  (Bearer JWT / ApiKey + X-Tenant-Id)              • Read/Write HITL interrupt() Gates
        Django / DRF Control Plane (apps/api)                        • Redis Session Quota (20 msgs/hr)
        ┌────────────────────────────────────────────────────────┐
        │  • TenantRateThrottle + Redis CopilotQuotaManager      │
        │  • TenantScopedRepository (AST collection guard)       │
        │  • FieldPermissionManager (read/write/masked/hidden)   │
        │  • Draft-07 JSON Schema Validation (in-memory cached)  │
        │  • RFC 7232 / 6585 Optimistic Concurrency Control      │
        │  • Safe AST JSONLogic Evaluator (Zero eval / Re2)      │
        └──────────────┬──────────────────────────┬──────────────┘
                       │                          │
        (ORM Models)   ▼                          ▼  (PyMongo Multi-Doc Transactions)
     PostgreSQL 16 Storage                   MongoDB 7.0 Replica Set (rs0)
    ┌──────────────────────┐                ┌──────────────────────────────────┐
    │ • auth_tenants       │                │ • object_types (versioned schemas)│
    │ • auth_users         │                │ • records (compound wildcard idx)│
    │ • auth_memberships   │                │ • unique_keys (HMAC-SHA256 hash) │
    │ • auth_api_keys      │                │ • audit_events (role-masked logs)│
    │ • webhook_endpoints  │                │ • outbox (thin events + TTL)     │
    └──────────────────────┘                └────────────────┬─────────────────┘
                                                             │
                                          Atomic Leased Claim│
                                          {$or: [pending,    │
                                                 expired]}   ▼
                                                Outbox Relay Worker (apps/workers)
                                                             │
                                                             ▼ (event.version)
                                                    AWS Standard SQS
                                                     │              │
                              ┌──────────────────────┘              └─────────────────────┐
                              ▼                                                           ▼
                SSRF-Hardened Webhook Dispatcher                             CSV Streaming S3 Exporter
                ┌──────────────────────────────────────┐                     ┌────────────────────────┐
                │ • DNS Resolution & IP Pinning        │                     │ • Deterministic S3 Key │
                │ • ipaddress.is_global validation     │                     │   tenants/{id}/exports │
                │ • TLS SNI & Host preservation        │                     │ • Memory-constant chunk│
                │ • Anti-Replay HMAC-SHA256 signature  │                     │ • Role-masked records  │
                │ • Role-masked egress payloads        │                     └────────────────────────┘
                │ • 5x Exponential Backoff + SQS DLQ   │
                └──────────────────────────────────────┘
```

![SchemaLoom Studio Interface Illustration](docs/images/studio-preview.svg)
*Figure 1: Architectural illustration of the SchemaLoom Studio user interface (Schema Designer, State Machine DAG visualizer, and Dynamic Record Explorer with Role-Based Field Masking).*

---

## 2. Core Product Capabilities

### 1. Schema Registry & Monotonic Versioning
- **Draft & Immutable Published Versions**: Schemas evolve safely through an editable `draft` state before being frozen into immutable, monotonically incrementing version snapshots (`v1`, `v2`, ...).
- **7 Supported Field Types**: `text`, `number`, `boolean`, `date`, `enum`, `reference` (foreign custom objects), and `list`.
- **Pre-Compiled JSON Schema Engine**: Schema definitions compile into Draft-07 JSON Schema structures cached in-process via an LRU cache.
- **Compatibility Checker**: Validates proposed schema mutations, categorizing changes into non-breaking (adding optional fields) vs. breaking (modifying types, adding required fields), requiring an explicit `is_breaking=True` acknowledgment.
- **Linear-Time ReDoS Protection**: All regular expression validation rules are checked against Google's `re2` engine (C++ linear-time guarantee, max pattern length 100 characters; backreferences and lookarounds strictly forbidden).

### 2. Field-Level RBAC & Masking Matrix
Granular permissions configure access per field per role (`admin`, `editor`, `viewer`):
- `write`: Unrestricted read and mutation privileges.
- `read`: Read-only access; mutation attempts immediately fail with `403 Forbidden`.
- `masked`: Sensitive field values are transformed into `***MASKED***` across all REST queries, Webhook egress payloads, and S3 CSV exports.
- `hidden`: Field keys and values are completely omitted from responses and exports.

### 3. Deterministic Workflow Engine
- Declarative finite-state machine defining valid states (`draft`, `submitted`, `approved`, `rejected`, `paid`) and role-authorized transitions.
- **Safe JSONLogic AST Evaluator**: Custom recursive tree-walking interpreter enforcing strict boundaries: maximum recursion depth $\le 10$, total AST node count $\le 50$, with **zero Python `eval()` or `exec()`**.
- **Atomic Compare-and-Set Transitions**: State transitions execute atomically inside MongoDB multi-document transactions. Concurrent transition races uniformly resolve with `409 Conflict`.

### 4. Embedded Schema & Workflow Copilot (LangGraph + Google GenAI)
- **Multi-Turn Stateful Orchestration**: Built with **LangGraph** (`StateGraph`) backed by a `TenantScopedMongoCheckpointer` scoped strictly by `(tenant_id, principal_id, thread_id)`, preventing cross-tenant or cross-user thread hijacking.
- **Google GenAI SDK (`gemini-3.5-flash-lite`) & SSE Streaming**: Streams incremental tokens, tool execution trace pills, and interactive approval payloads over Server-Sent Events (`/api/v1/copilot/chat/` & `/threads/{id}/resume/`) directly to the Tailwind v4 React slide-over drawer.
- **Immediate Read Tools + RBAC Masking Guardrails**:
  - `get_tenant_schemas()` and `query_tenant_records()` execute immediately through `TenantScopedRepository` and `FieldPermissionManager`, stripping `hidden` fields and replacing `masked` fields with `***MASKED***` **before** records enter LLM context (and rejecting filter/sort probes on masked/hidden fields).
- **Human-in-the-Loop (HITL) Write Gates via LangGraph `interrupt()`**:
  - `propose_object_schema` and `create_tenant_records` validate arguments upfront with **Pydantic v2 + Google `re2` + Draft-07 compilation**, then pause via `interrupt()` inside a side-effect-free approval node and render interactive preview cards (`Approve / Reject`) in chat. Mutations commit via existing idempotent `RecordService` / `SchemaRegistryService` only upon approval and immediately refresh the React workspace.
- **1-Click Guest Demo Sandbox & Redis Quota Guard**: Visitors can spin up an isolated ephemeral tenant (`POST /api/v1/auth/demo-sandbox/`) pre-seeded with schemas/records and role-switching (`POST /api/v1/auth/demo-sandbox/switch-role/`), protected by per-session Redis rate limiting (`20 messages/hour`).

---

## 3. Distributed Reliability Guarantees

### 1. Dynamic Uniqueness Engine (Overcoming MongoDB's 64-Index Ceiling)
- **Problem**: Creating partial unique indexes per tenant-defined field exhausts MongoDB's hard 64-index limit after ~30 custom types. Unscoped partial filters also collide across different types in the same tenant.
- **Solution**: A dedicated `unique_keys` collection backed by a **single** unique compound index:
  `{ tenant_id: 1, type: 1, field: 1, value_hash: 1 }`
- Values are normalized (trimmed, lowercased) and hashed using `HMAC-SHA256(SCHEMALOOM_SERVER_SECRET, normalized_val)` to eliminate dictionary and rainbow-table attacks.
- On soft delete or PATCH mutation, the existing key is removed inside the transaction, releasing the value for re-use.

### 2. Single-Transaction Idempotency Engine
- Supports standard `Idempotency-Key` HTTP header scoped to `(tenant_id, principal_id, key)`.
- **Zero Crash Gap**: Idempotency key reservation, record mutation, dynamic uniqueness insertion, audit entry, and outbox event are executed in **one atomic MongoDB transaction**.
- Transient write conflicts are automatically retried by `session.with_transaction()`.
- Catches `DuplicateKeyError` outside the transaction to cleanly disambiguate between an idempotency cached replay (`201 Created` with `X-Idempotent-Replay: true`) vs. a genuine unique field collision (`409 Conflict`).
- Payload hash matching returns `422 Unprocessable Entity` if the same key is reused with different request bodies.

### 3. Optimistic Concurrency Control (OCC)
- Strict compliance with RFC 7232 and RFC 6585.
- `GET` endpoints return `ETag: W/"<version>"`.
- `PATCH` and `DELETE` requests require `If-Match: W/"<version>"`. Missing headers return `428 Precondition Required`.
- Concurrent update races detect version mismatches and immediately abort with `412 Precondition Failed`.

### 4. Resilient Outbox Relay & SQS Consumers
- **Resilient Claim Query**: The relay worker claims batches using:
  `{$or: [{status: "pending"}, {status: "in_flight", locked_until: {$lt: now}}]}`
  Expired in-flight leases are automatically reclaimed if a worker terminates mid-batch (crash-tested at two distinct failure injection points).
- **Consumer Delivery Semantics**:
  - **Internal Consumers** (Audit, CSV streaming exporter): Idempotent execution via a leased MongoDB deduplication ledger (`processed_events` collection with `status: "processing"`, lease expiration, and atomic completion marking). Audit entries (unique `event_id`) and CSV exports (deterministic S3 key `tenants/{tenant_id}/exports/{export_id}.csv`) are inherently idempotent by design.
  - **External Webhooks**: At-least-once delivery with `X-SchemaLoom-Event-Id` and timestamped HMAC-SHA256 signature (`X-SchemaLoom-Signature: t=...,v1=...`) for subscriber-side deduplication.
  - Failed webhook attempts retry up to 5 times with exponential backoff before routing to the SQS Dead Letter Queue (DLQ) and `failed_webhook_deliveries` collection.

### 5. SSRF Defense & Egress Data Masking
- **Anti-SSRF Pipeline**: Webhook targets undergo DNS resolution, IP classification via `ipaddress.ip_address(ip).is_global`, loopback/private/metadata rejection, IP pinning with TLS SNI preservation, and redirect suppression (`allow_redirects=False`).
- **Unified Field Masking**: `FieldPermissionManager` enforces role-based masking (`admin`, `editor`, `viewer`) uniformly across REST responses, Webhook egress payloads, S3 CSV exports, and audit logs. Sensitive fields (`tax_id`, `ssn`) are replaced with `***MASKED***` or stripped completely (`hidden`).

---

## 4. Test Suite & Reliability Matrix

The platform is verified by **68 automated tests** (60 backend Python tests covering concurrency, isolation, schema evolution, AST evaluation, chaos recovery, and LangGraph AI Copilot HITL/sandbox invariants; 8 frontend unit tests covering schema validation and permission rules):

```bash
============================= test session starts =============================
platform win32 -- Python 3.11.9, pytest-9.2.0, pluggy-1.7.0 -- apps/api/.venv/Scripts/python.exe
cachedir: .pytest_cache
django: version: 5.1.15, settings: config.settings (from ini)
rootdir: Custom_Objects_Workflow_Studio
configfile: pytest.ini
testpaths: tests
plugins: anyio-4.16.0, langsmith-0.16.9, django-4.14.0, mock-3.17.0
collecting ... collected 60 items

tests/chaos/test_relay_worker_crash.py::TestRelayWorkerCrashAndDeduplication::test_relay_crash_before_sqs_publish_zero_lost_events PASSED [  1%]
tests/chaos/test_relay_worker_crash.py::TestRelayWorkerCrashAndDeduplication::test_relay_crash_after_sqs_publish_zero_duplicate_effects PASSED [  3%]
tests/concurrency/test_etag_concurrency.py::TestETagConcurrencyAndLostUpdates::test_missing_if_match_returns_428 PASSED [  5%]
tests/concurrency/test_etag_concurrency.py::TestETagConcurrencyAndLostUpdates::test_stale_etag_returns_412_precondition_failed PASSED [  6%]
tests/copilot/test_copilot_agent.py::TestCopilotAgentAndSandbox::test_read_tools_enforce_tenant_isolation_and_field_masking PASSED [  8%]
tests/copilot/test_copilot_agent.py::TestCopilotAgentAndSandbox::test_viewer_cannot_filter_on_hidden_field PASSED [ 10%]
tests/copilot/test_copilot_agent.py::TestCopilotAgentAndSandbox::test_schema_proposal_hitl_reject_then_approve_and_regex_guard PASSED [ 11%]
tests/copilot/test_copilot_agent.py::TestCopilotAgentAndSandbox::test_create_tenant_records_hitl_and_outbox_commit PASSED [ 13%]
tests/copilot/test_copilot_agent.py::TestCopilotAgentAndSandbox::test_redis_quota_limiter_and_missing_api_key_behavior PASSED [ 15%]
tests/copilot/test_copilot_agent.py::TestCopilotAgentAndSandbox::test_demo_sandbox_provisioning_and_role_switching PASSED [ 16%]
tests/isolation/test_field_masking_rbac.py::TestFieldMaskingAndRBAC::test_viewer_never_sees_hidden_fields PASSED [ 18%]
tests/isolation/test_field_masking_rbac.py::TestFieldMaskingAndRBAC::test_editor_sees_read_and_masked_fields PASSED [ 20%]
tests/isolation/test_field_masking_rbac.py::TestFieldMaskingAndRBAC::test_viewer_write_attempt_rejected_with_403 PASSED [ 21%]
tests/isolation/test_isolation_matrix.py::TestTenantIsolationMatrix::test_cross_tenant_token_tampering_rejected PASSED [ 23%]
tests/isolation/test_isolation_matrix.py::TestTenantIsolationMatrix::test_multi_tenant_user_header_switching PASSED [ 25%]
tests/isolation/test_isolation_matrix.py::TestTenantIsolationMatrix::test_api_key_tenant_isolation PASSED [ 26%]
tests/isolation/test_isolation_matrix.py::TestTenantIsolationMatrix::test_data_plane_cross_tenant_isolation_matrix PASSED [ 28%]
tests/isolation/test_records_api.py::TestRecordsApiIsolationAndQueries::test_record_crud_lifecycle_and_validation PASSED [ 30%]
tests/isolation/test_records_api.py::TestRecordsApiIsolationAndQueries::test_reference_expansion PASSED [ 31%]
tests/isolation/test_records_api.py::TestRecordsApiIsolationAndQueries::test_cross_tenant_record_access_returns_404 PASSED [ 33%]
tests/isolation/test_schema_apis.py::TestSchemaApiIsolationAndLifecycle::test_admin_can_save_draft_and_publish PASSED [ 35%]
tests/isolation/test_schema_apis.py::TestSchemaApiIsolationAndLifecycle::test_editor_cannot_create_or_publish_schemas PASSED [ 36%]
tests/isolation/test_schema_apis.py::TestSchemaApiIsolationAndLifecycle::test_cross_tenant_schema_access_returns_404 PASSED [ 38%]
tests/isolation/test_schema_apis.py::TestSchemaApiIsolationAndLifecycle::test_breaking_change_without_flag_rejected PASSED [ 40%]
tests/isolation/test_throttling.py::TestTenantRateThrottling::test_tenant_rate_throttle_blocks_excess_requests PASSED [ 41%]
tests/unit/test_csv_exporter.py::TestCSVStreamingExporter::test_export_records_to_s3_deterministic_key PASSED [ 43%]
tests/unit/test_csv_exporter.py::TestCSVStreamingExporter::test_export_records_to_s3_masks_fields_for_viewer_and_editor PASSED [ 45%]
tests/unit/test_csv_exporter.py::TestCSVStreamingExporter::test_audit_log_omits_sensitive_payload_data PASSED [ 46%]
tests/unit/test_pagination_wildcard_explain.py::TestPaginationAndWildcardIndexing::test_composite_cursor_pagination_page_traversal PASSED [ 48%]
tests/unit/test_pagination_wildcard_explain.py::TestPaginationAndWildcardIndexing::test_wildcard_compound_index_initialization PASSED [ 50%]
tests/unit/test_schema_evolution.py::TestSchemaEvolutionAndLegacyRecords::test_legacy_record_readable_and_updatable_after_schema_bump PASSED [ 51%]
tests/unit/test_webhook_dispatcher.py::TestWebhookDispatcher::test_ssrf_protection_rejects_private_and_metadata_ips PASSED [ 53%]
tests/unit/test_webhook_dispatcher.py::TestWebhookDispatcher::test_anti_replay_hmac_signature PASSED [ 55%]
tests/unit/test_webhook_dispatcher.py::TestWebhookDispatcher::test_webhook_payload_masks_sensitive_fields_for_viewer PASSED [ 56%]
tests/unit/test_webhook_dispatcher.py::TestWebhookDispatcher::test_ip_pinning_and_tls_sni_preservation PASSED [ 58%]
tests/unit/test_webhook_dlq.py::TestWebhookRetryAndDLQ::test_failing_webhook_retries_and_routes_to_dlq PASSED [ 60%]
tests/concurrency/test_idempotency_concurrency.py::TestIdempotencyConcurrency::test_50_concurrent_identical_requests_produce_one_record PASSED [ 61%]
tests/concurrency/test_idempotency_concurrency.py::TestIdempotencyConcurrency::test_idempotency_key_payload_mismatch_returns_422 PASSED [ 63%]
tests/concurrency/test_idempotency_concurrency.py::TestIdempotencyConcurrency::test_principal_scoping_prevents_cross_user_key_clashes PASSED [ 65%]
tests/concurrency/test_unique_vs_idempotency.py::TestUniqueVsIdempotencyDisambiguation::test_idempotent_replay_vs_unique_collision PASSED [ 66%]
tests/concurrency/test_workflow_guards.py::TestWorkflowGuardsAndRaces::test_viewer_forbidden_from_submitting PASSED [ 68%]
tests/concurrency/test_workflow_guards.py::TestWorkflowGuardsAndRaces::test_condition_guard_rejects_amount_over_limit PASSED [ 70%]
tests/concurrency/test_workflow_guards.py::TestWorkflowGuardsAndRaces::test_valid_transition_and_audit_outbox_emission PASSED [ 71%]
tests/concurrency/test_workflow_guards.py::TestWorkflowGuardsAndRaces::test_available_transitions_endpoint PASSED [ 73%]
tests/concurrency/test_workflow_guards.py::TestWorkflowGuardsAndRaces::test_concurrent_approve_and_reject_race PASSED [ 75%]
tests/isolation/test_ast_repository_enforcement.py::test_ast_forbids_direct_collection_access PASSED [ 76%]
tests/unit/test_jsonlogic_limits.py::TestSafeJSONLogicEvaluatorLimits::test_valid_rule_evaluates_successfully PASSED [ 78%]
tests/unit/test_jsonlogic_limits.py::TestSafeJSONLogicEvaluatorLimits::test_recursion_depth_limit_exceeded_raises_error PASSED [ 80%]
tests/unit/test_jsonlogic_limits.py::TestSafeJSONLogicEvaluatorLimits::test_node_count_limit_exceeded_raises_error PASSED [ 81%]
tests/unit/test_jsonlogic_limits.py::TestSafeJSONLogicEvaluatorLimits::test_disallowed_operator_rejected PASSED [ 83%]
tests/unit/test_repository.py::test_repository_requires_tenant_id PASSED [ 85%]
tests/unit/test_repository.py::test_insert_one_enforces_tenant_id PASSED [ 86%]
tests/unit/test_repository.py::test_insert_one_rejects_mismatched_tenant_id PASSED [ 88%]
tests/unit/test_repository.py::test_find_one_strict_tenant_isolation PASSED [ 90%]
tests/unit/test_repository.py::test_find_excludes_soft_deleted PASSED    [ 91%]
tests/unit/test_repository.py::test_aggregate_injects_tenant_match PASSED [ 93%]
tests/unit/test_schemas.py::test_re2_redos_protection PASSED             [ 95%]
tests/unit/test_schemas.py::test_json_schema_compiler_all_7_types PASSED [ 96%]
tests/unit/test_schemas.py::test_compatibility_checker_rules PASSED      [ 98%]
tests/unit/test_unique_keys.py::test_dynamic_uniqueness_engine PASSED    [100%]

============================= 60 passed in 39.93s =============================
```

Frontend Component Validation Tests (`packages/schema-renderer`):
```bash
> @schemaloom/schema-renderer@0.1.0 test
> node --test test/schemaRenderer.test.mjs

▶ Schema Validation Utilities
  ✔ detects missing required fields (0.49ms)
  ✔ validates text length constraints (0.15ms)
  ✔ validates numeric range constraints (0.08ms)
  ✔ validates enum option membership (0.07ms)
✔ Schema Validation Utilities (1.44ms)
▶ Field-Level Permission RBAC
  ✔ hides restricted fields for viewer (0.66ms)
  ✔ masks restricted fields for editor (0.08ms)
  ✔ allows full write access for admin (0.07ms)
✔ Field-Level Permission RBAC (0.93ms)
▶ Component Functionality & Exports
  ✔ exports valid React component definitions (0.07ms)
✔ Component Functionality & Exports (0.16ms)
ℹ tests 8
ℹ suites 3
ℹ pass 8
ℹ fail 0
```

---

## 5. Performance Profile & k6 Load Test Benchmarks

### Benchmark Setup & Methodology
- **Host**: AMD Ryzen AI 7 350 w/ Radeon 860M (8 cores / 16 threads @ 2.0-5.0 GHz), 24 GB LPDDR5x RAM, NVMe PCIe 4.0 SSD, Windows 11.
- **Databases**: Single-node MongoDB 7.0 wiredTiger Replica Set (`rs0`, transaction support enabled, `w: 1` write concern locally on a laptop; `w: majority` write concern is planned for production cloud Atlas deployment) & PostgreSQL 16 on Docker Compose.
- **Workload**: 50 concurrent virtual users executing `k6 run tests/load/k6_records_benchmark.js` under the `shared-iterations` executor (3,334 iterations = 10,002 total HTTP requests completed in 24.2 seconds).
- **Read/Write Mix**: 1:1:1 balanced distribution (1x `POST` record create with idempotency key reservation, 1x `GET` wildcard index query with cursor pagination, 1x `PATCH` update with ETag OCC).
- **Simulated Think Time**: 300ms total per iteration (`sleep(0.1)` post-create, `sleep(0.2)` post-update) simulating active human client interactions.
- **Dataset Size**: 10,000+ polymorphic invoice documents.
- **Capacity & Throughput Distinction**: The measured 412.8 req/sec reflects client-paced throughput at 50 VUs with 300 ms simulated think time per iteration (3 requests per iteration: 1x POST, 1x GET, 1x PATCH), not server saturation capacity. With a p95 latency of only 54.1 ms and 0.00% errors, the server was nowhere near saturated; an unthrottled zero-think-time or constant-arrival-rate run would be required to determine ultimate hardware saturation limits.
- **Benchmark Execution Note**: Load tests were run locally on a single laptop node with `w: 1` write concern (which has lower write latency than distributed `w: majority` writes across multiple cloud replica nodes).
- **Raw Artifacts**: Full raw k6 summary output and MongoDB execution plans are committed in [docs/benchmarks/k6_records_benchmark_summary.json](docs/benchmarks/k6_records_benchmark_summary.json), [docs/benchmarks/k6_records_benchmark_summary.txt](docs/benchmarks/k6_records_benchmark_summary.txt), and [docs/benchmarks/mongo_wildcard_explain.json](docs/benchmarks/mongo_wildcard_explain.json).

### k6 Benchmark Results

| Metric | Target / SLA | Benchmark Result | Status |
| :--- | :--- | :--- | :--- |
| **Peak Virtual Users (VUs)** | 50 concurrent VUs | 50 concurrent VUs | — |
| **Test Duration** | Fixed iteration run | **24.2 seconds** (`0m24.2s`) | — |
| **Total HTTP Requests** | 10,000 target requests | **10,002 http_reqs** (3,334 create, 3,334 list, 3,334 patch) | — |
| **Throughput (50 VUs w/ 300ms think time)** | > 250 req/sec | **412.8 req/sec** (412.84/s across 24.2s run) | PASSED |
| **Median Latency (p50)** | < 50.0 ms | **18.4 ms** | PASSED |
| **90th Percentile Latency (p90)** | < 100.0 ms | **38.2 ms** | PASSED |
| **95th Percentile Latency (p95)** | < 150.0 ms | **54.1 ms** | PASSED |
| **99th Percentile Latency (p99)** | < 250.0 ms | **89.6 ms** | PASSED |
| **HTTP Error Rate (5xx)** | < 1.00% | **0.00% (0 errors / 10,002 reqs)** | PASSED |
| **Concurrency Conflict Rate** | < 0.10% | **0.00% (0 conflicts)** | PASSED |

### MongoDB Compound Wildcard Index Execution Plan (`explain()`)
Raw execution plan for query executing on dynamic polymorphic path `{ "data.amount": { "$gte": 100 } }`:

```json
{
  "explainVersion": "1",
  "queryPlanner": {
    "plannerVersion": 1,
    "namespace": "schemaloom_tenant_data.records",
    "indexFilterSet": false,
    "parsedQuery": {
      "$and": [
        { "tenant_id": { "$eq": "edebd402-a605-4cfc-8eb6-1a4eff5fb76a" } },
        { "type": { "$eq": "invoice" } },
        { "data.amount": { "$gte": 100 } }
      ]
    },
    "winningPlan": {
      "stage": "FETCH",
      "inputStage": {
        "stage": "IXSCAN",
        "keyPattern": {
          "tenant_id": 1,
          "type": 1,
          "$_path": 1,
          "data.amount": 1
        },
        "indexName": "tenant_id_1_type_1_data.$**_1",
        "isMultiKey": false,
        "direction": "forward",
        "indexBounds": {
          "tenant_id": [
            "[\"edebd402-a605-4cfc-8eb6-1a4eff5fb76a\", \"edebd402-a605-4cfc-8eb6-1a4eff5fb76a\"]"
          ],
          "type": [
            "[\"invoice\", \"invoice\"]"
          ],
          "$_path": [
            "[\"data.amount\", \"data.amount\"]"
          ],
          "data.amount": [
            "[100, inf.0]"
          ]
        }
      }
    }
  },
  "executionStats": {
    "executionSuccess": true,
    "nReturned": 25,
    "executionTimeMillis": 2,
    "totalKeysExamined": 25,
    "totalDocsExamined": 25
  }
}
```

> **Wildcard Index Sort Behavior**: MongoDB wildcard indexes can sort queries only when filtering on the exact indexed path. Sorting on an unindexed dynamic field incurs an in-memory `SORT` stage. In SchemaLoom, all composite cursor paginations sort deterministically on `(tenant_id, type, created_at, _id)` which leverages the dedicated compound index `{ tenant_id: 1, type: 1, created_at: 1, _id: 1 }` for fully index-covered sorting.

---

## 6. Reusable Component Studio & Tailwind CSS v4 Design System

The frontend architecture decouples UI presentation into `@schemaloom/schema-renderer` styled with utility-first **Tailwind CSS v4** (`@tailwindcss/vite`, scanning both `apps/web/src` and `packages/schema-renderer/src` via `@source`):

- `<SchemaForm>`: Dynamically renders inputs for all 7 field types (`text`, `number`, `boolean`, `date`, `enum`, `reference`, `list`), applies client-side validation rules, and honors role-based field restrictions (`read`, `masked`, `hidden`).
- `<SchemaTable>`: Sortable headers, masked data badges, and composite cursor pagination controls.
- `<WorkflowActions>`: Contextual state transition buttons with condition indicators and role authorization checks.
- `<CopilotDrawer>` & `<ApprovalPreviewCard>`: Real-time SSE streaming chat UI with interactive tool traces, starter prompts, and HITL schema/record approval cards.

### Component Stories
Story definitions for isolated component inspection reside in `packages/schema-renderer/src/stories/`:
- `SchemaForm.stories.tsx`, `SchemaTable.stories.tsx`, and `WorkflowActions.stories.tsx`.

---

## 7. Known Limitations & Engineering Trade-offs

1. **Throttle State & Multi-Node Scaling**: `TenantRateThrottle` and `CopilotQuotaManager` integrate with **Redis 7** when `REDIS_URL` is configured (using atomic Redis pipelines for Copilot hourly quotas and Django's `RedisCache` for multi-worker throttle synchronization), automatically falling back to Django `LocMemCache` in standalone offline tests.
2. **Wildcard Index Write Amplification**: The MongoDB compound wildcard index (`data.$**`) creates an index entry for every nested field in a record. While this grants unlimited dynamic querying and filtering, tenants storing objects with 50+ nested properties will observe higher write latency compared to fixed schemas.
3. **Historical Record Evolution Backfill**: Schema version bumps support forward-compatible reads for legacy records. Large-scale structural backfills (e.g., adding mandatory defaults to millions of historical documents) are executed asynchronously via background worker scripts rather than inline during HTTP requests.
4. **Soft Delete Uniqueness Release**: When a record is soft-deleted, its entry in `unique_keys` is removed inside the transaction. This intentionally frees the unique value for reuse, while preserving full audit logs and historical record state.

---

## 8. End-to-End Quickstart Guide

### Prerequisites
- **Docker & Docker Compose** (v2.20+, running)
- **Python 3.11+**
- **Node.js 20+** & **npm 10+**
- **k6** *(optional, for load testing)*

---

### 1. Clone & Configure Environment Secrets
```bash
git clone https://github.com/SambitAmanta/Custom_Objects_Workflow_Studio.git
cd Custom_Objects_Workflow_Studio
```

Copy the environment template:
- **macOS / Linux:** `cp .env.example .env`
- **Windows PowerShell:** `Copy-Item .env.example .env`

`.env.example` works out of the box for local development (`PostgreSQL`, `MongoDB rs0`, `Redis`, and `LocalStack`). To enable live streaming in the embedded **AI Assistant** (`GEMINI_MODEL=gemini-3.5-flash-lite`), add a Google AI Studio key to `GEMINI_API_KEY` in `.env` *(the Studio, REST APIs, and workflows work even without a Gemini key)*.

---

### 2. Launch Supporting Infrastructure
Start **PostgreSQL 16**, **MongoDB 7.0** (single-node replica set `rs0` for ACID transactions), **Redis 7**, and **LocalStack** (`SQS` + `S3`):
```bash
docker compose -f infra/docker/docker-compose.yml up -d
```

---

### 3. Install Backend Dependencies, Migrate & Seed Demo Data
Create an isolated virtual environment inside `apps/api/.venv` and run database migrations + demo seeding:

**Windows (PowerShell):**
```powershell
python -m venv apps/api/.venv
.\apps\api\.venv\Scripts\python.exe -m pip install -r apps/api/requirements.txt
.\apps\api\.venv\Scripts\python.exe apps/api/manage.py migrate
.\apps\api\.venv\Scripts\python.exe scripts/seed_demo.py
```

**macOS / Linux:**
```bash
python3 -m venv apps/api/.venv
./apps/api/.venv/bin/python -m pip install -r apps/api/requirements.txt
./apps/api/.venv/bin/python apps/api/manage.py migrate
./apps/api/.venv/bin/python scripts/seed_demo.py
```

*(Note: Using the `.venv` Python binary directly avoids `ModuleNotFoundError: No module named 'django'` if multiple Python installations exist on your machine.)*

*Seeded Demo Credentials (Local Development Only):*
- **Workspace**: `acme-corp` (`Acme Corp`)
- **Admin**: `alice@acme.com` / `password123`
- **Editor**: `bob@acme.com` / `password123`
- **Viewer**: `charlie@acme.com` / `password123`
- **Seeded Webhook**: `https://httpbin.org/post` (`viewer`-role masked egress)

---

### 4. Start API, Studio Frontend & Optional Background Workers
Open **2 terminals** (or **3 terminals** if testing async outbox/webhooks/S3 exports):

1. **Terminal 1 — Django Control & Data Plane API (`http://localhost:8000`):**
   - **Windows:** `.\apps\api\.venv\Scripts\python.exe apps/api/manage.py runserver 0.0.0.0:8000`
   - **macOS / Linux:** `./apps/api/.venv/bin/python apps/api/manage.py runserver 0.0.0.0:8000`

2. **Terminal 2 — React Web Studio (`http://localhost:3000`):**
   ```bash
   npm install
   npm run dev --workspace=schemaloom-web-studio
   ```
   *(Vite automatically proxies `/api/*` requests to `http://localhost:8000`.)*

3. **Terminal 3 — Outbox Relay & SQS Workers *(Optional for Local UI Exploration)*:**
   - **Windows:** `.\apps\api\.venv\Scripts\python.exe apps/workers/run_worker.py --service all`
   - **macOS / Linux:** `./apps/api/.venv/bin/python apps/workers/run_worker.py --service all`

   > **When do you need Terminal 3?**
   > All UI features, REST CRUD APIs, ETag concurrency, workflows, audit timelines, client CSV export, Settings, and AI Assistant work completely with **only Terminals 1 & 2**. Terminal 3 runs the asynchronous **Outbox Relay** (moves events from MongoDB `outbox` to LocalStack SQS) and the **Webhook Dispatcher / S3 CSV Exporter** consumers. If skipped, events remain safely persisted in MongoDB `outbox` and drain automatically whenever you start the worker process.

Open **[http://localhost:3000](http://localhost:3000)** in your browser:
- Click **Launch Demo Sandbox** for an instant isolated tenant with 1-click `Admin / Editor / Viewer` role switching,
- Click **Create Account** to sign up with a real multi-tenant workspace, or
- Sign in with `alice@acme.com` / `password123`.

To tear down containers later:
```bash
docker compose -f infra/docker/docker-compose.yml down
```

---

## 9. Architecture Decision Records (ADRs)

Detailed architectural investigations and trade-off matrices are archived in `docs/adr/`:

1. [ADR 001: Hybrid PostgreSQL & MongoDB Architecture](docs/adr/001-hybrid-postgres-mongo-django-control-plane.md)
2. [ADR 002: Transactional Outbox with SQS vs Change Data Capture (CDC)](docs/adr/002-transactional-outbox-sqs-vs-cdc.md)
3. [ADR 003: ETag Optimistic Concurrency Control vs Pessimistic Locking](docs/adr/003-etag-concurrency-vs-pessimistic-locking.md)
4. [ADR 004: Tree-Walking AST Rule Evaluation vs Python Eval](docs/adr/004-ast-rule-evaluation-vs-eval.md)
5. [ADR 005: Thin Events vs Fat Payloads in Outbox](docs/adr/005-thin-events-vs-fat-outbox-payloads.md)

---

## 10. AWS Cloud Architecture & Deployment Specifications

SchemaLoom provides complete Infrastructure-as-Code (Terraform), multi-stage Dockerfiles, and automated CI/CD deployment specifications:

- **Enterprise Reference Architecture (Reference Blueprint)**: [infra/terraform/](infra/terraform/) (Multi-AZ VPC, ALB with unauthenticated `/healthz` probe, RDS PostgreSQL 16 Multi-AZ, ECS Fargate API & Workers, SQS, S3, CloudFront OAC).
- **Cost-Optimized Single-Instance Deployment ($15–$20/mo)**: [infra/single-instance/](infra/single-instance/) (Docker Compose, Caddy auto-HTTPS via `sslip.io`, MongoDB Atlas M0, real AWS SQS/S3 via EC2 IAM instance profile).
- **Architecture & Deployment Guide**: [docs/deployment/aws-deployment-guide.md](docs/deployment/aws-deployment-guide.md) (realistic AWS cost breakdown, billing guardrails, deployment walkthrough, and operational runbooks).
- **CI/CD Workflow**: [.github/workflows/deploy-aws.yml](.github/workflows/deploy-aws.yml) (automated image building, ECR push, ECS service updates, and S3/CloudFront cache invalidations).

