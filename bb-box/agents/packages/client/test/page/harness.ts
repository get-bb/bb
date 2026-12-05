// A thread as the page follows one: Agents' events reduced by Agents' own reducer, with what
// the page remembers of it (`IdAliases`), and the fixtures the page's tests share.
import { readSse } from "@bb-box/agents-protocol";
import { CallError, sentenceOf } from "../../src/page/calls.ts";
import type { ThreadEvents } from "../../src/page/hub.ts";
import type { Viewer } from "../../src/page/viewer.ts";
import type {
  ChatMessage,
  MessagePart,
  PendingRequest,
  ThreadEvent,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";

export const T0 = Date.UTC(2026, 9, 13, 12, 0, 0);
export const THREAD = "thr_1";

export function summaryOf(patch: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: THREAD,
    title: "A thread",
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "user_1",
    parentId: null,
    place: null,
    model: "anthropic/claude",
    thinking: "medium",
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
  };
}

export function emptyState(): ThreadState {
  const summary = summaryOf();
  return {
    messages: [],
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {
      id: THREAD,
      title: summary.title,
      kind: "chat",
      private: false,
      createdBy: "user_1",
      parentId: null,
      model: summary.model,
      thinking: "medium",
      createdAt: T0,
      plugins: [],
    },
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
  };
}

export const text = (value: string): MessagePart => ({
  type: "text",
  text: value,
});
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
});
export const assistant = (
  id: string,
  parts: MessagePart[],
  at: number,
  extra: Partial<ChatMessage> = {},
  replaces?: string,
): ThreadEvent => ({
  type: "message",
  message: {
    id,
    role: "assistant",
    parts,
    status: "streaming",
    createdAt: at,
    ...extra,
  },
  ...(replaces === undefined ? {} : { replaces }),
});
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
});

/**
 * A test's backend written as a fetch (an operation at `/api/v1/ops/<op>`, a thread's events as
 * a stream at `/api/v1/threads/<id>/events`), as the page now reaches one: a viewer that calls
 * operations by name, and the thread's events from a snapshot on.
 */
export function fromGateway(gateway: {
  user: { id: string };
  call(path: string, init?: RequestInit): Promise<Response>;
}): { viewer: Viewer; threadEvents: ThreadEvents } {
  const viewer = {
    user: gateway.user,
    call: async (op: string, input: unknown) => {
      const response = await gateway.call(
        `/api/v1/ops/${encodeURIComponent(op)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      const body = (await response.json().catch(() => undefined)) as
        | { error?: string }
        | undefined;
      if (!response.ok)
        throw new CallError(
          op,
          response.status,
          sentenceOf(response.status, body?.error),
        );
      return body;
    },
  } as unknown as Viewer;
  const threadEvents: ThreadEvents = async (_viewer, threadId, signal) => {
    const response = await gateway.call(
      `/api/v1/threads/${encodeURIComponent(threadId)}/events`,
      {
        headers: { accept: "text/event-stream" },
        signal,
      },
    );
    if (!response.ok || response.body === null)
      return { status: response.status };
    return readSse<ThreadEvent>(response.body);
  };
  return { viewer, threadEvents };
}
