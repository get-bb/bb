import { createHash, randomUUID } from "node:crypto";
import {
  defineTool,
  type ConversationId,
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
import type { Client } from "@get-bb/plugin";
import {
  describeThreadEnvironments,
  listThreadEnvironments,
  type ThreadEnvironmentSource,
} from "./thread-environments.js";
import {
  PICTURES_PER_MESSAGE,
  SAVE_ATTACHMENT_TOOL,
  sizeText,
  type ConversationAttachments,
} from "./attachments.js";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  MAX_EXEC_TIMEOUT_MS,
  MAX_LONG_EXEC_TIMEOUT_MS,
  MAX_READ_CHARS,
  PUT_CHUNK_BYTES,
  type MachineHost,
} from "./machine-contract.js";
import {
  ceilingRefusal,
  describeAccess,
  hiddenText,
  NO_MACHINES_TEXT,
  type Machine,
  type Machines,
} from "./machines.js";
import { pictureResult, sightOf } from "./read-pictures.js";
import { pause, type AgentTool } from "./tools.js";
import {
  CUT_OFF_CODE,
  DEFAULT_TOOL_PRESENTER,
  toolEndStatus,
  type ToolCallView,
  type ToolPresenter,
  type ToolResultView,
} from "./translate.js";

export type MachineHostClient = Client<typeof MachineHost>;

const READ_CHARS = MAX_READ_CHARS.toLocaleString("en-US");

export function tooLongToReadText(path: string, bytes: number): string {
  return `${path} (${bytes.toLocaleString("en-US")} bytes) has more than the ${READ_CHARS} characters one read returns, so nothing was read. Take what you need of it with bash (grep, sed -n), or read it in parts: offset 0 first, then the next_offset of each part until it is null. To change it, use edit, which works on the whole file.`;
}

export interface StopLedger {
  request(conversationId: ConversationId): void;
  clear(conversationId: ConversationId): void;
  requested(conversationId: ConversationId): boolean;
}

export function createStopLedger(): StopLedger {
  const stopping = new Set<ConversationId>();
  return {
    request: (conversationId) => {
      stopping.add(conversationId);
    },
    clear: (conversationId) => {
      stopping.delete(conversationId);
    },
    requested: (conversationId) => stopping.has(conversationId),
  };
}

export interface MachineToolsArgs {
  client: MachineHostClient;
  machines: Machines;
  stops: StopLedger;
  log(message: string, detail?: unknown): void;
  waits?(): { unreachableAfterMs?: number; startWithinMs?: number };
  callerEnded?(conversationId: ConversationId, callId: string): boolean;
  scriptStopped?(
    conversationId: ConversationId,
    callId: string,
  ): boolean | undefined;
  scriptDeadline?(
    conversationId: ConversationId,
    callId: string,
  ): number | undefined;
  attachments?: ConversationAttachments;
  threadOf?(conversationId: ConversationId): Promise<string | undefined>;
  projectOf?(threadId: string): Promise<string | undefined>;
  made?: ThreadEnvironmentSource;
}

export interface MachineTools {
  tools: AgentTool[];
  stopLeftover(memos: Readonly<Record<string, unknown>> | undefined): void;
  dispose(): void;
}

export const UNREACHABLE_AFTER_MS = 5 * 60_000;
export const START_WITHIN_MS = 30_000;
export const REPEAT_CHANGE_WITHIN_MS = 12 * 60 * 60_000;
export const COMMAND_MEMO = "bb.command";
export const CHANGE_MEMO = "bb.change";
export const READ_MEMO = "bb.read";

const READ_WAIT_MS = 10_000;
const CALL_HEADROOM_MS = 15_000;
const FILE_CALL_TIMEOUT_MS = 30_000;
const KILL_CALL_TIMEOUT_MS = 10_000;
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 2_000;
const KILL_RETRY_PAST_MS = 30_000;

interface WorkMemo {
  [key: string]: string | number;
  id: string;
  machineId: string;
  machineName: string;
  at: number;
}

function isWorkMemo(value: unknown): value is WorkMemo {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const memo = value as Record<string, unknown>;
  return (
    typeof memo.id === "string" &&
    typeof memo.machineId === "string" &&
    typeof memo.machineName === "string" &&
    typeof memo.at === "number"
  );
}

class MachineUnreachable extends Error {
  constructor(
    readonly machineName: string,
    readonly waitedMs: number,
    readonly reason: unknown,
  ) {
    super(
      `The machine ${machineName} has not been reachable for ${spanText(waitedMs)}`,
    );
  }
}

function spanText(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.round(ms / 60_000);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

type Uncollected = "lost" | "dropped" | "unknown" | "unreachable";

function uncollectedText(
  kind: Uncollected,
  machineName: string,
  detail: string,
): string {
  const lead = `The result of this command on ${machineName} cannot be collected: `;
  switch (kind) {
    case "lost":
      return `${lead}the process that ran it there ended without recording how the command finished (the machine or its bb daemon was restarted, or that process was killed). Any output above is what it wrote before that. The command may have partially run.`;
    case "dropped":
      return `${lead}the machine keeps a finished command for 24 hours and keeps the 200 most recent, and this one passed those limits, so its output was dropped. ${detail}`;
    case "unknown":
      return `${lead}the machine has no record of it. Either the request to start it never arrived or the machine's bb data was removed. It may not have run.`;
    case "unreachable":
      return `${lead}the machine has not been reachable for ${detail}. The command may still be running there, and nothing has collected its result.`;
  }
}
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

function prompted(call: ToolCallView): string {
  return `${argument(call, "machine")}$ ${argument(call, "command")}`;
}

const commandPresenter: ToolPresenter = {
  liveOutput: "command",
  open: (call) => ({
    type: "command",
    command: argument(call, "command"),
    cwd: located(call, argument(call, "cwd") || "~"),
    description: prompted(call),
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
        description: prompted(call),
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
  presentation: (call) => ({
    label: {
      pending: `Reading on ${argument(call, "machine")}`,
      completed: `Read on ${argument(call, "machine")}`,
    },
    icon: { glyph: "FileText" },
  }),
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

interface CommandEnd {
  exitCode: number | null;
  shell: "bash" | "sh" | "cmd" | null;
  timedOut: boolean;
  truncated: boolean;
  killed: boolean;
}

function failed(end: CommandEnd): boolean {
  return end.timedOut || end.killed || end.exitCode !== 0;
}

function exitLine(end: CommandEnd, timeoutMs: number): string {
  const seconds = timeoutMs / 1000;
  const parts = [
    end.timedOut
      ? `The command was stopped because it ran past its time limit of ${seconds} second${seconds === 1 ? "" : "s"}.`
      : end.killed
        ? "The command was stopped on the machine before it finished: the process running it was told to stop, as happens when the machine shuts down or its bb daemon's service is stopped."
        : `Exit code: ${end.exitCode ?? "none (killed by a signal)"}.`,
  ];
  if (end.shell === "sh" && failed(end)) {
    parts.push("This machine has no bash, so the command ran with sh.");
  }
  if (end.truncated) {
    parts.push("The output was cut at its size limit.");
  }
  return parts.join(" ");
}

function onOwnLine(output: string): string {
  return output.length === 0 || output.endsWith("\n") ? output : `${output}\n`;
}

export const MAX_TIMEOUT_REFUSAL = `timeout_seconds is at most ${MAX_EXEC_TIMEOUT_MS / 1000} here, so the command was not run. A command may run longer only from a script that can go to the background (any script not called with \`yield_after_ms: null\`): there it may take as long as the script has left.`;

export function leftTimeoutRefusal(leftSeconds: number): string {
  return `timeout_seconds is at most ${leftSeconds} here, so the command was not run: that is the time this script has left. A script has ${JOB_HOURS} unless \`timeout_ms\` in the options of its first line asks for more, at most ${JOB_MAX_HOURS}.`;
}

const JOB_HOURS = "1 hour";
const JOB_MAX_HOURS = "4 hours";
const TIMEOUT_MEMO = "bb.bash.mostTimeoutMs";

export function createMachineTools(args: MachineToolsArgs): MachineTools {
  const { client, machines, stops } = args;

  async function reach<T>(
    machineName: string,
    signal: AbortSignal | undefined,
    waitMs: number,
    attempt: () => Promise<T>,
  ): Promise<T> {
    let failedAt: number | null = null;
    let delay = RETRY_FIRST_MS;
    for (;;) {
      const attemptedAt = Date.now();
      try {
        return await attempt();
      } catch (error) {
        if (signal?.aborted === true) {
          throw error;
        }
        failedAt ??= attemptedAt;
        const waited = Date.now() - failedAt;
        if (waited >= waitMs) {
          throw new MachineUnreachable(machineName, waited, error);
        }
        await pause(Math.min(delay, waitMs - waited), signal);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      }
    }
  }

  function waitFor(first: boolean): number {
    const waits = args.waits?.() ?? {};
    const unreachableAfterMs = waits.unreachableAfterMs ?? UNREACHABLE_AFTER_MS;
    return first
      ? Math.min(unreachableAfterMs, waits.startWithinMs ?? START_WITHIN_MS)
      : unreachableAfterMs;
  }

  async function commandEnvironment(
    conversationId: ConversationId,
  ): Promise<Record<string, string>> {
    const threadId = await args.threadOf?.(conversationId);
    if (threadId === undefined) {
      return {};
    }
    let projectId: string | undefined;
    try {
      projectId = await args.projectOf?.(threadId);
    } catch (error) {
      args.log(
        `the project of thread ${threadId} could not be read, so its commands are not told BB_PROJECT_ID`,
        error,
      );
    }
    return {
      BB_THREAD_ID: threadId,
      ...(projectId === undefined ? {} : { BB_PROJECT_ID: projectId }),
    };
  }

  let disposed = false;
  const killing = new Map<string, Promise<void>>();
  const executingCommands = new Set<string>();

  async function killOnce(memo: WorkMemo): Promise<boolean> {
    try {
      await client.commandKill(
        memo.machineId,
        { id: memo.id },
        { timeoutMs: KILL_CALL_TIMEOUT_MS },
      );
      return true;
    } catch (error) {
      args.log(
        `the command ${memo.id} on ${memo.machineName} could not be stopped yet`,
        error,
      );
      return false;
    }
  }

  async function killUntilDone(memo: WorkMemo): Promise<void> {
    const limitMs =
      typeof memo.limitMs === "number" ? memo.limitMs : MAX_EXEC_TIMEOUT_MS;
    const giveUpAt = memo.at + limitMs + KILL_RETRY_PAST_MS;
    let delay = RETRY_FIRST_MS;
    while (!disposed && Date.now() < giveUpAt) {
      await pause(delay, undefined);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
      if (disposed || (await killOnce(memo))) {
        return;
      }
    }
    if (!disposed) {
      args.log(
        `the command ${memo.id} on ${memo.machineName} was never told to stop: the machine was not reachable until its time limit had passed`,
      );
    }
  }

  async function killCommand(memo: WorkMemo): Promise<void> {
    if (killing.has(memo.id) || (await killOnce(memo))) {
      return;
    }
    if (!killing.has(memo.id)) {
      killing.set(
        memo.id,
        killUntilDone(memo).finally(() => {
          killing.delete(memo.id);
        }),
      );
    }
  }

  async function workMemo(
    name: string,
    machineName: string,
    api: {
      conversationId: ConversationId;
      now(): number;
      memo<T extends WorkMemo>(
        name: string,
        context: object,
      ): Promise<T | undefined>;
      memo<T extends WorkMemo>(
        name: string,
        candidate: T,
        context: object,
      ): Promise<T>;
    },
    context: object,
    changes = true,
    limitMs?: number,
  ): Promise<
    { memo: WorkMemo; first: boolean } | { refusal: ToolExecutionResult }
  > {
    const earlier = await api.memo<WorkMemo>(name, context);
    if (earlier !== undefined) {
      return { memo: earlier, first: false };
    }
    const machine = await machines.resolve(
      machineName,
      await args.threadOf?.(api.conversationId),
    );
    const refusal = changes ? refused(machine) : null;
    if (refusal !== null) {
      return { refusal };
    }
    const candidate: WorkMemo = {
      id: randomUUID(),
      machineId: machine.id,
      machineName: machine.name,
      at: api.now(),
      ...(limitMs === undefined ? {} : { limitMs }),
    };
    const memo = await api.memo<WorkMemo>(name, candidate, context);
    return { memo, first: memo.id === candidate.id };
  }

  async function change(
    work: { memo: WorkMemo; first: boolean },
    path: string,
    signal: AbortSignal | undefined,
    now: number,
    send: (memo: WorkMemo) => Promise<
      | {
          status: "applied" | "repeated";
          path: string;
          created: boolean;
          bytes: number;
          diff: string;
        }
      | { status: "failed"; error: string }
    >,
  ): Promise<
    | { result: ToolExecutionResult }
    | {
        applied: {
          path: string;
          created: boolean;
          bytes: number;
          diff: string;
        };
      }
  > {
    const { memo, first } = work;
    const unsure = (why: string): { result: ToolExecutionResult } => {
      const message = `Whether ${path} on ${memo.machineName} was changed is not known: ${why} Read the file before changing it again.`;
      return {
        result: {
          isError: true,
          diagnostics: [{ severity: "error", code: CUT_OFF_CODE, message }],
          details: { machine: memo.machineName, path },
        },
      };
    };
    if (!first && now - memo.at > REPEAT_CHANGE_WITHIN_MS) {
      return unsure(
        `it was interrupted ${spanText(now - memo.at)} ago, longer than the machine remembers a change, so it was not sent again.`,
      );
    }
    try {
      const outcome = await reach(
        memo.machineName,
        signal,
        waitFor(first),
        () => send(memo),
      );
      if (outcome.status === "failed") {
        return {
          result: {
            output: text(outcome.error),
            isError: true,
            details: { machine: memo.machineName, path },
          },
        };
      }
      return { applied: outcome };
    } catch (error) {
      if (signal?.aborted !== true && error instanceof MachineUnreachable) {
        return unsure(
          `the machine has not been reachable for ${spanText(error.waitedMs)} (${reasonText(error.reason)}).`,
        );
      }
      throw error;
    }
  }

  const listParameters = obj({});
  const list = defineTool<typeof listParameters>({
    name: "machines",
    description:
      "List the machines this agent can reach: name, id, whether each is online, where its home directory is, and whether this thread made it. Sandboxes this thread did not make are only counted. Call it before the first use of bash, read, write or edit.",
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
          madeByThisThread: bool(),
        }),
      ),
      sandboxesNotListed: int(),
    }),
    execute: async (_input, api, context) => {
      const ownThreadId = await args.threadOf?.(api.conversationId);
      const { shown, hidden } = await machines.listFor(ownThreadId);
      const described = await Promise.all(
        shown.map(async (machine: Machine) => {
          const about = machine.online
            ? await client
                .describe(machine.id, {
                  signal: context.abortSignal,
                  timeoutMs: FILE_CALL_TIMEOUT_MS,
                })
                .catch(() => null)
            : null;
          return {
            id: machine.id,
            name: machine.name,
            online: machine.online,
            access: describeAccess(machine),
            platform: about?.platform ?? null,
            homeDirectory: about?.homeDirectory ?? null,
            madeByThisThread:
              ownThreadId !== undefined &&
              machine.ownerThreadId === ownThreadId,
          };
        }),
      );
      return {
        output: text(
          described.length === 0 && hidden === 0
            ? NO_MACHINES_TEXT
            : [
                ...described.map(
                  (machine) =>
                    `${machine.name} (id ${machine.id}): ${machine.online ? "online" : "offline"}, ${machine.access}${machine.platform === null ? "" : `, ${machine.platform}`}${machine.homeDirectory === null ? "" : `, home ${machine.homeDirectory}`}${machine.madeByThisThread ? ", made by this thread" : ""}`,
                ),
                ...(hidden === 0 ? [] : [hiddenText(hidden)]),
              ].join("\n"),
        ),
        structuredOutput: { machines: described, sandboxesNotListed: hidden },
        details: { machines: described },
      };
    },
  });

  const madeParameters = obj({});
  const made = defineTool<typeof madeParameters>({
    name: "thread_environments",
    description:
      "List what this thread made for itself: the machines it started, and the environments (working copies of projects, such as worktrees) it made on machines, each with its machine, path and state. Use it to find them again, for example after a long conversation.",
    parameters: madeParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      machines: arr(obj({ id: str(), name: str(), state: str() })),
      environments: arr(
        obj({
          id: str(),
          name: nullable(str()),
          provider: nullable(str()),
          machine: str(),
          machineId: str(),
          path: nullable(str()),
          status: str(),
        }),
      ),
    }),
    execute: async (_input, api) => {
      const listed =
        args.made === undefined
          ? { machines: [], environments: [] }
          : await listThreadEnvironments(
              args.made,
              await args.threadOf?.(api.conversationId),
            );
      return {
        output: text(describeThreadEnvironments(listed)),
        structuredOutput: listed,
        details: listed,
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
        description: `Seconds before the command is stopped. Default ${DEFAULT_EXEC_TIMEOUT_MS / 1000}, at most ${MAX_EXEC_TIMEOUT_MS / 1000}; from a script that can go to the background, at most the time the script has left. More is refused.`,
      }),
    ),
  });
  const bash = defineTool<typeof bashParameters>({
    name: "bash",
    description:
      "Run a command on a machine with bash (with sh on a machine that has no bash, with cmd.exe on Windows) and return its output and exit code. When it does not exit 0, `output` ends with a line in square brackets saying how it ended.",
    parameters: bashParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      exitCode: nullable(int()),
      output: str(),
      timedOut: bool(),
    }),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const askedMs =
        (input.timeout_seconds ?? DEFAULT_EXEC_TIMEOUT_MS / 1000) * 1000;
      if (askedMs > MAX_EXEC_TIMEOUT_MS) {
        const deadline = args.scriptDeadline?.(api.conversationId, api.callId);
        const mostMs = await api.memo(
          TIMEOUT_MEMO,
          deadline === undefined
            ? MAX_EXEC_TIMEOUT_MS
            : Math.min(
                MAX_LONG_EXEC_TIMEOUT_MS,
                Math.max(MAX_EXEC_TIMEOUT_MS, deadline - Date.now()),
              ),
          context,
        );
        if (askedMs > mostMs) {
          return {
            output: text(
              deadline === undefined
                ? MAX_TIMEOUT_REFUSAL
                : leftTimeoutRefusal(Math.floor(mostMs / 1000)),
            ),
            isError: true,
            details: { machine: input.machine, refused: "timeout" },
          };
        }
      }
      const timeoutMs = Math.round(Math.max(1_000, askedMs));
      const work = await workMemo(
        COMMAND_MEMO,
        input.machine,
        api,
        context,
        true,
        timeoutMs > MAX_EXEC_TIMEOUT_MS ? timeoutMs : undefined,
      );
      if ("refusal" in work) {
        return work.refusal;
      }
      const { memo, first } = work;
      const signal = context.abortSignal;
      let output = "";
      const uncollected = (
        kind: Uncollected,
        detail: string,
      ): ToolExecutionResult => {
        const message = uncollectedText(kind, memo.machineName, detail);
        return {
          ...(output.length === 0 ? {} : { output: text(output) }),
          isError: true,
          diagnostics: [{ severity: "error", code: CUT_OFF_CODE, message }],
          details: {
            machine: memo.machineName,
            uncollected: kind,
            output: `${output}${output.length === 0 || output.endsWith("\n") ? "" : "\n"}${message}`,
          },
        };
      };
      executingCommands.add(memo.id);
      try {
        if (first) {
          const env = await commandEnvironment(api.conversationId);
          await reach(memo.machineName, signal, waitFor(true), () =>
            client.commandStart(
              memo.machineId,
              {
                id: memo.id,
                command: input.command,
                cwd: input.cwd ?? null,
                env,
                timeoutMs,
              },
              {
                signal,
                timeoutMs: FILE_CALL_TIMEOUT_MS,
              },
            ),
          );
        }
        let offset = 0;
        for (;;) {
          const from = offset;
          const read = await reach(
            memo.machineName,
            signal,
            waitFor(false),
            () =>
              client.commandRead(
                memo.machineId,
                { id: memo.id, offset: from, waitMs: READ_WAIT_MS },
                {
                  signal,
                  timeoutMs: READ_WAIT_MS + CALL_HEADROOM_MS,
                },
              ),
          );
          if (read.chunk.length > 0) {
            api.output(read.chunk);
            output += read.chunk;
          }
          offset = read.nextOffset;
          if (read.state === "running") {
            continue;
          }
          if (read.state === "lost" || read.state === "unknown") {
            return uncollected(read.state, "");
          }
          if (read.state === "dropped") {
            return uncollected(
              "dropped",
              read.startError !== null
                ? `It could not be started: ${read.startError}`
                : exitLine(read, timeoutMs),
            );
          }
          if (read.startError !== null) {
            return {
              output: text(
                `The command could not be started on ${memo.machineName}: ${read.startError}`,
              ),
              isError: true,
              details: { machine: memo.machineName, cwd: read.cwd },
            };
          }
          const line = exitLine(read, timeoutMs);
          return {
            output: text(`${onOwnLine(output)}${line}`),
            structuredOutput: {
              exitCode: read.exitCode,
              output:
                failed(read) || read.truncated
                  ? `${onOwnLine(output)}[${line}]\n`
                  : output,
              timedOut: read.timedOut,
            },
            isError: failed(read),
            details: {
              machine: memo.machineName,
              cwd: read.cwd,
              exitCode: read.exitCode,
              output,
              timedOut: read.timedOut,
            },
          };
        }
      } catch (error) {
        if (signal?.aborted === true) {
          if (
            (args.scriptStopped?.(api.conversationId, api.callId) ??
              stops.requested(api.conversationId)) ||
            args.callerEnded?.(api.conversationId, api.callId) === true
          ) {
            await killCommand(memo);
          }
          throw error;
        }
        if (error instanceof MachineUnreachable) {
          return uncollected("unreachable", spanText(error.waitedMs));
        }
        throw error;
      } finally {
        executingCommands.delete(memo.id);
      }
    },
  });

  const readParameters = obj({
    machine: str({ description: MACHINE_PARAMETER }),
    path: str({
      description:
        "The file to read. Absolute, or relative to the home directory of the machine.",
    }),
    offset: opt(
      int({
        description: `Read a part of a text file: the character to start from. A part is at most ${READ_CHARS} characters; pass its next_offset to read on.`,
      }),
    ),
  });
  const read = defineTool<typeof readParameters>({
    name: "read",
    description: `Read a file on a machine. A text file gives its text, whole: one over ${READ_CHARS} characters is refused unless you ask for a part with offset. A picture (PNG, JPEG, GIF or WebP, told by its bytes) is shown to you as an image, made smaller on the machine to what you can see, with a note on how it was changed; in a script it is shown after the script's output, at most ${PICTURES_PER_MESSAGE} a script, and the script gets the note as \`content\` and the file's type, size and whether it was shown as \`picture\`, never its bytes.`,
    parameters: readParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      path: str(),
      content: str(),
      truncated: bool(),
      next_offset: nullable(int()),
      picture: opt(
        obj({
          mimeType: str(),
          width: nullable(int()),
          height: nullable(int()),
          bytes: int(),
          shown: bool(),
        }),
      ),
    }),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const { offset } = input;
      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
        return {
          output: text("offset must be a whole number from 0"),
          isError: true,
        };
      }
      const work = await workMemo(
        READ_MEMO,
        input.machine,
        api,
        context,
        false,
      );
      if ("refusal" in work) {
        return work.refusal;
      }
      const { memo, first } = work;
      const signal = context.abortSignal;
      const sight = await sightOf(api, context);
      let result;
      try {
        result = await reach(memo.machineName, signal, waitFor(first), () =>
          client.read(
            memo.machineId,
            {
              path: input.path,
              picture: sight.sees ? sight.limits : null,
              ...(offset === undefined ? {} : { offset }),
            },
            { signal, timeoutMs: FILE_CALL_TIMEOUT_MS },
          ),
        );
      } catch (error) {
        if (signal?.aborted !== true && error instanceof MachineUnreachable) {
          return {
            output: text(
              `${input.path} on ${memo.machineName} could not be read: the machine has not been reachable for ${spanText(error.waitedMs)} (${reasonText(error.reason)}).`,
            ),
            isError: true,
            details: { machine: memo.machineName, path: input.path },
          };
        }
        throw error;
      }
      if (result.status === "failed") {
        return {
          output: text(result.error),
          isError: true,
          details: { machine: memo.machineName, path: input.path },
        };
      }
      if (result.status === "picture") {
        return pictureResult({
          picture: result,
          machineName: memo.machineName,
          sight,
          nested: api.callId.includes("/"),
        });
      }
      if (result.truncated && offset === undefined) {
        return {
          output: text(tooLongToReadText(result.path, result.bytes)),
          isError: true,
          details: { machine: memo.machineName, path: result.path },
        };
      }
      const nextOffset = result.truncated
        ? (offset ?? 0) + result.content.length
        : null;
      return {
        output: text(
          nextOffset === null
            ? result.content
            : `${result.content}\n[The file has ${result.bytes} bytes. Read on with offset ${nextOffset}.]`,
        ),
        structuredOutput: {
          path: result.path,
          content: result.content,
          truncated: result.truncated,
          next_offset: nextOffset,
        },
        details: { machine: memo.machineName, path: result.path },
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
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const work = await workMemo(CHANGE_MEMO, input.machine, api, context);
      if ("refusal" in work) {
        return work.refusal;
      }
      const signal = context.abortSignal;
      const done = await change(work, input.path, signal, api.now(), (memo) =>
        client.write(
          memo.machineId,
          { id: memo.id, path: input.path, content: input.content },
          { signal, timeoutMs: FILE_CALL_TIMEOUT_MS },
        ),
      );
      if ("result" in done) {
        return done.result;
      }
      const result = done.applied;
      const machineName = work.memo.machineName;
      return {
        output: text(
          `${result.created ? "Created" : "Replaced"} ${result.path} on ${machineName} (${result.bytes} bytes).`,
        ),
        structuredOutput: { path: result.path, created: result.created },
        details: {
          machine: machineName,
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
    replay: "safe",
    structuredOutputSchema: obj({ path: str() }),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const work = await workMemo(CHANGE_MEMO, input.machine, api, context);
      if ("refusal" in work) {
        return work.refusal;
      }
      const signal = context.abortSignal;
      const done = await change(work, input.path, signal, api.now(), (memo) =>
        client.edit(
          memo.machineId,
          {
            id: memo.id,
            path: input.path,
            oldText: input.old_text,
            newText: input.new_text,
          },
          { signal, timeoutMs: FILE_CALL_TIMEOUT_MS },
        ),
      );
      if ("result" in done) {
        return done.result;
      }
      const result = done.applied;
      const machineName = work.memo.machineName;
      return {
        output: text(`Edited ${result.path} on ${machineName}.`),
        structuredOutput: { path: result.path },
        details: {
          machine: machineName,
          path: result.path,
          created: false,
          diff: result.diff,
        },
      };
    },
  });

  const saveParameters = obj({
    attachment: str({
      description:
        "The id of a file attached to a message, as the message lists it.",
    }),
    machine: str({ description: MACHINE_PARAMETER }),
    path: str({
      description:
        "Where to put it. Absolute, or relative to the home directory of the machine. Missing directories are created; a file already there is replaced.",
    }),
  });
  const save = defineTool<typeof saveParameters>({
    name: SAVE_ATTACHMENT_TOOL,
    description:
      "Put a file attached to a message onto a machine, byte for byte, so that commands there can work on it.",
    parameters: saveParameters,
    replay: "safe",
    structuredOutputSchema: obj({
      path: str(),
      bytes: int(),
      created: bool(),
    }),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      const attachments = args.attachments;
      if (attachments === undefined) {
        return {
          output: text("Attached files cannot be read on this server."),
          isError: true,
        };
      }
      const signal = context.abortSignal;
      const read = (offset: number, length?: number) =>
        attachments.read(api.conversationId, {
          path: input.attachment,
          offset,
          ...(length === undefined ? {} : { length }),
        });
      let name: string;
      let size: number;
      let sha256: string;
      try {
        const hash = createHash("sha256");
        const first = await read(0, PUT_CHUNK_BYTES);
        name = first.name;
        size = first.sizeBytes;
        hash.update(first.bytes);
        for (
          let offset = first.bytes.length;
          offset < size;
          offset += PUT_CHUNK_BYTES
        ) {
          hash.update((await read(offset, PUT_CHUNK_BYTES)).bytes);
        }
        sha256 = hash.digest("hex");
      } catch (error) {
        return {
          output: text(
            `There is no attached file with the id ${input.attachment} in this thread (${reasonText(error)}).`,
          ),
          isError: true,
        };
      }
      const work = await workMemo(CHANGE_MEMO, input.machine, api, context);
      if ("refusal" in work) {
        return work.refusal;
      }
      const done = await change(
        work,
        input.path,
        signal,
        api.now(),
        async (memo) => {
          for (let offset = 0; ;) {
            const chunk = await read(offset, PUT_CHUNK_BYTES);
            const outcome = await client.putFile(
              memo.machineId,
              {
                id: memo.id,
                path: input.path,
                offset,
                data: Buffer.from(chunk.bytes).toString("base64"),
                size,
                sha256,
              },
              {
                signal,
                timeoutMs: FILE_CALL_TIMEOUT_MS,
              },
            );
            if (outcome.status !== "received") {
              return outcome;
            }
            offset = outcome.next;
          }
        },
      );
      if ("result" in done) {
        return done.result;
      }
      const result = done.applied;
      const machineName = work.memo.machineName;
      return {
        output: text(
          `${result.created ? "Saved" : "Replaced"} ${result.path} on ${machineName} with ${name} (${sizeText(result.bytes)}).`,
        ),
        structuredOutput: {
          path: result.path,
          bytes: result.bytes,
          created: result.created,
        },
        details: {
          machine: machineName,
          path: result.path,
          created: result.created,
          diff: "",
        },
      };
    },
  });

  const tools: AgentTool[] = [
    { tool: list as ToolRegistration, presenter: DEFAULT_TOOL_PRESENTER },
    { tool: made as ToolRegistration, presenter: DEFAULT_TOOL_PRESENTER },
    { tool: bash as ToolRegistration, presenter: commandPresenter },
    { tool: read as ToolRegistration, presenter: readPresenter },
    { tool: write as ToolRegistration, presenter: fileChangePresenter("add") },
    {
      tool: edit as ToolRegistration,
      presenter: fileChangePresenter("update"),
    },
    { tool: save as ToolRegistration, presenter: fileChangePresenter("add") },
  ];
  return {
    tools,
    stopLeftover(memos) {
      const memo = memos?.[COMMAND_MEMO];
      if (isWorkMemo(memo) && !executingCommands.has(memo.id)) {
        void killCommand(memo);
      }
    },
    dispose() {
      disposed = true;
    },
  };
}
