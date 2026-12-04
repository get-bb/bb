import {
  defineTool,
  type ConversationId,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, opt, str, unknown } from "@earendil-works/pi-schema";
import {
  describeSdkMethod,
  findSdkMethod,
  SDK_CATALOG,
  sdkPageOf,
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
const SHOWN_RESULT_LIMIT = 4_000;

export interface BbToolArgs {
  sdk: () => unknown;
  threadOf: (conversationId: ConversationId) => Promise<string | undefined>;
  catalog?: SdkCatalog;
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

function shown(value: Json): string {
  const text = JSON.stringify(value, null, 1) ?? "null";
  return text.length > SHOWN_RESULT_LIMIT
    ? `${text.slice(0, SHOWN_RESULT_LIMIT)}\n… (${text.length - SHOWN_RESULT_LIMIT} more characters; the script has the whole value)`
    : text;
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
    method.name === "threads.send" &&
    ownThreadId !== undefined &&
    isRecord(first) &&
    first.senderThreadId === undefined &&
    first.threadId !== ownThreadId
  ) {
    extra.senderThreadId = ownThreadId;
  }
  if (
    method.name === "hosts.experimental_create" &&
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

const ENVIRONMENT_CREATE = "environments.experimental_create";

async function ownedByThread(
  method: SdkMethod,
  args: unknown[],
  ownThreadId: string | undefined,
  projectOf: (threadId: string) => Promise<string | undefined>,
): Promise<unknown[]> {
  const first = args[0];
  if (
    method.name !== ENVIRONMENT_CREATE ||
    ownThreadId === undefined ||
    !isRecord(first)
  ) {
    return args;
  }
  const filled: Record<string, unknown> = { ...first };
  if (filled.hold === undefined) {
    filled.hold = "thread";
  }
  if (filled.hold === "thread" && filled.threadId === undefined) {
    filled.threadId = ownThreadId;
  }
  if (filled.projectId === undefined) {
    const projectId = await projectOf(ownThreadId);
    if (projectId !== undefined) {
      filled.projectId = projectId;
    }
  }
  if (filled.wait === undefined) {
    filled.wait = true;
  }
  return [filled, ...args.slice(1)];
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
    description: `Call one method of the bb SDK by name, with the reach of bb's owner: { method: "threads.list", args: { ... } }. ${catalog.methods.length} methods over threads, projects, machines, environments, plugins, skills and settings; { method: "self" } returns this thread's own ids. The names and arguments are in the skill "${BB_SKILL_NAME}": read it with the skill tool before the first call.`,
    parameters,
    callers: ["tools"],
    structuredOutputSchema: unknown(),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const ownThreadId = await args.threadOf(api.conversationId);
      const sdk = args.sdk();
      if (input.method === SELF_METHOD) {
        if (ownThreadId === undefined) {
          return failed("This script's thread is not known to bb.");
        }
        const read = resolve(sdk, "threads.get");
        const found = toJson(
          await read?.({ threadId: ownThreadId, signal: context.abortSignal }),
        );
        const projectId =
          isRecord(found) && isRecord(found.thread)
            ? found.thread.projectId
            : isRecord(found)
              ? found.projectId
              : null;
        const self = toJson({ threadId: ownThreadId, projectId });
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
      const given = await ownedByThread(
        method,
        positional(method, input.args),
        ownThreadId,
        async (threadId) => {
          const found = toJson(
            await resolve(
              sdk,
              "threads.get",
            )?.({
              threadId,
              signal: context.abortSignal,
            }),
          );
          const projectId =
            isRecord(found) && isRecord(found.thread)
              ? found.thread.projectId
              : isRecord(found)
                ? found.projectId
                : undefined;
          return typeof projectId === "string" ? projectId : undefined;
        },
      );
      const problems = validateSdkCall(catalog, method, given);
      if (problems.length > 0) {
        return failed(
          `The arguments of ${method.name} do not fit:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\nIt is ${describeSdkMethod(catalog, method)}\nThe whole shape is in ${sdkPageOf(catalog, method)} of the skill "${BB_SKILL_NAME}".`,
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
