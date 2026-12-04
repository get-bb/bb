import {
  defineTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  arr,
  bool,
  int,
  nullable,
  num,
  obj,
  opt,
  str,
} from "@earendil-works/pi-schema";
import type { ExperimentalHostClient } from "@get-bb/plugin-sdk";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  MAX_EXEC_TIMEOUT_MS,
  type machineHostContract,
  type machineHostSignals,
} from "./machine-contract.js";
import {
  ceilingRefusal,
  describeAccess,
  NO_MACHINES_TEXT,
  type Machine,
  type Machines,
} from "./machines.js";
import type { AgentTool } from "./tools.js";
import {
  CUT_OFF_CODE,
  DEFAULT_TOOL_PRESENTER,
  toolEndStatus,
  type ToolCallView,
  type ToolPresenter,
  type ToolResultView,
} from "./translate.js";

export type MachineHostClient = ExperimentalHostClient<
  typeof machineHostContract,
  typeof machineHostSignals
>;

export interface MachineToolsArgs {
  client: MachineHostClient;
  machines: Machines;
}

const CALL_HEADROOM_MS = 15_000;
const FILE_CALL_TIMEOUT_MS = 30_000;
const MACHINE_PARAMETER =
  "The machine to act on: a name or id from the machines tool. Always required; there is no default machine.";

function text(value: string) {
  return [{ type: "text" as const, text: value }];
}

function argument(call: ToolCallView, name: string): string {
  const value = call.arguments[name];
  return typeof value === "string" ? value : "";
}

function detail(result: ToolResultView, name: string): unknown {
  return typeof result.details === "object" && result.details !== null
    ? (result.details as Record<string, unknown>)[name]
    : undefined;
}

function located(call: ToolCallView, path: string): string {
  return `${argument(call, "machine")}:${path}`;
}

const commandPresenter: ToolPresenter = {
  liveOutput: "command",
  open: (call) => ({
    type: "command",
    command: argument(call, "command"),
    cwd: located(call, argument(call, "cwd") || "~"),
  }),
  close: (call, result) => {
    const exitCode = detail(result, "exitCode");
    const cwd = detail(result, "cwd");
    const output = detail(result, "output");
    return {
      item: {
        type: "command",
        command: argument(call, "command"),
        cwd: located(
          call,
          typeof cwd === "string" ? cwd : argument(call, "cwd") || "~",
        ),
        ...(result.durationMs === undefined
          ? {}
          : { durationMs: result.durationMs }),
      },
      status:
        typeof exitCode === "number" && exitCode !== 0
          ? "failed"
          : toolEndStatus(result),
      ...(typeof exitCode === "number" ? { exitCode } : {}),
      aggregatedOutput: typeof output === "string" ? output : result.text,
    };
  },
};

const readPresenter: ToolPresenter = {
  liveOutput: "none",
  open: (call) => ({
    type: "fileRead",
    path: located(call, argument(call, "path")),
  }),
  close: (call, result) => {
    const path = detail(result, "path");
    return {
      item: {
        type: "fileRead",
        path: located(
          call,
          typeof path === "string" ? path : argument(call, "path"),
        ),
      },
      status: toolEndStatus(result),
      resultText: result.text,
    };
  },
};

function fileChangePresenter(kindWhenUnknown: "add" | "update"): ToolPresenter {
  return {
    liveOutput: "none",
    open: (call) => ({
      type: "fileChange",
      changes: [
        {
          path: located(call, argument(call, "path")),
          kind: kindWhenUnknown,
        },
      ],
    }),
    close: (call, result) => {
      const path = detail(result, "path");
      const diff = detail(result, "diff");
      return {
        item: {
          type: "fileChange",
          changes: [
            {
              path: located(
                call,
                typeof path === "string" ? path : argument(call, "path"),
              ),
              kind: detail(result, "created") === true ? "add" : "update",
              ...(typeof diff === "string" && diff.length > 0 ? { diff } : {}),
            },
          ],
        },
        status: toolEndStatus(result),
        resultText: result.text,
      };
    },
  };
}

function refused(machine: Machine): ToolExecutionResult | null {
  const refusal = ceilingRefusal(machine);
  return refusal === null
    ? null
    : {
        output: text(refusal),
        isError: true,
        details: { machine: machine.name, refused: "permission-ceiling" },
      };
}

function exitLine(result: {
  exitCode: number | null;
  timedOut: boolean;
  truncated: boolean;
}): string {
  const parts = [
    result.timedOut
      ? "The command was stopped because it ran past its time limit."
      : `Exit code: ${result.exitCode ?? "none (killed by a signal)"}.`,
  ];
  if (result.truncated) {
    parts.push("The output was cut at its size limit.");
  }
  return parts.join(" ");
}

export function createMachineTools(args: MachineToolsArgs): AgentTool[] {
  const { client, machines } = args;
  const outputListeners = new Map<string, (chunk: string) => void>();
  client.experimental_onSignal("execOutput", (event) => {
    outputListeners.get(event.payload.callId)?.(event.payload.text);
  });

  const listParameters = obj({});
  const list = defineTool<typeof listParameters>({
    name: "machines",
    description:
      "List the machines this agent can reach: name, id, whether each is online, and where its home directory is. Call it before the first use of bash, read, write or edit.",
    parameters: listParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      machines: arr(
        obj({
          id: str(),
          name: str(),
          online: bool(),
          access: str(),
          platform: nullable(str()),
          homeDirectory: nullable(str()),
        }),
      ),
    }),
    execute: async (_input, _api, context) => {
      const found = await machines.list();
      const described = await Promise.all(
        found.map(async (machine: Machine) => {
          const about = machine.online
            ? await client
                .call(
                  "describe",
                  {},
                  {
                    hostId: machine.id,
                    signal: context.abortSignal,
                    timeoutMs: FILE_CALL_TIMEOUT_MS,
                  },
                )
                .catch(() => null)
            : null;
          return {
            id: machine.id,
            name: machine.name,
            online: machine.online,
            access: describeAccess(machine),
            platform: about?.platform ?? null,
            homeDirectory: about?.homeDirectory ?? null,
          };
        }),
      );
      return {
        output: text(
          described.length === 0
            ? NO_MACHINES_TEXT
            : described
                .map(
                  (machine) =>
                    `${machine.name} (id ${machine.id}): ${machine.online ? "online" : "offline"}, ${machine.access}${machine.platform === null ? "" : `, ${machine.platform}`}${machine.homeDirectory === null ? "" : `, home ${machine.homeDirectory}`}`,
                )
                .join("\n"),
        ),
        structuredOutput: { machines: described },
        details: { machines: described },
      };
    },
  });

  const bashParameters = obj({
    machine: str({ description: MACHINE_PARAMETER }),
    command: str({ description: "The shell command to run." }),
    cwd: opt(
      str({
        description:
          "Directory to run in. Absolute, or relative to the home directory of the machine. Default: the home directory.",
      }),
    ),
    timeout_seconds: opt(
      num({
        description: `Seconds before the command is stopped. Default ${DEFAULT_EXEC_TIMEOUT_MS / 1000}, at most ${MAX_EXEC_TIMEOUT_MS / 1000}.`,
      }),
    ),
  });
  const bash = defineTool<typeof bashParameters>({
    name: "bash",
    description:
      "Run a shell command on a machine and return its output and exit code.",
    parameters: bashParameters,
    structuredOutputSchema: obj({
      exitCode: nullable(int()),
      output: str(),
      timedOut: bool(),
    }),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const machine = await machines.resolve(input.machine);
      const refusal = refused(machine);
      if (refusal !== null) {
        return refusal;
      }
      const timeoutMs = Math.round(
        Math.max(
          1_000,
          Math.min(
            MAX_EXEC_TIMEOUT_MS,
            (input.timeout_seconds ?? DEFAULT_EXEC_TIMEOUT_MS / 1000) * 1000,
          ),
        ),
      );
      const callId = `${String(api.taskId)}:${api.callId}`;
      outputListeners.set(callId, (chunk) => {
        api.output(chunk);
      });
      try {
        const outcome = await client
          .call(
            "exec",
            {
              callId,
              command: input.command,
              cwd: input.cwd ?? null,
              timeoutMs,
            },
            {
              hostId: machine.id,
              signal: context.abortSignal,
              timeoutMs: timeoutMs + CALL_HEADROOM_MS,
            },
          )
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        if ("error" in outcome) {
          if (context.abortSignal?.aborted === true) {
            throw outcome.error;
          }
          return {
            isError: true,
            diagnostics: [
              {
                severity: "error",
                code: CUT_OFF_CODE,
                message: `The command on ${machine.name} was cut off before it finished and may have partially run (${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}).`,
              },
            ],
            details: { machine: machine.name },
          };
        }
        const result = outcome.value;
        if (result.startError !== null) {
          return {
            output: text(
              `The command could not be started on ${machine.name}: ${result.startError}`,
            ),
            isError: true,
            details: { machine: machine.name, cwd: result.cwd },
          };
        }
        const failed = result.timedOut || result.exitCode !== 0;
        return {
          output: text(
            `${result.output}${result.output.length === 0 || result.output.endsWith("\n") ? "" : "\n"}${exitLine(result)}`,
          ),
          structuredOutput: {
            exitCode: result.exitCode,
            output: result.output,
            timedOut: result.timedOut,
          },
          isError: failed,
          details: {
            machine: machine.name,
            cwd: result.cwd,
            exitCode: result.exitCode,
            output: result.output,
            timedOut: result.timedOut,
          },
        };
      } finally {
        outputListeners.delete(callId);
      }
    },
  });

  const readParameters = obj({
    machine: str({ description: MACHINE_PARAMETER }),
    path: str({
      description:
        "The file to read. Absolute, or relative to the home directory of the machine.",
    }),
  });
  const read = defineTool<typeof readParameters>({
    name: "read",
    description: "Read a text file on a machine.",
    parameters: readParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      path: str(),
      content: str(),
      truncated: bool(),
    }),
    execute: async (input, _api, context) => {
      const machine = await machines.resolve(input.machine);
      const result = await client.call(
        "read",
        { path: input.path },
        {
          hostId: machine.id,
          signal: context.abortSignal,
          timeoutMs: FILE_CALL_TIMEOUT_MS,
        },
      );
      return {
        output: text(
          result.truncated
            ? `${result.content}\n[The file is ${result.bytes} bytes; only its beginning is shown.]`
            : result.content,
        ),
        structuredOutput: {
          path: result.path,
          content: result.content,
          truncated: result.truncated,
        },
        details: { machine: machine.name, path: result.path },
      };
    },
  });

  const writeParameters = obj({
    machine: str({ description: MACHINE_PARAMETER }),
    path: str({
      description:
        "The file to write. Absolute, or relative to the home directory of the machine. Missing directories are created.",
    }),
    content: str({ description: "The whole new content of the file." }),
  });
  const write = defineTool<typeof writeParameters>({
    name: "write",
    description: "Write a text file on a machine, replacing it if it exists.",
    parameters: writeParameters,
    replay: "safe",
    structuredOutputSchema: obj({ path: str(), created: bool() }),
    execute: async (input, _api, context): Promise<ToolExecutionResult> => {
      const machine = await machines.resolve(input.machine);
      const refusal = refused(machine);
      if (refusal !== null) {
        return refusal;
      }
      const result = await client.call(
        "write",
        { path: input.path, content: input.content },
        {
          hostId: machine.id,
          signal: context.abortSignal,
          timeoutMs: FILE_CALL_TIMEOUT_MS,
        },
      );
      return {
        output: text(
          `${result.created ? "Created" : "Replaced"} ${result.path} on ${machine.name} (${result.bytes} bytes).`,
        ),
        structuredOutput: { path: result.path, created: result.created },
        details: {
          machine: machine.name,
          path: result.path,
          created: result.created,
          diff: result.diff,
        },
      };
    },
  });

  const editParameters = obj({
    machine: str({ description: MACHINE_PARAMETER }),
    path: str({
      description:
        "The file to edit. Absolute, or relative to the home directory of the machine.",
    }),
    old_text: str({
      description:
        "Text that occurs exactly once in the file, including enough of the lines around the change to be the only match.",
    }),
    new_text: str({ description: "What replaces it." }),
  });
  const edit = defineTool<typeof editParameters>({
    name: "edit",
    description:
      "Replace one passage of a text file on a machine. Fails when the passage is missing or occurs more than once.",
    parameters: editParameters,
    structuredOutputSchema: obj({ path: str() }),
    execute: async (input, _api, context): Promise<ToolExecutionResult> => {
      const machine = await machines.resolve(input.machine);
      const refusal = refused(machine);
      if (refusal !== null) {
        return refusal;
      }
      const result = await client.call(
        "edit",
        { path: input.path, oldText: input.old_text, newText: input.new_text },
        {
          hostId: machine.id,
          signal: context.abortSignal,
          timeoutMs: FILE_CALL_TIMEOUT_MS,
        },
      );
      return {
        output: text(`Edited ${result.path} on ${machine.name}.`),
        structuredOutput: { path: result.path },
        details: {
          machine: machine.name,
          path: result.path,
          created: false,
          diff: result.diff,
        },
      };
    },
  });

  return [
    { tool: list as ToolRegistration, presenter: DEFAULT_TOOL_PRESENTER },
    { tool: bash as ToolRegistration, presenter: commandPresenter },
    { tool: read as ToolRegistration, presenter: readPresenter },
    { tool: write as ToolRegistration, presenter: fileChangePresenter("add") },
    {
      tool: edit as ToolRegistration,
      presenter: fileChangePresenter("update"),
    },
  ];
}
