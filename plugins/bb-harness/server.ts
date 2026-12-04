import type { ConversationId } from "@earendil-works/pi-durable";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { aiServiceDeclaration } from "./src/ai-service.js";
import { createAttachments } from "./src/attachments.js";
import { createPiBridge, reportProblem, type PiBridge } from "./src/bridge.js";
import {
  EXPERIMENT_KEY,
  PROVIDER_ID,
  providerDeclaration,
  SDK_SKILL,
} from "./src/declaration.js";
import { largeWindowOverrides } from "./src/compact-at.js";
import { createEchoModels } from "./src/echo-model.js";
import { createAgentModels } from "./src/models.js";
import { createSignIns, registerSignInsRpc } from "./src/sign-ins/service.js";
import { systemPromptFor } from "./src/system-prompt.js";
import { createBbTool } from "./src/bb-tool.js";
import {
  createServerHarness,
  testSeam,
  type ServerHarness,
} from "./src/harness.js";
import { machineHostContract } from "./src/machine-contract.js";
import { createMachineTools, createStopLedger } from "./src/machine-tools.js";
import { createMachines } from "./src/machines.js";
import {
  describeThreadMade,
  type ThreadMadeSource,
} from "./src/thread-made.js";
import {
  codeModeSettings,
  createCodeMode,
  createScriptLedger,
  SCRIPT_PRESENTER,
  SCRIPT_TOOL_NAME,
  toCodeMode,
} from "./src/code-mode.js";
import { createNestedCalls, parentCallIdOf } from "./src/nested-calls.js";
import { createPluginTools } from "./src/plugin-tools.js";
import { createSkillTool } from "./src/skill-tool.js";
import { waitTool, type AgentTool } from "./src/tools.js";

export default function plugin(bb: BbPluginApi): void {
  const on = bb.experimental_experiment(EXPERIMENT_KEY);
  bb.agents.configure((context) => ({
    tools: [],
    skills: on && context.provider.id === PROVIDER_ID ? [SDK_SKILL] : [],
  }));
  if (!on) {
    return;
  }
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
    offerEcho: () => process.env.BB_HARNESS_ECHO === "1",
    providers: signIns.providers,
    store: signIns.store,
  });
  bb.experimental_aiServices.register(aiServiceDeclaration(agentModels));
  const stops = createStopLedger();
  const settings = bb.settings.define(codeModeSettings);
  const scripts = createScriptLedger();
  const nested = createNestedCalls();
  const codeMode = createCodeMode({ hooks: nested.hooks, scripts });
  const hostClient = bb.hosts.experimental_client({
    contract: machineHostContract,
  });
  const attachments = createAttachments({
    threadOf: (conversationId) => threadOf(conversationId),
    models: () => agentModels.models,
  });
  const machineTools = createMachineTools({
    attachments,
    client: hostClient,
    machines,
    stops,
    threadOf: (conversationId) => threadOf(conversationId),
    log: (message, detail) => {
      log(message, detail);
    },
    waits: testSeam,
    callerEnded: (callId) => {
      const parent = parentCallIdOf(callId);
      return parent !== undefined && scripts.hasEnded(parent);
    },
  });
  const madeSource: ThreadMadeSource = {
    machines: (threadId) =>
      bb.sdk.hosts.list({ ownerThreadId: threadId, includeCreating: true }),
    environments: (threadId) =>
      bb.sdk.environments.list({ heldBy: `thread:${threadId}`, limit: 100 }),
    machineName: async (hostId) =>
      (await bb.sdk.hosts.get({ hostId }).catch(() => null))?.name ?? hostId,
  };
  const harnesses = new Set<ServerHarness>();
  const threadOf = async (
    conversationId: ConversationId,
  ): Promise<string | undefined> => {
    for (const harness of harnesses) {
      const threadId = await harness.threadOf(conversationId);
      if (threadId !== undefined) {
        return threadId;
      }
    }
    return undefined;
  };
  const bbTool = createBbTool({ sdk: () => bb.sdk, threadOf });
  const skillTool = createSkillTool({
    skills: () => bb.sdk.skills,
    projectOf: async (conversationId) => {
      const threadId = await threadOf(conversationId);
      return threadId === undefined
        ? undefined
        : (await bb.sdk.threads.get({ threadId })).projectId;
    },
    machines,
    client: hostClient,
  });
  const tools: AgentTool[] = [
    waitTool,
    ...machineTools.tools,
    bbTool,
    skillTool,
  ];
  const toolsExtension = {
    name: "bb.tools",
    tools: tools.map((entry) => entry.tool),
    hooks: [attachments.hook],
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
        extensions: [toolsExtension, ...codeMode.extensions],
        resolveModels: () => agentModels.models,
        compaction: {
          modelOverrides: largeWindowOverrides(() => agentModels.models),
        },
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
      harnesses.add(server);
      attachments.use(host);
      const bridge: PiBridge = createPiBridge({
        harness: server,
        host,
        log,
        presenters: new Map([
          ...tools.map((entry) => [entry.tool.name, entry.presenter] as const),
          [SCRIPT_TOOL_NAME, SCRIPT_PRESENTER],
        ]),
        stops,
        stopLeftover: machineTools.stopLeftover,
        agent: {
          settingsFor: (options) => agentModels.settingsFor(options),
          contextWindowOf: agentModels.contextWindowOf,
        },
        nested,
        messageFor: attachments.messageFor,
        pluginTools: createPluginTools({
          callTool: (request) => host.callTool(request),
          threadOf: (conversationId) => server.threadOf(conversationId),
          install: (extension) => {
            server.install(extension);
          },
          ownToolNames: new Set([
            ...tools.map((entry) => entry.tool.name),
            SCRIPT_TOOL_NAME,
          ]),
          log,
        }),
        agentChange: async ({
          pluginToolExtensions,
          instructions,
          threadId,
        }) => {
          const mode = toCodeMode((await settings.get()).toolMode);
          const made = await describeThreadMade(madeSource, threadId).catch(
            (error: unknown) => {
              log("what the thread made could not be listed", error);
              return "";
            },
          );
          return {
            ...codeMode.agentChange(mode, [
              toolsExtension,
              ...pluginToolExtensions,
            ]),
            instructions: systemPromptFor(mode, {
              pluginTools: pluginToolExtensions.length > 0,
              more: [made, instructions]
                .filter((part) => part.trim().length > 0)
                .join("\n\n"),
            }),
          };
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
          harnesses.delete(server);
          await bridge.dispose?.();
        },
      };
    },
  });
  bb.onDispose(() => {
    machineTools.dispose();
    signIns.dispose();
    registered.dispose();
    void codeMode.close().catch(() => undefined);
  });
}
