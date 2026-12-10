import os
import sys
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BASE_DIR.parent.parent

# Load .env during local server/worker execution without polluting pytest runs
if "pytest" not in sys.modules and not os.getenv("PYTEST_CURRENT_TEST"):
    load_dotenv(REPO_ROOT / ".env", override=False)

SECRET_KEY = os.getenv(
    "DJANGO_SECRET_KEY",
    "django-insecure-schemaloom-platform-key-dev-only-change-in-production-1234567890",
)

DEBUG = os.getenv("DJANGO_DEBUG", "True").lower() in ("true", "1", "yes")

ALLOWED_HOSTS = os.getenv("DJANGO_ALLOWED_HOSTS", "*").split(",")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    # SchemaLoom applications
    "apps.authentication.apps.AuthenticationConfig",
    "apps.schemas.apps.SchemasConfig",
    "apps.records.apps.RecordsConfig",
    "apps.workflows.apps.WorkflowsConfig",
    "apps.outbox.apps.OutboxConfig",
    "apps.webhooks.apps.WebhooksConfig",
    "apps.copilot.apps.CopilotConfig",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    # SchemaLoom Core Middlewares
    "core.middleware.RequestIDMiddleware",
    "core.middleware.TenantContextMiddleware",
    "core.middleware.StructuredLoggingMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

# Relational Database Configuration (Postgres / SQLite fallback)
DATABASE_URL = os.getenv("DATABASE_URL")
if DATABASE_URL:
    import dj_database_url

    DATABASES = {"default": dj_database_url.parse(DATABASE_URL)}
else:
    # Use PostgreSQL if explicitly specified via individual env vars, otherwise sqlite for tests/local
    PG_HOST = os.getenv("POSTGRES_HOST")
    if PG_HOST:
        DATABASES = {
            "default": {
                "ENGINE": "django.db.backends.postgresql",
                "NAME": os.getenv("POSTGRES_DB", "schemaloom_db"),
                "USER": os.getenv("POSTGRES_USER", "schemaloom_user"),
                "PASSWORD": os.getenv("POSTGRES_PASSWORD", "schemaloom_password"),
                "HOST": PG_HOST,
                "PORT": os.getenv("POSTGRES_PORT", "5432"),
            }
        }
    else:
        DATABASES = {
            "default": {
                "ENGINE": "django.db.backends.sqlite3",
                "NAME": BASE_DIR / "db.sqlite3",
            }
        }

AUTH_USER_MODEL = "authentication.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# REST Framework Configuration
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.authentication.authentication.SchemaLoomJWTAuthentication",
        "apps.authentication.authentication.ApiKeyAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "apps.authentication.authentication.IsTenantAuthenticated",
    ],
    "DEFAULT_THROTTLE_CLASSES": [
        "core.throttling.TenantRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "tenant": os.getenv("THROTTLE_RATE_TENANT", "300/min"),
        "demo_sandbox": os.getenv("THROTTLE_RATE_DEMO_SANDBOX", "10/hour"),
        "register": os.getenv("THROTTLE_RATE_REGISTER", "10/hour"),
    },
    "UNAUTHENTICATED_USER": None,
}

# Cache & Redis Configuration
REDIS_URL = os.getenv("REDIS_URL")
if REDIS_URL:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": REDIS_URL,
        }
    }
else:
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
            "LOCATION": "schemaloom-default-cache",
        }
    }

# MongoDB Persistence Configuration
MONGO_URI = os.getenv("MONGO_URI", "mongodb://localhost:27017/?replicaSet=rs0")
MONGO_DB_NAME = os.getenv("MONGO_DB_NAME", "schemaloom_tenant_data")

# Embedded Schema & Workflow Copilot (Google GenAI SDK + LangGraph)
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
COPILOT_RATE_LIMIT_PER_HOUR = int(os.getenv("COPILOT_RATE_LIMIT_PER_HOUR", "20"))

# Core Security Secrets
SCHEMALOOM_SERVER_SECRET = os.getenv(
    "SCHEMALOOM_SERVER_SECRET",
    "c8f0e5b7a1d34f9a8e2b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f",
)
JWT_SECRET_KEY = os.getenv(
    "JWT_SECRET_KEY",
    "jwt-signing-secret-key-32-chars-long-minimum-secure-schemaloom-key",
)
JWT_ALGORITHM = "HS256"
JWT_ACCESS_TOKEN_LIFETIME_SECONDS = int(os.getenv("JWT_LIFETIME_SECONDS", "900"))  # 15 min

# AWS / LocalStack Configuration
AWS_REGION = os.getenv("AWS_REGION", "us-east-1")
AWS_ACCESS_KEY_ID = os.getenv("AWS_ACCESS_KEY_ID", "test")
AWS_SECRET_ACCESS_KEY = os.getenv("AWS_SECRET_ACCESS_KEY", "test")
AWS_ENDPOINT_URL = os.getenv("AWS_ENDPOINT_URL", "http://localhost:4566")
SQS_OUTBOX_QUEUE_URL = os.getenv(
    "SQS_OUTBOX_QUEUE_URL", "http://localhost:4566/000000000000/schemaloom-events"
)
SQS_DLQ_QUEUE_URL = os.getenv(
    "SQS_DLQ_QUEUE_URL", "http://localhost:4566/000000000000/schemaloom-events-dlq"
)
S3_EXPORT_BUCKET_NAME = os.getenv("S3_EXPORT_BUCKET_NAME", "schemaloom-exports")
