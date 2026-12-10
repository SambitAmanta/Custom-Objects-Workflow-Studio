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
    path("workspaces/", views.create_workspace, name="auth-create-workspace"),
    path("api-keys/", views.create_api_key, name="auth-create-api-key"),
]
