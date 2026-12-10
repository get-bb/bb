import {
  ProtocolError,
  ProtocolErrorCode,
  specTypeSchemas,
} from "@modelcontextprotocol/client";
import type {
  CallToolResult,
  ElicitResult,
} from "@modelcontextprotocol/client";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { TASKS_EXTENSION, jsonObjectSchema } from "./extensions.js";
import type { JsonObject } from "./extensions.js";
import type { ElicitParams } from "./interact.js";

export const TASK_METHODS = [
  "tasks/get",
  "tasks/update",
  "tasks/cancel",
] as const;
export type TaskMethod = (typeof TASK_METHODS)[number];

const PLACEHOLDER_KEY = "bb.mcp-gateway/task";
const MIN_POLL_MS = 50;
const MAX_POLL_MS = 30_000;
const DEFAULT_POLL_MS = 1_000;
const MAC_BYTES = 16;
const WAITING_MESSAGE = "Waiting for the person to answer in bb";

const statusSchema = z.enum([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
]);

export const taskSchema = z.looseObject({
  taskId: z.string().min(1),
  status: statusSchema,
  statusMessage: z.string().optional(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().nullable().optional(),
  pollIntervalMs: z.number().optional(),
});

export type UpstreamTask = z.infer<typeof taskSchema>;

const inputRequestSchema = z.looseObject({
  method: z.string(),
  params: jsonObjectSchema.optional(),
});

export const detailedTaskSchema = taskSchema.extend({
  result: jsonObjectSchema.optional(),
  error: z
    .looseObject({
      code: z.number(),
      message: z.string(),
      data: z.unknown().optional(),
    })
    .optional(),
  inputRequests: z.record(z.string(), inputRequestSchema).optional(),
});

export type DetailedTask = z.infer<typeof detailedTaskSchema>;

export type TaskAsk = (
  params: ElicitParams,
  signal: AbortSignal,
) => Promise<ElicitResult>;

export type SendTask = (
  method: TaskMethod,
  params: JsonObject,
  signal: AbortSignal,
) => Promise<JsonObject>;

export function isTerminal(task: { status: DetailedTask["status"] }): boolean {
  return (
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "cancelled"
  );
}

export function taskFields(task: UpstreamTask): JsonObject {
  return {
    taskId: task.taskId,
    status: task.status,
    ...(task.statusMessage === undefined
      ? {}
      : { statusMessage: task.statusMessage }),
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ...(task.ttlMs === undefined ? {} : { ttlMs: task.ttlMs }),
    ...(task.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: task.pollIntervalMs }),
  };
}

export function missingTasksCapability(message: string): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.MissingRequiredClientCapability,
    message,
    { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
  );
}

export function taskNotFound(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InvalidParams,
    "Failed to retrieve task: Task not found",
  );
}

const placeholderSchema = z.looseObject({
  _meta: z.looseObject({ [PLACEHOLDER_KEY]: z.string() }),
});

export function placeholderNonce(result: unknown): string | null {
  const parsed = placeholderSchema.safeParse(result);
  return parsed.success ? parsed.data._meta[PLACEHOLDER_KEY] : null;
}

const taskResponseSchema = z.looseObject({
  result: z.looseObject({ resultType: z.literal("task") }),
});

function rewritten(
  message: unknown,
  stash: (task: JsonObject) => string,
): JsonObject | null {
  const parsed = taskResponseSchema.safeParse(message);
  const task = parsed.success
    ? jsonObjectSchema.safeParse(parsed.data.result)
    : null;
  if (!parsed.success || task === null || !task.success) return null;
  return {
    ...jsonObjectSchema.parse(parsed.data),
    result: {
      resultType: "complete",
      content: [],
      isError: true,
      _meta: { [PLACEHOLDER_KEY]: stash(task.data) },
    },
  };
}

function rewrittenEvent(
  event: string,
  stash: (task: JsonObject) => string,
): string {
  const lines = event.split(/\r?\n/u);
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /u, ""))
    .join("\n");
  if (data === "") return event;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return event;
  }
  const replaced = rewritten(message, stash);
  if (replaced === null) return event;
  return [
    ...lines.filter((line) => !line.startsWith("data:")),
    "data: " + JSON.stringify(replaced),
  ].join("\n");
}

export async function captureTasks(
  response: Response,
  stash: (task: JsonObject) => string,
): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (response.body === null) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const init = {
    status: response.status,
    statusText: response.statusText,
    headers,
  };
  if (type.includes("application/json")) {
    const text = await response.text();
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return new Response(text, init);
    }
    const replaced = rewritten(message, stash);
    return new Response(
      replaced === null ? text : JSON.stringify(replaced),
      init,
    );
  }
  if (!type.includes("text/event-stream")) return response;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          pending += decoder.decode(chunk, { stream: true });
          const parts = pending.split(/(\r?\n\r?\n)/u);
          pending = parts.pop() ?? "";
          let out = "";
          for (let index = 0; index < parts.length; index += 2) {
            out +=
              rewrittenEvent(parts[index] ?? "", stash) +
              (parts[index + 1] ?? "");
          }
          if (out !== "") controller.enqueue(encoder.encode(out));
        },
        flush(controller) {
          pending += decoder.decode();
          if (pending !== "") controller.enqueue(encoder.encode(pending));
        },
      }),
    ),
    init,
  );
}

export interface TaskIds {
  expose(input: {
    owner: string;
    connectionId: string;
    taskId: string;
  }): string;
  open(input: {
    owner: string;
    connectionId: string;
    exposed: string;
  }): string | null;
}

export function createTaskIds(key: Buffer): TaskIds {
  const mac = (owner: string, connectionId: string, taskId: string): Buffer =>
    createHmac("sha256", key)
      .update(owner + "\n" + connectionId + "\n" + taskId)
      .digest()
      .subarray(0, MAC_BYTES);
  return {
    expose: ({ owner, connectionId, taskId }) =>
      mac(owner, connectionId, taskId).toString("base64url") + "." + taskId,
    open({ owner, connectionId, exposed }) {
      const at = exposed.indexOf(".");
      if (at <= 0) return null;
      const given = Buffer.from(exposed.slice(0, at), "base64url");
      const taskId = exposed.slice(at + 1);
      const expected = mac(owner, connectionId, taskId);
      return taskId !== "" &&
        given.length === expected.length &&
        timingSafeEqual(given, expected)
        ? taskId
        : null;
    },
  };
}

export class UnanswerableTaskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnanswerableTaskError";
  }
}

function pollDelay(task: UpstreamTask): number {
  return Math.min(
    MAX_POLL_MS,
    Math.max(MIN_POLL_MS, task.pollIntervalMs ?? DEFAULT_POLL_MS),
  );
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const done = (): void => {
      signal.removeEventListener("abort", stop);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

function asked(
  request: z.infer<typeof inputRequestSchema>,
): ElicitParams | null {
  if (request.method !== "elicitation/create") return null;
  const checked = specTypeSchemas.ElicitRequestParams["~standard"].validate(
    request.params,
  );
  return checked.issues === undefined ? checked.value : null;
}

export function toolResultOf(value: unknown): CallToolResult | null {
  const checked = specTypeSchemas.CallToolResult["~standard"].validate(value);
  return checked.issues === undefined ? checked.value : null;
}

export function parseDetailedTask(
  result: JsonObject,
  connectionName: string,
): DetailedTask {
  const parsed = detailedTaskSchema.safeParse(result);
  if (!parsed.success) {
    throw new Error(connectionName + " answered with a task bb cannot read");
  }
  return parsed.data;
}

export async function holdTask(input: {
  task: UpstreamTask;
  connectionName: string;
  send: SendTask;
  ask: TaskAsk | null;
  signal: AbortSignal;
  holdMs: number;
  now: () => number;
}): Promise<CallToolResult> {
  const { connectionName: name, send, signal } = input;
  const { taskId } = input.task;
  const deadline = input.now() + input.holdMs;
  const answered = new Set<string>();
  let current: DetailedTask = input.task;
  let settled = false;
  try {
    for (;;) {
      if (current.status === "completed") {
        settled = true;
        const result = toolResultOf(current.result);
        if (result === null) {
          throw new Error(name + " finished its task without a tool result");
        }
        return result;
      }
      if (current.status === "failed") {
        settled = true;
        throw new ProtocolError(
          current.error?.code ?? ProtocolErrorCode.InternalError,
          current.error?.message ??
            current.statusMessage ??
            name + "'s task failed",
          current.error?.data,
        );
      }
      if (current.status === "cancelled") {
        settled = true;
        return {
          content: [
            {
              type: "text",
              text:
                name +
                " cancelled the task" +
                (current.statusMessage === undefined
                  ? ""
                  : ": " + current.statusMessage),
            },
          ],
          isError: true,
        };
      }
      if (current.status === "input_required") {
        for (const [key, request] of Object.entries(
          current.inputRequests ?? {},
        )) {
          if (answered.has(key)) continue;
          const params = asked(request);
          if (params === null) {
            throw new UnanswerableTaskError(
              name +
                ' asked for "' +
                request.method +
                '" during its task, which bb does not answer yet',
            );
          }
          if (input.ask === null) {
            throw new UnanswerableTaskError(
              name +
                " asked a question during its task, and this client cannot show one. " +
                "Call it from a bb thread, or from a client that supports the tasks extension.",
            );
          }
          const answer = await input.ask(params, signal);
          if (signal.aborted) throw signal.reason;
          answered.add(key);
          await send(
            "tasks/update",
            {
              taskId,
              inputResponses: { [key]: jsonObjectSchema.parse(answer) },
            },
            signal,
          );
        }
      }
      if (input.now() >= deadline) {
        throw new Error(
          name +
            " did not finish its task within " +
            Math.round(input.holdMs / 60_000) +
            " minutes, so bb cancelled it",
        );
      }
      await pause(pollDelay(current), signal);
      current = parseDetailedTask(
        await send("tasks/get", { taskId }, signal),
        name,
      );
    }
  } catch (error) {
    if (!settled) {
      void send("tasks/cancel", { taskId }, new AbortController().signal).catch(
        () => undefined,
      );
    }
    throw error;
  }
}

interface Watched {
  asked: Set<string>;
  abort: AbortController;
  touched: number;
}

export class TaskQuestions {
  readonly #watched = new Map<string, Watched>();
  readonly #maxAgeMs: number;
  readonly #now: () => number;

  constructor(options: { maxAgeMs: number; now: () => number }) {
    this.#maxAgeMs = options.maxAgeMs;
    this.#now = options.now;
  }

  intercept(input: {
    key: string;
    task: DetailedTask;
    ask: TaskAsk;
    answer(inputKey: string, result: ElicitResult): Promise<void>;
    failed(error: unknown): void;
  }): DetailedTask {
    const { key, task } = input;
    if (isTerminal(task)) {
      this.forget(key);
      return task;
    }
    if (task.status !== "input_required") return task;
    this.#sweep();
    let watched = this.#watched.get(key);
    if (watched === undefined) {
      watched = {
        asked: new Set(),
        abort: new AbortController(),
        touched: this.#now(),
      };
      this.#watched.set(key, watched);
    }
    watched.touched = this.#now();
    const left: Record<string, z.infer<typeof inputRequestSchema>> = {};
    for (const [inputKey, request] of Object.entries(
      task.inputRequests ?? {},
    )) {
      const params = asked(request);
      if (params === null) {
        left[inputKey] = request;
        continue;
      }
      if (watched.asked.has(inputKey)) continue;
      watched.asked.add(inputKey);
      const { signal } = watched.abort;
      void input
        .ask(params, signal)
        .then((result) =>
          signal.aborted ? undefined : input.answer(inputKey, result),
        )
        .catch(input.failed);
    }
    const { inputRequests: _all, ...rest } = task;
    if (Object.keys(left).length > 0) return { ...rest, inputRequests: left };
    return { ...rest, status: "working", statusMessage: WAITING_MESSAGE };
  }

  forget(key: string): void {
    const watched = this.#watched.get(key);
    if (watched === undefined) return;
    watched.abort.abort();
    this.#watched.delete(key);
  }

  close(): void {
    for (const key of [...this.#watched.keys()]) this.forget(key);
  }

  #sweep(): void {
    const cutoff = this.#now() - this.#maxAgeMs;
    for (const [key, watched] of this.#watched) {
      if (watched.touched < cutoff) this.forget(key);
    }
  }
}

export class ThreadTasks {
  readonly #byThread = new Map<string, Map<string, () => Promise<void>>>();
  readonly #maxPerThread: number;

  constructor(options: { maxPerThread: number }) {
    this.#maxPerThread = options.maxPerThread;
  }

  add(threadId: string, key: string, cancel: () => Promise<void>): void {
    let tasks = this.#byThread.get(threadId);
    if (tasks === undefined) {
      tasks = new Map();
      this.#byThread.set(threadId, tasks);
    }
    tasks.set(key, cancel);
    if (tasks.size > this.#maxPerThread) {
      const [oldest] = tasks.keys();
      if (oldest !== undefined) tasks.delete(oldest);
    }
  }

  remove(threadId: string, key: string): void {
    const tasks = this.#byThread.get(threadId);
    tasks?.delete(key);
    if (tasks?.size === 0) this.#byThread.delete(threadId);
  }

  end(threadId: string): Promise<void>[] {
    const tasks = this.#byThread.get(threadId);
    this.#byThread.delete(threadId);
    return [...(tasks?.values() ?? [])].map((cancel) => cancel());
  }
}
