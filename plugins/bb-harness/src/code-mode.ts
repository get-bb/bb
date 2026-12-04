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

export const SCRIPT_PRESENTER: ToolPresenter = {
  ...DEFAULT_TOOL_PRESENTER,
  presentation: () => ({
    label: { pending: "Running script", completed: "Ran script" },
    icon: { glyph: "Code" },
  }),
};

export function createCodeMode(args: CodeModeArgs): CodeModeParts {
  const sandbox = new LimitedSandbox({
    memoryLimitBytes: SCRIPT_MEMORY_BYTES,
    ...sandboxAssets(dirname(fileURLToPath(import.meta.url))),
  });
  const original = createCodemodeExtension({ sandbox, models: false });
  let codemodeTool: ToolRegistration | undefined;
  const tools = (original.tools ?? []).map((tool): ToolRegistration => {
    if (tool.name !== CODEMODE_TOOL_NAME) {
      return tool;
    }
    const limited: ToolRegistration = {
      ...tool,
      execute: async (input, api, context) => {
        const result = await tool.execute(input, api, context);
        args.scripts.ended(api.callId);
        return "kind" in result && result.kind !== undefined
          ? result
          : explainResult(result as ToolExecutionResult);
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
