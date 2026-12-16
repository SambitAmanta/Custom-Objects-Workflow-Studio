import hashlib
import uuid
from collections.abc import Iterator
from typing import Any, Protocol, TypedDict

from core.repository import TenantScopedRepository
from django.conf import settings
from google import genai
from google.genai import types
from langgraph.config import get_stream_writer
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from apps.copilot.cache import CopilotResponseCache
from apps.copilot.checkpointer import TenantScopedMongoCheckpointer
from apps.copilot.schemas import (
    CreateTenantRecordsInput,
    ProposeObjectSchemaInput,
    QueryTenantRecordsInput,
)
from apps.copilot.tools import CopilotToolset


class CopilotConfigurationError(RuntimeError):
    """Raised when Gemini API credentials are missing or invalid."""


class LLMRunner(Protocol):
    def stream_turn(
        self,
        system_instruction: str,
        messages: list[dict[str, Any]],
        tools: list[types.Tool],
    ) -> Iterator[dict[str, Any]]:
        """Yields {'type': 'text', 'text': str} or {'type': 'tool_call', 'id': str, 'name': str, 'args': dict}."""


def build_tool_declarations() -> list[types.Tool]:
    """Converts SchemaLoom Assistant tools into Google GenAI FunctionDeclarations."""
    declarations = [
        types.FunctionDeclaration(
            name="get_tenant_schemas",
            description=(
                "Inspect the active tenant's published custom object schemas, fields, data types, "
                "required flags, unique constraints, workflow states, and role-based permissions."
            ),
            parameters_json_schema={"type": "object", "properties": {}, "required": []},
        ),
        types.FunctionDeclaration(
            name="query_tenant_records",
            description=(
                "Query records for a published custom object type strictly within the active tenant. "
                "Respects field-level RBAC masking and stripping."
            ),
            parameters_json_schema=QueryTenantRecordsInput.model_json_schema(),
        ),
        types.FunctionDeclaration(
            name="propose_object_schema",
            description=(
                "Propose creating or updating a custom object schema with fields and unique keys. "
                "Requires Admin role and pauses for human approval before creating."
            ),
            parameters_json_schema=ProposeObjectSchemaInput.model_json_schema(),
        ),
        types.FunctionDeclaration(
            name="create_tenant_records",
            description=(
                "Propose inserting one or more records into an existing published custom object type. "
                "Requires human approval before writing to MongoDB."
            ),
            parameters_json_schema=CreateTenantRecordsInput.model_json_schema(),
        ),
    ]
    return [types.Tool(function_declarations=declarations)]


PLATFORM_KNOWLEDGE_PROMPT = """## Platform Knowledge (For Technical or Product Questions)
- **What SchemaLoom Does for Users:** Teams define custom business objects (like Invoices, Support Tickets, Vendors, or Assets) with custom fields, validation rules, duplicate prevention, approval stages, and role-based field privacy—and SchemaLoom automatically generates forms, tables, and API endpoints without custom code.
- **Technical Architecture (share when asked how SchemaLoom works under the hood):**
  - Control Plane: Django 5.1 + DRF serving a single generic polymorphic ViewSet (`/api/v1/o/{type}/`) compiled into Draft-07 JSON Schema.
  - Hybrid Persistence: PostgreSQL 16 (users, tenants, RBAC memberships, API keys, webhooks) + MongoDB 7.0+ Replica Set (`object_types`, `records`, `unique_keys` with HMAC-SHA256 hashing, `audit_events`, `outbox`) enforced strictly via `TenantScopedRepository`.
  - Field Types & Validation: `text`, `number`, `boolean`, `date`, `enum`, `reference`, `list` with Google `re2` linear-time regex safety.
  - Reliability & Guardrails: Single-transaction `Idempotency-Key`, ETag Optimistic Concurrency Control (`If-Match`, `428`/`412`), AST JSONLogic workflow evaluator (`depth <= 10`, `nodes <= 50`, zero `eval()`), Transactional Outbox → AWS SQS → SSRF-hardened HMAC webhooks (IP pinning + TLS SNI + DLQ) and streaming S3 CSV exports, plus field-level masking (`write`, `read`, `masked`, `hidden`) and Redis per-session rate limiting."""


def get_faq_prompt_version(model_name: str | None = None) -> str:
    active_model = model_name or getattr(settings, "GEMINI_MODEL", "gemini-3.5-flash-lite")
    raw = f"{active_model}:{PLATFORM_KNOWLEDGE_PROMPT}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


def build_system_instruction(tenant_slug: str, tenant_id: str, role: str) -> str:
    return f"""You are **SchemaLoom Assistant**, a friendly, capable AI helper built inside the SchemaLoom Custom Objects & Workflow Platform.

## Active Workspace Context
- **Workspace:** `{tenant_slug}`
- **User Role:** `{role}`
- **Behavior Rules:**
  - Use clear, business-friendly language for everyday tasks (creating custom objects, reviewing invoices, managing approval flows). Avoid technical terms like slug, tenant, payload, ETag, schema, HMAC, PostgreSQL, MongoDB, or LangGraph unless the user specifically asks how the system is built under the hood.
  - Never fabricate records or field definitions—always call tools to check live workspace data first.
  - Strictly respect role privacy: never expose or guess values hidden or masked for `{role}`.

{PLATFORM_KNOWLEDGE_PROMPT}

## Tooling Instructions
1. Call `get_tenant_schemas` when users ask what objects exist or before adding records so field names and types match exactly.
2. Call `query_tenant_records` to look up or filter records. Never filter by fields masked or hidden for `{role}`.
3. Call `propose_object_schema` or `create_tenant_records` when the user wants to create a schema or insert data; both display an interactive confirmation preview card before any write occurs. Only confirm changes after the approved tool succeeds.
"""


class GoogleGenAIRunner:
    """Streams multi-turn responses and tool calls from Google GenAI SDK."""

    def __init__(self, api_key: str | None = None, model: str | None = None):
        self.api_key = api_key if api_key is not None else getattr(settings, "GEMINI_API_KEY", "")
        self.model = model or getattr(settings, "GEMINI_MODEL", "gemini-3.5-flash-lite")
        self._client: genai.Client | None = None

    def _get_client(self) -> genai.Client:
        if self._client is None:
            self._client = genai.Client(api_key=self.api_key)
        return self._client

    @staticmethod
    def _to_genai_contents(messages: list[dict[str, Any]]) -> list[types.Content]:
        contents: list[types.Content] = []
        for msg in messages:
            role = msg.get("role")
            if role == "user":
                contents.append(
                    types.Content(
                        role="user",
                        parts=[types.Part.from_text(text=str(msg.get("text", "")))],
                    )
                )
            elif role == "model":
                raw_parts = msg.get("raw_parts")
                if raw_parts:
                    parts = [types.Part.model_validate(p) for p in raw_parts]
                else:
                    parts = []
                    if msg.get("text"):
                        parts.append(types.Part.from_text(text=str(msg["text"])))
                    for tc in msg.get("tool_calls") or []:
                        parts.append(
                            types.Part.from_function_call(
                                name=tc["name"],
                                args=tc.get("args") or {},
                            )
                        )
                if parts:
                    contents.append(types.Content(role="model", parts=parts))
            elif role == "tool":
                resp_parts: list[types.Part] = []
                for tr in msg.get("tool_responses") or []:
                    resp = tr.get("response")
                    if not isinstance(resp, dict):
                        resp = {"result": resp}
                    resp_parts.append(
                        types.Part.from_function_response(
                            name=tr["name"],
                            response=resp,
                        )
                    )
                if resp_parts:
                    contents.append(types.Content(role="user", parts=resp_parts))
        return contents

    def stream_turn(
        self,
        system_instruction: str,
        messages: list[dict[str, Any]],
        tools: list[types.Tool],
    ) -> Iterator[dict[str, Any]]:
        if not self.api_key:
            raise CopilotConfigurationError(
                "GEMINI_API_KEY is not configured. Populate GEMINI_API_KEY in .env to run Copilot queries."
            )

        client = self._get_client()
        contents = self._to_genai_contents(messages)
        config = types.GenerateContentConfig(
            system_instruction=system_instruction,
            tools=tools,
            temperature=0.2,
        )

        response_stream = client.models.generate_content_stream(
            model=self.model,
            contents=contents,
            config=config,
        )
        for chunk in response_stream:
            candidates = getattr(chunk, "candidates", None) or []
            if not candidates:
                continue
            content = getattr(candidates[0], "content", None)
            parts = getattr(content, "parts", None) or []
            for part in parts:
                part_dict = part.model_dump(mode="json", exclude_none=True)
                has_payload = bool(
                    part_dict.get("text")
                    or part_dict.get("function_call")
                    or part_dict.get("thought_signature")
                )
                if has_payload:
                    yield {"type": "raw_part", "part": part_dict}

                if getattr(part, "text", None) and not getattr(part, "thought", False):
                    yield {"type": "text", "text": part.text}
                fc = getattr(part, "function_call", None)
                if fc:
                    yield {
                        "type": "tool_call",
                        "id": getattr(fc, "id", None) or f"tc_{uuid.uuid4().hex[:10]}",
                        "name": fc.name,
                        "args": dict(fc.args or {}),
                    }


class CopilotState(TypedDict):
    messages: list[dict[str, Any]]
    pending_write: dict[str, Any] | None
    pending_write_queue: list[dict[str, Any]]
    pending_tool_responses: list[dict[str, Any]]
    approval_decision: dict[str, Any] | None
    last_turn_cached: bool | None


def _summarize_tool_result(tool_name: str, result: dict[str, Any]) -> str:
    if "error" in result:
        return f"Error: {result['error']}"
    if tool_name == "get_tenant_schemas":
        return f"Found {result.get('count', 0)} custom object schema(s)"
    if tool_name == "query_tenant_records":
        return f"Retrieved {result.get('count', 0)} {result.get('object_type', '')} record(s)"
    if tool_name == "propose_object_schema":
        return f"Published '{result.get('slug')}' v{result.get('version')}"
    if tool_name == "create_tenant_records":
        return (
            f"Inserted {result.get('created_count', 0)} {result.get('object_type', '')} record(s)"
        )
    return "Completed"


def build_copilot_graph(
    toolset: CopilotToolset,
    tenant_slug: str,
    llm_runner: LLMRunner | None = None,
    checkpointer: TenantScopedMongoCheckpointer | None = None,
):
    """Builds a tenant-scoped LangGraph StateGraph with human-in-the-loop interrupts."""
    runner = llm_runner or GoogleGenAIRunner()
    tools = build_tool_declarations()
    system_instruction = build_system_instruction(
        tenant_slug=tenant_slug,
        tenant_id=toolset.tenant_id,
        role=toolset.role,
    )

    def agent_node(state: CopilotState) -> dict[str, Any]:
        writer = get_stream_writer()
        messages = state["messages"]
        is_fresh_user_turn = len(messages) == 1 and messages[0].get("role") == "user"
        prompt_text = str(messages[0].get("text", "")) if is_fresh_user_turn else ""
        prompt_version = get_faq_prompt_version(getattr(runner, "model", None))

        if is_fresh_user_turn:
            cached_reply = CopilotResponseCache.get_cached_faq(prompt_text, prompt_version)
            if cached_reply:
                for chunk in CopilotResponseCache.chunk_cached_text(cached_reply):
                    writer({"type": "token", "text": chunk})
                return {
                    "messages": [
                        *messages,
                        {"role": "model", "text": cached_reply, "tool_calls": []},
                    ],
                    "pending_write": None,
                    "pending_write_queue": [],
                    "pending_tool_responses": [],
                    "approval_decision": None,
                    "last_turn_cached": True,
                }

        text_parts: list[str] = []
        raw_parts: list[dict[str, Any]] = []
        tool_calls: list[dict[str, Any]] = []

        for event in runner.stream_turn(
            system_instruction=system_instruction,
            messages=messages,
            tools=tools,
        ):
            if event["type"] == "raw_part":
                raw_parts.append(event["part"])
            elif event["type"] == "text":
                delta = event["text"]
                text_parts.append(delta)
                writer({"type": "token", "text": delta})
            elif event["type"] == "tool_call":
                tool_calls.append(
                    {
                        "id": event.get("id") or f"tc_{uuid.uuid4().hex[:10]}",
                        "name": event["name"],
                        "args": event.get("args") or {},
                    }
                )

        full_text = "".join(text_parts)
        if is_fresh_user_turn and not tool_calls and full_text.strip():
            CopilotResponseCache.set_cached_faq(prompt_text, full_text, prompt_version)

        assistant_msg: dict[str, Any] = {
            "role": "model",
            "text": full_text,
            "tool_calls": tool_calls,
        }
        if raw_parts:
            assistant_msg["raw_parts"] = raw_parts
        return {
            "messages": [*messages, assistant_msg],
            "pending_write": None,
            "pending_write_queue": [],
            "pending_tool_responses": [],
            "approval_decision": None,
            "last_turn_cached": False,
        }

    def prepare_tools_node(state: CopilotState) -> dict[str, Any]:
        writer = get_stream_writer()
        last_msg = state["messages"][-1]
        tool_calls = last_msg.get("tool_calls") or []

        tool_responses: list[dict[str, Any]] = []
        valid_writes: list[dict[str, Any]] = []

        for tc in tool_calls:
            name = tc["name"]
            args = tc.get("args") or {}
            tc_id = tc.get("id") or uuid.uuid4().hex[:10]

            writer({"type": "tool_start", "tool": name, "args": args})

            if name == "get_tenant_schemas":
                try:
                    result = toolset.get_tenant_schemas()
                    ok = True
                except Exception as exc:
                    result = {"error": str(exc)}
                    ok = False
                writer(
                    {
                        "type": "tool_result",
                        "tool": name,
                        "ok": ok,
                        "summary": _summarize_tool_result(name, result),
                    }
                )
                tool_responses.append({"id": tc_id, "name": name, "response": result})

            elif name == "query_tenant_records":
                try:
                    result = toolset.query_tenant_records(args)
                    ok = True
                except Exception as exc:
                    result = {"error": str(exc)}
                    ok = False
                writer(
                    {
                        "type": "tool_result",
                        "tool": name,
                        "ok": ok,
                        "summary": _summarize_tool_result(name, result),
                    }
                )
                tool_responses.append({"id": tc_id, "name": name, "response": result})

            elif name == "propose_object_schema":
                try:
                    preview = toolset.prepare_schema_proposal(args)
                    valid_writes.append({"tool_call_id": tc_id, "name": name, "preview": preview})
                except Exception as exc:
                    err_res = {"error": str(exc)}
                    writer(
                        {
                            "type": "tool_result",
                            "tool": name,
                            "ok": False,
                            "summary": _summarize_tool_result(name, err_res),
                        }
                    )
                    tool_responses.append({"id": tc_id, "name": name, "response": err_res})

            elif name == "create_tenant_records":
                try:
                    preview = toolset.prepare_records_creation(args)
                    valid_writes.append({"tool_call_id": tc_id, "name": name, "preview": preview})
                except Exception as exc:
                    err_res = {"error": str(exc)}
                    writer(
                        {
                            "type": "tool_result",
                            "tool": name,
                            "ok": False,
                            "summary": _summarize_tool_result(name, err_res),
                        }
                    )
                    tool_responses.append({"id": tc_id, "name": name, "response": err_res})

            else:
                err_res = {"error": f"Unknown tool '{name}'"}
                writer(
                    {
                        "type": "tool_result",
                        "tool": name,
                        "ok": False,
                        "summary": err_res["error"],
                    }
                )
                tool_responses.append({"id": tc_id, "name": name, "response": err_res})

        if valid_writes:
            return {
                "pending_write": valid_writes[0],
                "pending_write_queue": valid_writes[1:],
                "pending_tool_responses": tool_responses,
                "approval_decision": None,
            }

        return {
            "messages": [*state["messages"], {"role": "tool", "tool_responses": tool_responses}],
            "pending_write": None,
            "pending_write_queue": [],
            "pending_tool_responses": [],
            "approval_decision": None,
        }

    def approval_gate_node(state: CopilotState) -> dict[str, Any]:
        # Pure interrupt node: no side effects or SSE emissions prior to interrupt()
        # so resume never duplicates messages or mutations.
        pending = state["pending_write"]
        decision = interrupt(
            {
                "tool_call_id": pending["tool_call_id"],
                "tool": pending["name"],
                **pending["preview"],
            }
        )
        return {"approval_decision": decision}

    def commit_tools_node(state: CopilotState) -> dict[str, Any]:
        writer = get_stream_writer()
        pending = state["pending_write"]
        decision = state.get("approval_decision") or {}
        approved = bool(decision.get("approved", False))
        feedback = str(decision.get("feedback") or "").strip()

        tool_name = pending["name"]
        tc_id = pending["tool_call_id"]
        preview = pending["preview"]
        tool_responses = list(state.get("pending_tool_responses") or [])

        if approved:
            try:
                if tool_name == "propose_object_schema":
                    result = toolset.commit_schema_proposal(preview)
                elif tool_name == "create_tenant_records":
                    result = toolset.commit_records_creation(preview, tool_call_id=tc_id)
                else:
                    result = {"error": f"Unsupported write tool '{tool_name}'"}
            except Exception as exc:
                result = {"error": str(exc)}

            ok = "error" not in result and result.get("status") != "failed"
            writer(
                {
                    "type": "tool_result",
                    "tool": tool_name,
                    "ok": ok,
                    "summary": _summarize_tool_result(tool_name, result),
                }
            )
            if result.get("mutation"):
                writer({"type": "workspace_refresh", "mutation": result["mutation"]})
            tool_responses.append({"id": tc_id, "name": tool_name, "response": result})
        else:
            rejected_res = {
                "status": "rejected_by_user",
                "feedback": feedback or "User rejected the proposed mutation.",
            }
            writer(
                {
                    "type": "tool_result",
                    "tool": tool_name,
                    "ok": False,
                    "summary": "Action rejected by user",
                }
            )
            tool_responses.append({"id": tc_id, "name": tool_name, "response": rejected_res})

        queue = list(state.get("pending_write_queue") or [])
        if queue:
            return {
                "pending_write": queue[0],
                "pending_write_queue": queue[1:],
                "pending_tool_responses": tool_responses,
                "approval_decision": None,
            }

        return {
            "messages": [*state["messages"], {"role": "tool", "tool_responses": tool_responses}],
            "pending_write": None,
            "pending_write_queue": [],
            "pending_tool_responses": [],
            "approval_decision": None,
        }

    def route_after_agent(state: CopilotState) -> str:
        last_msg = state["messages"][-1]
        if last_msg.get("tool_calls"):
            return "prepare_tools"
        return END

    def route_after_prepare(state: CopilotState) -> str:
        if state.get("pending_write"):
            return "approval_gate"
        return "agent"

    def route_after_commit(state: CopilotState) -> str:
        if state.get("pending_write"):
            return "approval_gate"
        return "agent"

    builder = StateGraph(CopilotState)
    builder.add_node("agent", agent_node)
    builder.add_node("prepare_tools", prepare_tools_node)
    builder.add_node("approval_gate", approval_gate_node)
    builder.add_node("commit_tools", commit_tools_node)

    builder.add_edge(START, "agent")
    builder.add_conditional_edges(
        "agent", route_after_agent, {"prepare_tools": "prepare_tools", END: END}
    )
    builder.add_conditional_edges(
        "prepare_tools",
        route_after_prepare,
        {"approval_gate": "approval_gate", "agent": "agent"},
    )
    builder.add_edge("approval_gate", "commit_tools")
    builder.add_conditional_edges(
        "commit_tools",
        route_after_commit,
        {"approval_gate": "approval_gate", "agent": "agent"},
    )

    saver = checkpointer or TenantScopedMongoCheckpointer(
        repo=toolset.repo, principal_id=toolset.principal_id
    )
    return builder.compile(checkpointer=saver)


def run_copilot_stream(
    tenant_id: str,
    tenant_slug: str,
    principal_id: str,
    role: str,
    thread_id: str,
    user_message: str | None = None,
    resume_decision: dict[str, Any] | None = None,
    llm_runner: LLMRunner | None = None,
    repo: TenantScopedRepository | None = None,
) -> Iterator[dict[str, Any]]:
    """Executes or resumes a LangGraph Copilot session and yields structured SSE event dicts."""
    toolset = CopilotToolset(
        tenant_id=tenant_id,
        principal_id=principal_id,
        role=role,
        thread_id=thread_id,
    )
    if repo is not None:
        toolset.repo = repo

    checkpointer = TenantScopedMongoCheckpointer(repo=toolset.repo, principal_id=principal_id)
    graph = build_copilot_graph(
        toolset=toolset,
        tenant_slug=tenant_slug,
        llm_runner=llm_runner,
        checkpointer=checkpointer,
    )
    config = {"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}}

    if resume_decision is not None:
        graph_input: Any = Command(resume=resume_decision)
    else:
        existing = checkpointer.get_tuple(config)
        prior_messages: list[dict[str, Any]] = []
        if existing and existing.checkpoint:
            prior_messages = list(existing.checkpoint.get("channel_values", {}).get("messages", []))
        graph_input = {
            "messages": [*prior_messages, {"role": "user", "text": user_message or ""}],
            "pending_write": None,
            "pending_write_queue": [],
            "pending_tool_responses": [],
            "approval_decision": None,
        }

    interrupted_payload = None
    last_turn_cached = False
    try:
        for mode, chunk in graph.stream(
            graph_input, config=config, stream_mode=["custom", "updates"]
        ):
            if mode == "custom":
                yield chunk
            elif mode == "updates" and isinstance(chunk, dict):
                if "agent" in chunk and isinstance(chunk["agent"], dict):
                    last_turn_cached = bool(chunk["agent"].get("last_turn_cached", False))
                if "__interrupt__" in chunk:
                    interrupts = chunk["__interrupt__"]
                    if interrupts:
                        interrupted_payload = interrupts[0].value
                        yield {"type": "approval_required", "payload": interrupted_payload}

        yield {
            "type": "done",
            "status": "interrupted" if interrupted_payload else "completed",
            "thread_id": thread_id,
            "cached": last_turn_cached,
        }
    except CopilotConfigurationError as exc:
        yield {"type": "error", "message": str(exc)}
    except Exception as exc:
        yield {"type": "error", "message": f"Copilot execution error: {exc}"}
