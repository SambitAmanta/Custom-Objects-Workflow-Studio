import pytest
from apps.authentication.models import ApiKey, RoleChoices, Tenant
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APIClient


@pytest.mark.django_db
class TestAuthSignupAndWorkspaces:
    @pytest.fixture(autouse=True)
    def setup_auth(self, mock_mongo):
        cache.clear()
        self.client = APIClient()

    def test_register_creates_user_workspace_and_starter_schema_then_logs_in(self):
        res = self.client.post(
            "/api/v1/auth/register/",
            {
                "full_name": "Priya Nair",
                "workspace_name": "Acme Labs",
                "email": "Priya@AcmeLabs.io",
                "password": "strongpassword123",
                "seed_starter": True,
            },
            format="json",
        )
        assert res.status_code == status.HTTP_201_CREATED
        assert res.data["access_token"]
        assert res.data["email"] == "priya@acmelabs.io"
        assert res.data["tenant"]["name"] == "Acme Labs"
        assert res.data["tenant"]["role"] == RoleChoices.ADMIN
        assert res.data["tenant"]["is_demo"] is False

        # Starter invoice schema is immediately accessible using the issued JWT
        authed = APIClient()
        authed.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['access_token']}")
        schemas_res = authed.get("/api/v1/schemas/types/")
        assert schemas_res.status_code == status.HTTP_200_OK
        assert any(s["slug"] == "invoice" for s in schemas_res.data["types"])

        # Re-authenticating with password via /token/ succeeds
        login_res = self.client.post(
            "/api/v1/auth/token/",
            {"email": "priya@acmelabs.io", "password": "strongpassword123"},
            format="json",
        )
        assert login_res.status_code == status.HTTP_200_OK
        assert login_res.data["tenant"]["id"] == res.data["tenant"]["id"]

    def test_register_validation_and_duplicate_email_rejection(self):
        bad_email = self.client.post(
            "/api/v1/auth/register/",
            {"email": "not-an-email", "password": "strongpassword123"},
            format="json",
        )
        assert bad_email.status_code == status.HTTP_400_BAD_REQUEST

        short_pw = self.client.post(
            "/api/v1/auth/register/",
            {"email": "valid@example.com", "password": "short"},
            format="json",
        )
        assert short_pw.status_code == status.HTTP_400_BAD_REQUEST

        first = self.client.post(
            "/api/v1/auth/register/",
            {
                "email": "dup@example.com",
                "password": "strongpassword123",
                "seed_starter": False,
            },
            format="json",
        )
        assert first.status_code == status.HTTP_201_CREATED

        second = self.client.post(
            "/api/v1/auth/register/",
            {
                "email": "DUP@example.com",
                "password": "strongpassword123",
                "seed_starter": False,
            },
            format="json",
        )
        assert second.status_code == status.HTTP_409_CONFLICT

    def test_workspace_creation_switching_and_refresh_isolation(self):
        reg = self.client.post(
            "/api/v1/auth/register/",
            {
                "full_name": "Alex Rivera",
                "workspace_name": "Northstar Ops",
                "email": "alex@northstar.dev",
                "password": "strongpassword123",
                "seed_starter": False,
            },
            format="json",
        )
        assert reg.status_code == status.HTTP_201_CREATED
        token_1 = reg.data["access_token"]
        tenant_1_id = reg.data["tenant"]["id"]

        authed = APIClient()
        authed.credentials(HTTP_AUTHORIZATION=f"Bearer {token_1}")

        # Create a second workspace
        ws2 = authed.post(
            "/api/v1/auth/workspaces/",
            {"name": "Northstar Sandbox", "seed_starter": False},
            format="json",
        )
        assert ws2.status_code == status.HTTP_201_CREATED
        tenant_2_id = ws2.data["tenant"]["id"]
        assert tenant_2_id != tenant_1_id

        # List all workspaces returns both memberships
        tenants_res = authed.get("/api/v1/auth/tenants/")
        assert tenants_res.status_code == status.HTTP_200_OK
        assert len(tenants_res.data["tenants"]) == 2

        # Switch back to tenant 1
        switch_res = authed.post(
            "/api/v1/auth/switch-tenant/",
            {"tenant_id": tenant_1_id},
            format="json",
        )
        assert switch_res.status_code == status.HTTP_200_OK
        assert switch_res.data["tenant"]["id"] == tenant_1_id

        # Foreign tenant switch must be rejected with 403
        stranger_tenant = Tenant.objects.create(name="Stranger Corp", slug="stranger-corp")
        forbidden_switch = authed.post(
            "/api/v1/auth/switch-tenant/",
            {"tenant_id": str(stranger_tenant.id)},
            format="json",
        )
        assert forbidden_switch.status_code == status.HTTP_403_FORBIDDEN

        # Refresh endpoint mints a valid fresh token, but API keys cannot mint user JWTs
        refresh_res = authed.post("/api/v1/auth/refresh/", {}, format="json")
        assert refresh_res.status_code == status.HTTP_200_OK
        assert refresh_res.data["access_token"]

        _, raw_key = ApiKey.generate(tenant=stranger_tenant, name="CI Key", role=RoleChoices.ADMIN)
        key_client = APIClient()
        key_client.credentials(HTTP_X_API_KEY=raw_key)
        assert (
            key_client.post("/api/v1/auth/refresh/", {}, format="json").status_code
            == status.HTTP_403_FORBIDDEN
        )
