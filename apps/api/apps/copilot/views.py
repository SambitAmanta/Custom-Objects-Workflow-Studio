import json
import uuid
from collections.abc import Callable
from typing import Any

from core.repository import TenantScopedRepository
from django.conf import settings
from django.http import StreamingHttpResponse
from rest_framework import status
from rest_framework.renderers import BaseRenderer, JSONRenderer
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.authentication.models import Tenant
from apps.copilot.agent import LLMRunner, run_copilot_stream
from apps.copilot.checkpointer import TenantScopedMongoCheckpointer
from apps.copilot.rate_limiter import CopilotQuotaExceeded, CopilotQuotaManager


class EventStreamRenderer(BaseRenderer):
    """Permits Accept: text/event-stream content negotiation while rendering error dicts as JSON."""

    media_type = "text/event-stream"
    format = "txt"
    charset = "utf-8"

    def render(self, data, accepted_media_type=None, renderer_context=None):
        if data is None:
            return b""
        if isinstance(data, (bytes, bytearray)):
            return bytes(data)
        if isinstance(data, str):
            return data.encode("utf-8")
        return json.dumps(data).encode("utf-8")


# Hook for deterministic unit/integration tests without hitting external Gemini API
_TEST_LLM_RUNNER_FACTORY: Callable[[], LLMRunner] | None = None


def set_test_llm_runner_factory(factory: Callable[[], LLMRunner] | None) -> None:
    global _TEST_LLM_RUNNER_FACTORY
    _TEST_LLM_RUNNER_FACTORY = factory


def _get_llm_runner() -> LLMRunner | None:
    if _TEST_LLM_RUNNER_FACTORY is not None:
        return _TEST_LLM_RUNNER_FACTORY()
    return None


def _format_sse(event_name: str, data: dict[str, Any]) -> str:
    return f"event: {event_name}\ndata: {json.dumps(data)}\n\n"


def _resolve_tenant_slug(principal) -> str:
    slug = getattr(principal, "tenant_slug", "")
    if slug:
        return slug
    try:
        return Tenant.objects.get(id=principal.tenant_id).slug
    except Exception:
        return "workspace"


class CopilotQuotaView(APIView):
    """Returns remaining hourly AI Copilot message quota for the authenticated session."""

    def get(self, request):
        principal = getattr(request, "auth", None)
        quota = CopilotQuotaManager().get_status(
            tenant_id=str(principal.tenant_id),
            session_id=str(principal.id),
        )
        return Response(quota)


class CopilotChatView(APIView):
    """Streams multi-turn Copilot assistant tokens, tool status, and HITL approvals via SSE."""

    renderer_classes = [EventStreamRenderer, JSONRenderer]

    def post(self, request):
        principal = getattr(request, "auth", None)
        message = str(request.data.get("message") or "").strip()
        thread_id = (
            str(request.data.get("thread_id") or "").strip() or f"thr_{uuid.uuid4().hex[:12]}"
        )

        if not message:
            return Response(
                {"detail": "Message text is required"}, status=status.HTTP_400_BAD_REQUEST
            )
        if len(message) > 4000:
            return Response(
                {"detail": "Message exceeds maximum length (4000 characters)"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        llm_runner = _get_llm_runner()
        if llm_runner is None and not getattr(settings, "GEMINI_API_KEY", ""):
            return Response(
                {
                    "detail": (
                        "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY to your environment "
                        "or .env file to enable the AI Copilot."
                    )
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        repo = TenantScopedRepository(tenant_id=str(principal.tenant_id))
        if repo.find_one(
            TenantScopedMongoCheckpointer.CHECKPOINTS_COLLECTION,
            {"thread_id": thread_id, "principal_id": {"$ne": str(principal.id)}},
        ):
            return Response(
                {"detail": f"Copilot thread '{thread_id}' not found for active session"},
                status=status.HTTP_404_NOT_FOUND,
            )

        quota_mgr = CopilotQuotaManager()
        try:
            quota = quota_mgr.consume(
                tenant_id=str(principal.tenant_id),
                session_id=str(principal.id),
            )
        except CopilotQuotaExceeded as exc:
            return Response(
                {
                    "detail": str(exc),
                    "limit": exc.limit,
                    "remaining": 0,
                    "reset_in_seconds": exc.reset_in_seconds,
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        checkpointer = TenantScopedMongoCheckpointer(repo=repo, principal_id=str(principal.id))
        checkpointer.upsert_thread_metadata(
            thread_id=thread_id,
            title=message,
            preview=message,
            increment_messages=1,
        )

        tenant_slug = _resolve_tenant_slug(principal)

        def event_stream():
            yield _format_sse(
                "session",
                {
                    "thread_id": thread_id,
                    "tenant_slug": tenant_slug,
                    "role": principal.role,
                    "quota": quota,
                },
            )
            for ev in run_copilot_stream(
                tenant_id=str(principal.tenant_id),
                tenant_slug=tenant_slug,
                principal_id=str(principal.id),
                role=str(principal.role),
                thread_id=thread_id,
                user_message=message,
                llm_runner=llm_runner,
                repo=repo,
            ):
                yield _format_sse(ev["type"], ev)

        response = StreamingHttpResponse(event_stream(), content_type="text/event-stream")
        response["Cache-Control"] = "no-cache"
        response["X-Accel-Buffering"] = "no"
        response["X-Copilot-Thread-Id"] = thread_id
        response["X-Copilot-Quota-Remaining"] = str(quota["remaining"])
        return response


class CopilotResumeView(APIView):
    """Resumes an interrupted Copilot LangGraph thread after Human-in-the-Loop approval/rejection."""

    renderer_classes = [EventStreamRenderer, JSONRenderer]

    def post(self, request, thread_id: str):
        principal = getattr(request, "auth", None)
        approved = request.data.get("approved")
        if not isinstance(approved, bool):
            return Response(
                {"detail": "Boolean field 'approved' is required"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        feedback = str(request.data.get("feedback") or "").strip()

        # Verify thread ownership inside this tenant & principal namespace before resuming
        repo = TenantScopedRepository(tenant_id=str(principal.tenant_id))
        checkpointer = TenantScopedMongoCheckpointer(repo=repo, principal_id=str(principal.id))
        existing = checkpointer.get_tuple(
            {"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}}
        )
        if not existing:
            return Response(
                {"detail": f"Copilot thread '{thread_id}' not found for active tenant session"},
                status=status.HTTP_404_NOT_FOUND,
            )

        checkpointer.upsert_thread_metadata(
            thread_id=thread_id,
            increment_messages=1,
        )

        quota = CopilotQuotaManager().get_status(
            tenant_id=str(principal.tenant_id),
            session_id=str(principal.id),
        )
        tenant_slug = _resolve_tenant_slug(principal)
        llm_runner = _get_llm_runner()

        def event_stream():
            yield _format_sse(
                "session",
                {
                    "thread_id": thread_id,
                    "tenant_slug": tenant_slug,
                    "role": principal.role,
                    "quota": quota,
                },
            )
            for ev in run_copilot_stream(
                tenant_id=str(principal.tenant_id),
                tenant_slug=tenant_slug,
                principal_id=str(principal.id),
                role=str(principal.role),
                thread_id=thread_id,
                resume_decision={"approved": approved, "feedback": feedback},
                llm_runner=llm_runner,
                repo=repo,
            ):
                yield _format_sse(ev["type"], ev)

        response = StreamingHttpResponse(event_stream(), content_type="text/event-stream")
        response["Cache-Control"] = "no-cache"
        response["X-Accel-Buffering"] = "no"
        response["X-Copilot-Thread-Id"] = thread_id
        return response


class CopilotThreadListView(APIView):
    """Lists saved AI Assistant conversation threads belonging strictly to the active user."""

    def get(self, request):
        principal = getattr(request, "auth", None)
        repo = TenantScopedRepository(tenant_id=str(principal.tenant_id))
        checkpointer = TenantScopedMongoCheckpointer(repo=repo, principal_id=str(principal.id))
        threads = checkpointer.list_threads()
        return Response({"threads": threads})


class CopilotThreadDetailView(APIView):
    """Loads, renames, or deletes a persisted per-user AI Assistant thread."""

    def get(self, request, thread_id: str):
        principal = getattr(request, "auth", None)
        repo = TenantScopedRepository(tenant_id=str(principal.tenant_id))
        checkpointer = TenantScopedMongoCheckpointer(repo=repo, principal_id=str(principal.id))
        ckpt_tuple = checkpointer.get_tuple(
            {"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}}
        )
        if not ckpt_tuple:
            return Response(
                {"detail": f"Copilot thread '{thread_id}' not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        meta = checkpointer.get_thread_metadata(thread_id) or {
            "thread_id": thread_id,
            "title": "Conversation",
            "updated_at": None,
        }
        serialized = checkpointer.serialize_thread_messages(ckpt_tuple)
        return Response({**meta, **serialized})

    def patch(self, request, thread_id: str):
        principal = getattr(request, "auth", None)
        title = str(request.data.get("title") or "").strip()
        if not title:
            return Response(
                {"detail": "Non-empty 'title' is required"}, status=status.HTTP_400_BAD_REQUEST
            )

        repo = TenantScopedRepository(tenant_id=str(principal.tenant_id))
        checkpointer = TenantScopedMongoCheckpointer(repo=repo, principal_id=str(principal.id))
        updated = checkpointer.rename_thread(thread_id, title)
        if not updated:
            return Response(
                {"detail": f"Copilot thread '{thread_id}' not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(updated)

    def delete(self, request, thread_id: str):
        principal = getattr(request, "auth", None)
        repo = TenantScopedRepository(tenant_id=str(principal.tenant_id))
        checkpointer = TenantScopedMongoCheckpointer(repo=repo, principal_id=str(principal.id))
        deleted = checkpointer.delete_thread(thread_id)
        if not deleted:
            return Response(
                {"detail": f"Copilot thread '{thread_id}' not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)
