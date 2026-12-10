from apps.authentication.models import RoleChoices, Tenant
from apps.webhooks.models import WebhookEndpoint
from apps.webhooks.validators import validate_webhook_url
from core.repository import TenantScopedRepository
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response


def _require_admin(request):
    principal = getattr(request, "auth", None)
    if not principal or not hasattr(principal, "tenant_id"):
        return None, Response(
            {"detail": "Authenticated tenant context is required"},
            status=status.HTTP_401_UNAUTHORIZED,
        )
    if principal.role != RoleChoices.ADMIN:
        return None, Response(
            {"detail": "Admin role required to manage webhooks"},
            status=status.HTTP_403_FORBIDDEN,
        )
    return principal, None


def _parse_topics(raw_topics) -> list[str]:
    if not isinstance(raw_topics, list):
        raise ValueError("topics must be a list of topic patterns")
    cleaned = [str(item).strip() for item in raw_topics if str(item).strip()]
    if not cleaned:
        raise ValueError("Select at least one webhook topic pattern")
    if len(cleaned) > 20:
        raise ValueError("At most 20 topic patterns allowed per endpoint")
    return cleaned


def _serialize_endpoint(endpoint: WebhookEndpoint, include_secret: bool = False) -> dict:
    payload = {
        "id": str(endpoint.id),
        "url": endpoint.url,
        "role": endpoint.role,
        "topics": endpoint.topics,
        "is_active": endpoint.is_active,
        "secret_prefix": f"{endpoint.secret[:6]}..." if endpoint.secret else "",
        "created_at": endpoint.created_at.isoformat(),
        "updated_at": endpoint.updated_at.isoformat(),
    }
    if include_secret:
        payload["secret"] = endpoint.secret
    return payload


@api_view(["GET", "POST"])
def list_or_create_webhooks(request):
    """List configured tenant webhook endpoints or create a new SSRF-validated endpoint."""
    principal, err = _require_admin(request)
    if err:
        return err

    if request.method == "GET":
        endpoints = WebhookEndpoint.objects.filter(tenant_id=principal.tenant_id).order_by(
            "-created_at"
        )
        return Response({"webhooks": [_serialize_endpoint(ep) for ep in endpoints]})

    try:
        url = validate_webhook_url(request.data.get("url"))
        topics = _parse_topics(request.data.get("topics") or ["records.*"])
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    role = str(request.data.get("role") or RoleChoices.VIEWER).strip().lower()
    if role not in RoleChoices.values:
        return Response(
            {"detail": f"Invalid role. Choices: {RoleChoices.values}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    is_active = bool(request.data.get("is_active", True))
    tenant = Tenant.objects.get(id=principal.tenant_id)
    endpoint = WebhookEndpoint.objects.create(
        tenant=tenant,
        url=url,
        role=role,
        topics=topics,
        is_active=is_active,
    )
    return Response(
        _serialize_endpoint(endpoint, include_secret=True),
        status=status.HTTP_201_CREATED,
    )


@api_view(["PATCH", "DELETE"])
def webhook_detail(request, endpoint_id: str):
    """Update webhook active status/topics/role/URL or delete an endpoint."""
    principal, err = _require_admin(request)
    if err:
        return err

    endpoint = WebhookEndpoint.objects.filter(id=endpoint_id, tenant_id=principal.tenant_id).first()
    if not endpoint:
        return Response({"detail": "Webhook endpoint not found"}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "DELETE":
        endpoint.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    update_fields = ["updated_at"]

    if "url" in request.data:
        try:
            endpoint.url = validate_webhook_url(request.data.get("url"))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        update_fields.append("url")

    if "topics" in request.data:
        try:
            endpoint.topics = _parse_topics(request.data.get("topics"))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        update_fields.append("topics")

    if "role" in request.data:
        role = str(request.data.get("role") or "").strip().lower()
        if role not in RoleChoices.values:
            return Response(
                {"detail": f"Invalid role. Choices: {RoleChoices.values}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        endpoint.role = role
        update_fields.append("role")

    if "is_active" in request.data:
        endpoint.is_active = bool(request.data.get("is_active"))
        update_fields.append("is_active")

    endpoint.save(update_fields=update_fields)
    return Response(_serialize_endpoint(endpoint))


@api_view(["GET"])
def list_failed_deliveries(request):
    """List failed webhook delivery attempts (DLQ log) scoped to the active tenant."""
    principal, err = _require_admin(request)
    if err:
        return err

    repo = TenantScopedRepository(tenant_id=principal.tenant_id)
    query = {}
    endpoint_id = str(request.query_params.get("endpoint_id") or "").strip()
    if endpoint_id:
        query["endpoint_id"] = endpoint_id

    try:
        limit = max(1, min(int(request.query_params.get("limit", 50)), 100))
    except ValueError:
        limit = 50

    cursor = (
        repo.find("failed_webhook_deliveries", query, include_deleted=True)
        .sort([("failed_at", -1), ("_id", -1)])
        .limit(limit)
    )
    deliveries = []
    for doc in cursor:
        deliveries.append(
            {
                "id": str(doc.get("_id", "")),
                "endpoint_id": doc.get("endpoint_id", ""),
                "target_url": doc.get("target_url", ""),
                "attempts": doc.get("attempts", 0),
                "failed_at": doc.get("failed_at", ""),
                "payload": doc.get("payload", {}),
            }
        )

    return Response({"deliveries": deliveries})
