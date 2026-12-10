import time
from typing import Any

import redis
from django.conf import settings
from django.core.cache import cache


class CopilotQuotaExceeded(Exception):
    """Raised when a session exceeds its hourly Copilot message quota."""

    def __init__(self, limit: int, reset_in_seconds: int):
        self.limit = limit
        self.remaining = 0
        self.reset_in_seconds = reset_in_seconds
        super().__init__(
            f"Copilot quota exceeded ({limit} messages/hour). Try again in {reset_in_seconds}s."
        )


class CopilotQuotaManager:
    """Enforces per-session rate limits in Redis (with Django cache fallback in tests)."""

    WINDOW_SECONDS = 3600

    def __init__(self, redis_client: Any | None = None, limit: int | None = None):
        self.limit = limit or getattr(settings, "COPILOT_RATE_LIMIT_PER_HOUR", 20)
        self._redis_client = redis_client

    def _get_redis(self) -> Any | None:
        if self._redis_client is not None:
            return self._redis_client
        redis_url = getattr(settings, "REDIS_URL", None)
        if not redis_url:
            return None
        try:
            client = redis.Redis.from_url(redis_url, decode_responses=True, socket_timeout=1.5)
            client.ping()
            self._redis_client = client
            return client
        except Exception:
            return None

    @staticmethod
    def _build_key(tenant_id: str, session_id: str) -> str:
        return f"copilot_quota:{tenant_id}:{session_id}"

    def get_status(self, tenant_id: str, session_id: str) -> dict[str, int]:
        key = self._build_key(tenant_id, session_id)
        r = self._get_redis()
        if r is not None:
            pipe = r.pipeline()
            pipe.get(key)
            pipe.ttl(key)
            raw_count, ttl = pipe.execute()
            used = int(raw_count) if raw_count is not None else 0
            reset_in = int(ttl) if ttl and ttl > 0 else self.WINDOW_SECONDS
            return {
                "limit": self.limit,
                "used": used,
                "remaining": max(0, self.limit - used),
                "reset_in_seconds": reset_in,
                "backend": "redis",
            }

        # Fallback to Django configured cache backend
        entry = cache.get(key)
        if not entry or not isinstance(entry, dict):
            return {
                "limit": self.limit,
                "used": 0,
                "remaining": self.limit,
                "reset_in_seconds": self.WINDOW_SECONDS,
                "backend": "cache",
            }
        used = int(entry.get("count", 0))
        expires_at = float(entry.get("expires_at", time.time() + self.WINDOW_SECONDS))
        reset_in = max(1, int(expires_at - time.time()))
        return {
            "limit": self.limit,
            "used": used,
            "remaining": max(0, self.limit - used),
            "reset_in_seconds": reset_in,
            "backend": "cache",
        }

    def consume(self, tenant_id: str, session_id: str) -> dict[str, int]:
        key = self._build_key(tenant_id, session_id)
        r = self._get_redis()
        if r is not None:
            current = r.get(key)
            current_used = int(current) if current is not None else 0
            ttl = r.ttl(key)
            reset_in = int(ttl) if ttl and ttl > 0 else self.WINDOW_SECONDS
            if current_used >= self.limit:
                raise CopilotQuotaExceeded(self.limit, reset_in)

            pipe = r.pipeline()
            pipe.incr(key, 1)
            if current is None or ttl is None or ttl < 0:
                pipe.expire(key, self.WINDOW_SECONDS)
            new_count, *_ = pipe.execute()
            ttl_after = r.ttl(key)
            return {
                "limit": self.limit,
                "used": int(new_count),
                "remaining": max(0, self.limit - int(new_count)),
                "reset_in_seconds": int(ttl_after)
                if ttl_after and ttl_after > 0
                else self.WINDOW_SECONDS,
                "backend": "redis",
            }

        now = time.time()
        entry = cache.get(key)
        if not entry or not isinstance(entry, dict) or entry.get("expires_at", 0) <= now:
            entry = {"count": 0, "expires_at": now + self.WINDOW_SECONDS}

        used = int(entry["count"])
        reset_in = max(1, int(entry["expires_at"] - now))
        if used >= self.limit:
            raise CopilotQuotaExceeded(self.limit, reset_in)

        new_count = used + 1
        entry["count"] = new_count
        cache.set(key, entry, timeout=reset_in)
        return {
            "limit": self.limit,
            "used": new_count,
            "remaining": max(0, self.limit - new_count),
            "reset_in_seconds": reset_in,
            "backend": "cache",
        }
