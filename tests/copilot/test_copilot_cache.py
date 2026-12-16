import datetime
import json
from typing import Any

import jwt
import pytest
from apps.authentication.models import RoleChoices, Tenant, TenantMembership, User
from apps.copilot.cache import CopilotSchemaCache
from apps.copilot.tools import CopilotToolset
from apps.copilot.views import set_test_llm_runner_factory
from apps.schemas.services import SchemaRegistryService
from core.repository import TenantScopedRepository
from django.conf import settings
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APIClient


class CountingLLMRunner:
    def __init__(self, reply_text: str):
        self.reply_text = reply_text
        self.call_count = 0

    def stream_turn(
        self, system_instruction: str, messages: list[dict[str, Any]], tools: list[Any]
    ):
        self.call_count += 1
        yield {"type": "text", "text": f"{self.reply_text} (call #{self.call_count})"}


def _parse_sse(streaming_resp) -> list[tuple[str, dict[str, Any]]]:
    raw = b"".join(streaming_resp.streaming_content).decode("utf-8")
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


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
        "exp": int((now + datetime.timedelta(minutes=15)).timestamp()),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


@pytest.mark.django_db
class TestCopilotCaching:
    @pytest.fixture(autouse=True)
    def setup_env(self, mock_mongo):
        cache.clear()
        self.acme = Tenant.objects.create(name="Acme Corp", slug="acme-corp")
        self.stark = Tenant.objects.create(name="Stark Industries", slug="stark-industries")
        self.alice = User.objects.create_user(email="alice@cache.dev", password="pw")
        self.bob = User.objects.create_user(email="bob@cache.dev", password="pw")

        TenantMembership.objects.create(
            user=self.alice, tenant=self.acme, role=RoleChoices.ADMIN, is_default=True
        )
        TenantMembership.objects.create(
            user=self.bob, tenant=self.stark, role=RoleChoices.ADMIN, is_default=True
        )

        self.alice_client = APIClient()
        self.alice_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.alice, self.acme, RoleChoices.ADMIN)}"
        )

        self.bob_client = APIClient()
        self.bob_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.bob, self.stark, RoleChoices.ADMIN)}"
        )
        yield
        set_test_llm_runner_factory(None)

    def test_faq_response_cache_hit_miss_streaming_and_checkpoint_continuity(self):
        runner = CountingLLMRunner(
            "**Welcome to SchemaLoom!**\n\n1. Define custom objects\n2. Automate workflows"
        )
        set_test_llm_runner_factory(lambda: runner)

        # Turn 1: Cache miss -> calls LLM once
        res1 = self.alice_client.post(
            "/api/v1/copilot/chat/",
            {"message": "What can I do in SchemaLoom?", "thread_id": "thr_faq_1"},
            HTTP_ACCEPT="text/event-stream",
            format="json",
        )
        assert res1.status_code == status.HTTP_200_OK
        events1 = _parse_sse(res1)
        tokens1 = "".join(data["text"] for name, data in events1 if name == "token")
        done1 = next(data for name, data in events1 if name == "done")
        assert "**Welcome to SchemaLoom!**" in tokens1
        assert done1["cached"] is False
        assert runner.call_count == 1

        # Turn 2: Normalized variation on a different tenant -> cache hit, 0 extra LLM calls
        res2 = self.bob_client.post(
            "/api/v1/copilot/chat/",
            {"message": "  what can i do in schemaloom?! ", "thread_id": "thr_faq_bob"},
            HTTP_ACCEPT="text/event-stream",
            format="json",
        )
        assert res2.status_code == status.HTTP_200_OK
        events2 = _parse_sse(res2)
        tokens2 = "".join(data["text"] for name, data in events2 if name == "token")
        done2 = next(data for name, data in events2 if name == "done")
        assert tokens2 == tokens1
        assert done2["cached"] is True
        assert runner.call_count == 1

        # Checkpointer persisted Bob's cached turn so reload & follow-ups retain full context
        thread_res = self.bob_client.get("/api/v1/copilot/threads/thr_faq_bob/")
        assert thread_res.status_code == status.HTTP_200_OK
        assert len(thread_res.data["messages"]) == 2
        assert thread_res.data["messages"][1]["content"] == tokens1

        # Workspace-specific query or follow-up must NEVER use FAQ cache
        res3 = self.bob_client.post(
            "/api/v1/copilot/chat/",
            {"message": "Show me all open invoices", "thread_id": "thr_live_query"},
            HTTP_ACCEPT="text/event-stream",
            format="json",
        )
        assert res3.status_code == status.HTTP_200_OK
        done3 = next(data for name, data in _parse_sse(res3) if name == "done")
        assert done3["cached"] is False
        assert runner.call_count == 2

    def test_schema_context_cache_role_isolation_and_o1_invalidation(self):
        repo = TenantScopedRepository(tenant_id=str(self.acme.id))
        schema_svc = SchemaRegistryService(repo)
        schema_svc.save_draft(
            {
                "slug": "ticket",
                "name": "Ticket",
                "fields": [
                    {"name": "title", "type": "text", "label": "Title", "required": True},
                    {"name": "secret_notes", "type": "text", "label": "Internal Notes"},
                ],
                "permissions": {
                    "field_permissions": {"secret_notes": {RoleChoices.VIEWER: "hidden"}}
                },
            }
        )
        schema_svc.publish_draft("ticket")

        admin_tools = CopilotToolset(str(self.acme.id), str(self.alice.id), RoleChoices.ADMIN, "t1")
        viewer_tools = CopilotToolset(
            str(self.acme.id), str(self.alice.id), RoleChoices.VIEWER, "t2"
        )

        admin_res = admin_tools.get_tenant_schemas()
        viewer_res = viewer_tools.get_tenant_schemas()

        admin_fields = [f["name"] for f in admin_res["object_types"][0]["fields"]]
        viewer_fields = [f["name"] for f in viewer_res["object_types"][0]["fields"]]
        assert "secret_notes" in admin_fields
        assert "secret_notes" not in viewer_fields

        # Subsequent call reads cached Admin entry even if DB wouldn't change
        assert CopilotSchemaCache.get_schemas(str(self.acme.id), RoleChoices.ADMIN) is not None

        # Publishing an updated schema version invalidates all role caches in O(1)
        schema_svc.save_draft(
            {
                "slug": "ticket",
                "name": "Ticket",
                "fields": [
                    {"name": "title", "type": "text", "label": "Title", "required": True},
                    {"name": "priority", "type": "text", "label": "Priority"},
                    {"name": "secret_notes", "type": "text", "label": "Internal Notes"},
                ],
                "permissions": {
                    "field_permissions": {"secret_notes": {RoleChoices.VIEWER: "hidden"}}
                },
            }
        )
        schema_svc.publish_draft("ticket")

        refreshed_viewer = viewer_tools.get_tenant_schemas()
        refreshed_fields = [f["name"] for f in refreshed_viewer["object_types"][0]["fields"]]
        assert "priority" in refreshed_fields
        assert "secret_notes" not in refreshed_fields

        # Archiving invalidates cache as well
        assert schema_svc.archive_object_type("ticket") >= 1
        assert admin_tools.get_tenant_schemas()["count"] == 0
