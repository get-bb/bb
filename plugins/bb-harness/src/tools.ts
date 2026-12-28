import type { Client, People } from "@get-bb/plugin";
import {
  defineTool,
  type ConversationId,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { num, obj } from "@earendil-works/pi-schema";
import { DEFAULT_TOOL_PRESENTER, type ToolPresenter } from "./translate.js";

export interface AgentTool {
  tool: ToolRegistration;
  presenter: ToolPresenter;
}

/**
 * A tool runs in bb's own process, so without this it could reach everything in
 * the bb. It has the rights of its thread's agent, as any other agent.
 */
export function asAgentOf(
  threadOf: (conversationId: ConversationId) => Promise<string | undefined>,
  actAs: Client<typeof People>["actAs"],
  tool: ToolRegistration,
): ToolRegistration {
  const { execute } = tool;
  return {
    ...tool,
    execute: async (args, api, context) => {
      const thread = await threadOf(api.conversationId);
      if (thread === undefined)
        throw new Error("This conversation belongs to no thread of this bb");
      return actAs({ thread }, async () => execute(args, api, context));
    },
  };
}

const MAX_WAIT_SECONDS = 600;
const WAIT_POLL_MS = 250;

export function pause(
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error("Aborted"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const waitParameters = obj({ seconds: num() });

export const waitTool: AgentTool = {
  tool: defineTool<typeof waitParameters>({
    name: "wait",
    description:
      "Wait for a number of seconds before going on. Use it to give something outside this conversation time to finish.",
    parameters: waitParameters,
    replay: "safe",
    execute: async (args, api, context) => {
      const seconds = Math.max(0, Math.min(MAX_WAIT_SECONDS, args.seconds));
      const startedAt = await api.memo("wait.startedAt", api.now(), context);
      const until = startedAt + seconds * 1000;
      let announced = 0;
      for (;;) {
        const elapsed = Math.floor((api.now() - startedAt) / 1000);
        while (announced < Math.min(elapsed, seconds)) {
          announced += 1;
          api.output(`waited ${announced}s of ${seconds}s\n`);
        }
        const left = until - api.now();
        if (left <= 0) {
          break;
        }
        await pause(Math.min(left, WAIT_POLL_MS), context.abortSignal);
      }
      return { output: [{ type: "text", text: `Waited ${seconds} seconds.` }] };
    },
  }) as ToolRegistration,
  presenter: DEFAULT_TOOL_PRESENTER,
};
