from django.urls import path

from apps.copilot import views

urlpatterns = [
    path("chat/", views.CopilotChatView.as_view(), name="copilot-chat"),
    path("threads/", views.CopilotThreadListView.as_view(), name="copilot-threads-list"),
    path(
        "threads/<str:thread_id>/",
        views.CopilotThreadDetailView.as_view(),
        name="copilot-thread-detail",
    ),
    path(
        "threads/<str:thread_id>/resume/", views.CopilotResumeView.as_view(), name="copilot-resume"
    ),
    path("quota/", views.CopilotQuotaView.as_view(), name="copilot-quota"),
]
