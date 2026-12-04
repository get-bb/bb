import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createPiBridge, reportProblem, type PiBridge } from "./src/bridge.js";
import { providerDeclaration } from "./src/declaration.js";
import { createEchoModels } from "./src/echo-model.js";
import { createAgentModels } from "./src/models.js";
import { createSignIns, registerSignInsRpc } from "./src/sign-ins/service.js";
import { SYSTEM_PROMPT } from "./src/system-prompt.js";
import { createServerHarness, testSeam } from "./src/harness.js";
import { machineHostContract } from "./src/machine-contract.js";
import { createMachineTools, createStopLedger } from "./src/machine-tools.js";
import { createMachines } from "./src/machines.js";
import { waitTool, type AgentTool } from "./src/tools.js";

export default function plugin(bb: BbPluginApi): void {
  const echo = createEchoModels();
  const machines = createMachines(() => bb.sdk.hosts.list());
  const log = (message: string, detail?: unknown): void => {
    bb.log.warn(
      detail === undefined
        ? message
        : `${message}: ${detail instanceof Error ? detail.message : String(detail)}`,
    );
  };
  const signIns = createSignIns({
    directory: bb.storage.experimental_directory(),
    agentName: "bb",
    log,
  });
  registerSignInsRpc(bb, signIns);
  const agentModels = createAgentModels({
    echo: echo.models,
    offerEcho: () => process.env.BB_SERVER_AGENT_ECHO === "1",
    providers: signIns.providers,
    store: signIns.store,
  });
  const stops = createStopLedger();
  const machineTools = createMachineTools({
    client: bb.hosts.experimental_client({ contract: machineHostContract }),
    machines,
    stops,
    log: (message, detail) => {
      log(message, detail);
    },
    waits: testSeam,
  });
  const tools: AgentTool[] = [waitTool, ...machineTools.tools];
  const toolsExtension = {
    name: "bb.tools",
    tools: tools.map((entry) => entry.tool),
  };
  const bridges = new Set<PiBridge>();
  const pickers = new Set<() => void>();
  signIns.store.onChange(() => {
    for (const refresh of pickers) {
      refresh();
    }
  });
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
      const server = createServerHarness({
        directory: bb.storage.experimental_directory(),
        extensions: [toolsExtension],
        resolveModels: () => agentModels.models,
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
        presenters: new Map(
          tools.map((entry) => [entry.tool.name, entry.presenter]),
        ),
        stops,
        stopLeftover: machineTools.stopLeftover,
        agent: {
          settingsFor: (options) => ({
            ...agentModels.settingsFor(options),
            instructions: SYSTEM_PROMPT,
          }),
          contextWindowOf: agentModels.contextWindowOf,
        },
      });
      bridges.add(bridge);
      const refreshPickers = (): void => host.modelsChanged();
      pickers.add(refreshPickers);
      return {
        ...bridge,
        listModels: async () => ({ models: agentModels.list() }),
        dispose: async () => {
          pickers.delete(refreshPickers);
          bridges.delete(bridge);
          await bridge.dispose?.();
        },
      };
    },
  });
  bb.onDispose(() => {
    machineTools.dispose();
    signIns.dispose();
    registered.dispose();
  });
}
