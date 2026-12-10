import pytest
from apps.authentication.models import RoleChoices
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APIClient


def _auth_client(token: str) -> APIClient:
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return client


@pytest.mark.django_db
class TestAccountTeamAndApiKeys:
    @pytest.fixture(autouse=True)
    def setup_auth(self, mock_mongo):
        cache.clear()
        self.client = APIClient()

    def _register(self, email: str, workspace_name: str, full_name: str = "Test User") -> dict:
        res = self.client.post(
            "/api/v1/auth/register/",
            {
                "email": email,
                "password": "initialpassword123",
                "full_name": full_name,
                "workspace_name": workspace_name,
                "seed_starter": False,
            },
            format="json",
        )
        assert res.status_code == status.HTTP_201_CREATED
        return res.data

    def test_profile_update_password_change_and_workspace_rename(self):
        alice = self._register("alice@ops.dev", "Alpha Ops", "Alice Old")
        alice_client = _auth_client(alice["access_token"])

        me_res = alice_client.patch(
            "/api/v1/auth/me/",
            {"full_name": "  Alice Updated  "},
            format="json",
        )
        assert me_res.status_code == status.HTTP_200_OK
        assert me_res.data["full_name"] == "Alice Updated"

        bad_pw = alice_client.post(
            "/api/v1/auth/change-password/",
            {"current_password": "wrongpassword", "new_password": "newpassword123"},
            format="json",
        )
        assert bad_pw.status_code == status.HTTP_400_BAD_REQUEST

        short_pw = alice_client.post(
            "/api/v1/auth/change-password/",
            {"current_password": "initialpassword123", "new_password": "short"},
            format="json",
        )
        assert short_pw.status_code == status.HTTP_400_BAD_REQUEST

        ok_pw = alice_client.post(
            "/api/v1/auth/change-password/",
            {"current_password": "initialpassword123", "new_password": "rotatedpassword456"},
            format="json",
        )
        assert ok_pw.status_code == status.HTTP_200_OK

        # Old password must fail; new password succeeds
        old_login = self.client.post(
            "/api/v1/auth/token/",
            {"email": "alice@ops.dev", "password": "initialpassword123"},
            format="json",
        )
        assert old_login.status_code == status.HTTP_401_UNAUTHORIZED

        new_login = self.client.post(
            "/api/v1/auth/token/",
            {"email": "alice@ops.dev", "password": "rotatedpassword456"},
            format="json",
        )
        assert new_login.status_code == status.HTTP_200_OK
        assert new_login.data["full_name"] == "Alice Updated"

        ws_res = alice_client.patch(
            "/api/v1/auth/workspace/",
            {"name": "Alpha Production"},
            format="json",
        )
        assert ws_res.status_code == status.HTTP_200_OK
        assert ws_res.data["name"] == "Alpha Production"

    def test_team_memberships_rbac_last_admin_guard_and_tenant_isolation(self):
        alice = self._register("alice.team@ops.dev", "Team Alpha", "Alice Admin")
        bob = self._register("bob.team@ops.dev", "Team Beta", "Bob Builder")
        alice_client = _auth_client(alice["access_token"])
        bob_client = _auth_client(bob["access_token"])

        # Missing user email returns clear 404
        missing = alice_client.post(
            "/api/v1/auth/members/",
            {"email": "nobody@ops.dev", "role": RoleChoices.VIEWER},
            format="json",
        )
        assert missing.status_code == status.HTTP_404_NOT_FOUND

        # Add Bob to Alice's workspace as Viewer
        invite = alice_client.post(
            "/api/v1/auth/members/",
            {"email": "bob.team@ops.dev", "role": RoleChoices.VIEWER},
            format="json",
        )
        assert invite.status_code == status.HTTP_201_CREATED
        assert invite.data["role"] == RoleChoices.VIEWER
        bob_membership_id = invite.data["id"]

        # Duplicate invite blocked
        dup = alice_client.post(
            "/api/v1/auth/members/",
            {"email": "bob.team@ops.dev", "role": RoleChoices.EDITOR},
            format="json",
        )
        assert dup.status_code == status.HTTP_409_CONFLICT

        # List members shows Alice and Bob
        members_res = alice_client.get("/api/v1/auth/members/")
        assert members_res.status_code == status.HTTP_200_OK
        assert len(members_res.data["members"]) == 2
        alice_membership = next(m for m in members_res.data["members"] if m["is_self"])

        # Last Admin protection: Alice cannot demote or delete herself when she is sole Admin
        self_demote = alice_client.patch(
            f"/api/v1/auth/members/{alice_membership['id']}/",
            {"role": RoleChoices.EDITOR},
            format="json",
        )
        assert self_demote.status_code == status.HTTP_400_BAD_REQUEST

        self_delete = alice_client.delete(f"/api/v1/auth/members/{alice_membership['id']}/")
        assert self_delete.status_code == status.HTTP_400_BAD_REQUEST

        # Switch Bob into Team Alpha as Viewer -> Viewer cannot rename workspace or manage team
        bob_switched = bob_client.post(
            "/api/v1/auth/switch-tenant/",
            {"tenant_id": alice["tenant"]["id"]},
            format="json",
        )
        assert bob_switched.status_code == status.HTTP_200_OK
        bob_alpha_client = _auth_client(bob_switched.data["access_token"])

        assert bob_alpha_client.get("/api/v1/auth/members/").status_code == status.HTTP_200_OK
        assert (
            bob_alpha_client.patch(
                "/api/v1/auth/workspace/", {"name": "Hijacked"}, format="json"
            ).status_code
            == status.HTTP_403_FORBIDDEN
        )
        assert (
            bob_alpha_client.patch(
                f"/api/v1/auth/members/{bob_membership_id}/",
                {"role": RoleChoices.ADMIN},
                format="json",
            ).status_code
            == status.HTTP_403_FORBIDDEN
        )

        # Cross-tenant isolation: Bob using his own Team Beta Admin token gets 404 on Alpha's membership ID
        assert (
            bob_client.patch(
                f"/api/v1/auth/members/{alice_membership['id']}/",
                {"role": RoleChoices.VIEWER},
                format="json",
            ).status_code
            == status.HTTP_404_NOT_FOUND
        )

        # Alice promotes Bob to Editor then removes him
        promote = alice_client.patch(
            f"/api/v1/auth/members/{bob_membership_id}/",
            {"role": RoleChoices.EDITOR},
            format="json",
        )
        assert promote.status_code == status.HTTP_200_OK
        assert promote.data["role"] == RoleChoices.EDITOR

        removed = alice_client.delete(f"/api/v1/auth/members/{bob_membership_id}/")
        assert removed.status_code == status.HTTP_204_NO_CONTENT

    def test_api_key_list_masking_revocation_and_isolation(self):
        alice = self._register("alice.keys@ops.dev", "Key Workspace")
        bob = self._register("bob.keys@ops.dev", "Other Key Workspace")
        alice_client = _auth_client(alice["access_token"])
        bob_client = _auth_client(bob["access_token"])

        created = alice_client.post(
            "/api/v1/auth/api-keys/",
            {"name": "ERP Sync", "role": RoleChoices.EDITOR},
            format="json",
        )
        assert created.status_code == status.HTTP_201_CREATED
        raw_secret = created.data["api_key"]
        key_id = created.data["id"]

        # Listing must never expose raw secret or key_hash
        listed = alice_client.get("/api/v1/auth/api-keys/")
        assert listed.status_code == status.HTTP_200_OK
        assert len(listed.data["api_keys"]) == 1
        key_meta = listed.data["api_keys"][0]
        assert "api_key" not in key_meta
        assert "key_hash" not in key_meta
        assert key_meta["is_active"] is True

        # Machine API key works before revocation
        machine_client = APIClient()
        machine_client.credentials(HTTP_X_API_KEY=raw_secret)
        assert machine_client.get("/api/v1/schemas/types/").status_code == status.HTTP_200_OK

        # Machine API key cannot call human account/team endpoints
        assert (
            machine_client.patch(
                "/api/v1/auth/me/", {"full_name": "Bot"}, format="json"
            ).status_code
            == status.HTTP_403_FORBIDDEN
        )

        # Cross-tenant Admin cannot revoke Alice's key
        assert (
            bob_client.delete(f"/api/v1/auth/api-keys/{key_id}/").status_code
            == status.HTTP_404_NOT_FOUND
        )

        # Alice revokes her key -> machine client immediately rejected
        revoked = alice_client.delete(f"/api/v1/auth/api-keys/{key_id}/")
        assert revoked.status_code == status.HTTP_200_OK
        assert revoked.data["is_active"] is False
        assert revoked.data["revoked_at"] is not None

        assert machine_client.get("/api/v1/schemas/types/").status_code in (
            status.HTTP_401_UNAUTHORIZED,
            status.HTTP_403_FORBIDDEN,
        )
