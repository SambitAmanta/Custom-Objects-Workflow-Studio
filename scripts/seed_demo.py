"""Bootstrap and seed script for SchemaLoom demo environment.

Provisions:
1. Relational database records (PostgreSQL / SQLite):
   - Acme Corp tenant + Stark Industries tenant
   - alice@acme.com (admin), bob@acme.com (editor), charlie@acme.com (viewer)
   - tony@stark.com (admin)
   - Live ApiKey for Acme Corp
   - WebhookEndpoint configured for Acme Corp
2. MongoDB document collections:
   - "invoice" Object Type (v1 published schema + workflow state machine + field permissions)
   - 5 sample invoice records across different workflow states
"""

import os
import sys
from pathlib import Path

# Add project roots
BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR / "apps" / "api"))
sys.path.insert(0, str(BASE_DIR / "apps"))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django

django.setup()

import pymongo
from apps.authentication.demo import seed_tenant_workspace
from apps.authentication.models import (
    ApiKey,
    RoleChoices,
    Tenant,
    TenantMembership,
    User,
)
from apps.webhooks.models import WebhookEndpoint
from django.conf import settings


def seed_demo():
    print("=" * 60)
    print("  SCHEMALOOM PLATFORM: BOOTSTRAPPING DEMO ENVIRONMENT")
    print("=" * 60)

    from django.core.management import call_command

    print("[*] Ensuring database migrations are applied...")
    call_command("migrate", interactive=False)

    # 1. Tenants
    acme, _ = Tenant.objects.get_or_create(
        slug="acme-corp",
        defaults={"name": "Acme Corporation"},
    )
    stark, _ = Tenant.objects.get_or_create(
        slug="stark-industries",
        defaults={"name": "Stark Industries"},
    )
    print(f"[+] Tenants created: '{acme.name}' ({acme.id}) and '{stark.name}' ({stark.id})")

    # 2. Users & Memberships
    users_data = [
        ("alice@acme.com", "Alice Smith", RoleChoices.ADMIN, acme),
        ("bob@acme.com", "Bob Jones", RoleChoices.EDITOR, acme),
        ("charlie@acme.com", "Charlie Brown", RoleChoices.VIEWER, acme),
        ("tony@stark.com", "Tony Stark", RoleChoices.ADMIN, stark),
    ]

    for email, name, role, tenant in users_data:
        user, created = User.objects.get_or_create(
            email=email,
            defaults={"full_name": name},
        )
        if created:
            user.set_password("password123")
            user.save()
        membership, _ = TenantMembership.objects.get_or_create(
            tenant=tenant,
            user=user,
            defaults={"role": role},
        )
        membership.role = role
        membership.save()
        print(f"[+] User: {email} ({role}) linked to {tenant.name}")

    # 3. API Key for Acme
    existing_key = ApiKey.objects.filter(tenant=acme, name="Production Admin Key").first()
    if not existing_key:
        api_key_obj, raw_api_key = ApiKey.generate(
            tenant=acme,
            name="Production Admin Key",
            role=RoleChoices.ADMIN,
        )
        print(f"[+] Generated Admin API Key: {raw_api_key}")
    else:
        raw_api_key = f"{existing_key.key_prefix}_<stored-hash>"
        print(f"[+] Existing Admin API Key: {existing_key.key_prefix}***")

    # 4. Webhook Endpoint
    webhook_url = "https://httpbin.org/post"
    wh, _ = WebhookEndpoint.objects.get_or_create(
        tenant=acme,
        url=webhook_url,
        defaults={
            "secret": "whsec_demo_secret_key_acme_2026",
            "role": RoleChoices.VIEWER,
            "topics": [
                "record.created",
                "record.updated",
                "record.transitioned",
            ],
            "is_active": True,
        },
    )
    print(f"[+] Webhook Endpoint: {wh.url} (egress role: {wh.role})")

    # 5. MongoDB: Schemas & Records
    try:
        mongo_client = pymongo.MongoClient(
            getattr(settings, "MONGO_URI", "mongodb://localhost:27017/?replicaSet=rs0"),
            serverSelectionTimeoutMS=2000,
        )
        mongo_client.admin.command("ping")
        has_mongo = True
    except Exception as e:
        print(f"[-] MongoDB not currently reachable ({e}). Skipping document seeding.")
        has_mongo = False

    if has_mongo:
        result = seed_tenant_workspace(
            tenant_id=str(acme.id),
            principal_id="alice@acme.com",
            mongo_client=mongo_client,
        )
        print(
            f"[+] Workspace seeded for '{acme.slug}': schema '{result['schema_slug']}' v{result['schema_version']}, "
            f"{result['records_created']} new record(s) created."
        )

    print("\n" + "=" * 60)
    print("  SEEDING COMPLETE! Credentials for testing:")
    print("  Tenant:       acme-corp")
    print("  Admin User:   alice@acme.com    (password: password123)")
    print("  Editor User:  bob@acme.com      (password: password123)")
    print("  Viewer User:  charlie@acme.com  (password: password123)")
    print(f"  API Key:      {raw_api_key}")
    print("=" * 60)


if __name__ == "__main__":
    seed_demo()
