import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  History,
  Loader2,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import {
  api,
  CopilotApprovalPayload,
  CopilotQuota,
  CopilotStreamCallbacks,
  CopilotThreadSummary,
} from "../../api/client";
import { ApprovalPreviewCard } from "./ApprovalPreviewCard";
import { MarkdownMessage } from "./MarkdownMessage";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolStatuses?: { name: string; status: "running" | "done" }[];
  approval?: {
    payload: CopilotApprovalPayload;
    resolvedDecision?: "approve" | "reject";
  };
  error?: string;
}

interface CopilotDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  role: string;
  tenantSlug?: string;
  userKey?: string;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
  onWorkspaceMutated: () => Promise<void> | void;
}

const STARTER_CHIPS = [
  "What can I do in SchemaLoom?",
  "Show me all open invoices",
  "Create a Support Ticket tracker with Priority and Status",
];

function getFriendlyToolLabel(name: string): string {
  switch (name) {
    case "get_tenant_schemas":
      return "Checking custom objects";
    case "query_tenant_records":
      return "Searching workspace entries";
    case "propose_object_schema":
      return "Designing custom object";
    case "create_tenant_records":
      return "Preparing new entries";
    default:
      return name.replace(/_/g, " ");
  }
}

export const CopilotDrawer: React.FC<CopilotDrawerProps> = ({
  isOpen,
  onClose,
  role,
  tenantSlug,
  userKey,
  initialPrompt,
  onConsumeInitialPrompt,
  onWorkspaceMutated,
}) => {
  const storageKey = `schemaloom_thread_${tenantSlug || "default"}_${userKey || "guest"}`;

  const [threadId, setThreadId] = useState<string | null>(() => {
    return localStorage.getItem(storageKey);
  });
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threads, setThreads] = useState<CopilotThreadSummary[]>([]);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [quota, setQuota] = useState<CopilotQuota>({
    limit: 20,
    used: 0,
    remaining: 20,
    reset_in_seconds: 3600,
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isStreaming]);

  const refreshThreadsList = useCallback(async () => {
    try {
      const list = await api.listCopilotThreads();
      setThreads(list);
    } catch {
      // Ignore transient errors listing history
    }
  }, []);

  const loadThread = useCallback(
    async (targetThreadId: string) => {
      setIsLoadingHistory(true);
      try {
        const detail = await api.getCopilotThread(targetThreadId);
        setThreadId(detail.thread_id);
        localStorage.setItem(storageKey, detail.thread_id);
        setMessages(
          (detail.messages || []).map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            toolStatuses: m.toolStatuses,
            approval: m.approval,
          }))
        );
        setIsHistoryOpen(false);
      } catch {
        // Saved thread may have been deleted
        localStorage.removeItem(storageKey);
        setThreadId(null);
        setMessages([]);
      } finally {
        setIsLoadingHistory(false);
      }
    },
    [storageKey]
  );

  // Sync user/workspace changes & restore active saved conversation
  useEffect(() => {
    const savedId = localStorage.getItem(storageKey);
    setThreadId(savedId);
    setMessages([]);
    setIsHistoryOpen(false);

    if (isOpen) {
      void api
        .getCopilotQuota()
        .then((q) => setQuota(q))
        .catch(() => {});
      void refreshThreadsList();
      if (savedId) {
        void loadThread(savedId);
      }
    }
  }, [role, tenantSlug, userKey, storageKey, isOpen, refreshThreadsList, loadThread]);

  useEffect(() => {
    if (isOpen && initialPrompt) {
      setInput(initialPrompt);
      onConsumeInitialPrompt?.();
    }
  }, [isOpen, initialPrompt, onConsumeInitialPrompt]);

  if (!isOpen) return null;

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // Clipboard API may be unavailable
    }
  };

  const buildCallbacks = (assistantId: string): CopilotStreamCallbacks => ({
    onSession: (data) => {
      if (data.thread_id) {
        setThreadId(data.thread_id);
        localStorage.setItem(storageKey, data.thread_id);
      }
      if (data.quota) setQuota(data.quota);
    },
    onToken: (text) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + text } : m))
      );
    },
    onToolStart: (data) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                toolStatuses: [
                  ...(m.toolStatuses || []),
                  { name: data.tool, status: "running" as const },
                ],
              }
            : m
        )
      );
    },
    onToolResult: (data) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                toolStatuses: (m.toolStatuses || []).map((t) =>
                  t.name === data.tool && t.status === "running"
                    ? { ...t, status: "done" as const }
                    : t
                ),
              }
            : m
        )
      );
    },
    onApprovalRequired: (payload) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                approval: { payload },
              }
            : m
        )
      );
    },
    onWorkspaceRefresh: () => {
      void onWorkspaceMutated();
    },
    onError: (msg) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, error: msg } : m))
      );
    },
  });

  const sendPrompt = async (textToSend?: string) => {
    const prompt = (textToSend ?? input).trim();
    if (!prompt || isStreaming) return;

    setInput("");
    setIsHistoryOpen(false);
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: prompt,
    };
    const assistantId = `assistant-${Date.now()}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      toolStatuses: [],
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setIsStreaming(true);

    try {
      await api.streamCopilotChat(prompt, threadId, buildCallbacks(assistantId));
      await refreshThreadsList();
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, error: err?.message || "Assistant request failed. Please try again." }
            : m
        )
      );
    } finally {
      setIsStreaming(false);
    }
  };

  const handleApprovalDecision = async (messageId: string, approved: boolean) => {
    if (isStreaming || !threadId) return;

    const decision: "approve" | "reject" = approved ? "approve" : "reject";
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.approval
          ? { ...m, approval: { ...m.approval, resolvedDecision: decision } }
          : m
      )
    );

    const followUpId = `assistant-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: followUpId, role: "assistant", content: "", toolStatuses: [] },
    ]);
    setIsStreaming(true);

    try {
      await api.streamCopilotResume(
        threadId,
        approved,
        approved ? "" : "Cancelled by user in workspace",
        buildCallbacks(followUpId)
      );
      if (approved) {
        await onWorkspaceMutated();
      }
      await refreshThreadsList();
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === followUpId
            ? { ...m, error: err?.message || "Could not complete action." }
            : m
        )
      );
    } finally {
      setIsStreaming(false);
    }
  };

  const handleNewChat = () => {
    if (isStreaming) return;
    localStorage.removeItem(storageKey);
    setMessages([]);
    setThreadId(null);
    setIsHistoryOpen(false);
  };

  const handleDeleteThread = async (targetId: string) => {
    try {
      await api.deleteCopilotThread(targetId);
      setThreads((prev) => prev.filter((t) => t.thread_id !== targetId));
      if (targetId === threadId) {
        localStorage.removeItem(storageKey);
        setThreadId(null);
        setMessages([]);
      }
    } catch {
      // Ignore transient delete failures
    }
  };

  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-slate-200 bg-white/95 shadow-2xl backdrop-blur-md sm:w-[28rem] lg:w-[29rem] dark:border-slate-800 dark:bg-[#0D1322]/98">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3.5 dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-xs">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              SchemaLoom Assistant
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Saved per user · {quota.remaining}/{quota.limit} left
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setIsHistoryOpen((o) => !o);
              if (!isHistoryOpen) void refreshThreadsList();
            }}
            title="Saved conversations"
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
              isHistoryOpen
                ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
                : "text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>{threads.length}</span>
          </button>
          <button
            type="button"
            onClick={handleNewChat}
            disabled={isStreaming}
            title="Start new conversation"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <MessageSquarePlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close Assistant"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Saved Conversations History Drawer */}
      {isHistoryOpen && (
        <div className="max-h-72 overflow-y-auto border-b border-slate-200 bg-slate-50/90 p-3 dark:border-slate-800 dark:bg-slate-950/80">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Your Conversations
            </span>
            <button
              type="button"
              onClick={handleNewChat}
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
            >
              + New Chat
            </button>
          </div>
          {threads.length === 0 ? (
            <p className="px-1 py-3 text-xs text-slate-500 dark:text-slate-400">
              No saved chats yet. Your messages are saved automatically per account.
            </p>
          ) : (
            <div className="space-y-1.5">
              {threads.map((t) => {
                const active = t.thread_id === threadId;
                return (
                  <div
                    key={t.thread_id}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
                      active
                        ? "border-indigo-300 bg-indigo-50/90 dark:border-indigo-500/40 dark:bg-indigo-500/15"
                        : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900/90"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void loadThread(t.thread_id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="truncate font-semibold text-slate-900 dark:text-white">
                        {t.title}
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {t.message_count} {t.message_count === 1 ? "turn" : "turns"}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteThread(t.thread_id)}
                      aria-label={`Delete conversation ${t.title}`}
                      className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Messages Feed */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {isLoadingHistory ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
            <span>Restoring conversation...</span>
          </div>
        ) : (
          messages.length === 0 && (
            <div className="space-y-4 pt-3">
              <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-4 dark:border-indigo-500/20 dark:bg-indigo-950/30">
                <p className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                  Ready when you are ({role} view)
                </p>
                <p className="mt-1 text-xs leading-relaxed text-indigo-700/90 dark:text-indigo-300/85">
                  Ask me in plain English to explain SchemaLoom, look up entries, add records, or
                  design a brand-new custom object for your team.
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Try asking
                </p>
                <div className="flex flex-col gap-2">
                  {STARTER_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => void sendPrompt(chip)}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 transition-all hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-900 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-950/40 dark:hover:text-white"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )
        )}

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
            >
              {isUser ? (
                <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-indigo-600 px-3.5 py-2.5 text-sm text-white shadow-xs">
                  {msg.content}
                </div>
              ) : (
                <div className="w-full space-y-2">
                  {msg.toolStatuses && msg.toolStatuses.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {msg.toolStatuses.map((t, idx) => (
                        <span
                          key={`${t.name}-${idx}`}
                          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300"
                        >
                          {t.status === "running" ? (
                            <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                          ) : (
                            <Wrench className="h-3 w-3 text-emerald-500" />
                          )}
                          <span>{getFriendlyToolLabel(t.name)}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {msg.content && (
                    <div className="group relative rounded-2xl rounded-tl-sm border border-slate-200 bg-slate-50/80 px-3.5 py-3 dark:border-slate-800 dark:bg-slate-900/90">
                      <MarkdownMessage content={msg.content} />
                      <div className="mt-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg.id, msg.content)}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                          title="Copy reply"
                        >
                          {copiedId === msg.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-500" />
                              <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {msg.approval && (
                    <ApprovalPreviewCard
                      payload={msg.approval.payload}
                      resolvedDecision={msg.approval.resolvedDecision}
                      isBusy={isStreaming}
                      onDecision={(approved) => void handleApprovalDecision(msg.id, approved)}
                    />
                  )}

                  {msg.error && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
                      {msg.error}
                    </div>
                  )}

                  {!msg.content && !msg.error && !msg.approval && isStreaming && (
                    <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                      <span>Thinking...</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div ref={scrollEndRef} />
      </div>

      {/* Input Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt();
        }}
        className="border-t border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/70"
      >
        <div className="flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-1.5 shadow-xs focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:focus-within:border-indigo-400">
          <input
            type="text"
            aria-label="Message SchemaLoom Assistant"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask SchemaLoom Assistant..."
            disabled={isStreaming}
            className="w-full bg-transparent py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={isStreaming || !input.trim()}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-indigo-500 dark:hover:bg-indigo-400"
            title="Send message"
          >
            {isStreaming ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
      </form>
    </aside>
  );
};
