from apps.webhooks import views
from django.urls import path

urlpatterns = [
    path("", views.list_or_create_webhooks, name="webhooks-list-create"),
    path("deliveries/", views.list_failed_deliveries, name="webhooks-deliveries"),
    path("<uuid:endpoint_id>/", views.webhook_detail, name="webhooks-detail"),
]
