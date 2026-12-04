import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { ApprovalSignal, createApprovalGate } from "./src/approvals.js";
import { createPiBridge, reportProblem, type PiBridge } from "./src/bridge.js";
import { providerDeclaration } from "./src/declaration.js";
import { createEchoModels } from "./src/echo-model.js";
import { createServerHarness, PI_CONTEXT } from "./src/harness.js";
import {
  machineHostContract,
  machineHostSignals,
} from "./src/machine-contract.js";
import { createMachineTools } from "./src/machine-tools.js";
import { createMachines, type PermissionMode } from "./src/machines.js";
import { waitTool, type AgentTool } from "./src/tools.js";

export default function plugin(bb: BbPluginApi): void {
  const echo = createEchoModels();
  const machines = createMachines(() => bb.sdk.hosts.list());
  const tools: AgentTool[] = [
    waitTool,
    ...createMachineTools({
      client: bb.hosts.experimental_client({
        contract: machineHostContract,
        experimental_signals: machineHostSignals,
      }),
      machines,
    }),
  ];
  const toolsExtension = {
    name: "bb.tools",
    tools: tools.map((entry) => entry.tool),
  };
  const log = (message: string, detail?: unknown): void => {
    bb.log.warn(
      detail === undefined
        ? message
        : `${message}: ${detail instanceof Error ? detail.message : String(detail)}`,
    );
  };
  const bridges = new Set<PiBridge>();
  bb.events.on("thread.deleted", async ({ thread }) => {
    if (thread.providerId !== providerDeclaration.id) {
      return;
    }
    await Promise.all(
      [...bridges].map((bridge) =>
        bridge.threadDeleted(thread.id).catch((error: unknown) => {
          log(`the deletion of thread ${thread.id} was not carried out`, error);
        }),
      ),
    );
  });
  const registered = bb.providers.register({
    ...providerDeclaration,
    experimental_placement: "server",
    experimental_serverBridge: (host) => {
      const permissionModes = new Map<string, PermissionMode>();
      const approvals = createApprovalGate({
        machines,
        threadOf: (conversationId) => server.threadOf(conversationId),
        permissionModeOf: (threadId) => permissionModes.get(threadId),
        abandoned: () => bridge.disposed(),
        log,
        ask: async (threadId, question) => {
          await bridge.syncNow(threadId);
          const resolution = await host.requestInteraction({
            threadId,
            providerTurnId: null,
            payload: {
              kind: "approval",
              subject: {
                kind: "command",
                itemId: `tool:${question.callId}`,
                command: question.command,
                cwd: `${question.machineName}:${question.cwd ?? "~"}`,
                actions: [],
                sessionGrant: null,
              },
              reason: `Run on ${question.machineName}`,
              availableDecisions: ["allow_once", "deny"],
            },
          });
          return "decision" in resolution && resolution.decision !== "deny";
        },
        answer: async (_threadId, taskId, callId, allow) => {
          const harness = await server.current();
          await harness.signal(
            taskId,
            ApprovalSignal,
            callId,
            { allow },
            PI_CONTEXT,
          );
        },
      });
      const server = createServerHarness({
        directory: bb.storage.experimental_directory(),
        extensions: [toolsExtension, approvals],
        resolveModels: () => echo.models,
        onReport: reportProblem(log),
        onReopenedLate: () => {
          void bridge.reconcileAfterLateReopen().catch((error: unknown) => {
            log(
              "leftover work was not stopped after the storage came back",
              error,
            );
          });
        },
        log,
      });
      const bridge: PiBridge = createPiBridge({
        harness: server,
        host,
        log,
        permissionModes,
        presenters: new Map(
          tools.map((entry) => [entry.tool.name, entry.presenter]),
        ),
      });
      bridges.add(bridge);
      return {
        ...bridge,
        dispose: async () => {
          bridges.delete(bridge);
          await bridge.dispose?.();
        },
      };
    },
  });
  bb.onDispose(() => {
    registered.dispose();
  });
}
