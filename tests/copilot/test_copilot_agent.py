import datetime
import json
from typing import Any

import jwt
import pytest
from apps.authentication.demo import seed_tenant_workspace
from apps.authentication.models import RoleChoices, Tenant, TenantMembership, User
from apps.copilot.rate_limiter import CopilotQuotaExceeded, CopilotQuotaManager
from apps.copilot.views import set_test_llm_runner_factory
from apps.records.services import RecordService
from apps.schemas.services import SchemaRegistryService
from core.repository import TenantScopedRepository
from core.unit_of_work import UnitOfWork
from django.conf import settings
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APIClient


class ScriptedLLMRunner:
    """Deterministic fake LLM runner for testing multi-turn tool orchestration offline."""

    def __init__(self, scripted_turns: list[list[dict[str, Any]]]):
        self._turns = list(scripted_turns)
        self.observed_histories: list[list[dict[str, Any]]] = []

    def stream_turn(
        self, system_instruction: str, messages: list[dict[str, Any]], tools: list[Any]
    ):
        self.observed_histories.append(json.loads(json.dumps(messages)))
        if not self._turns:
            yield {"type": "text", "text": "Done."}
            return
        events = self._turns.pop(0)
        yield from events


def _parse_sse_response(streaming_resp) -> list[tuple[str, dict[str, Any]]]:
    raw = b"".join(streaming_resp.streaming_content).decode("utf-8")
    parsed: list[tuple[str, dict[str, Any]]] = []
    for block in raw.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            parsed.append((event_name, json.loads("\n".join(data_lines))))
    return parsed


def _make_jwt(user: User, tenant: Tenant, role: str) -> str:
    now = datetime.datetime.now(datetime.UTC)
    payload = {
        "sub": str(user.id),
        "user_id": str(user.id),
        "email": user.email,
        "tenant_id": str(tenant.id),
        "tenant_slug": tenant.slug,
        "role": role,
        "is_demo": tenant.is_demo,
        "iat": int(now.timestamp()),
        "exp": int((now + datetime.timedelta(seconds=900)).timestamp()),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


class FakeRedis:
    """Minimal in-memory Redis mock supporting pipeline get/ttl/incr/expire."""

    def __init__(self):
        self.store: dict[str, int] = {}
        self.ttls: dict[str, int] = {}

    def get(self, key: str):
        val = self.store.get(key)
        return str(val) if val is not None else None

    def ttl(self, key: str) -> int:
        return self.ttls.get(key, -2)

    def incr(self, key: str, amount: int = 1) -> int:
        self.store[key] = self.store.get(key, 0) + amount
        return self.store[key]

    def expire(self, key: str, seconds: int) -> bool:
        self.ttls[key] = seconds
        return True

    def ping(self) -> bool:
        return True

    def pipeline(self):
        return FakeRedisPipeline(self)


class FakeRedisPipeline:
    def __init__(self, client: FakeRedis):
        self.client = client
        self.ops: list[tuple] = []

    def get(self, key: str):
        self.ops.append(("get", key))
        return self

    def ttl(self, key: str):
        self.ops.append(("ttl", key))
        return self

    def incr(self, key: str, amount: int = 1):
        self.ops.append(("incr", key, amount))
        return self

    def expire(self, key: str, seconds: int):
        self.ops.append(("expire", key, seconds))
        return self

    def execute(self):
        results = []
        for op in self.ops:
            fn = getattr(self.client, op[0])
            results.append(fn(*op[1:]))
        self.ops.clear()
        return results


@pytest.mark.django_db
class TestCopilotAgentAndSandbox:
    @pytest.fixture(autouse=True)
    def setup_tenants(self, mock_mongo):
        cache.clear()
        self.acme = Tenant.objects.create(name="Acme Corp", slug="acme-corp")
        self.stark = Tenant.objects.create(name="Stark Industries", slug="stark-industries")

        self.alice = User.objects.create_user(email="alice@acme.com", password="pw")
        self.bob = User.objects.create_user(email="bob@acme.com", password="pw")
        self.charlie = User.objects.create_user(email="charlie@acme.com", password="pw")
        self.tony = User.objects.create_user(email="tony@stark.com", password="pw")

        TenantMembership.objects.create(
            user=self.alice, tenant=self.acme, role=RoleChoices.ADMIN, is_default=True
        )
        TenantMembership.objects.create(
            user=self.bob, tenant=self.acme, role=RoleChoices.EDITOR, is_default=True
        )
        TenantMembership.objects.create(
            user=self.charlie, tenant=self.acme, role=RoleChoices.VIEWER, is_default=True
        )
        TenantMembership.objects.create(
            user=self.tony, tenant=self.stark, role=RoleChoices.ADMIN, is_default=True
        )

        # Seed Acme workspace using shared helper
        seed_tenant_workspace(
            str(self.acme.id), principal_id=str(self.alice.id), mongo_client=mock_mongo
        )

        # Seed separate schema in Stark tenant to prove cross-tenant isolation
        stark_repo = TenantScopedRepository(str(self.stark.id), mongo_client=mock_mongo)
        stark_schema_svc = SchemaRegistryService(stark_repo)
        stark_schema_svc.save_draft(
            {
                "slug": "arc_reactor",
                "name": "Arc Reactor",
                "fields": [{"name": "core_code", "type": "text", "required": True}],
            }
        )
        stark_schema_svc.publish_draft("arc_reactor")

        yield
        set_test_llm_runner_factory(None)

    def test_read_tools_enforce_tenant_isolation_and_field_masking(self):
        runner = ScriptedLLMRunner(
            scripted_turns=[
                [
                    {"type": "tool_call", "id": "tc1", "name": "get_tenant_schemas", "args": {}},
                    {
                        "type": "tool_call",
                        "id": "tc2",
                        "name": "query_tenant_records",
                        "args": {"object_type": "invoice", "limit": 5},
                    },
                ],
                [{"type": "text", "text": "Here are your masked invoice records."}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner)

        # Authenticate as Viewer (tax_id is hidden) using browser's Accept: text/event-stream header
        viewer_client = APIClient()
        viewer_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.charlie, self.acme, RoleChoices.VIEWER)}"
        )

        res = viewer_client.post(
            "/api/v1/copilot/chat/",
            {"message": "List schemas and invoices"},
            format="json",
            HTTP_ACCEPT="text/event-stream",
        )
        assert res.status_code == status.HTTP_200_OK
        events = _parse_sse_response(res)
        serialized_all = json.dumps(events)

        # Must never leak Stark's object or Acme's secret tax_id values
        assert "arc_reactor" not in serialized_all
        assert "US-99182746" not in serialized_all

        # Verify LLM context saw tool outputs WITHOUT tax_id for viewer
        second_turn_history = json.dumps(runner.observed_histories[1])
        assert "arc_reactor" not in second_turn_history
        assert "US-99182746" not in second_turn_history
        assert "tax_id" not in second_turn_history

        # Authenticate as Editor (tax_id is ***MASKED***)
        runner_editor = ScriptedLLMRunner(
            scripted_turns=[
                [
                    {
                        "type": "tool_call",
                        "id": "tc3",
                        "name": "query_tenant_records",
                        "args": {"object_type": "invoice", "limit": 5},
                    }
                ],
                [{"type": "text", "text": "Done."}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner_editor)
        editor_client = APIClient()
        editor_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.bob, self.acme, RoleChoices.EDITOR)}"
        )
        res_ed = editor_client.post(
            "/api/v1/copilot/chat/", {"message": "Show invoices"}, format="json"
        )
        assert res_ed.status_code == status.HTTP_200_OK
        _ = _parse_sse_response(res_ed)
        ed_history = json.dumps(runner_editor.observed_histories[1])
        assert "***MASKED***" in ed_history
        assert "US-99182746" not in ed_history

    def test_viewer_cannot_filter_on_hidden_field(self):
        runner = ScriptedLLMRunner(
            scripted_turns=[
                [
                    {
                        "type": "tool_call",
                        "id": "tc1",
                        "name": "query_tenant_records",
                        "args": {
                            "object_type": "invoice",
                            "filters": {"tax_id": "US-99182746"},
                        },
                    }
                ],
                [{"type": "text", "text": "Filtering on hidden fields is forbidden."}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner)

        viewer_client = APIClient()
        viewer_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.charlie, self.acme, RoleChoices.VIEWER)}"
        )
        res = viewer_client.post("/api/v1/copilot/chat/", {"message": "Find tax_id"}, format="json")
        events = _parse_sse_response(res)
        tool_res = next(ev for name, ev in events if name == "tool_result")
        assert tool_res["ok"] is False
        assert "hidden field" in tool_res["summary"].lower()

    def test_schema_proposal_hitl_reject_then_approve_and_regex_guard(self, mock_mongo):
        admin_client = APIClient()
        admin_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.alice, self.acme, RoleChoices.ADMIN)}"
        )

        # Turn 1 checks rejection of unsafe ReDoS regex before interrupt, then proposes valid schema
        bad_schema_args = {
            "name": "Broken",
            "fields": [
                {
                    "name": "code",
                    "type": "text",
                    "validation_rules": {
                        "pattern": r"(a+)\1"
                    },  # Backreference rejected by google-re2
                }
            ],
        }
        good_schema_args = {
            "name": "Support Ticket",
            "slug": "support_ticket",
            "description": "Customer support tracking",
            "fields": [
                {"name": "ticket_code", "type": "text", "required": True},
                {
                    "name": "severity",
                    "type": "enum",
                    "options": ["low", "high", "critical"],
                    "required": True,
                },
            ],
            "unique_keys": ["ticket_code"],
        }

        runner = ScriptedLLMRunner(
            scripted_turns=[
                [
                    {
                        "type": "tool_call",
                        "id": "tc_bad",
                        "name": "propose_object_schema",
                        "args": bad_schema_args,
                    }
                ],
                [
                    {
                        "type": "tool_call",
                        "id": "tc_good",
                        "name": "propose_object_schema",
                        "args": good_schema_args,
                    }
                ],
                [{"type": "text", "text": "Support Ticket schema rejected per your feedback."}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner)

        res1 = admin_client.post(
            "/api/v1/copilot/chat/",
            {"message": "Create a support ticket schema", "thread_id": "thr_reject_test"},
            format="json",
        )
        events1 = _parse_sse_response(res1)

        # Verify first unsafe regex failed before interrupt, second paused for approval
        event_names = [n for n, _ in events1]
        assert "tool_result" in event_names
        assert "approval_required" in event_names
        approval_ev = next(d for n, d in events1 if n == "approval_required")
        assert approval_ev["payload"]["action"] == "propose_object_schema"
        assert approval_ev["payload"]["unique_keys"] == ["ticket_code"]

        # Schema must NOT exist in DB before approval
        repo = TenantScopedRepository(str(self.acme.id), mongo_client=mock_mongo)
        schema_svc = SchemaRegistryService(repo)
        assert schema_svc.get_latest_published("support_ticket") is None

        # Reject it
        res_reject = admin_client.post(
            "/api/v1/copilot/threads/thr_reject_test/resume/",
            {"approved": False, "feedback": "Add summary field"},
            format="json",
        )
        events_reject = _parse_sse_response(res_reject)
        assert all(n != "workspace_refresh" for n, _ in events_reject)
        assert schema_svc.get_latest_published("support_ticket") is None

        # Now test approval path cleanly
        runner_approve = ScriptedLLMRunner(
            scripted_turns=[
                [
                    {
                        "type": "tool_call",
                        "id": "tc_ok",
                        "name": "propose_object_schema",
                        "args": good_schema_args,
                    }
                ],
                [{"type": "text", "text": "Support Ticket schema is now published!"}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner_approve)

        res2 = admin_client.post(
            "/api/v1/copilot/chat/",
            {"message": "Create support ticket", "thread_id": "thr_approve_test"},
            format="json",
        )
        _ = _parse_sse_response(res2)

        # Cross-tenant resume attempt MUST be blocked with 404
        stark_client = APIClient()
        stark_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.tony, self.stark, RoleChoices.ADMIN)}"
        )
        hijack_res = stark_client.post(
            "/api/v1/copilot/threads/thr_approve_test/resume/",
            {"approved": True},
            format="json",
        )
        assert hijack_res.status_code == status.HTTP_404_NOT_FOUND

        # Approve as Alice (Acme Admin) with Accept: text/event-stream header
        res_approve = admin_client.post(
            "/api/v1/copilot/threads/thr_approve_test/resume/",
            {"approved": True},
            format="json",
            HTTP_ACCEPT="text/event-stream",
        )
        approve_events = _parse_sse_response(res_approve)
        assert any(
            n == "workspace_refresh" and d["mutation"]["object_type"] == "support_ticket"
            for n, d in approve_events
        )

        published = schema_svc.get_latest_published("support_ticket")
        assert published is not None
        assert published["version"] == 1
        assert any(f["name"] == "ticket_code" and f["unique"] is True for f in published["fields"])

    def test_create_tenant_records_hitl_and_outbox_commit(self, mock_mongo):
        admin_client = APIClient()
        admin_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.alice, self.acme, RoleChoices.ADMIN)}"
        )

        batch_args = {
            "object_type": "invoice",
            "records": [
                {
                    "invoice_number": "INV-AI-900",
                    "customer_name": "Cybertron Labs",
                    "amount": 3200,
                    "tax_id": "US-55500011",
                }
            ],
        }
        runner = ScriptedLLMRunner(
            scripted_turns=[
                [
                    {
                        "type": "tool_call",
                        "id": "tc_ins",
                        "name": "create_tenant_records",
                        "args": batch_args,
                    }
                ],
                [{"type": "text", "text": "Inserted INV-AI-900 safely."}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner)

        res = admin_client.post(
            "/api/v1/copilot/chat/",
            {"message": "Create invoice INV-AI-900", "thread_id": "thr_insert"},
            format="json",
        )
        events = _parse_sse_response(res)
        assert any(n == "approval_required" for n, _ in events)

        repo = TenantScopedRepository(str(self.acme.id), mongo_client=mock_mongo)
        record_svc = RecordService(repo)
        before = record_svc.list_records(
            "invoice", {"data.invoice_number": "INV-AI-900"}, role="admin"
        )
        assert len(before["records"]) == 0

        res_ok = admin_client.post(
            "/api/v1/copilot/threads/thr_insert/resume/",
            {"approved": True},
            format="json",
        )
        ok_events = _parse_sse_response(res_ok)
        assert any(
            n == "workspace_refresh" and d["mutation"]["type"] == "records" for n, d in ok_events
        )

        after = record_svc.list_records(
            "invoice", {"data.invoice_number": "INV-AI-900"}, role="admin"
        )
        assert len(after["records"]) == 1
        # Confirm audit + outbox events persisted in transaction
        outbox_row = repo.find_one(
            UnitOfWork.OUTBOX_COLLECTION, {"record_id": str(after["records"][0]["_id"])}
        )
        assert outbox_row is not None
        assert outbox_row["topic"] == "records.invoice.created"

    def test_redis_quota_limiter_and_missing_api_key_behavior(self, monkeypatch):
        fake_redis = FakeRedis()
        quota = CopilotQuotaManager(redis_client=fake_redis, limit=2)

        s1 = quota.consume("tenant1", "user1")
        assert s1["remaining"] == 1
        assert s1["backend"] == "redis"

        s2 = quota.consume("tenant1", "user1")
        assert s2["remaining"] == 0

        with pytest.raises(CopilotQuotaExceeded):
            quota.consume("tenant1", "user1")

        # Separate session still has full quota
        assert quota.get_status("tenant1", "user2")["remaining"] == 2

        # Missing GEMINI_API_KEY returns 503 cleanly without consuming HTTP quota
        monkeypatch.setattr(settings, "GEMINI_API_KEY", "")
        set_test_llm_runner_factory(None)
        client = APIClient()
        client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.alice, self.acme, RoleChoices.ADMIN)}"
        )
        res = client.post(
            "/api/v1/copilot/chat/",
            {"message": "Hello"},
            format="json",
            HTTP_ACCEPT="text/event-stream",
        )
        assert res.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert "GEMINI_API_KEY" in json.loads(res.content)["detail"]

    def test_demo_sandbox_provisioning_and_role_switching(self):
        anon = APIClient()
        res = anon.post("/api/v1/auth/demo-sandbox/", {}, format="json")
        assert res.status_code == status.HTTP_201_CREATED
        assert res.data["tenant"]["is_demo"] is True
        assert res.data["tenant"]["role"] == RoleChoices.ADMIN
        token = res.data["access_token"]

        sandbox_client = APIClient()
        sandbox_client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

        # Admin sees unmasked tax_id
        inv_admin = sandbox_client.get("/api/v1/o/invoice/")
        assert inv_admin.status_code == status.HTTP_200_OK
        assert len(inv_admin.data["records"]) == 5
        assert inv_admin.data["records"][0]["data"]["tax_id"].startswith("US-")

        # Switch demo persona to Editor -> server returns masked tax_id
        sw_res = sandbox_client.post(
            "/api/v1/auth/demo-sandbox/switch-role/",
            {"role": "editor"},
            format="json",
        )
        assert sw_res.status_code == status.HTTP_200_OK
        sandbox_client.credentials(HTTP_AUTHORIZATION=f"Bearer {sw_res.data['access_token']}")
        inv_editor = sandbox_client.get("/api/v1/o/invoice/")
        assert inv_editor.data["records"][0]["data"]["tax_id"] == "***MASKED***"

        # Non-demo tenant must be forbidden from switching role
        prod_client = APIClient()
        prod_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.bob, self.acme, RoleChoices.EDITOR)}"
        )
        forbidden_sw = prod_client.post(
            "/api/v1/auth/demo-sandbox/switch-role/",
            {"role": "admin"},
            format="json",
        )
        assert forbidden_sw.status_code == status.HTTP_403_FORBIDDEN
