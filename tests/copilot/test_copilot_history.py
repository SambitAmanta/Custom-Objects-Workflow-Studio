import datetime

import jwt
import pytest
from apps.authentication.demo import seed_tenant_workspace
from apps.authentication.models import RoleChoices, Tenant, TenantMembership, User
from apps.copilot.views import set_test_llm_runner_factory
from django.conf import settings
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APIClient


class LocalScriptedRunner:
    def __init__(self, scripted_turns):
        self.scripted_turns = list(scripted_turns)

    def stream_turn(self, system_instruction, messages, tools):
        if not self.scripted_turns:
            return iter([{"type": "text", "text": "Done."}])
        return iter(self.scripted_turns.pop(0))


def _make_jwt(user, tenant, role: str) -> str:
    now = datetime.datetime.now(datetime.UTC)
    payload = {
        "sub": str(user.id),
        "user_id": str(user.id),
        "email": user.email,
        "tenant_id": str(tenant.id),
        "tenant_slug": tenant.slug,
        "role": role,
        "iat": int(now.timestamp()),
        "exp": int((now + datetime.timedelta(minutes=15)).timestamp()),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


@pytest.mark.django_db
class TestCopilotPerUserThreadPersistence:
    @pytest.fixture(autouse=True)
    def setup_users(self, mock_mongo):
        cache.clear()
        self.acme = Tenant.objects.create(name="Acme Corp", slug="acme-corp")
        self.alice = User.objects.create_user(email="alice@acme.com", password="pw")
        self.bob = User.objects.create_user(email="bob@acme.com", password="pw")

        TenantMembership.objects.create(
            user=self.alice, tenant=self.acme, role=RoleChoices.ADMIN, is_default=True
        )
        TenantMembership.objects.create(
            user=self.bob, tenant=self.acme, role=RoleChoices.EDITOR, is_default=True
        )

        seed_tenant_workspace(
            str(self.acme.id), principal_id=str(self.alice.id), mongo_client=mock_mongo
        )
        yield
        set_test_llm_runner_factory(None)

    def test_thread_list_reload_rename_delete_and_strict_per_user_isolation(self):
        runner = LocalScriptedRunner(
            scripted_turns=[
                [
                    {"type": "tool_call", "id": "tc1", "name": "get_tenant_schemas", "args": {}},
                ],
                [{"type": "text", "text": "You have Customer Invoice configured."}],
            ]
        )
        set_test_llm_runner_factory(lambda: runner)

        alice_client = APIClient()
        alice_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.alice, self.acme, RoleChoices.ADMIN)}"
        )

        # 1. Alice sends a chat turn on thread 'thr_alice_01'
        chat_res = alice_client.post(
            "/api/v1/copilot/chat/",
            {"message": "What objects exist in my workspace?", "thread_id": "thr_alice_01"},
            format="json",
            HTTP_ACCEPT="text/event-stream",
        )
        assert chat_res.status_code == status.HTTP_200_OK
        # Consume SSE generator so checkpoint & graph run execute to completion
        b"".join(chat_res.streaming_content)

        # 2. Alice lists threads and retrieves full formatted conversation
        list_res = alice_client.get("/api/v1/copilot/threads/")
        assert list_res.status_code == status.HTTP_200_OK
        assert len(list_res.data["threads"]) == 1
        assert list_res.data["threads"][0]["thread_id"] == "thr_alice_01"
        assert "What objects exist" in list_res.data["threads"][0]["title"]

        detail_res = alice_client.get("/api/v1/copilot/threads/thr_alice_01/")
        assert detail_res.status_code == status.HTTP_200_OK
        msgs = detail_res.data["messages"]
        assert msgs[0]["role"] == "user"
        assert msgs[0]["content"] == "What objects exist in my workspace?"
        assert msgs[1]["role"] == "assistant"
        assert "Customer Invoice" in msgs[1]["content"]
        assert msgs[1]["toolStatuses"][0]["name"] == "get_tenant_schemas"

        # 3. Bob (same tenant, different user) MUST NOT see or access Alice's thread
        bob_client = APIClient()
        bob_client.credentials(
            HTTP_AUTHORIZATION=f"Bearer {_make_jwt(self.bob, self.acme, RoleChoices.EDITOR)}"
        )
        bob_list = bob_client.get("/api/v1/copilot/threads/")
        assert bob_list.status_code == status.HTTP_200_OK
        assert bob_list.data["threads"] == []

        assert (
            bob_client.get("/api/v1/copilot/threads/thr_alice_01/").status_code
            == status.HTTP_404_NOT_FOUND
        )
        assert (
            bob_client.patch(
                "/api/v1/copilot/threads/thr_alice_01/", {"title": "Hijacked"}, format="json"
            ).status_code
            == status.HTTP_404_NOT_FOUND
        )
        assert (
            bob_client.delete("/api/v1/copilot/threads/thr_alice_01/").status_code
            == status.HTTP_404_NOT_FOUND
        )

        # 4. Alice renames and deletes her thread cleanly
        rename_res = alice_client.patch(
            "/api/v1/copilot/threads/thr_alice_01/", {"title": "Workspace Objects"}, format="json"
        )
        assert rename_res.status_code == status.HTTP_200_OK
        assert rename_res.data["title"] == "Workspace Objects"

        del_res = alice_client.delete("/api/v1/copilot/threads/thr_alice_01/")
        assert del_res.status_code == status.HTTP_204_NO_CONTENT
        assert alice_client.get("/api/v1/copilot/threads/").data["threads"] == []
        assert (
            alice_client.get("/api/v1/copilot/threads/thr_alice_01/").status_code
            == status.HTTP_404_NOT_FOUND
        )
