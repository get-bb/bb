import type { Client, Threads } from "@get-bb/plugin";
import {
  previewDirective,
  type BrowserAutomation,
} from "bb-plugin-browser-automation/contract";
import { z } from "zod";
import { agentTool, defineAgentDocument } from "../contract.js";
import { accountOptionId, providerOfAccount } from "./sign-ins/accounts.js";
import { ECHO_PROVIDER } from "./echo-model.js";
import { PROVIDER_ID } from "./declaration.js";
import { ceilingRefusal, type Machines } from "./machines.js";

const children = defineAgentDocument({
  name: "harness-delegations",
  schema: z.strictObject({ ids: z.array(z.string()).max(32) }),
  initial: () => ({ ids: [] }),
});
export function delegationTools(
  threads: Pick<Client<typeof Threads>, "spawn" | "get" | "output">,
) {
  return [
    agentTool({
      name: "delegate",
      description:
        "Start a visible bb harness child in this project. The child has full harness tools and its own usage. Ask only for explicitly delegated tasks. Its result returns to this conversation automatically; do not poll.",
      input: z.strictObject({
        title: z.string().trim().min(1).max(120),
        prompt: z.string().trim().min(1).max(8000),
      }),
      executionMode: "sequential",
      async execute({ title, prompt }, { threadId, documents, signal, model }) {
        const parent = await threads.get(threadId);
        signal.throwIfAborted();
        if (parent.archivedAt !== null)
          throw new Error("Cannot delegate from an archived thread.");
        const provider = providerOfAccount(model.provider);
        const child = await threads.spawn({
          projectId: parent.projectId,
          providerId: PROVIDER_ID,
          model:
            provider === ECHO_PROVIDER
              ? model.modelId
              : provider + "/" + model.modelId,
          sessionOptions:
            provider === ECHO_PROVIDER
              ? {}
              : { [accountOptionId(provider)]: model.provider },
          environment: { type: "project-default" },
          parentThreadId: threadId,
          parentNotifications: "auto",
          title,
          prompt,
          visibility: "visible",
        });
        await documents.update(children, (current) => ({
          ids: [...current.ids, child.id].slice(-32),
        }));
        return "Started @thread:" + child.id + ". The result will arrive here.";
      },
    }),
    agentTool({
      name: "delegated_work",
      description:
        "Review recent delegated thread IDs, or read the latest output of one of those children by id. Do not poll.",
      input: z.strictObject({ childId: z.string().min(1).optional() }),
      async execute({ childId }, { threadId, documents }) {
        const { ids } = await documents.read(children);
        if (!childId) return JSON.stringify(ids);
        if (!ids.includes(childId))
          throw new Error("Not a recent delegation of this agent");
        const child = await threads.get(childId);
        if (
          child.parentThreadId !== threadId ||
          child.providerId !== PROVIDER_ID
        )
          throw new Error("Not a child of this thread");
        return JSON.stringify({
          status: child.status,
          output: (await threads.output(childId))?.slice(0, 16000),
        });
      },
    }),
  ];
}

const browserAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open"), machine: z.string().min(1) }),
  z.strictObject({
    action: z.literal("run"),
    sessionId: z.uuid(),
    script: z.string().min(1).max(12000),
  }),
  z.strictObject({ action: z.literal("close"), sessionId: z.uuid() }),
]);
type Automation = Pick<
  Client<typeof BrowserAutomation>,
  "open" | "list" | "run" | "close"
>;
export function browserTool(
  service: () => Automation | undefined,
  machines: Machines,
) {
  return agentTool({
    name: "browser",
    description:
      'Use Browser Automation: open a headless browser on a named machine, run a trusted JavaScript script such as const p=await browser.getPage("main"); await p.goto("https://example.com"); await p.snapshot(), or close your session. Copy previewDirective once as a standalone line immediately after open. Close when done. No desktop sessions.',
    executionMode: "sequential",
    input: z.strictObject({ request: browserAction }),
    async execute({ request }, { threadId, signal }) {
      const browser = service();
      if (!browser)
        throw new Error("Enable Browser Automation in Settings first.");
      async function fullMachine(name: string) {
        const machine = await machines.resolve(name, threadId);
        const refusal = ceilingRefusal(machine);
        if (refusal) throw new Error(refusal);
        signal.throwIfAborted();
        return machine.id;
      }
      if (request.action === "open") {
        const hostId = await fullMachine(request.machine);
        const session = await browser.open({
          threadId,
          selection: { backend: "local", hostId },
        });
        return JSON.stringify({
          sessionId: session.id,
          previewDirective: previewDirective(session.id),
        });
      }
      const sessionId = request.sessionId;
      const owned = (await browser.list({ threadId })).find(
        (s) =>
          s.id === sessionId &&
          s.threadId === threadId &&
          s.backend === "local",
      );
      if (!owned) throw new Error("Not a headless browser of this thread");
      signal.throwIfAborted();
      if (request.action === "close") {
        await browser.close({ threadId, sessionId });
        return "Closed browser.";
      }
      await fullMachine(owned.hostId);
      const result = await browser.run({
        threadId,
        sessionId,
        script: request.script,
        timeoutMs: 30000,
      });
      return { text: JSON.stringify(result), isError: result.exitCode !== 0 };
    },
  });
}
