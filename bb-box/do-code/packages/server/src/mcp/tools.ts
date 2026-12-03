import type { Op } from "@do-code/plugin";
import type {
  ChatHistoryPage,
  ChatMessage,
  PendingRequest,
  ThreadState,
  ThreadSummary,
} from "@do-code/protocol";

/**
 * The tools an agent outside Do Code is offered over MCP. They are Do Code's own operations,
 * called as the person who signed the agent in and held to what that sign-in allows, so a tool
 * here can do nothing the app, the REST API or an API token could not.
 *
 * The threads come first: an outside agent starts Do Code's agents, talks to them, waits for
 * them and answers what they ask. Then what Do Code's own agents keep and look up between
 * threads (memory and places, skills, schedules, history, machines), as its operations.
 */

export type ToolContext = {
  /** Call one of the deployment's operations as the signed-in agent. */
  call(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /** What the person let the agent do: `read-only`, or the most permissive mode it may use. */
  access: string;
  /** The deployment's operations, by name: those a tool is built from. */
  ops: ReadonlyMap<string, Op>;
  signal?: AbortSignal;
  /** The clock, for the waits. */
  sleep?(ms: number): Promise<void>;
};

export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

type JsonSchema = Record<string, unknown>;

export type McpTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  /** Whether a read-only sign-in is offered it. */
  writes: boolean;
  /** The operations it calls, all of which a deployment must have for it to be offered. */
  needs: readonly string[];
  run(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult | string>;
};

/** The longest an answer is. An agent asks for less, or for the next page, past this. */
const MAX_TEXT = 60_000;
/** How long one call waits for a thread at most: under what MCP clients give a call. */
const MAX_WAIT_S = 120;
const DEFAULT_WAIT_S = 50;
const POLL_MS = 1_500;

const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

const text = (value: string): ToolResult => ({
  content: [
    { type: "text", text: value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}\n…(cut)` : value },
  ],
});
export const toolError = (value: string): ToolResult => ({
  content: [{ type: "text", text: value }],
  isError: true,
});

const str = (description: string, extra: JsonSchema = {}): JsonSchema => ({
  type: "string",
  description,
  ...extra,
});
const bool = (description: string): JsonSchema => ({ type: "boolean", description });
const num = (description: string, extra: JsonSchema = {}): JsonSchema => ({
  type: "number",
  description,
  ...extra,
});
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  ...(required.length === 0 ? {} : { required }),
  additionalProperties: false,
});

const stringArg = (args: Record<string, unknown>, name: string): string => {
  const value = args[name];
  if (typeof value !== "string" || value.trim() === "")
    throw new ArgumentError(`${name} is required`);
  return value;
};
const optionalString = (args: Record<string, unknown>, name: string): string | undefined =>
  typeof args[name] === "string" && args[name] !== "" ? (args[name] as string) : undefined;

export class ArgumentError extends Error {}

const randomId = (prefix: string) => {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `${prefix}-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

const when = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? "" : new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** One line about a thread, for a list. */
function threadLine(thread: ThreadSummary): string {
  const bits = [
    `${thread.id}`,
    `"${thread.title || "(untitled)"}"`,
    thread.status,
    ...(thread.facts?.pending ? [`waiting on a ${thread.facts.pending.kind}`] : []),
    ...(thread.place ? [`place ${thread.place}`] : []),
    ...(thread.kind !== "chat" ? [thread.kind] : []),
    ...(thread.archivedAt !== null ? ["archived"] : []),
    `updated ${when(thread.updatedAt)}`,
  ];
  return `- ${bits.join(" · ")}`;
}

/** What a thread is doing now, in a few lines. */
function threadHead(thread: ThreadSummary): string {
  const facts = thread.facts;
  const lines = [
    `Thread ${thread.id}: "${thread.title || "(untitled)"}"`,
    `Status: ${thread.status}${facts?.queued ? ` (${facts.queued} queued${facts.queueHeld ? ", held" : ""})` : ""}`,
    `Model: ${thread.model} · thinking ${thread.thinking}${thread.interactionMode === "plan" ? " · planning" : ""}`,
  ];
  if (thread.place) lines.push(`Place: ${thread.place}`);
  if (facts?.lastError) lines.push(`Last error: ${facts.lastError.message}`);
  if (facts?.hasPlan) lines.push("A proposed plan waits to be acted on.");
  for (const pr of facts?.pullRequests ?? []) {
    const fact = pr as { url?: string; state?: string; title?: string };
    if (fact.url) lines.push(`Pull request: ${fact.url}${fact.state ? ` (${fact.state})` : ""}`);
  }
  return lines.join("\n");
}

function requestLines(requests: readonly PendingRequest[]): string {
  if (requests.length === 0) return "";
  const lines = ["Waiting on you (answer with answer_request):"];
  for (const request of requests) {
    lines.push(
      `- request ${request.id}${request.threadId ? ` in thread ${request.threadId}` : ""}: [${request.kind}] ${request.title}`,
    );
    if (request.detail) lines.push(`  ${request.detail.replace(/\n/g, "\n  ")}`);
    if (request.actions?.length) {
      lines.push(
        `  actions: ${request.actions.map((action) => `${action.id} (${action.label})`).join(", ")}`,
      );
    }
  }
  return lines.join("\n");
}

function messageText(message: ChatMessage, withTools: boolean): string {
  const out: string[] = [];
  for (const part of message.parts) {
    if (part.type === "text") out.push(part.text);
    else if (part.type === "notice") out.push(`[${part.kind}] ${part.text}`);
    else if (part.type === "image") out.push("[image]");
    else if (part.type === "tool" && withTools) {
      const args = JSON.stringify(part.args);
      const output = part.output === undefined ? "" : part.output.trim();
      out.push(
        `[tool ${part.name} ${args.length > 300 ? `${args.slice(0, 300)}…` : args} → ${part.status}]${
          output === "" ? "" : `\n${output.length > 800 ? `${output.slice(0, 800)}…` : output}`
        }`,
      );
    } else if (part.type === "row") {
      const row = part as { title?: string; text?: string };
      if (row.title || row.text) out.push(`[${row.title ?? ""}${row.text ? `: ${row.text}` : ""}]`);
    }
  }
  if (message.error) out.push(`[error] ${message.error}`);
  return out.join("\n\n").trim();
}

function transcript(messages: readonly ChatMessage[], withTools: boolean): string {
  return messages
    .map((message) => {
      const body = messageText(message, withTools);
      if (body === "" && message.role === "assistant") return null;
      const who =
        message.role === "user" ? "User" : message.role === "assistant" ? "Agent" : "Notice";
      const status = message.status === "done" ? "" : ` (${message.status})`;
      return `### ${who}${status} · ${when(message.createdAt)} · ${message.id}\n${body}`;
    })
    .filter((entry): entry is string => entry !== null)
    .join("\n\n");
}

/** The agent's last answer: the text of the newest reply. */
function lastReply(messages: readonly ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user") return null;
    if (message.role !== "assistant") continue;
    const body = messageText(message, false);
    if (body !== "") return body;
  }
  return null;
}

const getThread = (context: ToolContext, threadId: string) =>
  context.call("threads.get", { threadId }, context.signal) as Promise<ThreadSummary>;

/** The thread's pending requests, read from its state only when it says it has one. */
async function requestsOf(context: ToolContext, thread: ThreadSummary): Promise<PendingRequest[]> {
  if (thread.facts?.pending === null && thread.status !== "waiting") return [];
  const state = (await context.call(
    "threads.state",
    { threadId: thread.id },
    context.signal,
  )) as ThreadState;
  return state.requests;
}

/**
 * Wait until a thread stops working, or the time is up. A thread that waits on a person, has
 * failed or is at rest has stopped.
 */
async function waitFor(
  context: ToolContext,
  threadId: string,
  seconds: number,
): Promise<{ thread: ThreadSummary; timedOut: boolean }> {
  const sleep =
    context.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const end = Date.now() + Math.min(Math.max(seconds, 0), MAX_WAIT_S) * 1000;
  // A message just sent may not have begun its run yet: a look or two before it has is not an end.
  let thread = await getThread(context, threadId);
  for (;;) {
    if (thread.status !== "working" && !(thread.facts?.queued ?? 0))
      return { thread, timedOut: false };
    if (Date.now() >= end || context.signal?.aborted) return { thread, timedOut: true };
    await sleep(Math.min(POLL_MS, Math.max(0, end - Date.now())));
    thread = await getThread(context, threadId);
  }
}

/** What a wait came to: the thread's state, its last answer and what it waits on. */
async function report(
  context: ToolContext,
  threadId: string,
  seconds: number,
  lead: string,
): Promise<ToolResult> {
  const { thread, timedOut } = await waitFor(context, threadId, seconds);
  const lines = [lead, threadHead(thread)];
  if (timedOut) {
    lines.push(
      `It is still working after ${seconds}s. Call wait_for_thread to keep waiting, or read_thread to see what it has done so far.`,
    );
    return text(lines.join("\n\n"));
  }
  const page = (await context.call(
    "threads.history",
    { threadId, limit: 6 },
    context.signal,
  )) as ChatHistoryPage;
  const reply = lastReply(page.messages);
  lines.push(reply === null ? "It has not answered." : `Its answer:\n\n${reply}`);
  const requests = requestLines(await requestsOf(context, thread));
  if (requests !== "") lines.push(requests);
  return text(lines.join("\n\n"));
}

const THREAD_ID = str("The thread's id, as list_threads or start_thread gave it.");
const WAIT = num(
  `Seconds to wait for the thread to finish before answering (0 to not wait; at most ${MAX_WAIT_S}). It answers as soon as the thread stops working.`,
  { minimum: 0, maximum: MAX_WAIT_S },
);

const threadTools: McpTool[] = [
  {
    name: "list_threads",
    title: "List threads",
    description:
      "List Do Code threads (each is an agent working on something), newest first: your inbox by default, or every thread of the workspace you may read. Shows each thread's id, title, status (idle, working, waiting on a person, error) and place.",
    inputSchema: object({
      scope: str(
        "`inbox` (default): threads you own, watch or wrote in. `workspace`: every thread you may read.",
        {
          enum: ["inbox", "workspace"],
        },
      ),
      archived: bool("List archived threads instead."),
      status: str("Only threads with this status.", {
        enum: ["idle", "working", "waiting", "error"],
      }),
      limit: num("How many at most (default 30).", { minimum: 1, maximum: 200 }),
    }),
    annotations: { readOnlyHint: true },
    writes: false,
    needs: ["threads.list"],
    async run(args, context) {
      const { threads } = (await context.call(
        "threads.list",
        {
          scope: args.scope === "workspace" ? "workspace" : "inbox",
          ...(args.archived === true ? { archived: true } : {}),
        },
        context.signal,
      )) as { threads: ThreadSummary[] };
      const limit = typeof args.limit === "number" ? args.limit : 30;
      const shown = threads
        .filter((thread) => args.status === undefined || thread.status === args.status)
        .slice(0, limit);
      if (shown.length === 0) return "No threads.";
      return `${shown.map(threadLine).join("\n")}${threads.length > shown.length ? `\n(${threads.length - shown.length} more)` : ""}`;
    },
  },
  {
    name: "start_thread",
    title: "Start a thread",
    description:
      "Start a new Do Code thread: an agent of its own, with its own machines and tools, that works on the message you give it. By default this waits up to 50 seconds and returns its answer if it finishes; longer work keeps going, and wait_for_thread or read_thread picks it up later. Write the message so it stands on its own: the new agent knows nothing of your conversation.",
    inputSchema: object(
      {
        message: str("What the thread should do, written to stand on its own."),
        model: str("`provider/model` to run on (see list_models). Default: the workspace's."),
        thinking: str("How much it reasons.", { enum: [...THINKING] }),
        plan: bool("Start it in plan mode: it only reads, and ends with a proposed plan."),
        private: bool("Only you can see it."),
        wait: WAIT,
      },
      ["message"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    writes: true,
    needs: ["threads.create", "threads.get", "threads.history"],
    async run(args, context) {
      const message = stringArg(args, "message");
      const created = (await context.call(
        "threads.create",
        {
          text: message,
          requestId: randomId("mcp"),
          ...(optionalString(args, "model") ? { model: args.model } : {}),
          ...(optionalString(args, "thinking") ? { thinking: args.thinking } : {}),
          ...(args.plan === true ? { interactionMode: "plan" } : {}),
          ...(args.private === true ? { private: true } : {}),
        },
        context.signal,
      )) as ThreadSummary;
      const seconds = typeof args.wait === "number" ? args.wait : DEFAULT_WAIT_S;
      const lead = `Started thread ${created.id}.`;
      if (seconds <= 0) return `${lead}\n\n${threadHead(created)}`;
      return report(context, created.id, seconds, lead);
    },
  },
  {
    name: "send_message",
    title: "Message a thread",
    description:
      "Send a message to a Do Code thread. On a thread at rest it starts a new run; while it works, the message joins the run (`steer`, the default) or waits in its queue (`queue`). By default this waits up to 50 seconds for the thread to finish and returns its answer.",
    inputSchema: object(
      {
        threadId: THREAD_ID,
        message: str("What to say."),
        delivery: str(
          "While the thread works: `steer` joins the run, `queue` waits for it to end. Default `auto`.",
          {
            enum: ["auto", "steer", "queue"],
          },
        ),
        wait: WAIT,
      },
      ["threadId", "message"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    writes: true,
    needs: ["threads.send", "threads.get", "threads.history"],
    async run(args, context) {
      const threadId = stringArg(args, "threadId");
      await context.call(
        "threads.send",
        {
          threadId,
          text: stringArg(args, "message"),
          requestId: randomId("mcp"),
          ...(optionalString(args, "delivery") ? { delivery: args.delivery } : {}),
        },
        context.signal,
      );
      const seconds = typeof args.wait === "number" ? args.wait : DEFAULT_WAIT_S;
      const lead = `Sent to thread ${threadId}.`;
      if (seconds <= 0) return lead;
      return report(context, threadId, seconds, lead);
    },
  },
  {
    name: "wait_for_thread",
    title: "Wait for a thread",
    description:
      "Wait until a Do Code thread stops working (it finished, failed, or waits on a person), then return its latest answer and anything it is waiting on you for.",
    inputSchema: object({ threadId: THREAD_ID, seconds: WAIT }, ["threadId"]),
    annotations: { readOnlyHint: true },
    writes: false,
    needs: ["threads.get", "threads.history"],
    async run(args, context) {
      const seconds = typeof args.seconds === "number" ? args.seconds : DEFAULT_WAIT_S;
      return report(context, stringArg(args, "threadId"), seconds, "");
    },
  },
  {
    name: "read_thread",
    title: "Read a thread",
    description:
      "Read a Do Code thread: what it is doing, what it waits on you for, and its latest messages (newest last). Page back with `before`.",
    inputSchema: object(
      {
        threadId: THREAD_ID,
        limit: num("How many messages (default 10).", { minimum: 1, maximum: 100 }),
        before: str("The `before` this tool gave, for the page before."),
        tools: bool("Show the agent's tool calls and their output too."),
      },
      ["threadId"],
    ),
    annotations: { readOnlyHint: true },
    writes: false,
    needs: ["threads.get", "threads.history"],
    async run(args, context) {
      const threadId = stringArg(args, "threadId");
      const thread = await getThread(context, threadId);
      const page = (await context.call(
        "threads.history",
        {
          threadId,
          limit: typeof args.limit === "number" ? args.limit : 10,
          ...(optionalString(args, "before") ? { before: args.before } : {}),
        },
        context.signal,
      )) as ChatHistoryPage;
      const parts = [threadHead(thread)];
      const requests = requestLines(await requestsOf(context, thread));
      if (requests !== "") parts.push(requests);
      parts.push(transcript(page.messages, args.tools === true) || "No messages.");
      if (page.before !== null)
        parts.push(`Earlier messages: read_thread with before "${page.before}".`);
      return parts.join("\n\n");
    },
  },
  {
    name: "answer_request",
    title: "Answer a thread",
    description:
      "Answer what a Do Code thread waits on you for: approve or refuse something its agent asked to do, or answer its question. read_thread lists the requests with their ids, choices and actions. For an approval, action is `once`, `always` or `deny`. For a question, give the choice's number as action, or your own words as text.",
    inputSchema: object(
      {
        threadId: THREAD_ID,
        requestId: str("The request's id."),
        action: str("The action or choice to pick."),
        text: str("An answer in your own words, where the question takes one."),
      },
      ["threadId", "requestId"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false },
    writes: true,
    needs: ["threads.state"],
    async run(args, context) {
      const threadId = stringArg(args, "threadId");
      const requestId = stringArg(args, "requestId");
      const state = (await context.call(
        "threads.state",
        { threadId },
        context.signal,
      )) as ThreadState;
      const request = state.requests.find((one) => one.id === requestId);
      if (request === undefined)
        return toolError(`Thread ${threadId} waits on no request ${requestId}.`);
      if (request.answer === undefined) {
        return toolError("That request cannot be answered from here. Open the thread in Do Code.");
      }
      const op = context.ops.get(request.answer);
      if (op === undefined || op.internal) {
        return toolError("That request cannot be answered from here. Open the thread in Do Code.");
      }
      const action = optionalString(args, "action");
      const answer = optionalString(args, "text");
      const takes = (field: string) =>
        Object.hasOwn((op.input as { properties?: object }).properties ?? {}, field);
      await context.call(
        request.answer,
        {
          threadId: request.threadId ?? threadId,
          requestId,
          ...(action === undefined ? {} : { action }),
          ...(answer !== undefined && takes("text") ? { text: answer } : {}),
        },
        context.signal,
      );
      return `Answered request ${requestId}.`;
    },
  },
  {
    name: "stop_thread",
    title: "Stop a thread",
    description:
      "Stop the run a Do Code thread is working on. The next queued message then starts, unless holdQueue.",
    inputSchema: object(
      { threadId: THREAD_ID, holdQueue: bool("Hold the queue, so nothing in it starts.") },
      ["threadId"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    writes: true,
    needs: ["threads.stop"],
    async run(args, context) {
      const threadId = stringArg(args, "threadId");
      await context.call(
        "threads.stop",
        { threadId, ...(args.holdQueue === true ? { holdQueue: true } : {}) },
        context.signal,
      );
      return `Stopped thread ${threadId}.`;
    },
  },
  {
    name: "configure_thread",
    title: "Configure a thread",
    description:
      "Change a Do Code thread's model or reasoning level (from its next request), or whether it plans or does (from its next tool call).",
    inputSchema: object(
      {
        threadId: THREAD_ID,
        model: str("`provider/model` (see list_models)."),
        thinking: str("How much it reasons.", { enum: [...THINKING] }),
        plan: bool("true: plan mode, it only reads and proposes a plan. false: back to doing."),
      },
      ["threadId"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    writes: true,
    needs: ["threads.configure"],
    async run(args, context) {
      const threadId = stringArg(args, "threadId");
      await context.call(
        "threads.configure",
        {
          threadId,
          ...(optionalString(args, "model") ? { model: args.model } : {}),
          ...(optionalString(args, "thinking") ? { thinking: args.thinking } : {}),
          ...(typeof args.plan === "boolean"
            ? { interactionMode: args.plan ? "plan" : "default" }
            : {}),
        },
        context.signal,
      );
      return `Changed thread ${threadId}.`;
    },
  },
  {
    name: "rename_thread",
    title: "Rename or archive a thread",
    description:
      "Give a Do Code thread a new title, or archive it (or bring it back from the archive).",
    inputSchema: object(
      {
        threadId: THREAD_ID,
        title: str("The new title."),
        archived: bool("true archives it; false brings it back."),
      },
      ["threadId"],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    writes: true,
    needs: ["threads.update", "threads.archive", "threads.unarchive"],
    async run(args, context) {
      const threadId = stringArg(args, "threadId");
      const done: string[] = [];
      const title = optionalString(args, "title");
      if (title !== undefined) {
        await context.call("threads.update", { threadId, title }, context.signal);
        done.push(`renamed it "${title}"`);
      }
      if (typeof args.archived === "boolean") {
        await context.call(
          args.archived ? "threads.archive" : "threads.unarchive",
          { threadId },
          context.signal,
        );
        done.push(args.archived ? "archived it" : "brought it back");
      }
      return done.length === 0 ? "Nothing to change." : `Thread ${threadId}: ${done.join(", ")}.`;
    },
  },
  {
    name: "list_models",
    title: "List models",
    description: "The models Do Code threads can run on, as `provider/model`, and the default.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
    writes: false,
    needs: ["models.list"],
    async run(_args, context) {
      const found = (await context.call("models.list", {}, context.signal)) as {
        models: { id?: string; value?: string; name?: string; label?: string }[];
        default: string;
      };
      const lines = found.models.map((model) => {
        const id = model.id ?? model.value ?? JSON.stringify(model);
        const name = model.name ?? model.label;
        return `- ${id}${name && name !== id ? ` (${name})` : ""}`;
      });
      return `Default: ${found.default}\n${lines.join("\n")}`;
    },
  },
];

/**
 * What Do Code's own agents keep and look up between threads, offered as the operations they
 * are. The workspace is the one the agent signed in to, so it is never asked for.
 */
const OPERATION_TOOLS: readonly {
  name: string;
  op: string;
  title: string;
  description?: string;
}[] = [
  { name: "search_history", op: "history.search", title: "Search history" },
  {
    name: "thread_resources",
    op: "resources.list",
    title: "A thread's resources",
    description:
      "What a Do Code thread is working on: its machines, worktrees, commands, pull requests.",
  },
  {
    name: "read_memory",
    op: "memory.read",
    title: "Read memory",
    description:
      "What the workspace remembers between threads: its notes (preferences, decisions) and places (where work lives: a machine and a path, or an address to clone).",
  },
  {
    name: "edit_memory_notes",
    op: "memory.editNotes",
    title: "Edit memory notes",
    description:
      "Add, replace or remove one line of the workspace's notes, which every Do Code thread is shown. `match` picks the line for replace and remove.",
  },
  { name: "save_place", op: "memory.setPlace", title: "Save a place" },
  { name: "remove_place", op: "memory.removePlace", title: "Remove a place" },
  { name: "list_skills", op: "skills.list", title: "List skills" },
  { name: "view_skill", op: "skills.get", title: "View a skill" },
  { name: "save_skill", op: "skills.save", title: "Save a skill" },
  { name: "list_schedules", op: "schedules.list", title: "List schedules" },
  { name: "update_schedule", op: "schedules.update", title: "Change a schedule" },
  { name: "remove_schedule", op: "schedules.remove", title: "Remove a schedule" },
  { name: "run_schedule", op: "schedules.run", title: "Run a schedule now" },
  { name: "list_machines", op: "machines.list", title: "List machines" },
];

/** An operation's input as a tool's: its JSON Schema, without the workspace. */
function inputOf(op: Op): JsonSchema {
  const schema = JSON.parse(JSON.stringify(op.input)) as JsonSchema & {
    properties?: Record<string, unknown>;
    required?: string[];
  };
  if (schema.properties !== undefined) delete schema.properties.workspaceId;
  if (schema.required !== undefined) {
    schema.required = schema.required.filter((field) => field !== "workspaceId");
    if (schema.required.length === 0) delete schema.required;
  }
  return { ...schema, type: "object" };
}

function operationTool(entry: (typeof OPERATION_TOOLS)[number], op: Op): McpTool {
  const writes = op.kind === "write";
  return {
    name: entry.name,
    title: entry.title,
    description: entry.description ?? op.description ?? entry.title,
    inputSchema: inputOf(op),
    annotations: writes ? { readOnlyHint: false, destructiveHint: false } : { readOnlyHint: true },
    writes,
    needs: [op.name],
    async run(args, context) {
      const { workspaceId: _ignored, ...input } = args;
      const result = await context.call(op.name, input, context.signal);
      return JSON.stringify(result, null, 2);
    },
  };
}

/** The tools a sign-in is offered: those the deployment can serve and the access allows. */
export function toolsFor(ops: ReadonlyMap<string, Op>, access: string): McpTool[] {
  const usable = (op: Op | undefined): op is Op =>
    op !== undefined && !op.internal && op.allow !== "owner";
  const tools = [
    ...threadTools,
    ...OPERATION_TOOLS.flatMap((entry) => {
      const op = ops.get(entry.op);
      return usable(op) ? [operationTool(entry, op)] : [];
    }),
  ];
  return tools.filter(
    (tool) =>
      tool.needs.every((name) => usable(ops.get(name))) && (access !== "read-only" || !tool.writes),
  );
}

export async function runTool(
  tool: McpTool,
  args: unknown,
  context: ToolContext,
): Promise<ToolResult> {
  const given =
    typeof args === "object" && args !== null && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {};
  const result = await tool.run(given, context);
  return typeof result === "string" ? text(result) : result;
}
