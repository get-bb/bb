import { join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { PiBridge } from "./bridge.js";
import type { ServerHarness } from "./harness.js";
import {
  createCodeMode,
  createScriptLedger,
  type ScriptWorkers,
} from "./code-mode.js";
import { createJobTools } from "./job-tools.js";
import type {
  MachineToolsArgs,
  MachineTools,
  StopLedger,
} from "./machine-tools.js";
import { createNestedCalls, parentCallIdOf } from "./nested-calls.js";
import { createScriptJobs } from "./script-jobs.js";
import { createScriptOutputs } from "./script-outputs.js";
import { createScriptSpool } from "./script-spool.js";

export type ScriptMachineBindings = Pick<
  MachineToolsArgs,
  "callerEnded" | "scriptStopped" | "scriptDeadline"
>;

interface ScriptRuntimeArgs {
  directory: string;
  backgroundJobs: boolean;
  workers?: ScriptWorkers;
  stops: StopLedger;
  stopLeftover: MachineTools["stopLeftover"];
  held(threadId: string): Promise<boolean>;
  check?(threadId: string): Promise<void>;
  log(message: string, detail?: unknown): void;
}

interface Mounted {
  server: ServerHarness;
  bridge: PiBridge;
}

export type ScriptRuntime = ReturnType<typeof createScriptRuntime>;

export function createScriptRuntime(args: ScriptRuntimeArgs) {
  const mounted = new Set<Mounted>();
  const scripts = createScriptLedger();
  const nested = createNestedCalls();
  const outputs = createScriptOutputs({
    directory: join(args.directory, "script-outputs"),
  });

  async function threadOf(id: ConversationId) {
    for (const { server } of mounted) {
      const thread = await server.threadOf(id);
      if (thread !== undefined) return thread;
    }
    return undefined;
  }

  async function route(
    id: ConversationId,
    send: (bridge: PiBridge, threadId: string) => Promise<void>,
  ) {
    const thread = await threadOf(id);
    if (thread === undefined) return;
    await args.check?.(thread);
    let failure: unknown = new Error("No bridge holds thread " + thread);
    for (const { bridge } of mounted) {
      try {
        await send(bridge, thread);
        return;
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  const jobs = args.backgroundJobs
    ? createScriptJobs({
        spool: createScriptSpool(join(args.directory, "script-jobs")),
        async harness(id) {
          for (const { server } of mounted) {
            if ((await server.threadOf(id)) !== undefined)
              return server.current();
          }
          throw new Error("Detached script conversation " + id);
        },
        stopRequested: args.stops.requested,
        stopLeftover: args.stopLeftover,
        log: args.log,
        notices: {
          deliver: (id, key, text) =>
            route(id, (bridge, thread) => bridge.notice(thread, key, text)),
          async busy(id) {
            const thread = await threadOf(id);
            return (
              thread !== undefined &&
              [...mounted].some(({ bridge }) => bridge.working(thread))
            );
          },
          async held(id) {
            const thread = await threadOf(id);
            return thread === undefined || args.held(thread);
          },
        },
        views: {
          show: (id, view, opening) =>
            route(id, (bridge, thread) =>
              bridge.showJob(thread, view, opening),
            ),
        },
      })
    : undefined;

  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts,
    jobs,
    outputs,
    workers: args.workers,
    check:
      args.check &&
      (async (id) => {
        const thread = await threadOf(id);
        if (!thread) throw new Error("Detached script conversation " + id);
        await args.check?.(thread);
      }),
  });

  const machine: ScriptMachineBindings = {
    callerEnded(id, callId) {
      const parent = parentCallIdOf(callId);
      return parent !== undefined && scripts.hasEnded(id, parent);
    },
    scriptStopped(id, callId) {
      const parent = parentCallIdOf(callId);
      return parent === undefined ? undefined : jobs?.stopRequested(id, parent);
    },
    scriptDeadline(id, callId) {
      const parent = parentCallIdOf(callId);
      const life =
        parent === undefined ? undefined : jobs?.lifetimeOf(id, parent);
      return life?.limit === "job" ? life.deadline : undefined;
    },
  };

  return {
    codeMode,
    forgetProgram(id: ConversationId, parent: string) {
      nested.of(id).forget(parent);
    },
    threadOf,
    machine,
    bridge(server: ServerHarness) {
      return {
        jobs,
        nested,
        outputs: {
          async removeConversation(id: ConversationId) {
            nested.clear(id);
            await outputs.removeConversation(id);
            await jobs?.removeConversation(await server.current(), id);
          },
        },
      };
    },
    tools: [...(jobs ? createJobTools(jobs) : []), outputs.tool],
    mount(runtime: Mounted) {
      mounted.add(runtime);
      return () => mounted.delete(runtime);
    },
    async unarchived(threadId: string) {
      if (!jobs) return;
      for (const { server } of mounted) {
        const conversation = await server.conversationOf(threadId);
        if (conversation) jobs.tellHeld(conversation.id);
      }
    },
    async close() {
      jobs?.dispose();
      mounted.clear();
      await codeMode.close();
    },
  };
}
