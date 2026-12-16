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

> **Tenants define custom business objects (fields, validations, object references, state machines, and role-based privacy rules) in the Visual Studio or via an embedded LangGraph + Gemini AI Copilot. SchemaLoom compiles one schema into versioned REST APIs, validated forms and tables, and workflow endpoints—backed by multi-user RBAC, revocable API keys, single-transaction idempotency, ETag optimistic concurrency, SSRF-hardened webhooks, and Redis-cached AI execution.**

**Quick Navigation:** [System Architecture](#1-system-architecture) · [Product Capabilities](#2-core-product-capabilities) · [Reliability Guarantees](#3-distributed-reliability-guarantees) · [Test Matrix (79 Tests)](#4-test-suite--reliability-matrix) · [k6 Benchmarks](#5-performance-profile--k6-load-test-benchmarks) · [Quickstart](#8-end-to-end-quickstart-guide)

---

## 1. System Architecture

```
React 19 Studio (apps/web + Tailwind CSS v4) + @schemaloom/schema-renderer
                 │          │
                 │          └─▶ SSE Stream (/api/v1/copilot/*) ──▶ LangGraph StateGraph + Google GenAI
                 │                                                   • TenantScopedMongoCheckpointer
                 ▼  (Bearer JWT / X-Api-Key + X-Tenant-Id)           • Read & HITL interrupt() Gates
        Django 5.1 / DRF Control Plane (apps/api)                    • Redis FAQ & O(1) Schema Cache
        ┌────────────────────────────────────────────────────────┐
        │  • Auth, Workspaces, Teams, API Keys, Webhook CRUD     │
        │  • TenantRateThrottle + Redis CopilotQuotaManager      │
        │  • TenantScopedRepository (AST collection guard)       │
        │  • FieldPermissionManager (write/read/masked/hidden)   │
        │  • Draft-07 JSON Schema Validation + Safe AST Rules    │
        │  • RFC 7232 / 6585 ETag OCC + Idempotency Engine       │
        └──────────────┬──────────────────────────┬──────────────┘
                       │                          │
        (ORM Models)   ▼                          ▼  (PyMongo Multi-Doc Transactions)
     PostgreSQL 16 Storage                   MongoDB 7.0 Replica Set (rs0)
    ┌──────────────────────┐                ┌──────────────────────────────────┐
    │ • auth_tenants       │                │ • object_types (versioned + arch)│
    │ • auth_users         │                │ • records (compound wildcard idx)│
    │ • auth_memberships   │                │ • unique_keys (HMAC-SHA256 hash) │
    │ • auth_api_keys      │                │ • audit_events (role-masked logs)│
    │ • webhook_endpoints  │                │ • outbox (thin events + TTL)     │
    └──────────────────────┘                │ • copilot_threads / checkpoints  │
                                            └────────────────┬─────────────────┘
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
*Figure 1: Architectural illustration of the SchemaLoom Studio interface (Schema Designer, Approval Flow visualizer, and Dynamic Record Explorer with Role-Based Field Masking).*

---

## 2. Core Product Capabilities

### 1. Multi-Tenant Auth, Teams & API Key Lifecycle
- **Real Accounts & Multi-Workspace Switching**: Self-serve registration (`/api/v1/auth/register/`) provisions a user, workspace, and optional starter schema; users can belong to multiple workspaces (`/tenants/`, `/switch-tenant/`, `/workspaces/`), update display profiles (`/me/`), and rotate passwords (`/change-password/`).
- **Team Directory & Last-Admin Protection**: Admins manage workspace members (`/members/`) with role updates (`admin`, `editor`, `viewer`), blocking cross-tenant tampering and preventing removal or demotion of the final active Admin.
- **Machine-to-Machine API Keys**: Admins mint scoped credentials (`sl_<prefix>_<secret>` revealed once at creation), inspect key metadata, copy ready-made `curl` snippets, and revoke keys immediately (`DELETE /api/v1/auth/api-keys/<id>/`).
- **1-Click Guest Demo Sandbox**: Visitors can spin up an isolated ephemeral tenant (`POST /api/v1/auth/demo-sandbox/`) with live role switching (`Admin`, `Editor`, `Viewer`) to test privacy masking and approvals without signing up.

### 2. Schema Registry, Versioning & Object Lifecycle
- **Draft → Immutable Publishing**: Schemas evolve safely in `draft` state before publishing into immutable versions (`v1`, `v2`, ...) or soft-archiving (`DELETE /api/v1/schemas/types/<slug>/`).
- **7 Supported Field Types**: `text`, `number`, `boolean`, `date`, `enum`, `reference` (foreign custom object links with `?expand=`), and `list`.
- **Compatibility Checker & ReDoS Guard**: Categorizes proposed updates into non-breaking vs. breaking changes (`allow_breaking` required for destructive edits) and validates regex rules with Google's linear-time `re2` engine (max 100 chars; lookarounds/backreferences blocked).

### 3. Records Explorer, Audit Trails & Field-Level RBAC
- **Dynamic Tables, Forms & Server Filtering**: `@schemaloom/schema-renderer` compiles the active schema into validated inputs, sortable tables, server-backed stage filters (`filter[state]`), cursor pagination, and role-masked CSV exports.
- **Field-Level Privacy Matrix**: Per-field permissions (`write`, `read`, `masked`, `hidden`) enforce `***MASKED***` redaction and complete field stripping across REST responses, webhook payloads, S3 exports, and Copilot tools.
- **Record & Workspace Audit Timelines**: Chronological timelines (`/api/v1/o/<slug>/<id>/activity/` and `/api/v1/audit/`) track creates, updates, deletions, and state transitions while stripping `hidden` field names from `changed_fields` for non-Admins.

### 4. Deterministic Workflow Engine
- **Visual State Machines & Safe AST Rules**: Declarative states (`draft`, `submitted`, `approved`, `rejected`, `paid`) rendered as live Mermaid DAGs, paired with a custom JSONLogic tree-walking evaluator (`depth <= 10`, `nodes <= 50`, **zero `eval()`/`exec()`**).
- **Atomic Transitions**: Stage changes run inside MongoDB multi-document transactions, resolving concurrent race conditions deterministically with `409 Conflict`.

### 5. Embedded AI Copilot (LangGraph + Google GenAI + Redis Caching)
- **Stateful Multi-Turn Agent**: `StateGraph` orchestrated by **LangGraph** and **Google GenAI** (`gemini-3.5-flash-lite`) over SSE (`/api/v1/copilot/chat/`, `/threads/{id}/resume/`), persisted in MongoDB via `TenantScopedMongoCheckpointer` scoped by `(tenant_id, principal_id, thread_id)`.
- **Human-in-the-Loop (HITL) Governance**: Read tools (`get_tenant_schemas`, `query_tenant_records`) obey RBAC masking; write tools (`propose_object_schema`, `create_tenant_records`) validate inputs with Pydantic + Draft-07 compilation, pause at `interrupt()`, and commit only after explicit user approval.
- **Two-Tier Redis Caching & Quota Guard**:
  - **Prompt-Versioned FAQ Cache (`CopilotResponseCache`)**: Caches allowlisted product-documentation prompts in Redis (keyed by model + prompt-spec SHA-256), streaming cached answers via SSE while still persisting turns to MongoDB for follow-up continuity—never caching live tenant queries.
  - **O(1) Versioned Schema Cache (`CopilotSchemaCache`)**: Caches role-filtered `get_tenant_schemas()` projections per `(tenant_id, version, role)` and invalidates all roles in O(1) via version-token bumps on schema publish/archive.
  - **Rate Limiting**: Redis pipeline quota enforcement (`20 messages/hour` per session).

### 6. Self-Serve Webhooks Console & Settings Studio
- **Webhook Management & DLQ Inspection**: Admins register HTTPS webhook endpoints with topic wildcards (`records.*`), masking roles, pause/resume toggles (`/api/v1/webhooks/`), and inspect exhausted dead-letter deliveries (`/api/v1/webhooks/deliveries/`).
- **Production Studio Shell**: Built with React 19, TypeScript, and Tailwind CSS v4 featuring light/dark themes, responsive slide-over inspectors, and global toast feedback.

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

Verified by **79 automated tests** (**71 backend pytest cases** + **8 frontend package tests**) plus Ruff lint/formatting and GitHub Actions CI + SonarCloud checks:

| Suite | Coverage Highlights | Count |
| :--- | :--- | :---: |
| **Chaos & Outbox Recovery** (`tests/chaos/`) | Relay crash before/after SQS publish with zero lost or duplicated side effects | 2 |
| **Concurrency & Workflow** (`tests/concurrency/`) | 50-thread idempotency dedup (`→ 1` record), `422` payload mismatch, `428`/`412` ETag races, approval conflicts | 11 |
| **AI Copilot, History & Caching** (`tests/copilot/`) | RBAC tool masking, HITL `interrupt()` reject/approve, per-user thread isolation, FAQ cache, O(1) schema invalidation, Redis quotas | 9 |
| **Tenant Isolation, Teams & Keys** (`tests/isolation/`) | Cross-tenant token/API-key tampering (`404`), password rotation, last-Admin protection, key revocation, AST repository guard, throttling | 22 |
| **Webhooks, Audit & Core Units** (`tests/unit/`) | SSRF IP validation & TLS SNI pinning, DLQ routing, audit `hidden`-field redaction, schema evolution, JSONLogic AST bounds, wildcard cursor pagination | 27 |
| **Frontend Package** (`packages/schema-renderer/`) | Schema field validation constraints, role-based RBAC masking/hiding, component exports | 8 |

Run locally:
```bash
# Backend lint, formatting check, and full 71-test suite (use .venv/bin/... on macOS/Linux)
.\apps\api\.venv\Scripts\ruff.exe check .
.\apps\api\.venv\Scripts\ruff.exe format --check .
.\apps\api\.venv\Scripts\pytest.exe -v

# Frontend renderer tests and production bundle
npm test --workspace=@schemaloom/schema-renderer
npm run build --workspaces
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

The frontend architecture decouples schema-driven presentation into `@schemaloom/schema-renderer` styled with **Tailwind CSS v4** (`@tailwindcss/vite`, scanning both `apps/web/src` and `packages/schema-renderer/src` via `@source`):

- `<SchemaForm>` & `<SchemaTable>`: Dynamically render all 7 field types with client-side validation, sortable columns, masked badges, reference expansion labels, and cursor pagination.
- `<WorkflowActions>`: Contextual state transition triggers with condition hints and role checks.
- `<CopilotDrawer>` & `<ApprovalPreviewCard>`: Real-time SSE streaming drawer with Markdown rendering, tool execution pills, conversation history sidebar, and interactive HITL schema/record preview cards.
- `<SettingsView>`: Unified workspace settings console for Profile & Password security, Workspace Audit Log, Team directory, API Key lifecycle (`curl` quickstart), and Webhooks/DLQ monitoring.

---

## 7. Known Limitations & Engineering Trade-offs

1. **Throttle & Cache Multi-Node Scaling**: `TenantRateThrottle`, `CopilotQuotaManager`, `CopilotResponseCache`, and `CopilotSchemaCache` integrate with **Redis 7** when `REDIS_URL` is configured (falling back cleanly to Django `LocMemCache` in standalone offline tests).
2. **Wildcard Index Write Amplification**: The MongoDB compound wildcard index (`data.$**`) indexes nested properties dynamically, trading slight write amplification on very wide objects (50+ nested fields) for zero-migration arbitrary filtering.
3. **Historical Record Evolution Backfill**: Schema version bumps support forward-compatible reads for legacy records; bulk structural backfills are handled asynchronously by background scripts rather than inline during HTTP requests.
4. **Soft Delete Uniqueness Release**: When a record is soft-deleted, its `unique_keys` lock row is removed inside the transaction, freeing the value for reuse while preserving `audit_events`.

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

