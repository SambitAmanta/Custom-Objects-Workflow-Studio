import datetime
import uuid

import jwt
from apps.authentication.demo import seed_tenant_workspace
from apps.authentication.models import ApiKey, RoleChoices, Tenant, TenantMembership
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.db import transaction
from django.utils.text import slugify
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

User = get_user_model()


class DemoSandboxRateThrottle(SimpleRateThrottle):
    """Limits guest demo sandbox tenant provisioning per client IP."""

    scope = "demo_sandbox"

    def get_cache_key(self, request, view):
        return self.get_ident(request)


class RegisterRateThrottle(SimpleRateThrottle):
    """Limits new account & workspace registrations per client IP."""

    scope = "register"

    def get_cache_key(self, request, view):
        return self.get_ident(request)


def _build_unique_tenant_slug(workspace_name: str) -> str:
    base = slugify(workspace_name or "")[:64] or "workspace"
    if not Tenant.objects.filter(slug=base).exists():
        return base
    return f"{base[:55]}-{uuid.uuid4().hex[:6]}"


def _issue_jwt_response(user, membership: TenantMembership) -> dict:
    """Builds a signed short-lived JWT response payload for an active membership."""
    now = datetime.datetime.now(datetime.UTC)
    expires_at = now + datetime.timedelta(seconds=settings.JWT_ACCESS_TOKEN_LIFETIME_SECONDS)

    payload = {
        "sub": str(user.id),
        "user_id": str(user.id),
        "email": user.email,
        "tenant_id": str(membership.tenant.id),
        "tenant_slug": membership.tenant.slug,
        "role": membership.role,
        "is_demo": membership.tenant.is_demo,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }

    token = jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)

    return {
        "access_token": token,
        "token_type": "Bearer",
        "expires_in": settings.JWT_ACCESS_TOKEN_LIFETIME_SECONDS,
        "email": user.email,
        "full_name": user.full_name,
        "tenant": {
            "id": str(membership.tenant.id),
            "name": membership.tenant.name,
            "slug": membership.tenant.slug,
            "role": membership.role,
            "is_demo": membership.tenant.is_demo,
        },
    }


@api_view(["POST"])
@permission_classes([permissions.AllowAny])
def obtain_token(request):
    """Authenticate with email and password to receive a short-lived JWT token."""
    email = request.data.get("email")
    password = request.data.get("password")
    requested_tenant_id = request.data.get("tenant_id")

    if not email or not password:
        return Response(
            {"detail": "Email and password are required"}, status=status.HTTP_400_BAD_REQUEST
        )

    try:
        user = User.objects.get(email=email)
    except User.DoesNotExist:
        return Response({"detail": "Invalid credentials"}, status=status.HTTP_401_UNAUTHORIZED)

    if not user.check_password(password) or not user.is_active:
        return Response({"detail": "Invalid credentials"}, status=status.HTTP_401_UNAUTHORIZED)

    memberships = TenantMembership.objects.filter(user=user, tenant__is_active=True).select_related(
        "tenant"
    )
    if not memberships.exists():
        return Response(
            {"detail": "User has no active tenant memberships"}, status=status.HTTP_403_FORBIDDEN
        )

    if requested_tenant_id:
        active_membership = memberships.filter(tenant_id=requested_tenant_id).first()
        if not active_membership:
            return Response(
                {"detail": "User does not belong to specified tenant"},
                status=status.HTTP_403_FORBIDDEN,
            )
    else:
        active_membership = memberships.filter(is_default=True).first() or memberships.first()

    return Response(_issue_jwt_response(user, active_membership))


@api_view(["POST"])
@permission_classes([permissions.AllowAny])
@throttle_classes([DemoSandboxRateThrottle])
def create_demo_sandbox(request):
    """Provisions an isolated ephemeral demo tenant with starter schema and records."""
    short_id = uuid.uuid4().hex[:8]

    with transaction.atomic():
        tenant = Tenant.objects.create(
            name=f"Guest Sandbox ({short_id})",
            slug=f"demo-{short_id}",
            is_active=True,
            is_demo=True,
        )
        user = User.objects.create_user(
            email=f"guest-{short_id}@sandbox.schemaloom.local",
            full_name="Guest Architect",
        )
        membership = TenantMembership.objects.create(
            user=user,
            tenant=tenant,
            role=RoleChoices.ADMIN,
            is_default=True,
        )

    seed_info = seed_tenant_workspace(
        tenant_id=str(tenant.id),
        principal_id=str(user.id),
    )

    payload = _issue_jwt_response(user, membership)
    payload["sandbox"] = seed_info
    return Response(payload, status=status.HTTP_201_CREATED)


@api_view(["POST"])
def switch_demo_role(request):
    """Allows switching roles within an isolated guest demo sandbox to showcase RBAC & masking."""
    principal = getattr(request, "auth", None)
    if not principal or not hasattr(principal, "tenant_id"):
        return Response({"detail": "Authentication required"}, status=status.HTTP_401_UNAUTHORIZED)

    tenant = Tenant.objects.get(id=principal.tenant_id)
    if not tenant.is_demo:
        return Response(
            {"detail": "Role switching is restricted to guest demo sandbox tenants"},
            status=status.HTTP_403_FORBIDDEN,
        )

    target_role = request.data.get("role", "").lower()
    if target_role not in RoleChoices.values:
        return Response(
            {"detail": f"Invalid role. Choices: {RoleChoices.values}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    membership = TenantMembership.objects.select_related("tenant").get(
        user=request.user,
        tenant=tenant,
    )
    membership.role = target_role
    membership.save(update_fields=["role", "updated_at"])

    return Response(_issue_jwt_response(request.user, membership), status=status.HTTP_200_OK)


@api_view(["GET"])
def list_user_tenants(request):
    """List all tenants the authenticated user belongs to."""
    if not request.user or not request.user.is_authenticated:
        return Response({"detail": "Authentication required"}, status=status.HTTP_401_UNAUTHORIZED)

    memberships = TenantMembership.objects.filter(
        user=request.user, tenant__is_active=True
    ).select_related("tenant")
    results = [
        {
            "tenant_id": str(m.tenant.id),
            "tenant_name": m.tenant.name,
            "tenant_slug": m.tenant.slug,
            "role": m.role,
            "is_demo": m.tenant.is_demo,
            "is_default": m.is_default,
        }
        for m in memberships
    ]
    return Response({"tenants": results})


@api_view(["POST"])
@permission_classes([permissions.AllowAny])
@throttle_classes([RegisterRateThrottle])
def register_user(request):
    """Self-serve user signup creating a User, dedicated Tenant workspace, and Admin membership."""
    email = str(request.data.get("email") or "").strip().lower()
    password = str(request.data.get("password") or "")
    full_name = str(request.data.get("full_name") or "").strip()
    workspace_name = str(request.data.get("workspace_name") or "").strip()
    seed_starter = bool(request.data.get("seed_starter", True))

    if not email or not password:
        return Response(
            {"detail": "Email and password are required"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    try:
        validate_email(email)
    except DjangoValidationError:
        return Response(
            {"detail": "Please enter a valid email address"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    if len(password) < 8:
        return Response(
            {"detail": "Password must be at least 8 characters long"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    if not workspace_name:
        display_owner = full_name or email.split("@")[0]
        workspace_name = f"{display_owner}'s Workspace"

    if User.objects.filter(email__iexact=email).exists():
        return Response(
            {"detail": "An account with this email already exists"},
            status=status.HTTP_409_CONFLICT,
        )

    with transaction.atomic():
        user = User.objects.create_user(
            email=email,
            password=password,
            full_name=full_name[:255],
        )
        tenant = Tenant.objects.create(
            name=workspace_name[:255],
            slug=_build_unique_tenant_slug(workspace_name),
            is_active=True,
            is_demo=False,
        )
        membership = TenantMembership.objects.create(
            user=user,
            tenant=tenant,
            role=RoleChoices.ADMIN,
            is_default=True,
        )

    if seed_starter:
        seed_tenant_workspace(
            tenant_id=str(tenant.id),
            principal_id=str(user.id),
        )

    return Response(_issue_jwt_response(user, membership), status=status.HTTP_201_CREATED)


@api_view(["POST"])
def refresh_token(request):
    """Issues a fresh short-lived JWT for an authenticated non-API-key user session."""
    principal = getattr(request, "auth", None)
    if not principal or not request.user or not request.user.is_authenticated:
        return Response({"detail": "Authentication required"}, status=status.HTTP_401_UNAUTHORIZED)
    if getattr(principal, "is_api_key", False):
        return Response(
            {"detail": "Token refresh is unavailable for API key principals"},
            status=status.HTTP_403_FORBIDDEN,
        )

    membership = (
        TenantMembership.objects.filter(
            user=request.user,
            tenant_id=principal.tenant_id,
            tenant__is_active=True,
        )
        .select_related("tenant")
        .first()
    )
    if not membership:
        return Response(
            {"detail": "Active workspace membership not found"},
            status=status.HTTP_403_FORBIDDEN,
        )

    return Response(_issue_jwt_response(request.user, membership), status=status.HTTP_200_OK)


@api_view(["POST"])
def switch_tenant(request):
    """Switches the authenticated user into another tenant workspace they belong to."""
    principal = getattr(request, "auth", None)
    if not principal or not request.user or not request.user.is_authenticated:
        return Response({"detail": "Authentication required"}, status=status.HTTP_401_UNAUTHORIZED)
    if getattr(principal, "is_api_key", False):
        return Response(
            {"detail": "Workspace switching is unavailable for API keys"},
            status=status.HTTP_403_FORBIDDEN,
        )

    target_tenant_id = str(request.data.get("tenant_id") or "").strip()
    if not target_tenant_id:
        return Response({"detail": "tenant_id is required"}, status=status.HTTP_400_BAD_REQUEST)

    membership = (
        TenantMembership.objects.filter(
            user=request.user,
            tenant_id=target_tenant_id,
            tenant__is_active=True,
        )
        .select_related("tenant")
        .first()
    )
    if not membership:
        return Response(
            {"detail": "User does not belong to the requested workspace"},
            status=status.HTTP_403_FORBIDDEN,
        )

    return Response(_issue_jwt_response(request.user, membership), status=status.HTTP_200_OK)


@api_view(["POST"])
def create_workspace(request):
    """Creates a new tenant workspace owned by the authenticated user and switches to it."""
    principal = getattr(request, "auth", None)
    if not principal or not request.user or not request.user.is_authenticated:
        return Response({"detail": "Authentication required"}, status=status.HTTP_401_UNAUTHORIZED)
    if getattr(principal, "is_api_key", False):
        return Response(
            {"detail": "Workspace creation is unavailable for API keys"},
            status=status.HTTP_403_FORBIDDEN,
        )

    name = str(request.data.get("name") or "").strip()
    seed_starter = bool(request.data.get("seed_starter", False))
    if len(name) < 2:
        return Response(
            {"detail": "Workspace name must be at least 2 characters"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    with transaction.atomic():
        tenant = Tenant.objects.create(
            name=name[:255],
            slug=_build_unique_tenant_slug(name),
            is_active=True,
            is_demo=False,
        )
        membership = TenantMembership.objects.create(
            user=request.user,
            tenant=tenant,
            role=RoleChoices.ADMIN,
            is_default=False,
        )

    if seed_starter:
        seed_tenant_workspace(
            tenant_id=str(tenant.id),
            principal_id=str(request.user.id),
        )

    return Response(_issue_jwt_response(request.user, membership), status=status.HTTP_201_CREATED)


@api_view(["POST"])
def create_api_key(request):
    """Create a new machine-to-machine API key for the active tenant (Admin only)."""
    principal = getattr(request, "auth", None)
    if not principal or principal.role != RoleChoices.ADMIN:
        return Response(
            {"detail": "Admin role required to create API keys"}, status=status.HTTP_403_FORBIDDEN
        )

    name = request.data.get("name")
    role = request.data.get("role", RoleChoices.EDITOR)
    if not name:
        return Response({"detail": "Key name is required"}, status=status.HTTP_400_BAD_REQUEST)

    if role not in RoleChoices.values:
        return Response(
            {"detail": f"Invalid role. Choices: {RoleChoices.values}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    tenant = Tenant.objects.get(id=principal.tenant_id)
    api_key, raw_secret = ApiKey.generate(tenant=tenant, name=name, role=role)

    return Response(
        {
            "id": str(api_key.id),
            "name": api_key.name,
            "key_prefix": api_key.key_prefix,
            "role": api_key.role,
            "api_key": raw_secret,  # Shown only once!
            "created_at": api_key.created_at.isoformat(),
        },
        status=status.HTTP_201_CREATED,
    )
