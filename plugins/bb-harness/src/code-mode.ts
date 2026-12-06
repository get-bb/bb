import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { DEFAULT_TOOL_PRESENTER, type ToolPresenter } from "./translate.js";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CodemodeSandbox, loadQuickJSWasm } from "@earendil-works/pi-codemode";
import {
  CODEMODE_OPTIONS_PREFIX,
  parseCodemodeSource,
} from "@earendil-works/pi-codemode/source";
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  type AgentChange,
  type Extension,
  type HookRegistration,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from "@earendil-works/pi-durable/codemode";
import { int, nullable, obj, opt, str } from "@earendil-works/pi-schema";
import { withScriptPictures } from "./read-pictures.js";
import {
  scriptRunHooks,
  YIELD_AFTER_MAX_MS,
  YIELD_AFTER_MS,
  type ScriptJobs,
} from "./script-jobs.js";

export const CODE_MODES = ["code-only", "both", "direct"] as const;
export type CodeMode = (typeof CODE_MODES)[number];
export const DEFAULT_CODE_MODE: CodeMode = "code-only";

export const SCRIPT_TIMEOUT_MS = 15 * 60_000;
export const SCRIPT_TIMEOUT_MAX_MS = 60 * 60_000;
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
    experimental_optionLabels: {
      "code-only": "Code mode only",
      both: "Code mode and direct tools",
      direct: "Direct tools only",
    },
    default: DEFAULT_CODE_MODE,
  },
};

export function toCodeMode(value: unknown): CodeMode {
  return CODE_MODES.find((mode) => mode === value) ?? DEFAULT_CODE_MODE;
}

export interface ScriptLedger {
  ended(callId: string): void;
  hasEnded(callId: string): boolean;
}

export function createScriptLedger(): ScriptLedger {
  const ended = new Set<string>();
  return {
    ended(callId) {
      ended.add(callId);
      if (ended.size > ENDED_SCRIPTS_KEPT) {
        const oldest = ended.values().next();
        if (oldest.done !== true) {
          ended.delete(oldest.value);
        }
      }
    },
    hasEnded: (callId) => ended.has(callId),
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

export function scriptTimeoutMs(
  startedAt: number,
  requestedMs: number | undefined,
  now: number,
): number {
  const elapsed = Math.max(0, now - startedAt);
  const left =
    requestedMs === undefined
      ? SCRIPT_TIMEOUT_MS - elapsed
      : Math.min(requestedMs, SCRIPT_TIMEOUT_MAX_MS - elapsed);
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

class LimitedSandbox extends CodemodeSandbox {
  override start(
    ...[code, options]: Parameters<CodemodeSandbox["start"]>
  ): ReturnType<CodemodeSandbox["start"]> {
    const own = lineAdded.getStore() === true ? code.replace(/^\n/u, "") : code;
    const hooks = scriptRunHooks.getStore();
    return super.start(own, {
      ...options,
      timeoutMs: scriptTimeoutMs(
        options.startedAt,
        options.timeoutMs,
        Date.now(),
      ),
      ...(hooks === undefined
        ? {}
        : { onOutput: hooks.onOutput, onSignal: hooks.onSignal }),
    });
  }
}

function minutes(ms: number): string {
  return `${Math.round(ms / 60_000)} minutes`;
}

const TIMED_OUT = "Script timed out:";
export const TIMEOUT_ADVICE = `A script is stopped after ${minutes(SCRIPT_TIMEOUT_MS)} unless its first line asks for another limit, at most ${minutes(SCRIPT_TIMEOUT_MAX_MS)}: // @options: {"timeout_ms": 1800000}. The time counts from when the script started, also while the server was restarting. A command the script was still waiting for was stopped on its machine. Do the work in shorter scripts, or ask for a longer limit.`;

const CUT = "Warning: truncated output (original token count:";
const NOT_KEPT = "\n\n[Could not save the full output:";
export const CUT_ADVICE = `[The rest is not kept. Run it again printing less (\`head\`, \`sed -n\`, \`grep\`, \`.slice()\`), or raise the limit on the script's first line: \`${MORE_OUTPUT_LINE}\`.]`;

function withCutAdvice(text: string): string {
  const at = text.startsWith(CUT) ? text.lastIndexOf(NOT_KEPT) : -1;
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

function failureAdvice(said: string): string | undefined {
  if (said.includes(TIMED_OUT)) {
    return TIMEOUT_ADVICE;
  }
  const name = UNDEFINED_NAME.exec(said)?.[1];
  return name === undefined ? undefined : startsEmptyAdvice(name);
}

export function explainResult(
  result: ToolExecutionResult,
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
}

export interface CodeModeParts {
  extensions: readonly Extension[];
  agentChange(
    mode: CodeMode,
    toolExtensions: readonly Extension[],
  ): AgentChange;
  close(): Promise<void>;
}

export const SCRIPT_TOOL_NAME = CODEMODE_TOOL_NAME;

export const SCRIPT_DESCRIPTION_ARGUMENT = "description";
export const SCRIPT_YIELD_ARGUMENT = "yield_after_ms";
export const SCRIPT_DESCRIPTION_MAX_CHARS = 80;
export const SCRIPT_TOOLS_BUDGET_TOKENS = 6000;
const SCRIPT_LABEL = { pending: "Running script", completed: "Ran script" };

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
  `- A script that has not finished after ${YIELD_AFTER_MS / 1000} seconds goes on in the background as a job of this thread: the call returns what it printed so far and the job's id, and the script keeps running. \`${SCRIPT_YIELD_ARGUMENT}\` sets another time, 0 for at once, or null to wait for the result. Where the tool takes only the source, put it in the first line: \`// @options: {"${SCRIPT_YIELD_ARGUMENT}": 0}\`.`,
  "- `await yieldControl()` sends the script to the background now, with its output so far; the script goes on.",
].join("\n");

const TOOLS_SENTENCE = "\n\nThe `codemode` section of the system prompt";

export function withBackgroundHelp(description: string): string {
  const at = description.indexOf(TOOLS_SENTENCE);
  return at === -1
    ? `${description}\n${BACKGROUND_HELP}`
    : `${description.slice(0, at)}\n${BACKGROUND_HELP}${description.slice(at)}`;
}

export function createCodeMode(args: CodeModeArgs): CodeModeParts {
  const sandbox = new LimitedSandbox({
    memoryLimitBytes: SCRIPT_MEMORY_BYTES,
    ...sandboxAssets(dirname(fileURLToPath(import.meta.url))),
  });
  const original = createCodemodeExtension({
    sandbox,
    models: false,
    inlineBudget: SCRIPT_TOOLS_BUDGET_TOKENS,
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
      const script = scriptInput(input);
      const result = await lineAdded.run(script.lineAdded, () =>
        tool.execute(script.input as never, api, context),
      );
      args.scripts.ended(api.callId);
      if ("kind" in result && result.kind !== undefined) {
        throw new Error("A script cannot park");
      }
      return explainResult(
        await withScriptPictures(result as ToolExecutionResult, api, context),
      );
    };
    args.jobs?.use((code, api, context) => runScript({ code }, api, context));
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
  const codemode = defineExtension({ ...original, tools });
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

    close: () => sandbox.close(),
  };
}
