from apps.authentication import views
from django.urls import path

urlpatterns = [
    path("register/", views.register_user, name="auth-register"),
    path("token/", views.obtain_token, name="auth-token"),
    path("refresh/", views.refresh_token, name="auth-refresh"),
    path("demo-sandbox/", views.create_demo_sandbox, name="auth-demo-sandbox"),
    path("demo-sandbox/switch-role/", views.switch_demo_role, name="auth-demo-switch-role"),
    path("tenants/", views.list_user_tenants, name="auth-tenants"),
    path("switch-tenant/", views.switch_tenant, name="auth-switch-tenant"),
    path("me/", views.update_profile, name="auth-me"),
    path("change-password/", views.change_password, name="auth-change-password"),
    path("workspace/", views.update_workspace, name="auth-workspace-update"),
    path("workspaces/", views.create_workspace, name="auth-create-workspace"),
    path("members/", views.list_or_invite_members, name="auth-members"),
    path("members/<uuid:membership_id>/", views.member_detail, name="auth-member-detail"),
    path("api-keys/", views.list_or_create_api_keys, name="auth-api-keys"),
    path("api-keys/<uuid:key_id>/", views.revoke_api_key, name="auth-api-key-revoke"),
]
