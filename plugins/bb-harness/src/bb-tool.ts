import {
  defineTool,
  type ConversationId,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, opt, str, unknown } from "@earendil-works/pi-schema";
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

const OWN_METHODS: Readonly<Record<string, string>> = {
  [SELF_METHOD]: `${SELF_METHOD}()\nThis thread's own ids. It takes no args: { method: "${SELF_METHOD}" }.\n\nReturns: { threadId: string; projectId: string | null; }`,
  [HELP_METHOD]: `${HELP_METHOD}(name?)\nWhat a method takes and returns, ${HELP_EXAMPLE}, or the methods of an area, { method: "${HELP_METHOD}", args: "threads" }. Without args it names the areas.\n\nReturns: string`,
};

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

function help(catalog: SdkCatalog, topic: unknown): ToolExecutionResult {
  const told = (text: string): ToolExecutionResult => ({
    output: [{ type: "text", text: cut(text) }],
    structuredOutput: text,
  });
  if (topic === undefined || topic === null) {
    return told(
      `Name a method to get its arguments and what it returns, ${HELP_EXAMPLE}, or an area to get its methods, { method: "${HELP_METHOD}", args: "threads" }. The areas, with how many methods each has: ${listSdkAreas(catalog)}.`,
    );
  }
  if (typeof topic !== "string") {
    return failed(
      `${HELP_METHOD} takes the name of a method or of an area as its args: ${HELP_EXAMPLE}.`,
    );
  }
  const name = topic.trim();
  const own = OWN_METHODS[name];
  if (own !== undefined) {
    return told(own);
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
  const catalog = args.catalog ?? SDK_CATALOG;
  const parameters = obj({ method: str(), args: opt(unknown()) });
  const tool = defineTool<typeof parameters>({
    name: BB_TOOL_NAME,
    description: `Call one method of the bb SDK by name, with the reach of bb's owner: { method: "threads.list", args: { ... } }. ${catalog.methods.length} methods over threads, projects, machines, environments, plugins, skills and settings; { method: "${SELF_METHOD}" } returns this thread's own ids. ${HELP_EXAMPLE} returns the arguments of one method and what it returns, and with the name of an area ("threads") its methods: ask before the first call of a method. The skill "${BB_SKILL_NAME}" lists every name.`,
    parameters,
    callers: ["tools"],
    structuredOutputSchema: unknown(),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      if (input.method === HELP_METHOD) {
        return help(catalog, input.args);
      }
      const ownThreadId = await args.threadOf(api.conversationId);
      const sdk = args.sdk();
      const projectOfOwnThread = async (): Promise<unknown> => {
        const found = toJson(
          await resolve(
            sdk,
            "threads.get",
          )?.({ threadId: ownThreadId, signal: context.abortSignal }),
        );
        return isRecord(found) && isRecord(found.thread)
          ? found.thread.projectId
          : isRecord(found)
            ? found.projectId
            : undefined;
      };
      if (input.method === SELF_METHOD) {
        if (ownThreadId === undefined) {
          return failed("This script's thread is not known to bb.");
        }
        const self = toJson({
          threadId: ownThreadId,
          projectId: (await projectOfOwnThread()) ?? null,
        });
        return {
          output: [{ type: "text", text: shown(self) }],
          structuredOutput: self,
        };
      }
      const method = findSdkMethod(catalog, input.method);
      if (method === undefined) {
        return failed(
          `There is no bb SDK method "${input.method}". The nearest names are: ${suggestSdkMethods(catalog, input.method).join(", ")}. The skill "${BB_SKILL_NAME}" lists every name.`,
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
        projectId: async () => {
          const projectId = await projectOfOwnThread();
          return typeof projectId === "string" ? projectId : undefined;
        },
      });
      const problems = validateSdkCall(catalog, method, given);
      if (problems.length > 0) {
        return failed(
          `The arguments of ${method.name} do not fit:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\nIt is ${describeSdkMethod(catalog, method)}\nThe whole of it: await tools.${BB_TOOL_NAME}({ method: "${HELP_METHOD}", args: "${method.name}" }).`,
        );
      }
      const call = resolve(sdk, method.name);
      if (call === undefined) {
        return failed(
          `${method.name} is in the bb SDK's types but this server does not have it.`,
        );
      }
      try {
        const value = toJson(
          await call(
            ...supplied(method, given, context.abortSignal, ownThreadId),
          ),
        );
        return {
          output: [{ type: "text", text: shown(value) }],
          structuredOutput: value,
        };
      } catch (error) {
        if (context.abortSignal?.aborted === true) {
          throw error;
        }
        return failed(`${method.name} failed: ${errorText(error)}`);
      }
    },
  });
  return {
    tool: tool as ToolRegistration,
    presenter: DEFAULT_TOOL_PRESENTER,
  };
}
