import socket

import pytest
from apps.authentication.models import ApiKey, RoleChoices, Tenant
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APIClient


def _auth_client(token: str) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return client


def _key_client(raw_key: str) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=raw_key)
    return client


@pytest.mark.django_db
class TestWebhookManagementAndAudit:
    @pytest.fixture(autouse=True)
    def setup_workspace(self, mock_mongo):
        cache.clear()
        self.mongo = mock_mongo
        self.client = APIClient()

        res_a = self.client.post(
            "/api/v1/auth/register/",
            {
                "email": "admin.a@hooks.dev",
                "password": "strongpassword123",
                "full_name": "Admin A",
                "workspace_name": "Hooks Alpha",
                "seed_starter": False,
            },
            format="json",
        )
        assert res_a.status_code == status.HTTP_201_CREATED
        self.tenant_a_id = res_a.data["tenant"]["id"]
        self.client_a = _auth_client(res_a.data["access_token"])

        res_b = self.client.post(
            "/api/v1/auth/register/",
            {
                "email": "admin.b@hooks.dev",
                "password": "strongpassword123",
                "full_name": "Admin B",
                "workspace_name": "Hooks Beta",
                "seed_starter": False,
            },
            format="json",
        )
        assert res_b.status_code == status.HTTP_201_CREATED
        self.tenant_b_id = res_b.data["tenant"]["id"]
        self.client_b = _auth_client(res_b.data["access_token"])

    def test_webhook_ssrf_validation_secret_masking_and_dlq_isolation(self, monkeypatch):
        def fake_getaddrinfo(host, port, type=0):
            mapping = {
                "169.254.169.254": "169.254.169.254",
                "127.0.0.1": "127.0.0.1",
                "localhost": "127.0.0.1",
                "10.0.0.8": "10.0.0.8",
                "hooks.public-example.org": "93.184.216.34",
            }
            ip = mapping.get(host, "93.184.216.34")
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))]

        monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

        # SSRF and non-HTTPS targets must be rejected at creation
        for bad_url in (
            "http://hooks.public-example.org/hook",
            "https://169.254.169.254/latest/meta-data",
            "https://127.0.0.1/hook",
            "https://localhost/hook",
            "https://10.0.0.8/internal",
        ):
            bad_res = self.client_a.post(
                "/api/v1/webhooks/",
                {"url": bad_url, "topics": ["records.*"], "role": RoleChoices.VIEWER},
                format="json",
            )
            assert bad_res.status_code == status.HTTP_400_BAD_REQUEST

        # Valid public HTTPS endpoint returns raw secret ONCE on creation
        created = self.client_a.post(
            "/api/v1/webhooks/",
            {
                "url": "https://hooks.public-example.org/events",
                "topics": ["records.deal.*"],
                "role": RoleChoices.VIEWER,
            },
            format="json",
        )
        assert created.status_code == status.HTTP_201_CREATED
        assert len(created.data["secret"]) >= 32
        endpoint_id = created.data["id"]

        # GET & PATCH never leak raw secret
        listed = self.client_a.get("/api/v1/webhooks/")
        assert listed.status_code == status.HTTP_200_OK
        assert len(listed.data["webhooks"]) == 1
        assert "secret" not in listed.data["webhooks"][0]
        assert listed.data["webhooks"][0]["secret_prefix"]

        patched = self.client_a.patch(
            f"/api/v1/webhooks/{endpoint_id}/",
            {"is_active": False, "topics": ["records.deal.created"]},
            format="json",
        )
        assert patched.status_code == status.HTTP_200_OK
        assert patched.data["is_active"] is False
        assert "secret" not in patched.data

        # Non-admin role cannot list or mutate webhooks
        tenant_a = Tenant.objects.get(id=self.tenant_a_id)
        _, viewer_key = ApiKey.generate(tenant=tenant_a, name="Viewer", role=RoleChoices.VIEWER)
        viewer_client = _key_client(viewer_key)
        assert viewer_client.get("/api/v1/webhooks/").status_code == status.HTTP_403_FORBIDDEN

        # Cross-tenant Admin gets 404 on Tenant A endpoint
        assert (
            self.client_b.delete(f"/api/v1/webhooks/{endpoint_id}/").status_code
            == status.HTTP_404_NOT_FOUND
        )

        # Failed DLQ deliveries strictly tenant-scoped
        db = self.mongo["schemaloom_tenant_data"]
        db["failed_webhook_deliveries"].insert_many(
            [
                {
                    "endpoint_id": endpoint_id,
                    "tenant_id": self.tenant_a_id,
                    "target_url": "https://hooks.public-example.org/events",
                    "payload": {"event_id": "evt-a", "topic": "records.deal.created"},
                    "attempts": 3,
                    "failed_at": "2026-12-10T10:00:00+00:00",
                },
                {
                    "endpoint_id": "other-ep",
                    "tenant_id": self.tenant_b_id,
                    "target_url": "https://hooks.other.org/events",
                    "payload": {"event_id": "evt-b"},
                    "attempts": 3,
                    "failed_at": "2026-12-10T10:05:00+00:00",
                },
            ]
        )

        dlq_a = self.client_a.get("/api/v1/webhooks/deliveries/")
        assert dlq_a.status_code == status.HTTP_200_OK
        assert len(dlq_a.data["deliveries"]) == 1
        assert dlq_a.data["deliveries"][0]["payload"]["event_id"] == "evt-a"

        assert self.client_a.delete(f"/api/v1/webhooks/{endpoint_id}/").status_code == (
            status.HTTP_204_NO_CONTENT
        )

    def test_record_activity_hidden_field_redaction_and_schema_archive(self):
        schema_payload = {
            "slug": "deal",
            "name": "Deal",
            "fields": [
                {"name": "title", "type": "text", "label": "Title", "required": True},
                {"name": "amount", "type": "number", "label": "Amount", "required": True},
                {"name": "secret_notes", "type": "text", "label": "Internal Risk Notes"},
            ],
            "workflow": {
                "initial_state": "open",
                "states": ["open", "won"],
                "transitions": [
                    {
                        "name": "close_won",
                        "from": ["open"],
                        "to": "won",
                        "allowed_roles": [RoleChoices.ADMIN],
                    }
                ],
            },
            "permissions": {
                "field_permissions": {
                    "secret_notes": {
                        RoleChoices.VIEWER: "hidden",
                        RoleChoices.EDITOR: "hidden",
                    }
                }
            },
        }
        assert (
            self.client_a.post("/api/v1/schemas/types/", schema_payload, format="json").status_code
            == status.HTTP_201_CREATED
        )
        assert (
            self.client_a.post("/api/v1/schemas/types/deal/publish/", {}, format="json").status_code
            == status.HTTP_200_OK
        )

        created = self.client_a.post(
            "/api/v1/o/deal/",
            {"title": "Acme Renewal", "amount": 12000, "secret_notes": "VIP discount"},
            format="json",
        )
        assert created.status_code == status.HTTP_201_CREATED
        record_id = created.data["id"]

        patched = self.client_a.patch(
            f"/api/v1/o/deal/{record_id}/",
            {"amount": 15000, "secret_notes": "Approved CFO margin"},
            HTTP_IF_MATCH='W/"1"',
            format="json",
        )
        assert patched.status_code == status.HTTP_200_OK

        # Admin sees secret_notes in changed_fields; Viewer does not
        admin_activity = self.client_a.get(f"/api/v1/o/deal/{record_id}/activity/")
        assert admin_activity.status_code == status.HTTP_200_OK
        assert len(admin_activity.data["events"]) == 2
        assert "secret_notes" in admin_activity.data["events"][0]["changed_fields"]

        tenant_a = Tenant.objects.get(id=self.tenant_a_id)
        _, viewer_key = ApiKey.generate(
            tenant=tenant_a, name="Audit Viewer", role=RoleChoices.VIEWER
        )
        viewer_client = _key_client(viewer_key)
        viewer_activity = viewer_client.get(f"/api/v1/o/deal/{record_id}/activity/")
        assert viewer_activity.status_code == status.HTTP_200_OK
        for ev in viewer_activity.data["events"]:
            assert "secret_notes" not in ev["changed_fields"]

        # Workspace audit feed obeys tenant boundary and Viewer masking
        feed_viewer = viewer_client.get("/api/v1/audit/?type=deal")
        assert feed_viewer.status_code == status.HTTP_200_OK
        assert len(feed_viewer.data["events"]) == 2
        assert all("secret_notes" not in ev["changed_fields"] for ev in feed_viewer.data["events"])

        # Cross-tenant activity lookup returns 404
        assert (
            self.client_b.get(f"/api/v1/o/deal/{record_id}/activity/").status_code
            == status.HTTP_404_NOT_FOUND
        )

        # Schema archive: Viewer/Editor forbidden, Admin succeeds and hides type
        assert (
            viewer_client.delete("/api/v1/schemas/types/deal/").status_code
            == status.HTTP_403_FORBIDDEN
        )
        assert (
            self.client_b.delete("/api/v1/schemas/types/deal/").status_code
            == status.HTTP_404_NOT_FOUND
        )
        archived = self.client_a.delete("/api/v1/schemas/types/deal/")
        assert archived.status_code == status.HTTP_204_NO_CONTENT
        assert (
            self.client_a.get("/api/v1/schemas/types/deal/").status_code
            == status.HTTP_404_NOT_FOUND
        )
