import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { DEFAULT_TOOL_PRESENTER, type ToolPresenter } from "./translate.js";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CodemodeSandbox,
  loadQuickJSWasm,
  type CodemodeJsonSchema,
} from "@earendil-works/pi-codemode";
import {
  codemodeSection as renderCodemodeSection,
  offeredToolsLine,
} from "@earendil-works/pi-codemode/discovery";
import {
  CODEMODE_OPTIONS_PREFIX,
  parseCodemodeSource,
} from "@earendil-works/pi-codemode/source";
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  section,
  type AgentChange,
  type ConversationId,
  type Extension,
  type HookRegistration,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolNamespace,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
  namespacesOf,
} from "@earendil-works/pi-durable/codemode";
import { int, nullable, obj, opt, str } from "@earendil-works/pi-schema";
import { withScriptPictures } from "./read-pictures.js";
import {
  NOTICE_PREFIX,
  scriptCallKey,
  scriptRunHooks,
  YIELD_AFTER_MAX_MS,
  YIELD_AFTER_MS,
  type ScriptJobs,
  type ScriptLimit,
} from "./script-jobs.js";
import {
  savedOutputIdOf,
  SCRIPT_OUTPUT_TOOL_NAME,
  type ScriptOutputs,
} from "./script-outputs.js";

export const CODE_MODES = ["code-only", "both", "direct"] as const;
export type CodeMode = (typeof CODE_MODES)[number];
export const DEFAULT_CODE_MODE: CodeMode = "code-only";

export const SCRIPT_TIMEOUT_MS = 15 * 60_000;
export const SCRIPT_TIMEOUT_MAX_MS = 60 * 60_000;
export const JOB_TIMEOUT_MS = 60 * 60_000;
export const JOB_TIMEOUT_MAX_MS = 4 * 60 * 60_000;
export const SCRIPT_WORKERS = 64;
export const SCRIPT_MEMORY_BYTES = 256 * 1024 * 1024;
export const SCRIPT_OUTPUT_TOKENS = 16_000;
export const MORE_OUTPUT_LINE = `// @options: {"max_output_tokens": 30000}`;
export const WORKER_FILE_NAME = "codemode-worker.js";
export const WASM_FILE_NAME = "quickjs.wasm";

const ENDED_SCRIPTS_KEPT = 500;

export const codeModeSettings = {
  toolMode: {
    type: "select" as const,
    label: "How the agent calls tools",
    description:
      "Code mode only: the agent writes scripts that call the tools. Both: it can also call each tool directly. Direct only: no scripts. A change applies from the next message of a thread.",
    options: [...CODE_MODES],
    optionLabels: {
      "code-only": "Code mode only",
      both: "Code mode and direct tools",
      direct: "Direct tools only",
    },
    default: DEFAULT_CODE_MODE,
    live: true,
  },
  scriptWorkers: {
    type: "number" as const,
    label: "Scripts running at once",
    description:
      "The most scripts this bb server runs at the same time, over all threads, background scripts included. Each is a worker thread with its own JavaScript engine. A script started past the limit is refused.",
    default: SCRIPT_WORKERS,
    live: true,
  },
};

export function toCodeMode(value: unknown): CodeMode {
  return CODE_MODES.find((mode) => mode === value) ?? DEFAULT_CODE_MODE;
}

export interface ScriptLedger {
  ended(conversationId: ConversationId, callId: string): void;
  hasEnded(conversationId: ConversationId, callId: string): boolean;
}

export function createScriptLedger(): ScriptLedger {
  const ended = new Set<string>();
  return {
    ended(conversationId, callId) {
      ended.add(scriptCallKey(conversationId, callId));
      if (ended.size > ENDED_SCRIPTS_KEPT) {
        const oldest = ended.values().next();
        if (oldest.done !== true) {
          ended.delete(oldest.value);
        }
      }
    },
    hasEnded: (conversationId, callId) =>
      ended.has(scriptCallKey(conversationId, callId)),
  };
}

interface SandboxAssets {
  workerUrl?: URL;
  wasm?: ReturnType<typeof loadQuickJSWasm>;
}

export function sandboxAssets(directory: string): SandboxAssets {
  const worker = join(directory, WORKER_FILE_NAME);
  const wasm = join(directory, WASM_FILE_NAME);
  if (!existsSync(worker) || !existsSync(wasm)) {
    return {};
  }
  return { workerUrl: pathToFileURL(worker), wasm: loadQuickJSWasm(wasm) };
}

export const SCRIPT_LIMITS: Record<
  ScriptLimit,
  { defaultMs: number; maxMs: number }
> = {
  call: { defaultMs: SCRIPT_TIMEOUT_MS, maxMs: SCRIPT_TIMEOUT_MAX_MS },
  job: { defaultMs: JOB_TIMEOUT_MS, maxMs: JOB_TIMEOUT_MAX_MS },
};

export function scriptTimeoutMs(
  startedAt: number,
  requestedMs: number | undefined,
  now: number,
  limit: ScriptLimit = "call",
): number {
  const elapsed = Math.max(0, now - startedAt);
  const { defaultMs, maxMs } = SCRIPT_LIMITS[limit];
  const left =
    requestedMs === undefined
      ? defaultMs - elapsed
      : Math.min(requestedMs, maxMs - elapsed);
  return Math.max(1, left);
}

const OPTIONS_LINE = "// @options:";
const OUTPUT_OPTION = "max_output_tokens";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface LimitedSource {
  code: string;
  lineAdded: boolean;
}

export function withOutputLimit(code: string): LimitedSource {
  const same = { code, lineAdded: false };
  const end = code.indexOf("\n");
  const first = end === -1 ? code : code.slice(0, end);
  const line = first.trim();
  const limit = { [OUTPUT_OPTION]: SCRIPT_OUTPUT_TOKENS };
  if (!line.startsWith(OPTIONS_LINE)) {
    const refused =
      code.trim().length === 0 ||
      code
        .slice(first.length)
        .split("\n")
        .some((later) => later.trimStart().startsWith(OPTIONS_LINE));
    return refused
      ? same
      : {
          code: `${OPTIONS_LINE} ${JSON.stringify(limit)}\n${code}`,
          lineAdded: true,
        };
  }
  let options: unknown;
  try {
    options = JSON.parse(line.slice(OPTIONS_LINE.length));
  } catch {
    return same;
  }
  if (!isRecord(options) || options[OUTPUT_OPTION] !== undefined) {
    return same;
  }
  return {
    code: `${OPTIONS_LINE} ${JSON.stringify({ ...options, ...limit })}${code.slice(first.length)}`,
    lineAdded: false,
  };
}

const lineAdded = new AsyncLocalStorage<boolean>();

export interface WorkerCount {
  running: number;
  most: number;
  cap: number;
}

export function workersFullText(cap: number): string {
  return `${cap} scripts are already running on this bb server, which is as many as it runs at once. Wait for one to end (jobs_list shows this thread's), or stop one with jobs_stop.`;
}

class LimitedSandbox extends CodemodeSandbox {
  override start(
    ...[code, options]: Parameters<CodemodeSandbox["start"]>
  ): ReturnType<CodemodeSandbox["start"]> {
    const own = lineAdded.getStore() === true ? code.replace(/^\n/u, "") : code;
    const hooks = scriptRunHooks.getStore();
    const timeoutMs = scriptTimeoutMs(
      options.startedAt,
      options.timeoutMs,
      Date.now(),
      hooks?.limit,
    );
    hooks?.onDeadline(Date.now() + timeoutMs);
    const run = super.start(own, {
      ...options,
      timeoutMs,
      ...(hooks === undefined
        ? {}
        : {
            pendingStore: hooks.pendingStore,
            onOutput: hooks.onOutput,
            onSignal: hooks.onSignal,
          }),
    });
    if (hooks === undefined) {
      return run;
    }
    const result = run.result.then(async (ended) => {
      if (ended.ok) {
        await hooks
          .onStore(options.store ?? {}, ended.storeWrites)
          .catch(() => undefined);
      }
      return ended;
    });
    return {
      result,
      get finished() {
        return run.finished;
      },
      deliver: (...delivered) => {
        run.deliver(...delivered);
      },
    };
  }
}

function minutes(ms: number): string {
  return `${Math.round(ms / 60_000)} minutes`;
}

function hours(ms: number): string {
  const count = ms / 3_600_000;
  return `${count} ${count === 1 ? "hour" : "hours"}`;
}

const TIMED_OUT = "Script timed out:";
export const TIMEOUT_ADVICE = `A script that waits for its result (yield_after_ms: null) is stopped after ${minutes(SCRIPT_TIMEOUT_MS)} unless its first line asks for another limit, at most ${minutes(SCRIPT_TIMEOUT_MAX_MS)}: // @options: {"timeout_ms": 1800000}. The time counts from when the script started, also while the server was restarting. A command the script was still waiting for was stopped on its machine. Do the work in shorter scripts, ask for a longer limit, or let the script go to the background, where it may run for ${hours(JOB_TIMEOUT_MS)}.`;
export const JOB_TIMEOUT_ADVICE = `A script is stopped after ${hours(JOB_TIMEOUT_MS)} unless its first line asks for another limit, at most ${hours(JOB_TIMEOUT_MAX_MS)}: // @options: {"timeout_ms": 7200000}. The time counts from when the script started, also while the server was restarting. A command the script was still waiting for was stopped on its machine. Do the work in shorter scripts, or ask for a longer limit.`;

export function isTimedOut(result: ToolExecutionResult): boolean {
  return (
    result.isError === true &&
    (result.output ?? []).some(
      (block) => block.type === "text" && block.text.includes(TIMED_OUT),
    )
  );
}

const CUT = "Warning: truncated output (original token count:";
const NOT_KEPT = "\n\n[Could not save the full output:";
const SAVED_PREFIX = "\n\n[Full output: ";
const SAVED_SUFFIX = " (read with offset/limit)]";
export const CUT_ADVICE = `[The rest is not kept. Run it again printing less (\`head\`, \`sed -n\`, \`grep\`, \`.slice()\`), or raise the limit on the script's first line: \`${MORE_OUTPUT_LINE}\`.]`;

export function savedOutputAdvice(id: string): string {
  return `[The full output is kept as ${id}. Read pages or search it with \`${SCRIPT_OUTPUT_TOOL_NAME}({ id: "${id}", offset, max_bytes, grep })\` instead of running the script again, or raise the limit on the script's first line: \`${MORE_OUTPUT_LINE}\`.]`;
}

function withCutAdvice(text: string): string {
  if (!text.startsWith(CUT)) {
    return text;
  }
  const savedAt = text.lastIndexOf(SAVED_PREFIX);
  if (savedAt !== -1) {
    const start = savedAt + SAVED_PREFIX.length;
    const end = text.indexOf("\n", start);
    const tail = end === -1 ? text.slice(start) : text.slice(start, end);
    if (tail.endsWith(SAVED_SUFFIX)) {
      const id = savedOutputIdOf(tail.slice(0, -SAVED_SUFFIX.length));
      if (id !== undefined) {
        return `${text.slice(0, savedAt)}\n\n${savedOutputAdvice(id)}${end === -1 ? "" : text.slice(end)}`;
      }
    }
  }
  const at = text.lastIndexOf(NOT_KEPT);
  if (at === -1) {
    return text;
  }
  const end = text.indexOf("\n", at + NOT_KEPT.length);
  return `${text.slice(0, at)}\n\n${CUT_ADVICE}${end === -1 ? "" : text.slice(end)}`;
}

const UNDEFINED_NAME =
  /^Script error:\nReferenceError: '?([\w$]+)'? is not defined/mu;

export function startsEmptyAdvice(name: string): string {
  return `Each script starts from nothing: if \`${name}\` was declared in an earlier script, it is gone. Declare it again in this script, or keep JSON values with \`store(key, value)\` and \`load(key)\`.`;
}

function failureAdvice(limit: ScriptLimit, said: string): string | undefined {
  if (said.includes(TIMED_OUT)) {
    return limit === "job" ? JOB_TIMEOUT_ADVICE : TIMEOUT_ADVICE;
  }
  const name = UNDEFINED_NAME.exec(said)?.[1];
  return name === undefined ? undefined : startsEmptyAdvice(name);
}

export function explainResult(
  result: ToolExecutionResult,
  limit: ScriptLimit = "call",
): ToolExecutionResult {
  if (result.output === undefined) {
    return result;
  }
  let cut = false;
  const output = result.output.map((block) => {
    const text = block.type === "text" ? withCutAdvice(block.text) : undefined;
    if (block.type !== "text" || text === block.text || text === undefined) {
      return block;
    }
    cut = true;
    return { ...block, text };
  });
  const advice =
    result.isError === true
      ? failureAdvice(
          limit,
          output
            .map((block) => (block.type === "text" ? block.text : ""))
            .join("\n"),
        )
      : undefined;
  if (!cut && advice === undefined) {
    return result;
  }
  return {
    ...result,
    output:
      advice === undefined
        ? output
        : [...output, { type: "text", text: `\n\n${advice}` }],
  };
}

export interface CodeModeArgs {
  hooks: readonly HookRegistration[];
  scripts: ScriptLedger;
  jobs?: ScriptJobs;
  outputs?: ScriptOutputs;
  maxWorkers?(): number;
  workers?: ScriptWorkers;
  check?(conversationId: ConversationId): Promise<void>;
}

export interface CodeModeParts {
  extensions: readonly Extension[];
  agentChange(
    mode: CodeMode,
    toolExtensions: readonly Extension[],
  ): AgentChange;
  workers(): WorkerCount;
  close(): Promise<void>;
}

export const SCRIPT_TOOL_NAME = CODEMODE_TOOL_NAME;

export const SCRIPT_DESCRIPTION_ARGUMENT = "description";
export const SCRIPT_YIELD_ARGUMENT = "yield_after_ms";
export const SCRIPT_DESCRIPTION_MAX_CHARS = 80;
export const CODEMODE_BUILTINS_SECTION_KEY = "codemode";
export const CODEMODE_NAMESPACES_SECTION_KEY = "codemode-namespaces";
export const MAX_NAMESPACE_DESCRIPTION_CHARS = 240;
const CODEMODE_INTERNAL_PREFIX = "pi.codemode.";
const TEXT_OUTPUT_SCHEMA = { type: "string" };
const NAMESPACES_HEADING =
  'Namespaces of tools scripts can call; a namespace is not a tool, api("<namespace>") shows its tools:';
const SCRIPT_LABEL = { pending: "Running script", completed: "Ran script" };

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toolDeclarationOf(tool: ToolRegistration) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as CodemodeJsonSchema,
    outputSchema: (tool.structuredOutputSchema ??
      TEXT_OUTPUT_SCHEMA) as CodemodeJsonSchema,
  };
}

export function declaredNamespacesSorted(
  extensions: readonly Extension[],
): readonly ToolNamespace[] {
  const byName = new Map<string, ToolNamespace>();
  for (const { namespace } of extensions) {
    if (namespace !== undefined && !byName.has(namespace.name)) {
      byName.set(namespace.name, namespace);
    }
  }
  return [...byName.values()].sort((left, right) =>
    compareCodePoints(left.name, right.name),
  );
}

export function summarizeNamespaceDescription(description: string): string {
  const normalized = description.trim().replace(/\s+/gu, " ");
  if (normalized.length <= MAX_NAMESPACE_DESCRIPTION_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_NAMESPACE_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

export function namespaceCatalogOf(
  extensions: readonly Extension[],
): Record<string, string> {
  const catalog: Record<string, string> = {};
  for (const namespace of declaredNamespacesSorted(extensions)) {
    catalog[namespace.name] = summarizeNamespaceDescription(
      namespace.description,
    );
  }
  return catalog;
}

export function renderCodemodeBuiltinsSection(
  tools: readonly ToolRegistration[],
  extensions: readonly Extension[],
  offered: readonly ToolRegistration[] = [],
): string | undefined {
  const namespaces = namespacesOf(extensions);
  const ungrouped = tools.filter(
    (tool) => namespaces.get(tool.name) === undefined,
  );
  const pinned = new Set(ungrouped.map((tool) => tool.name));
  const parts = [
    offeredToolsLine(offered.map(toolDeclarationOf)),
    ungrouped.length === 0
      ? undefined
      : renderCodemodeSection(
          { tools: ungrouped.map(toolDeclarationOf), namespaces: [] },
          0,
          pinned,
        ),
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join("\n");
}

export function renderCodemodeNamespacesSection(
  extensions: readonly Extension[],
): string | undefined {
  const declared = declaredNamespacesSorted(extensions);
  if (declared.length === 0) {
    return undefined;
  }
  const lines = [NAMESPACES_HEADING];
  for (const namespace of declared) {
    const summary = summarizeNamespaceDescription(namespace.description);
    lines.push(`- ${namespace.name}${summary ? `: ${summary}` : ""}`);
  }
  return lines.join("\n");
}

export function renderCodemodeSectionsFor(
  mode: CodeMode,
  toolExtensions: readonly Extension[],
): { builtins: string | null; namespaces: string | null } {
  if (mode === "direct") {
    return { builtins: null, namespaces: null };
  }
  const composed = new Map<string, ToolRegistration>();
  for (const extension of toolExtensions) {
    for (const tool of extension.tools ?? []) {
      composed.set(tool.name, tool);
    }
  }
  const all = [...composed.values()];
  const callable = all.filter(
    (tool) =>
      (tool.callers === undefined || tool.callers.includes("tools")) &&
      !tool.name.startsWith(CODEMODE_INTERNAL_PREFIX) &&
      tool.deferred !== true,
  );
  const offered =
    mode === "both"
      ? callable.filter(
          (tool) =>
            tool.callers === undefined || tool.callers.includes("model"),
        )
      : [];
  const offeredSet = new Set(offered);
  const scriptOnly = callable.filter((tool) => !offeredSet.has(tool));
  return {
    builtins:
      renderCodemodeBuiltinsSection(scriptOnly, toolExtensions, offered) ??
      null,
    namespaces: renderCodemodeNamespacesSection(toolExtensions) ?? null,
  };
}

function shortLine(text: string): string | undefined {
  const line = text.replace(/\s+/gu, " ").trim();
  if (line.length === 0) {
    return undefined;
  }
  return line.length > SCRIPT_DESCRIPTION_MAX_CHARS
    ? `${line.slice(0, SCRIPT_DESCRIPTION_MAX_CHARS - 1).trimEnd()}…`
    : line;
}

function firstComment(code: string): string | undefined {
  const lines = code.split("\n").map((line) => line.trim());
  const start = lines[0]?.startsWith(OPTIONS_LINE) === true ? 1 : 0;
  const line = lines.slice(start).find((candidate) => candidate.length > 0);
  if (line === undefined || !line.startsWith("//") || line.startsWith("// @")) {
    return undefined;
  }
  return shortLine(line.slice(2));
}

export function scriptDescription(
  args: Record<string, unknown>,
): string | undefined {
  const given = args[SCRIPT_DESCRIPTION_ARGUMENT];
  const said = typeof given === "string" ? shortLine(given) : undefined;
  if (said !== undefined) {
    return said;
  }
  return typeof args.code === "string" ? firstComment(args.code) : undefined;
}

export const SCRIPT_PRESENTER: ToolPresenter = {
  ...DEFAULT_TOOL_PRESENTER,
  presentation: (call) => {
    const description = scriptDescription(call.arguments);
    return {
      label:
        description === undefined
          ? SCRIPT_LABEL
          : { pending: description, completed: description },
      icon: { glyph: "Code" },
    };
  },
};

const scriptParameters = obj(
  {
    code: str({ description: "Raw JavaScript source." }),
    [SCRIPT_DESCRIPTION_ARGUMENT]: opt(
      str({
        description: `What this script does, in a few plain words starting with a present participle, like "Reading the config files". At most ${SCRIPT_DESCRIPTION_MAX_CHARS} characters. Shown to the person as the script's title.`,
      }),
    ),
    [SCRIPT_YIELD_ARGUMENT]: opt(
      nullable(
        int({
          description: `Milliseconds to wait for the script. If it has not finished by then, the call returns its output so far and a job id, and the script goes on in the background. Default ${YIELD_AFTER_MS}, at most ${YIELD_AFTER_MAX_MS}. 0: go to the background at once. null: never; wait for the result.`,
        }),
      ),
    ),
  },
  { open: true },
);

function scriptInput(input: unknown): { input: unknown; lineAdded: boolean } {
  if (!isRecord(input)) {
    return { input, lineAdded: false };
  }
  const rest: Record<string, unknown> = { ...input };
  delete rest[SCRIPT_DESCRIPTION_ARGUMENT];
  delete rest[SCRIPT_YIELD_ARGUMENT];
  if (typeof rest.code !== "string") {
    return { input: rest, lineAdded: false };
  }
  const source = withOutputLimit(rest.code);
  return {
    input: { ...rest, code: source.code },
    lineAdded: source.lineAdded,
  };
}

export const YIELD_REFUSAL = `${SCRIPT_YIELD_ARGUMENT} must be null or a whole number of milliseconds from 0 to ${YIELD_AFTER_MAX_MS}`;

function yieldAfterOf(value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > YIELD_AFTER_MAX_MS
  ) {
    throw new Error(YIELD_REFUSAL);
  }
  return value;
}

export interface ScriptAsked {
  code: string;
  yieldAfterMs: number | null;
}

export function scriptAsked(input: Record<string, unknown>): ScriptAsked {
  const given = yieldAfterOf(input[SCRIPT_YIELD_ARGUMENT]);
  const source = String(input.code);
  const newline = source.indexOf("\n");
  const first = (newline === -1 ? source : source.slice(0, newline)).trim();
  let code = source;
  let written: number | null | undefined;
  if (first.startsWith(CODEMODE_OPTIONS_PREFIX)) {
    let options: unknown;
    try {
      options = JSON.parse(first.slice(CODEMODE_OPTIONS_PREFIX.length));
    } catch {
      options = undefined;
    }
    if (
      typeof options === "object" &&
      options !== null &&
      !Array.isArray(options) &&
      SCRIPT_YIELD_ARGUMENT in options
    ) {
      const { [SCRIPT_YIELD_ARGUMENT]: asked, ...rest } = options as Record<
        string,
        unknown
      >;
      written = yieldAfterOf(asked);
      code = `${CODEMODE_OPTIONS_PREFIX} ${JSON.stringify(rest)}${newline === -1 ? "" : source.slice(newline)}`;
    }
  }
  parseCodemodeSource(code);
  const yieldAfterMs = given === undefined ? written : given;
  return {
    code,
    yieldAfterMs: yieldAfterMs === undefined ? YIELD_AFTER_MS : yieldAfterMs,
  };
}

export const BACKGROUND_HELP = [
  `- A script that has not finished after ${YIELD_AFTER_MS / 1000} seconds goes on in the background as a job of this thread: the call returns what it printed so far and the job's id, and the script keeps running, for up to ${hours(JOB_TIMEOUT_MS)} (\`timeout_ms\` in the first line: up to ${hours(JOB_TIMEOUT_MAX_MS)}). \`${SCRIPT_YIELD_ARGUMENT}\` sets another time to wait, 0 for at once, or null to wait for the result. Where the tool takes only the source, put it in the first line: \`// @options: {"${SCRIPT_YIELD_ARGUMENT}": 0}\`.`,
  "- `await yieldControl()` sends the script to the background now, with its output so far; the script goes on. `await notify(value)` tells you something while the script runs in the background, in a message of its own.",
  `- bb tells you when a background script ends, in a message that begins \`${NOTICE_PREFIX}\`; it is not from the person. So do not wait or poll for one: go on with other work or end your turn. \`jobs_output\` reads what one printed, \`jobs_list\` lists this thread's and \`jobs_stop\` stops one.`,
].join("\n");

const TOOLS_SENTENCE = "\n\nThe `codemode` section of the system prompt";

export function withBackgroundHelp(description: string): string {
  const at = description.indexOf(TOOLS_SENTENCE);
  return at === -1
    ? `${description}\n${BACKGROUND_HELP}`
    : `${description.slice(0, at)}\n${BACKGROUND_HELP}${description.slice(at)}`;
}

export type ScriptWorkers = ReturnType<typeof createScriptWorkers>;

export function createScriptWorkers(maxWorkers?: () => number) {
  let running = 0;
  let most = 0;
  const capOf = (): number => {
    const asked = maxWorkers?.();
    return asked !== undefined && Number.isInteger(asked) && asked > 0
      ? asked
      : SCRIPT_WORKERS;
  };
  return {
    count: () => ({ running, most, cap: capOf() }),
    acquire: () => {
      const cap = capOf();
      if (running >= cap) {
        throw new Error(workersFullText(cap));
      }
      running += 1;
      most = Math.max(most, running);
      return () => {
        running -= 1;
      };
    },
  };
}

export function createCodeMode(args: CodeModeArgs): CodeModeParts {
  const workers = args.workers ?? createScriptWorkers(args.maxWorkers);
  const sandbox = new LimitedSandbox({
    acquireWorker: workers.acquire,
    memoryLimitBytes: SCRIPT_MEMORY_BYTES,
    ...sandboxAssets(dirname(fileURLToPath(import.meta.url))),
  });
  const original = createCodemodeExtension({
    sandbox,
    models: false,
    inlineBudget: 0,
  });
  let codemodeTool: ToolRegistration | undefined;
  const tools = (original.tools ?? []).map((tool): ToolRegistration => {
    if (tool.name !== CODEMODE_TOOL_NAME) {
      return tool;
    }
    const runScript = async (
      input: unknown,
      api: ToolExecutionApi,
      context: Context,
    ): Promise<ToolExecutionResult> => {
      if (args.check) await args.check(api.conversationId);
      const script = scriptInput(input);
      const toolApi =
        args.outputs === undefined
          ? api
          : (Object.create(api, {
              env: {
                value: args.outputs.envFor(api.conversationId, api.taskId),
                enumerable: true,
                configurable: true,
              },
            }) as ToolExecutionApi);
      const result = await lineAdded.run(script.lineAdded, () =>
        tool.execute(script.input as never, toolApi, context),
      );
      args.scripts.ended(api.conversationId, api.callId);
      if ("kind" in result && result.kind !== undefined) {
        throw new Error("A script cannot park");
      }
      return explainResult(
        await withScriptPictures(result as ToolExecutionResult, api, context),
        scriptRunHooks.getStore()?.limit,
      );
    };
    args.jobs?.use(async (code, api, context) => {
      const result = await runScript({ code }, api, context);
      return { result, timedOut: isTimedOut(result) };
    });
    const limited: ToolRegistration = {
      ...tool,
      ...(args.jobs === undefined
        ? {}
        : { description: withBackgroundHelp(tool.description) }),
      parameters: scriptParameters,
      execute: async (input, api, context) => {
        const jobs = args.jobs;
        if (
          jobs === undefined ||
          !isRecord(input) ||
          typeof input.code !== "string"
        ) {
          return runScript(input, api, context);
        }
        if (args.check) await args.check(api.conversationId);
        return jobs.run(
          {
            ...scriptAsked(input),
            description: scriptDescription(input) ?? null,
          },
          api,
          context,
        );
      },
    };
    codemodeTool = limited;
    return limited;
  });
  if (codemodeTool === undefined) {
    throw new Error("pi-durable's code mode extension has no codemode tool");
  }
  const offered = codemodeTool;
  const builtinsSection = section(CODEMODE_BUILTINS_SECTION_KEY, (input) => {
    const callable = input.agent.callable.filter(
      (tool) =>
        !tool.name.startsWith(CODEMODE_INTERNAL_PREFIX) &&
        tool.deferred !== true,
    );
    const offeredTools = callable.filter((tool) =>
      input.agent.tools.some((candidate) => candidate.name === tool.name),
    );
    const offeredSet = new Set(offeredTools);
    return renderCodemodeBuiltinsSection(
      callable.filter((tool) => !offeredSet.has(tool)),
      input.agent.extensions,
      offeredTools,
    );
  });
  const namespacesSection = section(CODEMODE_NAMESPACES_SECTION_KEY, (input) =>
    renderCodemodeNamespacesSection(input.agent.extensions),
  );
  const codemode = defineExtension({
    ...original,
    tools,
    sections: [builtinsSection, namespacesSection],
  });
  const rows = defineExtension({ name: "bb.rows", hooks: args.hooks });
  const always =
    args.jobs === undefined
      ? [rows]
      : [rows, defineExtension(args.jobs.extension)];

  return {
    extensions: [codemode, ...always],

    agentChange(mode, toolExtensions) {
      if (mode === "direct") {
        return { extensions: [...toolExtensions, ...always], modelTools: null };
      }
      return {
        extensions: [...toolExtensions, codemode, ...always],
        modelTools: mode === "code-only" ? [offered] : null,
      };
    },

    workers: workers.count,

    close: () => sandbox.close(),
  };
}
