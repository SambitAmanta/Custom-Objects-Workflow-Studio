import React, { useCallback, useEffect, useState } from "react";
import {
  Building2,
  CheckCircle2,
  GitBranch,
  Layers,
  LayoutGrid,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Plus,
  Settings,
  Shield,
  Sliders,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { ObjectSchema, UserRole } from "@schemaloom/schema-renderer";
import { api, AuthSession, UserTenantSummary } from "./api/client";
import { BrandLogo } from "./components/BrandLogo";
import { CreateObjectModal } from "./components/CreateObjectModal";
import { CopilotDrawer } from "./components/copilot/CopilotDrawer";
import { RecordExplorer } from "./components/RecordExplorer";
import { SchemaEditor } from "./components/SchemaEditor";
import { SettingsView } from "./components/settings/SettingsView";
import { ToastBar, ToastMessage } from "./components/ToastBar";
import { WorkflowEditor } from "./components/WorkflowEditor";

const SESSION_STORAGE_KEY = "schemaloom_auth_session_v1";
const THEME_STORAGE_KEY = "schemaloom_theme_v1";

type TabType = "records" | "fields" | "workflow" | "settings";

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return "light";
  });

  const [session, setSession] = useState<AuthSession | null>(() => {
    try {
      const saved = localStorage.getItem(SESSION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as AuthSession;
        api.setAuth(parsed.access_token, parsed.tenant.id);
        return parsed;
      }
    } catch {
      // Ignore corrupt saved session
    }
    return null;
  });

  // Signed-out auth state
  const [authMode, setAuthMode] = useState<"signin" | "register">("signin");
  const [email, setEmail] = useState("alice@acme.com");
  const [password, setPassword] = useState("password123");
  const [fullName, setFullName] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [seedStarter, setSeedStarter] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isLaunchingDemo, setIsLaunchingDemo] = useState(false);

  // Studio workspace state
  const [schemas, setSchemas] = useState<ObjectSchema[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>("invoice");
  const [activeTab, setActiveTab] = useState<TabType>("records");
  const [userTenants, setUserTenants] = useState<UserTenantSummary[]>([]);
  const [isSwitchingWorkspace, setIsSwitchingWorkspace] = useState(false);
  const [isCreatingWorkspaceOpen, setIsCreatingWorkspaceOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [isSwitchingRole, setIsSwitchingRole] = useState(false);
  const [isLoadingSchemas, setIsLoadingSchemas] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isCreateObjectOpen, setIsCreateObjectOpen] = useState(false);
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const [copilotInitialPrompt, setCopilotInitialPrompt] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback((type: "success" | "error" | "info", text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4000);
  }, []);

  // Apply Tailwind v4 `dark` class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === "dark" ? "light" : "dark"));

  const handleLogout = useCallback(() => {
    api.setAuth(null, "default");
    localStorage.removeItem(SESSION_STORAGE_KEY);
    setSession(null);
    setSchemas([]);
    setUserTenants([]);
    setIsCopilotOpen(false);
  }, []);

  const persistSession = useCallback((newSession: AuthSession) => {
    api.setAuth(newSession.access_token, newSession.tenant.id);
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(newSession));
    setSession(newSession);
  }, []);

  const handleProfileUpdated = useCallback(
    (nextFullName: string) => {
      if (!session) return;
      persistSession({ ...session, full_name: nextFullName });
    },
    [session, persistSession]
  );

  const handleWorkspaceRenamed = useCallback(
    (nextName: string) => {
      if (!session) return;
      persistSession({
        ...session,
        tenant: { ...session.tenant, name: nextName },
      });
      setUserTenants((prev) =>
        prev.map((t) =>
          t.tenant_id === session.tenant.id ? { ...t, tenant_name: nextName } : t
        )
      );
    },
    [session, persistSession]
  );

  const loadWorkspaceSchemas = useCallback(async () => {
    if (!session) return;
    setIsLoadingSchemas(true);
    setStudioError(null);
    try {
      const list = await api.listSchemas();
      setSchemas(list);
      if (list.length > 0 && !list.some((s) => s.slug === activeSlug)) {
        setActiveSlug(list[0].slug);
      }
    } catch (err: any) {
      if (String(err?.message || "").includes("401")) {
        handleLogout();
      } else {
        setStudioError(err?.message || "Could not load workspace objects");
      }
    } finally {
      setIsLoadingSchemas(false);
    }
  }, [session, activeSlug, handleLogout]);

  const loadUserWorkspaces = useCallback(async () => {
    if (!session || session.tenant.is_demo) return;
    try {
      const tenants = await api.listUserTenants();
      setUserTenants(tenants);
    } catch {
      // Non-fatal
    }
  }, [session]);

  useEffect(() => {
    if (session) {
      void loadWorkspaceSchemas();
      void loadUserWorkspaces();
    }
  }, [session, loadWorkspaceSchemas, loadUserWorkspaces]);

  // Background token refresh (every 10 minutes before 15m expiry)
  useEffect(() => {
    if (!session) return;
    const interval = setInterval(() => {
      void api
        .refreshToken()
        .then((refreshed) => persistSession(refreshed))
        .catch(() => {});
    }, 10 * 60 * 1000);
    return () => clearInterval(interval);
  }, [session, persistSession]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setIsLoggingIn(true);
    try {
      const nextSession = await api.login(email, password);
      persistSession(nextSession);
    } catch (err: any) {
      setAuthError(err?.message || "Invalid email or password.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setIsLoggingIn(true);
    try {
      const nextSession = await api.register({
        full_name: fullName,
        workspace_name: workspaceName,
        email,
        password,
        seed_starter: seedStarter,
      });
      persistSession(nextSession);
    } catch (err: any) {
      setAuthError(err?.message || "Registration failed. Check your details.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLaunchDemoSandbox = async () => {
    setAuthError(null);
    setIsLaunchingDemo(true);
    try {
      const nextSession = await api.startDemoSandbox();
      persistSession(nextSession);
      setIsCopilotOpen(true);
    } catch (err: any) {
      setAuthError(
        err?.message || "Could not launch sandbox. Confirm the backend server is running."
      );
    } finally {
      setIsLaunchingDemo(false);
    }
  };

  const handleSwitchWorkspace = async (tenantId: string) => {
    if (!session || session.tenant.id === tenantId || isSwitchingWorkspace) return;
    setIsSwitchingWorkspace(true);
    setStudioError(null);
    try {
      const updated = await api.switchTenant(tenantId);
      persistSession(updated);
      setActiveTab("records");
    } catch (err: any) {
      setStudioError(err?.message || "Failed to switch workspace.");
    } finally {
      setIsSwitchingWorkspace(false);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newWorkspaceName.trim();
    if (!clean) return;
    setIsSwitchingWorkspace(true);
    setStudioError(null);
    try {
      const created = await api.createWorkspace(clean, true);
      persistSession(created);
      setNewWorkspaceName("");
      setIsCreatingWorkspaceOpen(false);
      setActiveTab("records");
    } catch (err: any) {
      setStudioError(err?.message || "Could not create workspace.");
    } finally {
      setIsSwitchingWorkspace(false);
    }
  };

  const handleRoleSwitch = async (nextRole: UserRole) => {
    if (
      !session ||
      !session.tenant.is_demo ||
      isSwitchingRole ||
      session.tenant.role === nextRole
    ) {
      return;
    }
    setIsSwitchingRole(true);
    setStudioError(null);
    try {
      const updated = await api.switchDemoRole(nextRole);
      persistSession(updated);
    } catch (err: any) {
      setStudioError(err?.message || "Failed to switch preview role.");
    } finally {
      setIsSwitchingRole(false);
    }
  };

  const openCopilotWithPrompt = (prompt?: string) => {
    if (prompt) {
      setCopilotInitialPrompt(prompt);
    }
    setIsCopilotOpen(true);
    setIsSidebarOpen(false);
  };

  const activeSchema = schemas.find((s) => s.slug === activeSlug) || schemas[0] || null;
  const activeRole: UserRole = session?.tenant.role || "viewer";

  // ---------------------------------------------------------------------------
  // Signed-Out Experience
  // ---------------------------------------------------------------------------
  if (!session) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-[#0B0F19] dark:text-slate-100">
        <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
          <div className="flex items-center gap-2.5">
            <BrandLogo size="md" />
            <span className="text-lg font-bold tracking-tight text-slate-950 dark:text-white">
              SchemaLoom
            </span>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span>{theme === "dark" ? "Light Mode" : "Dark Mode"}</span>
          </button>
        </header>

        <main className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-6 py-10 lg:grid-cols-12 lg:py-14">
          {/* Left Hero Column */}
          <div className="space-y-6 lg:col-span-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300">
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI-Assisted Custom Objects &amp; Workflows</span>
            </div>

            <h1 className="text-4xl leading-tight font-semibold tracking-tight text-slate-950 sm:text-5xl dark:text-white">
              Turn custom objects into live business apps.
            </h1>

            <p className="max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-400">
              Define any business entity—from Invoices and Support Tickets to Onboarding Checklists—and
              get validated forms, role-protected tables, CSV exports, and approval workflows in seconds.
            </p>

            <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
              {[
                "Instant Forms & Tables",
                "Role-Protected Privacy",
                "Visual Approval Flows",
                "Persistent AI Assistant",
              ].map((item) => (
                <div
                  key={item}
                  className="flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right Auth Card */}
          <div className="lg:col-span-6">
            <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-xl shadow-slate-200/50 dark:border-slate-800 dark:bg-[#111827] dark:shadow-black/40">
              <div className="mb-5 text-center">
                <h2 className="text-xl font-semibold tracking-tight text-slate-950 dark:text-white">
                  Try SchemaLoom Studio
                </h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Launch a private demo workspace or create your own workspace account.
                </p>
              </div>

              <button
                type="button"
                disabled={isLaunchingDemo}
                onClick={handleLaunchDemoSandbox}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-3 text-sm font-semibold text-white shadow-md shadow-indigo-500/20 transition-all hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60"
              >
                {isLaunchingDemo ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>
                  {isLaunchingDemo ? "Preparing Your Workspace..." : "Launch Demo Sandbox"}
                </span>
              </button>

              {/* Auth Mode Toggle */}
              <div className="my-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode("signin");
                    setAuthError(null);
                  }}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition-all ${
                    authMode === "signin"
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode("register");
                    setAuthError(null);
                    if (email === "alice@acme.com") {
                      setEmail("");
                      setPassword("");
                    }
                  }}
                  className={`rounded-lg py-1.5 text-xs font-semibold transition-all ${
                    authMode === "register"
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white"
                      : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                  }`}
                >
                  Create Account
                </button>
              </div>

              {authMode === "signin" ? (
                <form onSubmit={handleLogin} className="space-y-3.5">
                  {authError && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                      {authError}
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="login-email"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Email
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="login-password"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Password
                    </label>
                    <input
                      id="login-password"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isLoggingIn}
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    {isLoggingIn ? "Signing In..." : "Sign In"}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleRegister} className="space-y-3">
                  {authError && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                      {authError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="reg-fullname"
                        className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Full Name
                      </label>
                      <input
                        id="reg-fullname"
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Priya Nair"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="reg-workspace"
                        className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Workspace Name
                      </label>
                      <input
                        id="reg-workspace"
                        type="text"
                        required
                        value={workspaceName}
                        onChange={(e) => setWorkspaceName(e.target.value)}
                        placeholder="Acme Ops"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="reg-email"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Work Email
                    </label>
                    <input
                      id="reg-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@company.com"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="reg-password"
                      className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Password (8+ characters)
                    </label>
                    <input
                      id="reg-password"
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/70 dark:text-slate-100"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-slate-600 dark:text-slate-400">
                    <input
                      type="checkbox"
                      checked={seedStarter}
                      onChange={(e) => setSeedStarter(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                    />
                    <span>Include sample Customer Invoice object</span>
                  </label>

                  <button
                    type="submit"
                    disabled={isLoggingIn}
                    className="w-full rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-500/30 dark:bg-indigo-500/20 dark:text-indigo-200 dark:hover:bg-indigo-500/30"
                  >
                    {isLoggingIn ? "Creating Account..." : "Create Account & Workspace"}
                  </button>
                </form>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Authenticated Production SaaS Shell
  // ---------------------------------------------------------------------------
  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 lg:h-screen lg:overflow-hidden dark:bg-[#0B0F19] dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {isSidebarOpen && (
        <button
          type="button"
          aria-label="Close navigation sidebar"
          className="fixed inset-0 z-30 cursor-default bg-slate-950/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {/* Left Workspace Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex h-dvh w-64 shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-200 lg:static lg:h-full lg:translate-x-0 dark:border-slate-800 dark:bg-[#0F1624] ${
          isSidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {/* Brand Header + Workspace Switcher */}
        <div className="shrink-0 space-y-2.5 border-b border-slate-200 px-4 py-3.5 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <div className="flex min-w-0 items-center gap-2.5">
              <BrandLogo size="md" />
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold tracking-tight text-slate-950 dark:text-white">
                  SchemaLoom
                </h1>
                <p className="flex items-center gap-1.5 truncate text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                  <span className="truncate">
                    {session.tenant.is_demo
                      ? "Demo Sandbox"
                      : session.tenant.name || session.tenant.slug}
                  </span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsSidebarOpen(false)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 lg:hidden dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {!session.tenant.is_demo && (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Switch active workspace"
                disabled={isSwitchingWorkspace || userTenants.length === 0}
                value={session.tenant.id}
                onChange={(e) => void handleSwitchWorkspace(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {userTenants.length > 0 ? (
                  userTenants.map((t) => (
                    <option key={t.tenant_id} value={t.tenant_id}>
                      {t.tenant_name}
                    </option>
                  ))
                ) : (
                  <option value={session.tenant.id}>{session.tenant.name}</option>
                )}
              </select>
              <button
                type="button"
                onClick={() => setIsCreatingWorkspaceOpen(true)}
                title="Create new workspace"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <Building2 className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Custom Objects Navigation */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-4">
          <div className="space-y-1">
            <div className="flex items-center justify-between px-2 pb-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Custom Objects
              </span>
              <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {schemas.length}
              </span>
            </div>

            {schemas.map((s) => {
              const selected = activeSchema?.slug === s.slug;
              return (
                <button
                  key={s.slug}
                  type="button"
                  onClick={() => {
                    setActiveSlug(s.slug);
                    if (activeTab === "settings") setActiveTab("records");
                    setIsSidebarOpen(false);
                  }}
                  className={`group relative flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium transition-all ${
                    selected && activeTab !== "settings"
                      ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80 dark:bg-indigo-500/15 dark:text-indigo-200 dark:ring-indigo-500/30"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Layers
                      className={`h-3.5 w-3.5 shrink-0 ${
                        selected ? "text-indigo-600 dark:text-indigo-300" : "text-slate-400"
                      }`}
                    />
                    <span className="truncate">{s.name}</span>
                  </span>
                  <span
                    className={`ml-2 shrink-0 rounded-md px-1.5 py-0.5 text-[10px] ${
                      selected
                        ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/30 dark:text-indigo-200"
                        : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {s.fields?.length || 0}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-1">
            {activeRole === "admin" && (
              <button
                type="button"
                onClick={() => {
                  setIsCreateObjectOpen(true);
                  setIsSidebarOpen(false);
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-200 dark:hover:border-indigo-500/40"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Custom Object</span>
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                openCopilotWithPrompt(
                  "Create a new custom object called Expense Report with Title, Amount, Category, and Receipt Date"
                )
              }
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:border-indigo-400 hover:bg-indigo-50/50 hover:text-indigo-700 dark:border-slate-700 dark:text-slate-400 dark:hover:border-indigo-500/50 dark:hover:bg-indigo-950/30 dark:hover:text-indigo-300"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Design Object with AI</span>
            </button>
          </div>
        </div>

        {/* Bottom Pinned Workspace Role Preview & Account */}
        <div className="shrink-0 space-y-3 border-t border-slate-200 bg-slate-50/50 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/80">
            <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              <span className="flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5 text-indigo-500" />
                <span>{session.tenant.is_demo ? "Preview as Role" : "Access Role"}</span>
              </span>
              {isSwitchingRole && <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />}
            </div>
            {session.tenant.is_demo && (
              <p className="mb-2 text-[10px] leading-tight text-slate-500 dark:text-slate-400">
                Test field masking &amp; stage permissions
              </p>
            )}

            {session.tenant.is_demo ? (
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-950/90">
                {(["admin", "editor", "viewer"] as UserRole[]).map((r) => (
                  <button
                    key={r}
                    type="button"
                    disabled={isSwitchingRole}
                    onClick={() => void handleRoleSwitch(r)}
                    className={`rounded-md py-1 text-[11px] font-semibold capitalize transition-all ${
                      activeRole === r
                        ? "bg-white text-indigo-700 shadow-xs dark:bg-indigo-600 dark:text-white"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            ) : (
              <div className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-semibold capitalize text-slate-800 dark:bg-slate-800 dark:text-slate-100">
                {activeRole}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 px-0.5">
            <button
              type="button"
              onClick={() => {
                setActiveTab("settings");
                setIsSidebarOpen(false);
              }}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-1 text-left transition-colors hover:bg-slate-200/60 dark:hover:bg-slate-800/70"
            >
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-[11px] font-semibold uppercase text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                {(session.full_name || session.email || "G").slice(0, 1)}
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                  {session.full_name || session.email || "Guest Explorer"}
                </p>
                <p className="truncate text-[10px] font-normal text-slate-400">
                  Account &amp; Settings
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title="Sign Out"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Exit</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div
        className={`flex min-w-0 flex-1 flex-col transition-all duration-200 lg:h-full lg:overflow-hidden ${
          isCopilotOpen ? "lg:pr-[29rem]" : ""
        }`}
      >
        {/* Contextual Top Command Bar */}
        <header className="sticky top-0 z-20 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 py-3 backdrop-blur-md sm:px-6 dark:border-slate-800 dark:bg-[#0B0F19]/90">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden dark:hover:bg-slate-800"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-semibold tracking-tight text-slate-950 dark:text-white">
                {activeTab === "settings"
                  ? "Settings"
                  : activeSchema
                    ? activeSchema.name
                    : "Workspace"}
              </h2>
              {activeSchema && activeTab !== "settings" && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Live
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <nav className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-slate-800 dark:bg-slate-900">
              {(
                [
                  { id: "records", label: "Records", icon: <LayoutGrid className="h-3.5 w-3.5" /> },
                  { id: "fields", label: "Fields", icon: <Sliders className="h-3.5 w-3.5" /> },
                  { id: "workflow", label: "Workflow", icon: <GitBranch className="h-3.5 w-3.5" /> },
                  { id: "settings", label: "Settings", icon: <Settings className="h-3.5 w-3.5" /> },
                ] as Array<{ id: TabType; label: string; icon: React.ReactNode }>
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                      active
                        ? "bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-white"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            <button
              type="button"
              onClick={toggleTheme}
              title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => setIsCopilotOpen((o) => !o)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-medium shadow-xs transition-all ${
                isCopilotOpen
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                  : "bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI Assistant</span>
            </button>
          </div>
        </header>

        {/* Active Workspace View */}
        <div
          className={`min-h-0 flex-1 ${
            activeTab === "records" ? "flex flex-col lg:overflow-hidden" : "overflow-y-auto"
          }`}
        >
          <main
            className={`mx-auto w-full max-w-7xl p-4 sm:p-6 ${
              activeTab === "records" ? "flex min-h-0 flex-1 flex-col" : ""
            }`}
          >
            {studioError && (
              <div className="mb-4 shrink-0 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                {studioError}
              </div>
            )}

            {activeTab === "settings" ? (
              <SettingsView
                session={session}
                activeRole={activeRole}
                activeObjectSlug={activeSchema?.slug || "invoice"}
                onProfileUpdated={handleProfileUpdated}
                onWorkspaceRenamed={handleWorkspaceRenamed}
                onToast={pushToast}
              />
            ) : isLoadingSchemas && !activeSchema ? (
              <div className="flex items-center justify-center gap-2 py-24 text-sm text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
                <span>Loading your workspace...</span>
              </div>
            ) : !activeSchema ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center dark:border-slate-800 dark:bg-slate-900/60">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  No custom objects yet
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Create one manually or ask SchemaLoom Assistant to design your first tracker.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2.5">
                  {activeRole === "admin" && (
                    <button
                      type="button"
                      onClick={() => setIsCreateObjectOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <Plus className="h-4 w-4" />
                      <span>New Custom Object</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      openCopilotWithPrompt("Create a Support Ticket object with Priority and Status")
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>Design with AI</span>
                  </button>
                </div>
              </div>
            ) : activeTab === "records" ? (
              <RecordExplorer
                schema={activeSchema}
                role={activeRole}
                availableSchemas={schemas}
                onAskCopilot={(p) => openCopilotWithPrompt(p)}
                onToast={pushToast}
              />
            ) : activeTab === "fields" ? (
              <SchemaEditor
                schema={activeSchema}
                role={activeRole}
                availableSchemas={schemas}
                onSaved={() => loadWorkspaceSchemas()}
                onArchived={async () => {
                  await loadWorkspaceSchemas();
                  setActiveTab("records");
                }}
                onToast={pushToast}
              />
            ) : (
              <WorkflowEditor
                schema={activeSchema}
                role={activeRole}
                isDark={theme === "dark"}
                onSaved={() => loadWorkspaceSchemas()}
              />
            )}
          </main>
        </div>
      </div>

      {/* Create Workspace Modal */}
      {isCreatingWorkspaceOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close workspace dialog"
            className="fixed inset-0 cursor-default bg-slate-950/50 backdrop-blur-[2px]"
            onClick={() => setIsCreatingWorkspaceOpen(false)}
          />
          <form
            onSubmit={handleCreateWorkspace}
            className="relative z-10 w-full max-w-sm space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-[#0D1322]"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Create New Workspace
              </h3>
              <button
                type="button"
                onClick={() => setIsCreatingWorkspaceOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label
                htmlFor="new-workspace-name"
                className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Workspace Name
              </label>
              <input
                id="new-workspace-name"
                type="text"
                required
                minLength={2}
                value={newWorkspaceName}
                onChange={(e) => setNewWorkspaceName(e.target.value)}
                placeholder="e.g. Finance Team, Sandbox"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950/75 dark:text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsCreatingWorkspaceOpen(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSwitchingWorkspace || newWorkspaceName.trim().length < 2}
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Create &amp; Switch
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual New Custom Object Modal */}
      <CreateObjectModal
        isOpen={isCreateObjectOpen}
        onClose={() => setIsCreateObjectOpen(false)}
        existingSchemas={schemas}
        onCreated={async (created) => {
          await loadWorkspaceSchemas();
          setActiveSlug(created.slug);
          setActiveTab("records");
        }}
      />

      {/* Embedded AI Assistant Drawer */}
      <CopilotDrawer
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        role={activeRole}
        tenantSlug={session.tenant.slug}
        userKey={session.email}
        initialPrompt={copilotInitialPrompt}
        onConsumeInitialPrompt={() => setCopilotInitialPrompt(null)}
        onWorkspaceMutated={loadWorkspaceSchemas}
      />

      <ToastBar
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

export default App;
