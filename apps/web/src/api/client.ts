import { ObjectSchema, RecordItem, UserRole, WorkflowTransition } from "@schemaloom/schema-renderer";

const BASE_URL = "/api/v1";

export interface TenantSessionInfo {
  id: string;
  name: string;
  slug: string;
  role: UserRole;
  is_demo?: boolean;
}

export interface AuthSession {
  access_token: string;
  token_type: string;
  expires_in: number;
  tenant: TenantSessionInfo;
  email?: string;
  full_name?: string;
}

export interface UserTenantSummary {
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  role: UserRole;
  is_demo: boolean;
  is_default: boolean;
}

export interface CopilotThreadSummary {
  thread_id: string;
  title: string;
  preview: string;
  message_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface CopilotThreadHistoryMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolStatuses?: { name: string; status: "running" | "done" }[];
  approval?: {
    payload: CopilotApprovalPayload;
  };
}

export interface CopilotThreadDetail {
  thread_id: string;
  title: string;
  updated_at?: string | null;
  messages: CopilotThreadHistoryMessage[];
  is_interrupted: boolean;
}

export interface CopilotQuota {
  limit: number;
  used: number;
  remaining: number;
  reset_in_seconds: number;
  backend?: string;
}

export interface CopilotApprovalPayload {
  tool_call_id: string;
  tool: "propose_object_schema" | "create_tenant_records";
  action: "propose_object_schema" | "create_tenant_records";
  title: string;
  schema?: ObjectSchema;
  unique_keys?: string[];
  compatibility?: {
    is_update: boolean;
    previous_version?: number | null;
    is_compatible: boolean;
    breaking_changes: string[];
  };
  object_type?: string;
  schema_name?: string;
  records?: Record<string, any>[];
}

export interface CopilotMutationEvent {
  type: "schema" | "records";
  object_type: string;
  version?: number;
  created_count?: number;
}

export interface CopilotStreamCallbacks {
  onSession?: (data: {
    thread_id: string;
    tenant_slug: string;
    role: UserRole;
    quota: CopilotQuota;
  }) => void;
  onToken?: (text: string) => void;
  onToolStart?: (data: { tool: string; args: Record<string, any> }) => void;
  onToolResult?: (data: { tool: string; ok: boolean; summary: string }) => void;
  onApprovalRequired?: (payload: CopilotApprovalPayload) => void;
  onWorkspaceRefresh?: (mutation: CopilotMutationEvent) => void;
  onDone?: (data: { status: "completed" | "interrupted"; thread_id: string }) => void;
  onError?: (message: string) => void;
}

export class SchemaLoomApiClient {
  private token: string | null = null;
  private tenantId: string = "default";

  setAuth(token: string | null, tenantId: string = "default") {
    this.token = token;
    this.tenantId = tenantId;
  }

  private getHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...extra,
    };
    if (this.tenantId && this.tenantId !== "default") {
      headers["X-Tenant-Id"] = this.tenantId;
    }
    if (this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async parseError(res: Response, fallback: string): Promise<string> {
    try {
      const data = await res.json();
      return data.detail || fallback;
    } catch {
      return `${fallback} (${res.status})`;
    }
  }

  async login(email: string, password: string): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/token/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Authentication failed"));
    }
    const session: AuthSession = await res.json();
    session.email = session.email || email;
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async register(payload: {
    full_name: string;
    workspace_name: string;
    email: string;
    password: string;
    seed_starter?: boolean;
  }): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/register/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Registration failed"));
    }
    const session: AuthSession = await res.json();
    session.email = session.email || payload.email;
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async refreshToken(): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/refresh/`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Session refresh failed"));
    }
    const session: AuthSession = await res.json();
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async listUserTenants(): Promise<UserTenantSummary[]> {
    const res = await fetch(`${BASE_URL}/auth/tenants/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to load workspaces"));
    }
    const data = await res.json();
    return data.tenants || [];
  }

  async switchTenant(tenantId: string): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/switch-tenant/`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify({ tenant_id: tenantId }),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to switch workspace"));
    }
    const session: AuthSession = await res.json();
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async createWorkspace(name: string, seedStarter: boolean = false): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/workspaces/`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify({ name, seed_starter: seedStarter }),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to create workspace"));
    }
    const session: AuthSession = await res.json();
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async startDemoSandbox(): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/demo-sandbox/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to provision Guest Demo Sandbox"));
    }
    const session: AuthSession = await res.json();
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async switchDemoRole(role: UserRole): Promise<AuthSession> {
    const res = await fetch(`${BASE_URL}/auth/demo-sandbox/switch-role/`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify({ role }),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to switch sandbox role"));
    }
    const session: AuthSession = await res.json();
    this.setAuth(session.access_token, session.tenant.id);
    return session;
  }

  async listSchemas(): Promise<ObjectSchema[]> {
    const res = await fetch(`${BASE_URL}/schemas/types/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to list schemas"));
    }
    const data = await res.json();
    return data.types || [];
  }

  async getSchema(slug: string): Promise<ObjectSchema> {
    const res = await fetch(`${BASE_URL}/schemas/types/${slug}/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to fetch schema"));
    }
    return res.json();
  }

  async saveDraftSchema(schema: Partial<ObjectSchema>): Promise<ObjectSchema> {
    const res = await fetch(`${BASE_URL}/schemas/types/`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify(schema),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to save draft schema"));
    }
    return res.json();
  }

  async publishDraftSchema(slug: string, allowBreaking: boolean = false): Promise<ObjectSchema> {
    const res = await fetch(`${BASE_URL}/schemas/types/${slug}/publish/`, {
      method: "POST",
      headers: this.getHeaders(),
      body: JSON.stringify({ allow_breaking: allowBreaking }),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to publish schema"));
    }
    return res.json();
  }

  async listRecords(
    typeSlug: string,
    cursor?: string
  ): Promise<{ records: RecordItem[]; next_cursor?: string; has_next: boolean }> {
    const url = new URL(`${window.location.origin}${BASE_URL}/o/${typeSlug}/`);
    if (cursor) url.searchParams.set("cursor", cursor);

    const res = await fetch(url.toString(), {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to list records"));
    }
    return res.json();
  }

  async createRecord(
    typeSlug: string,
    data: Record<string, any>,
    idempotencyKey?: string
  ): Promise<RecordItem> {
    const extra: Record<string, string> = {};
    if (idempotencyKey) extra["Idempotency-Key"] = idempotencyKey;

    const res = await fetch(`${BASE_URL}/o/${typeSlug}/`, {
      method: "POST",
      headers: this.getHeaders(extra),
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to create record"));
    }
    return res.json();
  }

  async updateRecord(
    typeSlug: string,
    recordId: string,
    version: number,
    patchData: Record<string, any>
  ): Promise<RecordItem> {
    const res = await fetch(`${BASE_URL}/o/${typeSlug}/${recordId}/`, {
      method: "PATCH",
      headers: this.getHeaders({ "If-Match": `W/"${version}"` }),
      body: JSON.stringify(patchData),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to update record"));
    }
    return res.json();
  }

  async listAvailableTransitions(
    typeSlug: string,
    recordId: string
  ): Promise<WorkflowTransition[]> {
    const res = await fetch(`${BASE_URL}/o/${typeSlug}/${recordId}/transitions/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return data.available_transitions || [];
  }

  async executeTransition(
    typeSlug: string,
    recordId: string,
    transitionName: string
  ): Promise<RecordItem> {
    const res = await fetch(`${BASE_URL}/o/${typeSlug}/${recordId}/transitions/${transitionName}/`, {
      method: "POST",
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to execute transition"));
    }
    return res.json();
  }

  async getCopilotQuota(): Promise<CopilotQuota> {
    const res = await fetch(`${BASE_URL}/copilot/quota/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to fetch Copilot quota"));
    }
    return res.json();
  }

  async listCopilotThreads(): Promise<CopilotThreadSummary[]> {
    const res = await fetch(`${BASE_URL}/copilot/threads/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to load conversation history"));
    }
    const data = await res.json();
    return data.threads || [];
  }

  async getCopilotThread(threadId: string): Promise<CopilotThreadDetail> {
    const res = await fetch(`${BASE_URL}/copilot/threads/${threadId}/`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to load conversation"));
    }
    return res.json();
  }

  async deleteCopilotThread(threadId: string): Promise<void> {
    const res = await fetch(`${BASE_URL}/copilot/threads/${threadId}/`, {
      method: "DELETE",
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to delete conversation"));
    }
  }

  private async consumeSseStream(res: Response, callbacks: CopilotStreamCallbacks): Promise<void> {
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Copilot stream request failed"));
    }
    if (!res.body) {
      throw new Error("Streaming response body is unavailable");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const dispatchBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventName = "message";
      const dataLines: string[] = [];

      for (const line of lines) {
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length === 0) return;

      const parsed = JSON.parse(dataLines.join("\n"));
      switch (eventName) {
        case "session":
          callbacks.onSession?.(parsed);
          break;
        case "token":
          callbacks.onToken?.(parsed.text || "");
          break;
        case "tool_start":
          callbacks.onToolStart?.(parsed);
          break;
        case "tool_result":
          callbacks.onToolResult?.(parsed);
          break;
        case "approval_required":
          callbacks.onApprovalRequired?.(parsed.payload);
          break;
        case "workspace_refresh":
          callbacks.onWorkspaceRefresh?.(parsed.mutation);
          break;
        case "done":
          callbacks.onDone?.(parsed);
          break;
        case "error":
          callbacks.onError?.(parsed.message || "Copilot error");
          break;
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        if (frame.trim()) {
          dispatchBlock(frame);
        }
      }
    }

    if (buffer.trim()) {
      dispatchBlock(buffer);
    }
  }

  async streamCopilotChat(
    message: string,
    threadId: string | null,
    callbacks: CopilotStreamCallbacks
  ): Promise<void> {
    const res = await fetch(`${BASE_URL}/copilot/chat/`, {
      method: "POST",
      headers: this.getHeaders({ Accept: "text/event-stream" }),
      body: JSON.stringify({ message, thread_id: threadId }),
    });
    await this.consumeSseStream(res, callbacks);
  }

  async streamCopilotResume(
    threadId: string,
    approved: boolean,
    feedback: string,
    callbacks: CopilotStreamCallbacks
  ): Promise<void> {
    const res = await fetch(`${BASE_URL}/copilot/threads/${threadId}/resume/`, {
      method: "POST",
      headers: this.getHeaders({ Accept: "text/event-stream" }),
      body: JSON.stringify({ approved, feedback }),
    });
    await this.consumeSseStream(res, callbacks);
  }
  async deleteRecord(typeSlug: string, recordId: string, version: number): Promise<void> {
    const res = await fetch(`${BASE_URL}/o/${typeSlug}/${recordId}/`, {
      method: "DELETE",
      headers: this.getHeaders({ "If-Match": `W/"${version}"` }),
    });
    if (!res.ok) {
      throw new Error(await this.parseError(res, "Failed to delete entry"));
    }
  }
}

export const api = new SchemaLoomApiClient();
