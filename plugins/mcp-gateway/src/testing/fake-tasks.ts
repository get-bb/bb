import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  ElicitRequest,
  ElicitResult,
  Server,
} from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

type Status =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

interface Stored {
  taskId: string;
  status: Status;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  result?: CallToolResult;
  error?: { code: number; message: string };
  inputRequests: Map<string, { method: string; params: unknown }>;
  answers: Map<string, (answer: ElicitResult) => void>;
  abort: AbortController;
}

export interface TaskContext {
  readonly signal: AbortSignal;
  elicit(key: string, params: ElicitRequest["params"]): Promise<ElicitResult>;
  sleep(ms: number): Promise<void>;
}

export interface FakeTaskStore {
  create(run: (task: TaskContext) => Promise<CallToolResult>): CallToolResult;
  register(server: Server): void;
  readonly gets: string[];
  readonly updates: { taskId: string; inputResponses: unknown }[];
  readonly cancels: string[];
  readonly tasks: ReadonlyMap<string, { status: Status }>;
}

const clientCapabilitiesSchema = z.looseObject({
  "io.modelcontextprotocol/clientCapabilities": z
    .looseObject({
      extensions: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

export function declaresTasks(envelope: unknown): boolean {
  const parsed = clientCapabilitiesSchema.safeParse(envelope);
  return (
    parsed.success &&
    parsed.data["io.modelcontextprotocol/clientCapabilities"]?.extensions?.[
      TASKS_EXTENSION_ID
    ] !== undefined
  );
}

export function tasksRequired(): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.MissingRequiredClientCapability,
    "Missing required client capability",
    {
      requiredCapabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } },
    },
  );
}

const elicitAnswerSchema = z.looseObject({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    )
    .optional(),
});

export function createFakeTaskStore(
  options: { pollIntervalMs?: number; ttlMs?: number | null } = {},
): FakeTaskStore {
  const pollIntervalMs = options.pollIntervalMs ?? 20;
  const ttlMs = options.ttlMs === undefined ? 60_000 : options.ttlMs;
  const tasks = new Map<string, Stored>();
  const gets: string[] = [];
  const updates: FakeTaskStore["updates"] = [];
  const cancels: string[] = [];

  const touch = (task: Stored, status: Status): void => {
    task.status = status;
    task.lastUpdatedAt = new Date().toISOString();
  };
  const terminal = (task: Stored): boolean =>
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "cancelled";

  const shape = (task: Stored): Record<string, unknown> => ({
    taskId: task.taskId,
    status: task.status,
    ...(task.statusMessage === undefined
      ? {}
      : { statusMessage: task.statusMessage }),
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ttlMs,
    pollIntervalMs,
  });

  const detailed = (task: Stored): Record<string, unknown> => ({
    ...shape(task),
    ...(task.status === "completed" && task.result !== undefined
      ? { result: task.result }
      : {}),
    ...(task.status === "failed" && task.error !== undefined
      ? { error: task.error }
      : {}),
    ...(task.status === "input_required"
      ? { inputRequests: Object.fromEntries(task.inputRequests) }
      : {}),
  });

  const find = (taskId: string): Stored => {
    const task = tasks.get(taskId);
    if (task === undefined) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "Failed to retrieve task: Task not found",
      );
    }
    return task;
  };

  const requireDeclared = (envelope: unknown): void => {
    if (!declaresTasks(envelope)) throw tasksRequired();
  };

  return {
    gets,
    updates,
    cancels,
    tasks,
    create(run) {
      const now = new Date().toISOString();
      const task: Stored = {
        taskId: randomUUID(),
        status: "working",
        createdAt: now,
        lastUpdatedAt: now,
        inputRequests: new Map(),
        answers: new Map(),
        abort: new AbortController(),
      };
      tasks.set(task.taskId, task);
      const cancelled = (): Error => new Error("cancelled");
      const context: TaskContext = {
        signal: task.abort.signal,
        elicit: (key, params) =>
          new Promise<ElicitResult>((resolve, reject) => {
            task.inputRequests.set(key, {
              method: "elicitation/create",
              params,
            });
            task.answers.set(key, resolve);
            touch(task, "input_required");
            task.abort.signal.addEventListener(
              "abort",
              () => reject(cancelled()),
              { once: true },
            );
          }),
        sleep: (ms) =>
          new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, ms);
            task.abort.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(cancelled());
              },
              { once: true },
            );
          }),
      };
      void run(context).then(
        (result) => {
          if (terminal(task)) return;
          task.result = result;
          touch(task, "completed");
        },
        (error: unknown) => {
          if (terminal(task)) return;
          task.error =
            error instanceof ProtocolError
              ? { code: error.code, message: error.message }
              : {
                  code: ProtocolErrorCode.InternalError,
                  message: error instanceof Error ? error.message : "failed",
                };
          task.statusMessage = task.error.message;
          touch(task, "failed");
        },
      );
      return { resultType: "task", content: [], ...shape(task) };
    },
    register(server) {
      server.setRequestHandler(
        "tasks/get",
        { params: z.looseObject({ taskId: z.string() }) },
        ({ taskId }, context) => {
          requireDeclared(context.mcpReq.envelope);
          gets.push(taskId);
          return detailed(find(taskId));
        },
      );
      server.setRequestHandler(
        "tasks/update",
        { params: z.looseObject({ taskId: z.string() }) },
        ({ taskId }, context) => {
          requireDeclared(context.mcpReq.envelope);
          const inputResponses = context.mcpReq.inputResponses ?? {};
          updates.push({ taskId, inputResponses });
          const task = find(taskId);
          for (const [key, value] of Object.entries(inputResponses)) {
            const answer = task.answers.get(key);
            const parsed = elicitAnswerSchema.safeParse(value);
            if (answer === undefined || !parsed.success) continue;
            task.answers.delete(key);
            task.inputRequests.delete(key);
            answer(parsed.data);
          }
          if (task.status === "input_required" && task.inputRequests.size === 0)
            touch(task, "working");
          return {};
        },
      );
      server.setRequestHandler(
        "tasks/cancel",
        { params: z.looseObject({ taskId: z.string() }) },
        ({ taskId }, context) => {
          requireDeclared(context.mcpReq.envelope);
          cancels.push(taskId);
          const task = find(taskId);
          if (!terminal(task)) {
            touch(task, "cancelled");
            task.abort.abort();
          }
          return {};
        },
      );
    },
  };
}
