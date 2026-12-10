from django.urls import path

from apps.copilot import views

urlpatterns = [
    path("chat/", views.CopilotChatView.as_view(), name="copilot-chat"),
    path(
        "threads/<str:thread_id>/resume/", views.CopilotResumeView.as_view(), name="copilot-resume"
    ),
    path("quota/", views.CopilotQuotaView.as_view(), name="copilot-quota"),
]
