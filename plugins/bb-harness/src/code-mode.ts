import { existsSync } from "node:fs";
import { DEFAULT_TOOL_PRESENTER, type ToolPresenter } from "./translate.js";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CodemodeSandbox, loadQuickJSWasm } from "@earendil-works/pi-codemode";
import {
  defineExtension,
  type AgentChange,
  type Extension,
  type HookRegistration,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from "@earendil-works/pi-durable/codemode";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { withScriptPictures } from "./read-pictures.js";

export const CODE_MODES = ["code-only", "both", "direct"] as const;
export type CodeMode = (typeof CODE_MODES)[number];
export const DEFAULT_CODE_MODE: CodeMode = "code-only";

export const SCRIPT_TIMEOUT_MS = 15 * 60_000;
export const SCRIPT_TIMEOUT_MAX_MS = 60 * 60_000;
export const SCRIPT_MEMORY_BYTES = 256 * 1024 * 1024;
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

class LimitedSandbox extends CodemodeSandbox {
  override start(
    ...[code, options]: Parameters<CodemodeSandbox["start"]>
  ): ReturnType<CodemodeSandbox["start"]> {
    return super.start(code, {
      ...options,
      timeoutMs: scriptTimeoutMs(
        options.startedAt,
        options.timeoutMs,
        Date.now(),
      ),
    });
  }
}

function minutes(ms: number): string {
  return `${Math.round(ms / 60_000)} minutes`;
}

const TIMED_OUT = "Script timed out:";
export const TIMEOUT_ADVICE = `A script is stopped after ${minutes(SCRIPT_TIMEOUT_MS)} unless its first line asks for another limit, at most ${minutes(SCRIPT_TIMEOUT_MAX_MS)}: // @options: {"timeout_ms": 1800000}. The time counts from when the script started, also while the server was restarting. A command the script was still waiting for was stopped on its machine. Do the work in shorter scripts, or ask for a longer limit.`;

export function explainResult(
  result: ToolExecutionResult,
): ToolExecutionResult {
  if (result.isError !== true || result.output === undefined) {
    return result;
  }
  const timedOut = result.output.some(
    (block) => block.type === "text" && block.text.includes(TIMED_OUT),
  );
  if (!timedOut) {
    return result;
  }
  return {
    ...result,
    output: [...result.output, { type: "text", text: `\n\n${TIMEOUT_ADVICE}` }],
  };
}

export interface CodeModeArgs {
  hooks: readonly HookRegistration[];
  scripts: ScriptLedger;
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
export const SCRIPT_DESCRIPTION_MAX_CHARS = 80;
export const SCRIPT_TOOLS_BUDGET_TOKENS = 6000;
const SCRIPT_LABEL = { pending: "Running script", completed: "Ran script" };
const OPTIONS_LINE = "// @options:";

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
  },
  { open: true },
);

function withoutDescription(input: unknown): unknown {
  if (typeof input !== "object" || input === null) {
    return input;
  }
  const rest: Record<string, unknown> = { ...input };
  delete rest[SCRIPT_DESCRIPTION_ARGUMENT];
  return rest;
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
    const limited: ToolRegistration = {
      ...tool,
      parameters: scriptParameters,
      execute: async (input, api, context) => {
        const result = await tool.execute(
          withoutDescription(input),
          api,
          context,
        );
        args.scripts.ended(api.callId);
        return "kind" in result && result.kind !== undefined
          ? result
          : explainResult(
              await withScriptPictures(
                result as ToolExecutionResult,
                api,
                context,
              ),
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

  return {
    extensions: [codemode, rows],

    agentChange(mode, toolExtensions) {
      if (mode === "direct") {
        return { extensions: [...toolExtensions, rows], modelTools: null };
      }
      return {
        extensions: [...toolExtensions, codemode, rows],
        modelTools: mode === "code-only" ? [offered] : null,
      };
    },

    close: () => sandbox.close(),
  };
}
