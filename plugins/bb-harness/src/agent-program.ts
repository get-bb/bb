import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  defineTask,
  NestedCallDoc,
  ToolTask,
  type ConversationId,
} from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { z } from "zod";
import type { AgentProgram, AgentProgramResult } from "../contract.js";
import {
  sandboxAssets,
  SCRIPT_MEMORY_BYTES,
  type ScriptWorkers,
} from "./code-mode.js";
import { isPluginToolExtension, type PluginTools } from "./plugin-tools.js";
import { PI_CONTEXT, type ServerHarness } from "./harness.js";

export const programPrefix = "bb-program:";
const toolArgs = z.record(z.string(), z.json());
type Input = { parent: string; name: string; args: Record<string, JsonValue> };
type Result = { error: string } | { value: JsonValue };
export const programCall = defineTask<
  Input,
  { phase: "start" | "finish" },
  Result
>({
  name: "bb.program.call",
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: {
    start: async ({ id, input }, runtime, context) => {
      await runtime.commit(async (tx) => {
        const member = await tx.doc(NestedCallDoc, id, "call", null);
        const child = await tx.createTask(
          ToolTask,
          {
            kind: "nested",
            parent: id,
            parentCallId: input.parent,
            key: "call",
            progress: false,
            call: {
              type: "toolCall",
              id: input.parent + "/call",
              name: input.name,
              arguments: input.args,
            },
          },
          { ownership: { kind: "task", taskId: id } },
        );
        member.taskId = child;
        member.kind = "nested";
        return {
          status: "waiting",
          checkpoint: { phase: "finish" },
          on: [child],
          policy: "allSettled",
        };
      }, context);
    },
    finish: async ({ id }, runtime, context) => {
      const ran = (await runtime.snapshot(NestedCallDoc, id, "call", context))
        ?.result;
      const value = ran?.structuredOutput;
      const result: Result =
        !ran || (ran.isError && !(ran.structured && value !== undefined))
          ? {
              error:
                (typeof value === "string" && value) ||
                ran?.diagnostics.map((d) => d.message).join("\n") ||
                "Program tool failed",
            }
          : { value: value ?? null };
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result },
        }),
        context,
      );
    },
  },
  abort: (_, runtime, context) =>
    runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context,
    ),
});

const PROGRAM_TIMEOUT_MS = 5 * 60_000;
const PROGRAM_CALLS = 1000;

export async function executeProgram(args: {
  server: ServerHarness;
  threadId: string;
  program: AgentProgram;
  signal: AbortSignal;
  workers?: ScriptWorkers;
  names: readonly string[];
  pluginTools?: PluginTools;
  check(): Promise<void>;
  forget(id: ConversationId, parent: string): void;
}): Promise<AgentProgramResult> {
  const { server, threadId, program } = args;
  const signal = AbortSignal.any([
    args.signal,
    program.signal,
    AbortSignal.timeout(PROGRAM_TIMEOUT_MS),
  ]);
  signal.throwIfAborted();
  const code = z.string().min(1).max(131072).parse(program.code);
  const store = toolArgs.parse(program.store);
  const conversation = await server.conversationOf(threadId);
  if (!conversation)
    throw new Error("Start the agent conversation before running a program.");
  const harness = await server.current();
  await args.pluginTools?.restore(harness, conversation.id);
  const agent = await conversation.agent(PI_CONTEXT);
  const names = new Set(args.names);
  if (args.pluginTools) {
    for (const ext of agent.extensions) {
      if (isPluginToolExtension(ext.name))
        for (const tool of ext.tools ?? []) names.add(tool.name);
    }
  }
  const fixtures =
    program.fixtures === undefined
      ? undefined
      : toolArgs.parse(program.fixtures);
  const tools = agent.callable.filter(
    (t) =>
      names.has(t.name) && t.name !== "codemode" && !t.name.startsWith("pi."),
  );
  const pending = new Set<Promise<unknown>>();
  let calls = 0;
  const call = async (name: string, input: unknown, abort: AbortSignal) => {
    if (++calls > PROGRAM_CALLS)
      throw new Error("Program tool call limit exceeded.");
    if (fixtures !== undefined) {
      if (!Object.hasOwn(fixtures, name))
        throw new Error("Missing fixture for " + name);
      return fixtures[name];
    }
    const parent = programPrefix + crypto.randomUUID();
    await args.check();
    abort.throwIfAborted();
    const task = await conversation.commit(
      (tx) =>
        tx.createTask(
          programCall,
          {
            parent,
            name,
            args: toolArgs.parse(input ?? {}),
          },
          {
            ownership: { kind: "conversation" },
            background: true,
            abandonOnRestart: true,
          },
        ),
      PI_CONTEXT,
    );
    const cancel = () => {
      void harness.abortTask(task, PI_CONTEXT).catch(() => {});
    };
    abort.addEventListener("abort", cancel, { once: true });
    if (abort.aborted) cancel();
    try {
      const { state } = await harness.waitForTask(task, PI_CONTEXT);
      abort.throwIfAborted();
      if (state.outcome.status !== "completed")
        throw new Error("Program tool interrupted.");
      const result = state.outcome.result;
      if ("error" in result) throw new Error(result.error);
      return result.value;
    } finally {
      abort.removeEventListener("abort", cancel);
      args.forget(conversation.id, parent);
    }
  };
  let exited: Promise<void> | undefined;
  const sandbox = new CodemodeSandbox({
    onWorkerStarted(done) {
      exited = done;
    },
    ...sandboxAssets(dirname(fileURLToPath(import.meta.url))),
    acquireWorker: args.workers?.acquire,
    memoryLimitBytes: SCRIPT_MEMORY_BYTES,
    timeoutMs: PROGRAM_TIMEOUT_MS,
    tools: tools.map(({ name, description }) => ({
      name,
      description,
      execute(input, { signal: inner }) {
        const run = call(name, input, AbortSignal.any([signal, inner]));
        pending.add(run);
        return run.finally(() => pending.delete(run));
      },
    })),
  });
  try {
    const result = await sandbox.execute(code, { signal, store });
    signal.throwIfAborted();
    if (!result.ok) throw new Error(result.error.message);
    if (pending.size)
      throw new Error("Await every program tool call before returning.");
    await args.check();
    const next = { ...store, ...result.storeWrites.set };
    for (const key of result.storeWrites.delete) delete next[key];
    return { value: result.value, store: next };
  } finally {
    await sandbox.close();
    await Promise.allSettled(pending);
    await exited;
  }
}
