import {
  defineTool,
  type ConversationId,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { z } from "zod";
import {
  describeSdkMethod,
  describeSdkMethodInFull,
  findSdkMethod,
  listSdkAreas,
  listSdkMethods,
  SDK_CATALOG,
  suggestSdkMethods,
  validateSdkCall,
  type SdkCatalog,
  type SdkMethod,
} from "./sdk-catalog.js";
import type { AgentTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

export const BB_TOOL_NAME = "bb";
export const BB_SKILL_NAME = "bb-sdk";
const SELF_METHOD = "self";
const HELP_METHOD = "help";
const SHOWN_RESULT_LIMIT = 4_000;
const SPAWN = "threads.spawn";
const SEND = "threads.send";
const ENVIRONMENT_CREATE = "environments.experimental_create";
const MACHINE_CREATE = "hosts.experimental_create";
const LISTS_NEEDING_LIMIT = ["environments.list", "threads.list"];
const LIST_LIMIT = 100;
const LIST_FILLED_IN = `Left out, \`limit\` is ${LIST_LIMIT}: a list that long may go on, from \`offset: ${LIST_LIMIT}\`.`;
const HELP_EXAMPLE = `{ method: "${HELP_METHOD}", args: "${SPAWN}" }`;
const REVIEW_HELP_EXAMPLE = `{ method: "${HELP_METHOD}", args: "threads.list" }`;

const FILLED_IN: Readonly<Record<string, string>> = {
  [SPAWN]:
    "Left out, `projectId` is this thread's and a text item's `mentions` is []. Left out, `environment` is { type: \"project-default\" } for a thread of this thread's provider, which a thread under this one is unless `providerId` says otherwise; a thread of another provider needs an `environment`.",
  [SEND]:
    'Left out, `mode` is "auto", `senderThreadId` is this thread and a text item\'s `mentions` is []. `prompt: "..."` is taken as an `input` of one text item.',
  [ENVIRONMENT_CREATE]:
    'Left out, `hold` is "thread", `threadId` and `projectId` are this thread\'s and `wait` is true.',
  [MACHINE_CREATE]: "Left out, `ownerThreadId` is this thread.",
  ...Object.fromEntries(
    LISTS_NEEDING_LIMIT.map((name) => [name, LIST_FILLED_IN]),
  ),
};

export interface BbToolArgs {
  sdk: () => unknown;
  threadOf: (conversationId: ConversationId) => Promise<string | undefined>;
  providerId: string;
  catalog?: SdkCatalog;
}

const projectSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .partial({ kind: true, createdAt: true, updatedAt: true });

const threadSummary = z
  .object({
    id: z.string(),
    projectId: z.string(),
    title: z.string().nullable(),
    titleFallback: z.string().nullable(),
    providerId: z.string(),
    sectionId: z.string().nullable(),
    parentThreadId: z.string().nullable(),
    status: z.string(),
    statusChangedAt: z.number(),
    queuedWork: z.string(),
    queuedMessageCount: z.number(),
    hasPendingInteraction: z.boolean(),
    activeBackgroundAgentCount: z.number(),
    activity: z.object({
      activeWorkflowCount: z.number(),
      activeBackgroundAgentCount: z.number(),
      activeBackgroundCommandCount: z.number(),
      activePlanModeCount: z.number(),
    }),
    createdAt: z.number(),
    updatedAt: z.number(),
    archivedAt: z.number().nullable(),
    pinnedAt: z.number().nullable(),
  })
  .partial()
  .required({ id: true });

const searchGroup = z.object({
  total: z.number(),
  totalCapped: z.boolean(),
  results: z.array(z.object({ thread: threadSummary })),
});

interface ScopedRead {
  fields: string[];
  output: z.ZodType;
  returns: string;
}

const SCOPED_READS: Readonly<Record<string, ScopedRead>> = {
  "projects.list": {
    fields: ["includePersonal"],
    output: z.array(projectSummary),
    returns: "Project summaries (id, name, kind, createdAt, updatedAt)[]",
  },
  "projects.get": {
    fields: ["projectId"],
    output: projectSummary,
    returns: "Project summary (id, name, kind, createdAt, updatedAt)",
  },
  "threadSections.list": {
    fields: [],
    output: z.array(z.object({ id: z.string(), name: z.string() })),
    returns: "{ id: string; name: string }[]",
  },
  "threads.list": {
    fields: [
      "archived",
      "hasParent",
      "limit",
      "offset",
      "parentThreadId",
      "projectId",
      "sectionId",
      "threadIds",
      "unsectioned",
    ],
    output: z.array(threadSummary),
    returns:
      "Thread summaries (ids, titles, status, timestamps, activity, queuedWork and hasPendingInteraction)[]",
  },
  "threads.get": {
    fields: ["threadId"],
    output: threadSummary,
    returns:
      "Thread summary (ids, title, status, timestamps, activeBackgroundAgentCount and queuedMessageCount)",
  },
  "threads.search": {
    fields: ["query", "limitPerGroup"],
    output: z.object({ active: searchGroup, archived: searchGroup }),
    returns:
      "active and archived groups, each with total, totalCapped and results: { thread: ThreadSummary }[]",
  },
  "threads.count": {
    fields: [
      "groupBy",
      "includeArchived",
      "parentThreadId",
      "projectId",
      "providerId",
      "status",
    ],
    output: z.object({
      total: z.number(),
      groups: z
        .array(z.object({ key: z.string().nullable(), count: z.number() }))
        .optional(),
    }),
    returns:
      "{ total: number; groups?: { key: string | null; count: number }[] }",
  },
  "threads.listRunning": {
    fields: [],
    output: z.array(z.object({ id: z.string() })),
    returns: "{ id: string }[]",
  },
  "threads.childSummary": {
    fields: ["threadId"],
    output: z.object({
      nonDeletedChildCount: z.number(),
      unarchivedDescendantCount: z.number(),
    }),
    returns:
      "{ nonDeletedChildCount: number; unarchivedDescendantCount: number }",
  },
  "threads.experimental_backgroundTasks.list": {
    fields: ["threadId"],
    output: z.object({
      backgroundTasks: z.array(
        z.object({
          itemId: z.string(),
          taskType: z.string(),
          description: z.string(),
          taskStatus: z.string(),
        }),
      ),
    }),
    returns:
      "{ backgroundTasks: { itemId, taskType, description, taskStatus }[] }",
  },
  "threads.conversationOutline": {
    fields: ["threadId", "role"],
    output: z.object({
      items: z.array(
        z.object({
          messageSeq: z.number(),
          role: z.enum(["user", "assistant"]),
          preview: z.string(),
        }),
      ),
    }),
    returns:
      "{ items: { messageSeq: number; role: 'user' | 'assistant'; preview: string }[] }",
  },
  "threads.output": {
    fields: ["threadId"],
    output: z.object({ output: z.string().nullable() }),
    returns: "{ output: string | null } (latest final answer)",
  },
};

function scopedCatalog(catalog: SdkCatalog): SdkCatalog {
  const methods: SdkMethod[] = [];
  for (const [name, read] of Object.entries(SCOPED_READS)) {
    const method = findSdkMethod(catalog, name);
    const param = method?.params[0];
    if (!method || method.blocked || !param || method.params.length !== 1)
      continue;
    const schema =
      param.schema.kind === "ref"
        ? catalog.types[param.schema.name]
        : param.schema;
    if (schema?.kind !== "object") continue;
    const properties = Object.fromEntries(
      Object.entries(schema.properties).filter(([key]) =>
        read.fields.includes(key),
      ),
    );
    if (Object.keys(properties).length !== read.fields.length) continue;
    if (name === "threads.count") {
      properties.groupBy = {
        optional: true,
        schema: { kind: "enum", values: ["project", "provider"] },
      };
    }
    methods.push({
      ...method,
      params: [{ ...param, schema: { kind: "object", properties } }],
      doc: "",
      returns: read.returns,
    });
  }
  return { methods, types: catalog.types };
}

interface OwnThread {
  threadId: string | undefined;
  providerId: string;
  projectId: () => Promise<string | undefined>;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failed(message: string): ToolExecutionResult {
  return { output: [{ type: "text", text: message }], isError: true };
}

function toJson(value: unknown): Json {
  if (value === undefined) {
    return null;
  }
  return JSON.parse(JSON.stringify(value) ?? "null") as Json;
}

function cut(text: string): string {
  return text.length > SHOWN_RESULT_LIMIT
    ? `${text.slice(0, SHOWN_RESULT_LIMIT)}\n… (${text.length - SHOWN_RESULT_LIMIT} more characters; the script has the whole value)`
    : text;
}

function shown(value: Json): string {
  return cut(JSON.stringify(value, null, 1) ?? "null");
}

function member(target: unknown, name: string): unknown {
  return isRecord(target) ? target[name] : undefined;
}

function resolve(
  sdk: unknown,
  name: string,
): ((...args: unknown[]) => unknown) | undefined {
  const parts = name.split(".");
  let owner: unknown = sdk;
  for (const part of parts.slice(0, -1)) {
    owner = member(owner, part);
  }
  const found = member(owner, parts.at(-1) ?? "");
  return typeof found === "function"
    ? (...args: unknown[]) =>
        (found as (...inner: unknown[]) => unknown).apply(owner, args)
    : undefined;
}

function positional(method: SdkMethod, given: unknown): unknown[] {
  if (given === undefined || given === null) {
    return [];
  }
  return method.params.length > 1 && Array.isArray(given) ? given : [given];
}

function supplied(
  method: SdkMethod,
  args: unknown[],
  signal: AbortSignal | undefined,
  ownThreadId: string | undefined,
): unknown[] {
  const first = args[0];
  const extra: Record<string, unknown> = {};
  if (method.takesSignal && signal !== undefined) {
    extra.signal = signal;
  }
  if (method.name === "plugins.callRpc") {
    extra.outputSchema = { parse: (value: unknown) => value };
  }
  if (
    method.name === SEND &&
    ownThreadId !== undefined &&
    isRecord(first) &&
    first.senderThreadId === undefined &&
    first.threadId !== ownThreadId
  ) {
    extra.senderThreadId = ownThreadId;
  }
  if (
    method.name === MACHINE_CREATE &&
    ownThreadId !== undefined &&
    isRecord(first) &&
    first.ownerThreadId === undefined
  ) {
    extra.ownerThreadId = ownThreadId;
  }

  if (Object.keys(extra).length === 0) {
    return args;
  }
  if (first === undefined) {
    return method.params[0]?.schema.kind === "string" ? args : [extra];
  }
  return isRecord(first) ? [{ ...first, ...extra }, ...args.slice(1)] : args;
}

function withMentions(input: unknown): unknown {
  if (!Array.isArray(input)) {
    return input;
  }
  return input.map((item: unknown) =>
    isRecord(item) && item.type === "text" && item.mentions === undefined
      ? { ...item, mentions: [] }
      : item,
  );
}

async function ownedEnvironment(
  given: Record<string, unknown>,
  ownThreadId: string,
  own: OwnThread,
): Promise<Record<string, unknown>> {
  const filled: Record<string, unknown> = { ...given };
  if (filled.hold === undefined) {
    filled.hold = "thread";
  }
  if (filled.hold === "thread" && filled.threadId === undefined) {
    filled.threadId = ownThreadId;
  }
  if (filled.projectId === undefined) {
    const projectId = await own.projectId();
    if (projectId !== undefined) {
      filled.projectId = projectId;
    }
  }
  if (filled.wait === undefined) {
    filled.wait = true;
  }
  return filled;
}

async function spawned(
  given: Record<string, unknown>,
  own: OwnThread,
): Promise<Record<string, unknown>> {
  const filled: Record<string, unknown> = { ...given };
  if (filled.input !== undefined) {
    filled.input = withMentions(filled.input);
  }
  if (filled.projectId === undefined && own.threadId !== undefined) {
    const projectId = await own.projectId();
    if (projectId !== undefined) {
      filled.projectId = projectId;
    }
  }
  const underThisThread =
    own.threadId !== undefined && filled.parentThreadId === own.threadId;
  const providerId =
    filled.providerId ?? (underThisThread ? own.providerId : undefined);
  if (filled.environment === undefined && providerId === own.providerId) {
    filled.environment = { type: "project-default" };
  }
  return filled;
}

function sent(given: Record<string, unknown>): Record<string, unknown> {
  const { prompt, ...rest } = given;
  const filled: Record<string, unknown> =
    typeof prompt === "string" && given.input === undefined
      ? { ...rest, input: [{ type: "text", text: prompt }] }
      : { ...given };
  if (filled.input !== undefined) {
    filled.input = withMentions(filled.input);
  }
  if (filled.mode === undefined) {
    filled.mode = "auto";
  }
  return filled;
}

async function filledIn(
  method: SdkMethod,
  args: unknown[],
  own: OwnThread,
): Promise<unknown[]> {
  const first = args[0];
  if (!isRecord(first)) {
    return args;
  }
  const rest = args.slice(1);
  switch (method.name) {
    case ENVIRONMENT_CREATE:
      return own.threadId === undefined
        ? args
        : [await ownedEnvironment(first, own.threadId, own), ...rest];
    case SPAWN:
      return [await spawned(first, own), ...rest];
    case SEND:
      return [sent(first), ...rest];
    default:
      return LISTS_NEEDING_LIMIT.includes(method.name) &&
        first.limit === undefined
        ? [{ ...first, limit: LIST_LIMIT }, ...rest]
        : args;
  }
}

function help(
  catalog: SdkCatalog,
  topic: unknown,
  example: string,
): ToolExecutionResult {
  const told = (text: string): ToolExecutionResult => ({
    output: [{ type: "text", text: cut(text) }],
    structuredOutput: text,
  });
  if (topic === undefined || topic === null) {
    return told(
      `Name a method to get its arguments and what it returns, ${example}, or an area to get its methods, { method: "${HELP_METHOD}", args: "threads" }. The areas, with how many methods each has: ${listSdkAreas(catalog)}.`,
    );
  }
  if (typeof topic !== "string") {
    return failed(
      `${HELP_METHOD} takes the name of a method or of an area as its args: ${example}.`,
    );
  }
  const name = topic.trim();
  if (name === SELF_METHOD) {
    return told(
      `${SELF_METHOD}()\nThis thread's own ids. It takes no args: { method: "${SELF_METHOD}" }.\n\nReturns: { threadId: string; projectId: string | null; }`,
    );
  }
  if (name === HELP_METHOD) {
    return told(
      `${HELP_METHOD}(name?)\nWhat a method takes and returns, ${example}, or the methods of an area, { method: "${HELP_METHOD}", args: "threads" }. Without args it names the areas.\n\nReturns: string`,
    );
  }
  const method = findSdkMethod(catalog, name);
  if (method !== undefined) {
    const filled = FILLED_IN[method.name];
    return told(
      filled === undefined
        ? describeSdkMethodInFull(catalog, method)
        : `${describeSdkMethodInFull(catalog, method)}\n\n${filled}`,
    );
  }
  const area = listSdkMethods(catalog, name);
  if (area !== undefined) {
    return told(
      `${area}\nAsk for one of them by its name for the whole of its arguments and what it returns.`,
    );
  }
  return failed(
    `There is no bb SDK method or area "${name}". The nearest names are: ${suggestSdkMethods(catalog, name).join(", ")}. The areas are: ${listSdkAreas(catalog)}.`,
  );
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const code = member(error, "code");
  return typeof code === "string" && !error.message.includes(code)
    ? `${error.message} (${code})`
    : error.message;
}

export function createBbTool(args: BbToolArgs): AgentTool {
  return buildBbTool(args, "owner");
}

export function createScopedBbTool(args: BbToolArgs): AgentTool {
  return buildBbTool(args, "review");
}

function buildBbTool(args: BbToolArgs, access: "owner" | "review"): AgentTool {
  const scoped = access === "review";
  const source = args.catalog ?? SDK_CATALOG;
  const catalog = scoped ? scopedCatalog(source) : source;
  const example = scoped ? REVIEW_HELP_EXAMPLE : HELP_EXAMPLE;
  const parameters = obj({ method: str(), args: opt(unknown()) });
  const tool = defineTool<typeof parameters>({
    name: BB_TOOL_NAME,
    description: scoped
      ? `Read-only review of bb projects, thread sections, threads, agent activity and background tasks. { method: "self" } returns this thread's ids. { method: "help" } lists areas, { method: "help", args: "threads" } lists reads, and ${example} shows arguments and results.`
      : `Call one method of the bb SDK by name, with the reach of bb's owner: { method: "threads.list", args: { ... } }. ${catalog.methods.length} methods over threads, projects, machines, environments, plugins, skills and settings; { method: "${SELF_METHOD}" } returns this thread's own ids. ${example} returns the arguments of one method and what it returns, and with the name of an area ("threads") its methods: ask before the first call of a method. The skill "${BB_SKILL_NAME}" lists every name.`,
    parameters,
    callers: ["tools"],
    structuredOutputSchema: unknown(),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      if (input.method === HELP_METHOD) {
        return help(catalog, input.args, example);
      }
      const ownThreadId = await args.threadOf(api.conversationId);

      let sdk: unknown;
      const projectOfOwnThread = async (): Promise<string | undefined> => {
        const get = resolve((sdk ??= args.sdk()), "threads.get");
        const found = await get?.({
          threadId: ownThreadId,
          signal: context.abortSignal,
        });
        const projectId = member(member(found, "thread") ?? found, "projectId");
        return typeof projectId === "string" ? projectId : undefined;
      };
      if (input.method === SELF_METHOD) {
        if (ownThreadId === undefined) {
          return failed("This script's thread is not known to bb.");
        }
        const projectId = await projectOfOwnThread().catch((error: unknown) => {
          if (!scoped || context.abortSignal?.aborted) throw error;
          return null;
        });
        const self = toJson({
          threadId: ownThreadId,
          projectId: projectId ?? null,
        });
        return {
          output: [{ type: "text", text: shown(self) }],
          structuredOutput: self,
        };
      }
      const method = findSdkMethod(catalog, input.method);
      if (method === undefined) {
        const nearest = suggestSdkMethods(catalog, input.method).join(", ");
        return failed(
          scoped
            ? `No such bb read. The nearest names are: ${nearest}. Use { method: "help" } for areas.`
            : `There is no bb SDK method "${input.method}". The nearest names are: ${nearest}. The skill "${BB_SKILL_NAME}" lists every name.`,
        );
      }
      if (method.blocked !== undefined) {
        return failed(
          `${method.name} cannot be called from a script. ${method.blocked.reason}`,
        );
      }
      const given = await filledIn(method, positional(method, input.args), {
        threadId: ownThreadId,
        providerId: args.providerId,
        projectId: projectOfOwnThread,
      });
      const problems = validateSdkCall(catalog, method, given);
      if (problems.length > 0) {
        return failed(
          `The arguments of ${method.name} do not fit:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\nIt is ${describeSdkMethod(catalog, method)}\nThe whole of it: await tools.${BB_TOOL_NAME}({ method: "${HELP_METHOD}", args: "${method.name}" }).`,
        );
      }
      const first = given[0];
      if (scoped && isRecord(first)) {
        for (const id of [first.threadId, first.projectId]) {
          if (typeof id === "string" && !/^[a-zA-Z0-9_-]+$/u.test(id)) {
            return failed("Expected a bb id, not a path.");
          }
        }
      }
      try {
        const call = resolve(sdk ?? args.sdk(), method.name);
        if (call === undefined) {
          return failed(
            `${method.name} is in the bb SDK's types but this server does not have it.`,
          );
        }
        const result = await call(
          ...supplied(method, given, context.abortSignal, ownThreadId),
        );
        const value = toJson(
          scoped ? SCOPED_READS[method.name].output.parse(result) : result,
        );
        return {
          output: [{ type: "text", text: shown(value) }],
          structuredOutput: value,
        };
      } catch (error) {
        if (context.abortSignal?.aborted === true) {
          throw error;
        }
        return failed(
          scoped
            ? `${method.name} failed.`
            : `${method.name} failed: ${errorText(error)}`,
        );
      }
    },
  });
  return {
    tool: tool as ToolRegistration,
    presenter: DEFAULT_TOOL_PRESENTER,
  };
}
