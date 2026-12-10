import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Building2,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserCheck,
  Users,
  Webhook,
} from "lucide-react";
import { UserRole } from "@schemaloom/schema-renderer";
import {
  api,
  AuditEventItem,
  AuthSession,
  FailedWebhookDelivery,
  WebhookEndpointItem,
  WorkspaceApiKey,
  WorkspaceMember,
} from "../../api/client";

type SettingsSection = "account" | "workspace" | "team" | "api-keys" | "webhooks";

interface SettingsViewProps {
  session: AuthSession;
  activeRole: UserRole;
  activeObjectSlug: string;
  onProfileUpdated: (fullName: string) => void;
  onWorkspaceRenamed: (name: string) => void;
  onToast: (type: "success" | "error" | "info", text: string) => void;
}

function formatDate(iso?: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  session,
  activeRole,
  activeObjectSlug,
  onProfileUpdated,
  onWorkspaceRenamed,
  onToast,
}) => {
  const isAdmin = activeRole === "admin";
  const isDemo = Boolean(session.tenant.is_demo);
  const [section, setSection] = useState<SettingsSection>("account");

  // Account & security state
  const [fullName, setFullName] = useState(session.full_name || "");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  // Workspace & audit state
  const [workspaceName, setWorkspaceName] = useState(session.tenant.name || "");
  const [isSavingWorkspace, setIsSavingWorkspace] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditEventItem[]>([]);
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);

  // Team state
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<UserRole>("editor");
  const [isInviting, setIsInviting] = useState(false);

  // API keys state
  const [apiKeys, setApiKeys] = useState<WorkspaceApiKey[]>([]);
  const [isLoadingKeys, setIsLoadingKeys] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyRole, setNewKeyRole] = useState<UserRole>("editor");
  const [isCreatingKey, setIsCreatingKey] = useState(false);
  const [revealedKeySecret, setRevealedKeySecret] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Webhooks & DLQ state
  const [webhooks, setWebhooks] = useState<WebhookEndpointItem[]>([]);
  const [deliveries, setDeliveries] = useState<FailedWebhookDelivery[]>([]);
  const [isLoadingWebhooks, setIsLoadingWebhooks] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookRole, setWebhookRole] = useState<UserRole>("viewer");
  const [webhookTopics, setWebhookTopics] = useState("records.*");
  const [isCreatingWebhook, setIsCreatingWebhook] = useState(false);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);

  useEffect(() => {
    setFullName(session.full_name || "");
    setWorkspaceName(session.tenant.name || "");
  }, [session.full_name, session.tenant.id, session.tenant.name]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      onToast("error", "Clipboard access unavailable in this browser context.");
    }
  };

  const loadAudit = useCallback(async () => {
    setIsLoadingAudit(true);
    try {
      const items = await api.listWorkspaceAudit(undefined, 25);
      setAuditEvents(items);
    } catch (err: any) {
      onToast("error", err?.message || "Unable to load workspace audit log.");
    } finally {
      setIsLoadingAudit(false);
    }
  }, [onToast]);

  const loadMembers = useCallback(async () => {
    setIsLoadingMembers(true);
    try {
      const items = await api.listMembers();
      setMembers(items);
    } catch (err: any) {
      onToast("error", err?.message || "Unable to load workspace members.");
    } finally {
      setIsLoadingMembers(false);
    }
  }, [onToast]);

  const loadApiKeys = useCallback(async () => {
    if (!isAdmin) return;
    setIsLoadingKeys(true);
    try {
      const items = await api.listApiKeys();
      setApiKeys(items);
    } catch (err: any) {
      onToast("error", err?.message || "Unable to load API keys.");
    } finally {
      setIsLoadingKeys(false);
    }
  }, [isAdmin, onToast]);

  const loadWebhooks = useCallback(async () => {
    if (!isAdmin) return;
    setIsLoadingWebhooks(true);
    try {
      const [hooks, dlq] = await Promise.all([
        api.listWebhooks(),
        api.listFailedWebhookDeliveries(),
      ]);
      setWebhooks(hooks);
      setDeliveries(dlq);
    } catch (err: any) {
      onToast("error", err?.message || "Unable to load webhooks.");
    } finally {
      setIsLoadingWebhooks(false);
    }
  }, [isAdmin, onToast]);

  useEffect(() => {
    if (section === "workspace") {
      void loadAudit();
    } else if (section === "team") {
      void loadMembers();
    } else if (section === "api-keys") {
      void loadApiKeys();
    } else if (section === "webhooks") {
      void loadWebhooks();
    }
  }, [section, loadAudit, loadMembers, loadApiKeys, loadWebhooks]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    try {
      const updated = await api.updateProfile(fullName.trim());
      onProfileUpdated(updated.full_name);
      onToast("success", "Display profile saved.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not update profile.");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingPassword(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      onToast("success", "Password updated. Use your new password on future sign-ins.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not update password.");
    } finally {
      setIsSavingPassword(false);
    }
  };

  const handleRenameWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingWorkspace(true);
    try {
      const updated = await api.updateWorkspace(workspaceName.trim());
      onWorkspaceRenamed(updated.name);
      onToast("success", "Workspace name updated.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not rename workspace.");
    } finally {
      setIsSavingWorkspace(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsInviting(true);
    try {
      await api.addMember(inviteEmail.trim(), inviteRole);
      setInviteEmail("");
      await loadMembers();
      onToast("success", "Team member added to workspace.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not add team member.");
    } finally {
      setIsInviting(false);
    }
  };

  const handleChangeMemberRole = async (membershipId: string, role: UserRole) => {
    try {
      const updated = await api.updateMemberRole(membershipId, role);
      setMembers((prev) => prev.map((m) => (m.id === membershipId ? updated : m)));
      onToast("success", "Member role updated.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not update role.");
    }
  };

  const handleRemoveMember = async (membershipId: string) => {
    try {
      await api.removeMember(membershipId);
      setMembers((prev) => prev.filter((m) => m.id !== membershipId));
      onToast("success", "Member removed from workspace.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not remove member.");
    }
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreatingKey(true);
    try {
      const created = await api.createApiKey(newKeyName.trim(), newKeyRole);
      setNewKeyName("");
      setRevealedKeySecret(created.api_key || null);
      await loadApiKeys();
      onToast("success", "API key created. Copy the secret now before leaving this view.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not create API key.");
    } finally {
      setIsCreatingKey(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    try {
      const revoked = await api.revokeApiKey(keyId);
      setApiKeys((prev) => prev.map((k) => (k.id === keyId ? revoked : k)));
      onToast("success", "API key revoked immediately.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not revoke API key.");
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreatingWebhook(true);
    try {
      const topics = webhookTopics
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const created = await api.createWebhook({
        url: webhookUrl.trim(),
        role: webhookRole,
        topics: topics.length > 0 ? topics : ["records.*"],
      });
      setWebhookUrl("");
      setRevealedWebhookSecret(created.secret || null);
      await loadWebhooks();
      onToast("success", "Webhook endpoint registered.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not register webhook endpoint.");
    } finally {
      setIsCreatingWebhook(false);
    }
  };

  const handleToggleWebhook = async (hook: WebhookEndpointItem) => {
    try {
      const updated = await api.updateWebhook(hook.id, { is_active: !hook.is_active });
      setWebhooks((prev) => prev.map((h) => (h.id === hook.id ? updated : h)));
      onToast("info", updated.is_active ? "Webhook resumed." : "Webhook paused.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not update webhook status.");
    }
  };

  const handleDeleteWebhook = async (endpointId: string) => {
    try {
      await api.deleteWebhook(endpointId);
      setWebhooks((prev) => prev.filter((h) => h.id !== endpointId));
      onToast("success", "Webhook endpoint deleted.");
    } catch (err: any) {
      onToast("error", err?.message || "Could not delete webhook.");
    }
  };

  const navItems: Array<{ id: SettingsSection; label: string; icon: React.ReactNode }> = [
    { id: "account", label: "Account", icon: <UserCheck className="h-4 w-4" /> },
    { id: "workspace", label: "Workspace & Audit", icon: <Building2 className="h-4 w-4" /> },
    { id: "team", label: "Team", icon: <Users className="h-4 w-4" /> },
    { id: "api-keys", label: "API Keys", icon: <KeyRound className="h-4 w-4" /> },
    { id: "webhooks", label: "Webhooks", icon: <Webhook className="h-4 w-4" /> },
  ];

  const curlSnippet = `curl -s "${window.location.origin}/api/v1/o/${activeObjectSlug || "invoice"}/" \\\n  -H "X-Api-Key: ${revealedKeySecret || "sl_your_prefix_secret"}"`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-slate-950 dark:text-white">
            Workspace Settings
          </h2>
          <p className="mt-0.5 text-xs font-normal text-slate-500 dark:text-slate-400">
            Manage your profile security, workspace members, API credentials, and outbound event
            webhooks.
          </p>
        </div>

        <nav className="inline-flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-100/70 p-1 dark:border-slate-800 dark:bg-slate-900">
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? "bg-white text-indigo-700 shadow-2xs dark:bg-slate-800 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* SECTION 1: ACCOUNT & PASSWORD */}
      {section === "account" && (
        <div className="grid gap-5 lg:grid-cols-2">
          <form
            onSubmit={handleSaveProfile}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Profile Identity
              </h3>
              <p className="mt-0.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                Your name appears across team directories and audit trails.
              </p>
            </div>

            <div>
              <label
                htmlFor="settings-account-email"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Account Email
              </label>
              <input
                id="settings-account-email"
                type="email"
                disabled
                value={session.email || "guest@sandbox.schemaloom.local"}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400"
              />
            </div>

            <div>
              <label
                htmlFor="settings-full-name"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Display Name
              </label>
              <input
                id="settings-full-name"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Your full name"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isSavingProfile}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                {isSavingProfile && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save Profile</span>
              </button>
            </div>
          </form>

          <form
            onSubmit={handleChangePassword}
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Password &amp; Sign-In Security
              </h3>
              <p className="mt-0.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                Verify your current password before setting a new credential (minimum 8 characters).
              </p>
            </div>

            {isDemo && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs font-normal text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
                Guest sandbox accounts use ephemeral sessions. Sign up for a permanent account to
                manage passwords.
              </div>
            )}

            <div>
              <label
                htmlFor="settings-current-pw"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Current Password
              </label>
              <input
                id="settings-current-pw"
                type="password"
                required
                disabled={isDemo}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="settings-new-pw"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                New Password
              </label>
              <input
                id="settings-new-pw"
                type="password"
                required
                minLength={8}
                disabled={isDemo}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isDemo || isSavingPassword || !currentPassword || newPassword.length < 8}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-45 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>{isSavingPassword ? "Updating..." : "Update Password"}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SECTION 2: WORKSPACE & AUDIT TRAIL */}
      {section === "workspace" && (
        <div className="space-y-5">
          <form
            onSubmit={handleRenameWorkspace}
            className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90"
          >
            <div className="min-w-[260px] flex-1 space-y-1.5">
              <label
                htmlFor="settings-workspace-name"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Workspace Name
              </label>
              <input
                id="settings-workspace-name"
                type="text"
                required
                minLength={2}
                disabled={!isAdmin || isDemo}
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                className="w-full max-w-md rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
              />
              <p className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                Tenant ID: <code className="font-mono">{session.tenant.id}</code> · Slug:{" "}
                <code className="font-mono">{session.tenant.slug}</code>
              </p>
            </div>

            {isAdmin && !isDemo && (
              <button
                type="submit"
                disabled={isSavingWorkspace || workspaceName.trim().length < 2}
                className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {isSavingWorkspace ? "Saving..." : "Save Workspace Name"}
              </button>
            )}
          </form>

          <div className="rounded-xl border border-slate-200 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Recent Workspace Activity
                </h3>
              </div>
              <button
                type="button"
                onClick={() => void loadAudit()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`h-3 w-3 ${isLoadingAudit ? "animate-spin" : ""}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {auditEvents.length === 0 ? (
                <p className="px-5 py-8 text-center text-xs font-normal text-slate-500 dark:text-slate-400">
                  {isLoadingAudit
                    ? "Loading audit events..."
                    : "No recent record activity logged in this workspace yet."}
                </p>
              ) : (
                auditEvents.map((ev) => (
                  <div
                    key={ev.event_id || ev.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium capitalize text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                          {ev.action}
                        </span>
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          {ev.type}
                        </span>
                        {ev.from_state && ev.to_state && (
                          <span className="font-normal text-slate-500 dark:text-slate-400">
                            {ev.from_state} → {ev.to_state}
                          </span>
                        )}
                        {ev.version ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            v{ev.version}
                          </span>
                        ) : null}
                      </div>
                      {ev.changed_fields && ev.changed_fields.length > 0 && (
                        <p className="font-normal text-slate-500 dark:text-slate-400">
                          Fields: {ev.changed_fields.join(", ")}
                        </p>
                      )}
                    </div>
                    <span className="text-[11px] font-normal text-slate-400">
                      {formatDate(ev.timestamp)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: TEAM MEMBERSHIPS */}
      {section === "team" && (
        <div className="space-y-5">
          {isAdmin && !isDemo && (
            <form
              onSubmit={handleInviteMember}
              className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90"
            >
              <div className="min-w-[240px] flex-1">
                <label
                  htmlFor="settings-invite-email"
                  className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Add Registered Teammate by Email
                </label>
                <input
                  id="settings-invite-email"
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@company.com"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-invite-role"
                  className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Role
                </label>
                <select
                  id="settings-invite-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as UserRole)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                >
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                  <option value="admin">Admin</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={isInviting || !inviteEmail.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{isInviting ? "Adding..." : "Add Member"}</span>
              </button>
            </form>
          )}

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Workspace Members ({members.length})
                </h3>
              </div>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {members.length === 0 ? (
                <p className="px-5 py-8 text-center text-xs font-normal text-slate-500">
                  {isLoadingMembers ? "Loading members..." : "No active members found."}
                </p>
              ) : (
                members.map((m) => (
                  <div
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-white">
                        {m.full_name || m.email}{" "}
                        {m.is_self && (
                          <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            You
                          </span>
                        )}
                      </p>
                      <p className="truncate text-xs font-normal text-slate-500 dark:text-slate-400">
                        {m.email}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {isAdmin && !isDemo ? (
                        <>
                          <select
                            aria-label={`Change role for ${m.email}`}
                            value={m.role}
                            onChange={(e) =>
                              void handleChangeMemberRole(m.id, e.target.value as UserRole)
                            }
                            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium capitalize text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            <option value="viewer">Viewer</option>
                            <option value="editor">Editor</option>
                            <option value="admin">Admin</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleRemoveMember(m.id)}
                            title="Remove member"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {m.role}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 4: DEVELOPER API KEYS */}
      {section === "api-keys" && (
        <div className="space-y-5">
          {!isAdmin ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
              Admin privileges are required to mint and revoke workspace API keys.
            </div>
          ) : (
            <>
              <form
                onSubmit={handleCreateApiKey}
                className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-900/90"
              >
                <div className="min-w-[220px] flex-1">
                  <label
                    htmlFor="settings-apikey-name"
                    className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    API Key Label
                  </label>
                  <input
                    id="settings-apikey-name"
                    type="text"
                    required
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder="e.g. ERP Nightly Sync"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  />
                </div>

                <div>
                  <label
                    htmlFor="settings-apikey-role"
                    className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Access Scope
                  </label>
                  <select
                    id="settings-apikey-role"
                    value={newKeyRole}
                    onChange={(e) => setNewKeyRole(e.target.value as UserRole)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  >
                    <option value="viewer">Viewer (Read + Masked)</option>
                    <option value="editor">Editor (Read/Write)</option>
                    <option value="admin">Admin (Full Control)</option>
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={isCreatingKey || !newKeyName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{isCreatingKey ? "Creating..." : "Create API Key"}</span>
                </button>
              </form>

              {revealedKeySecret && (
                <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-500/30 dark:bg-emerald-950/30">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-emerald-900 dark:text-emerald-200">
                      Copy your new API key now — for security, the full secret will never be shown
                      again.
                    </p>
                    <button
                      type="button"
                      onClick={() => void copyText("raw-api-key", revealedKeySecret)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                    >
                      {copiedId === "raw-api-key" ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedId === "raw-api-key" ? "Copied" : "Copy Key"}</span>
                    </button>
                  </div>
                  <code className="block overflow-x-auto rounded-lg bg-white/90 px-3 py-2 font-mono text-xs text-slate-900 dark:bg-slate-950 dark:text-emerald-300">
                    {revealedKeySecret}
                  </code>
                </div>
              )}

              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900/90">
                <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Issued Keys ({apiKeys.length})
                  </h3>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {apiKeys.length === 0 ? (
                    <p className="px-5 py-8 text-center text-xs font-normal text-slate-500">
                      {isLoadingKeys
                        ? "Loading API keys..."
                        : "No machine API keys issued for this workspace yet."}
                    </p>
                  ) : (
                    apiKeys.map((k) => (
                      <div
                        key={k.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-slate-900 dark:text-white">
                              {k.name}
                            </span>
                            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {k.key_prefix}...
                            </code>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                                k.is_active
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                                  : "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                              }`}
                            >
                              {k.is_active ? `${k.role} · Active` : "Revoked"}
                            </span>
                          </div>
                          <p className="font-normal text-slate-400">
                            Created {formatDate(k.created_at)}
                            {k.revoked_at ? ` · Revoked ${formatDate(k.revoked_at)}` : ""}
                          </p>
                        </div>

                        {k.is_active && (
                          <button
                            type="button"
                            onClick={() => void handleRevokeKey(k.id)}
                            className="rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/15"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-950 p-4 text-slate-100 dark:border-slate-800">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    REST API Quickstart (`curl`)
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText("curl-snippet", curlSnippet)}
                    className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                  >
                    {copiedId === "curl-snippet" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>Copy</span>
                  </button>
                </div>
                <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-indigo-300">
                  {curlSnippet}
                </pre>
              </div>
            </>
          )}
        </div>
      )}

      {/* SECTION 5: WEBHOOKS & FAILED DELIVERIES */}
      {section === "webhooks" && (
        <div className="space-y-5">
          {!isAdmin ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300">
              Admin privileges are required to register outbound webhooks and inspect delivery logs.
            </div>
          ) : (
            <>
              <form
                onSubmit={handleCreateWebhook}
                className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-2xs sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-900/90"
              >
                <div className="sm:col-span-5">
                  <label
                    htmlFor="settings-webhook-url"
                    className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Destination HTTPS URL
                  </label>
                  <input
                    id="settings-webhook-url"
                    type="url"
                    required
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://api.example.com/webhooks/schemaloom"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label
                    htmlFor="settings-webhook-topics"
                    className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Topics (comma-separated)
                  </label>
                  <input
                    id="settings-webhook-topics"
                    type="text"
                    value={webhookTopics}
                    onChange={(e) => setWebhookTopics(e.target.value)}
                    placeholder="records.*, records.invoice.*"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="settings-webhook-role"
                    className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Payload Masking
                  </label>
                  <select
                    id="settings-webhook-role"
                    value={webhookRole}
                    onChange={(e) => setWebhookRole(e.target.value as UserRole)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
                  >
                    <option value="viewer">Viewer (Safe)</option>
                    <option value="editor">Editor</option>
                    <option value="admin">Admin (Unmasked)</option>
                  </select>
                </div>

                <div className="flex items-end sm:col-span-2">
                  <button
                    type="submit"
                    disabled={isCreatingWebhook || !webhookUrl.trim()}
                    className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {isCreatingWebhook ? "Adding..." : "Add Endpoint"}
                  </button>
                </div>
              </form>

              {revealedWebhookSecret && (
                <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-500/30 dark:bg-emerald-950/30">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-emerald-900 dark:text-emerald-200">
                      Copy your HMAC signing secret (`X-SchemaLoom-Signature`) now — it is shown
                      only once.
                    </p>
                    <button
                      type="button"
                      onClick={() => void copyText("wh-secret", revealedWebhookSecret)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                    >
                      {copiedId === "wh-secret" ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{copiedId === "wh-secret" ? "Copied" : "Copy Secret"}</span>
                    </button>
                  </div>
                  <code className="block overflow-x-auto rounded-lg bg-white/90 px-3 py-2 font-mono text-xs text-slate-900 dark:bg-slate-950 dark:text-emerald-300">
                    {revealedWebhookSecret}
                  </code>
                </div>
              )}

              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900/90">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Configured Endpoints ({webhooks.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => void loadWebhooks()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-3 w-3 ${isLoadingWebhooks ? "animate-spin" : ""}`} />
                    <span>Refresh</span>
                  </button>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {webhooks.length === 0 ? (
                    <p className="px-5 py-8 text-center text-xs font-normal text-slate-500">
                      {isLoadingWebhooks
                        ? "Loading webhook endpoints..."
                        : "No outbound webhooks configured yet."}
                    </p>
                  ) : (
                    webhooks.map((hook) => (
                      <div
                        key={hook.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-mono text-xs font-medium text-slate-900 dark:text-white">
                              {hook.url}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                hook.is_active
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                                  : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                              }`}
                            >
                              {hook.is_active ? "Active" : "Paused"}
                            </span>
                          </div>
                          <p className="font-normal text-slate-500 dark:text-slate-400">
                            Topics: {hook.topics.join(", ")} · Masking: {hook.role} · Secret:{" "}
                            <code className="font-mono">{hook.secret_prefix}</code>
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleToggleWebhook(hook)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            {hook.is_active ? (
                              <>
                                <Pause className="h-3 w-3" />
                                <span>Pause</span>
                              </>
                            ) : (
                              <>
                                <Play className="h-3 w-3" />
                                <span>Resume</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteWebhook(hook.id)}
                            title="Delete webhook"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900/90">
                <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Failed Deliveries &amp; DLQ ({deliveries.length})
                  </h3>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {deliveries.length === 0 ? (
                    <p className="px-5 py-8 text-center text-xs font-normal text-slate-500">
                      No failed webhook deliveries in the dead-letter log.
                    </p>
                  ) : (
                    deliveries.map((d) => (
                      <div key={d.id} className="space-y-1 px-5 py-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-slate-800 dark:text-slate-200">
                            {d.target_url}
                          </span>
                          <span className="text-[11px] font-normal text-slate-400">
                            {d.attempts} attempts · {formatDate(d.failed_at)}
                          </span>
                        </div>
                        <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {JSON.stringify(d.payload)}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
