// A thread as the page follows one: Do Code's events reduced by Do Code's own reducer, with what
// the page remembers of it (`IdAliases`), and the fixtures the page's tests share.
import type {
  ChatMessage,
  MessagePart,
  PendingRequest,
  ThreadEvent,
  ThreadState,
  ThreadSummary,
} from "@do-code/protocol"

export const T0 = Date.UTC(2026, 9, 13, 12, 0, 0)
export const THREAD = "thr_1"

export function summaryOf(patch: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: THREAD,
    workspaceId: "ws_1",
    title: "A thread",
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "user_1",
    answering: null,
    parentId: null,
    place: null,
    model: "anthropic/claude",
    thinking: "medium",
    interactionMode: "default",
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    unread: false,
    pinnedAt: null,
    ownerId: "user_1",
    settledAt: null,
    settledBy: null,
    autoSettleDisabledAt: null,
    ...patch,
  }
}

export function emptyState(): ThreadState {
  const summary = summaryOf()
  return {
    messages: [],
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {
      id: THREAD,
      workspaceId: "ws_1",
      title: summary.title,
      kind: "chat",
      private: false,
      createdBy: "user_1",
      answering: null,
      parentId: null,
      model: summary.model,
      thinking: "medium",
      interactionMode: "default",
      createdAt: T0,
      plugins: [],
    },
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
  }
}

export const text = (value: string): MessagePart => ({ type: "text", text: value })
export const userMessage = (
  id: string,
  value: string,
  at: number,
  extra: Partial<ChatMessage> = {},
): ThreadEvent => ({
  type: "message",
  message: {
    id: `entry_${id}`,
    clientId: id,
    role: "user",
    parts: [text(value)],
    status: "done",
    createdAt: at,
    ...extra,
  },
})
export const assistant = (
  id: string,
  parts: MessagePart[],
  at: number,
  extra: Partial<ChatMessage> = {},
  replaces?: string,
): ThreadEvent => ({
  type: "message",
  message: { id, role: "assistant", parts, status: "streaming", createdAt: at, ...extra },
  ...(replaces === undefined ? {} : { replaces }),
})
export const request = (
  id: string,
  kind: string,
  at: number,
  extra: Partial<PendingRequest> = {},
): PendingRequest => ({
  id,
  plugin: "core",
  kind,
  title: "Run a command?",
  answer: "approvals.answer",
  createdAt: at,
  actions: [
    { id: "allow", label: "Allow", tone: "primary" },
    { id: "deny", label: "Deny", tone: "danger" },
  ],
  ...extra,
})
