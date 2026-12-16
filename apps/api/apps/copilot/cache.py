import hashlib
import uuid
from typing import Any

from django.core.cache import cache

FAQ_ALLOWLIST: frozenset[str] = frozenset(
    {
        "what can i do in schemaloom",
        "what does schemaloom do",
        "what is schemaloom",
        "what is this application about",
        "what is this app about",
        "what does this platform do",
        "how does schemaloom work",
        "how does this platform work",
        "what features does schemaloom have",
    }
)


class CopilotResponseCache:
    """Caches normalized, tenant-agnostic platform FAQ answers in Redis/Django cache.

    Safety invariants:
    1. Only caches explicit allowlisted product-documentation prompts so live tenant
       queries and RBAC-sensitive answers are never cached across tenants or roles.
    2. Cache keys include a SHA-256 digest of the active model & system knowledge spec
       so prompt or model updates automatically invalidate stale entries.
    """

    DEFAULT_TTL_SECONDS = 86400  # 24 hours

    @staticmethod
    def normalize_prompt(prompt_text: str) -> str:
        lowered = str(prompt_text or "").lower()
        alnum_space = "".join(ch if (ch.isalnum() or ch.isspace()) else " " for ch in lowered)
        return " ".join(alnum_space.split())

    @classmethod
    def is_cacheable_faq(cls, prompt_text: str) -> bool:
        return cls.normalize_prompt(prompt_text) in FAQ_ALLOWLIST

    @classmethod
    def _build_key(cls, normalized_prompt: str, prompt_version: str) -> str:
        prompt_hash = hashlib.sha256(normalized_prompt.encode("utf-8")).hexdigest()[:16]
        return f"copilot_faq:{prompt_version}:{prompt_hash}"

    @classmethod
    def get_cached_faq(cls, prompt_text: str, prompt_version: str) -> str | None:
        normalized = cls.normalize_prompt(prompt_text)
        if normalized not in FAQ_ALLOWLIST:
            return None
        try:
            cached = cache.get(cls._build_key(normalized, prompt_version))
            return str(cached) if cached else None
        except Exception:
            return None

    @classmethod
    def set_cached_faq(
        cls,
        prompt_text: str,
        response_text: str,
        prompt_version: str,
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
    ) -> bool:
        normalized = cls.normalize_prompt(prompt_text)
        cleaned_response = str(response_text or "")
        if normalized not in FAQ_ALLOWLIST or not cleaned_response.strip():
            return False
        try:
            cache.set(
                cls._build_key(normalized, prompt_version), cleaned_response, timeout=ttl_seconds
            )
            return True
        except Exception:
            return False

    @staticmethod
    def chunk_cached_text(text: str, target_chars: int = 28) -> list[str]:
        """Splits cached Markdown response along whitespace boundaries for smooth SSE streaming."""
        if not text:
            return []
        chunks: list[str] = []
        buf: list[str] = []
        for ch in text:
            buf.append(ch)
            if len(buf) >= target_chars and ch in (" ", "\n"):
                chunks.append("".join(buf))
                buf.clear()
        if buf:
            chunks.append("".join(buf))
        return chunks


class CopilotSchemaCache:
    """O(1) versioned read-through cache for role-filtered tenant schema context."""

    DEFAULT_TTL_SECONDS = 300  # 5 minutes

    @staticmethod
    def _version_key(tenant_id: str) -> str:
        return f"copilot_schema_ver:{tenant_id}"

    @classmethod
    def get_version(cls, tenant_id: str) -> str:
        try:
            ver = cache.get(cls._version_key(tenant_id))
            if ver:
                return str(ver)
            new_ver = uuid.uuid4().hex[:10]
            cache.set(cls._version_key(tenant_id), new_ver, timeout=86400)
            return new_ver
        except Exception:
            return "uncached"

    @classmethod
    def bump_version(cls, tenant_id: str) -> str:
        """Invalidates all per-role schema cache entries for a tenant in O(1)."""
        new_ver = uuid.uuid4().hex[:10]
        try:
            cache.set(cls._version_key(tenant_id), new_ver, timeout=86400)
        except Exception:
            pass
        return new_ver

    @classmethod
    def get_schemas(cls, tenant_id: str, role: str) -> dict[str, Any] | None:
        try:
            ver = cls.get_version(tenant_id)
            if ver == "uncached":
                return None
            cached = cache.get(f"copilot_schemas:{tenant_id}:{ver}:{role}")
            return cached if isinstance(cached, dict) else None
        except Exception:
            return None

    @classmethod
    def set_schemas(
        cls,
        tenant_id: str,
        role: str,
        payload: dict[str, Any],
        ttl_seconds: int = DEFAULT_TTL_SECONDS,
    ) -> None:
        try:
            ver = cls.get_version(tenant_id)
            if ver == "uncached":
                return
            cache.set(f"copilot_schemas:{tenant_id}:{ver}:{role}", payload, timeout=ttl_seconds)
        except Exception:
            pass
