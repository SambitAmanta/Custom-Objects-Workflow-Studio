from apps.authentication import views
from django.urls import path

urlpatterns = [
    path("token/", views.obtain_token, name="auth-token"),
    path("demo-sandbox/", views.create_demo_sandbox, name="auth-demo-sandbox"),
    path("demo-sandbox/switch-role/", views.switch_demo_role, name="auth-demo-switch-role"),
    path("tenants/", views.list_user_tenants, name="auth-tenants"),
    path("api-keys/", views.create_api_key, name="auth-create-api-key"),
]
