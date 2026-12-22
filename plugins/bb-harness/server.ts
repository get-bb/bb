import { join } from "node:path";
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
import { CACHE_RETENTION } from "./src/cache-lifetimes.js";
import {
  createIdleCompaction,
  IDLE_AFTER_MS,
  idleCompactionSettings,
  idleTokensOf,
  type Rest,
} from "./src/idle-compaction.js";
import { createEchoModels } from "./src/echo-model.js";
import { followCatalog, liveCatalog } from "./src/remote-catalog.js";
import { SIGN_INS_TAG } from "./src/sign-ins/contract.js";
import { createAgentModels } from "./src/models.js";
import { accountPoolFrom } from "./src/sign-ins/account-pool.js";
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
  codeModeSettings,
  createCodeMode,
  createScriptLedger,
  SCRIPT_PRESENTER,
  SCRIPT_TOOL_NAME,
  SCRIPT_WORKERS,
  toCodeMode,
} from "./src/code-mode.js";
import { createNestedCalls, parentCallIdOf } from "./src/nested-calls.js";
import { createJobTools } from "./src/job-tools.js";
import { createScriptJobs } from "./src/script-jobs.js";
import { createScriptOutputs } from "./src/script-outputs.js";
import { createScriptSpool } from "./src/script-spool.js";
import { createPluginTools } from "./src/plugin-tools.js";
import { createPromptSections } from "./src/prompt-sections.js";
import { createShownPictures } from "./src/shown-pictures.js";
import { createSkillTool } from "./src/skill-tool.js";
import { waitTool, type AgentTool } from "./src/tools.js";
import { createWebSearchTool } from "./src/web-search.js";

const SCRIPT_JOBS_DIRECTORY = "script-jobs";
const SCRIPT_OUTPUTS_DIRECTORY = "script-outputs";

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
  const catalog = liveCatalog();
  const signIns = createSignIns({
    wrapProvider: catalog.wrap,
    directory: bb.storage.experimental_directory(),
    agentName: "bb",
    log,
    accountPool: accountPoolFrom(bb),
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
  const settings = bb.settings.define({
    ...codeModeSettings,
    ...idleCompactionSettings,
  });
  const readIdleTokens = async (): Promise<number> =>
    idleTokensOf((await settings.get()).idleCompactTokens);
  const restOf = async (threadId: string): Promise<Rest> => {
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.archivedAt !== null) {
      return "archived";
    }
    if (thread.status !== "idle" || thread.queuedMessageCount > 0) {
      return "busy";
    }
    const [interactions, { backgroundTasks }] = await Promise.all([
      bb.sdk.threads.interactions.list({ threadId }),
      bb.sdk.threads.experimental_backgroundTasks.list({ threadId }),
    ]);
    return interactions.some(
      (interaction) => interaction.status === "pending",
    ) || backgroundTasks.length > 0
      ? "busy"
      : "resting";
  };
  const scripts = createScriptLedger();
  const nested = createNestedCalls();
  const jobs = createScriptJobs({
    spool: createScriptSpool(
      join(bb.storage.experimental_directory(), SCRIPT_JOBS_DIRECTORY),
    ),
    harness: async (conversationId) => {
      for (const harness of harnesses) {
        if ((await harness.threadOf(conversationId)) !== undefined) {
          return harness.current();
        }
      }
      throw new Error(
        `Conversation ${conversationId} is in no storage of this server`,
      );
    },
    stopRequested: (conversationId) => stops.requested(conversationId),
    stopLeftover: (memos) => machineTools.stopLeftover(memos),
    log,
    notices: {
      deliver: async (conversationId, key, text) => {
        const threadId = await threadOf(conversationId);
        if (threadId === undefined) {
          return;
        }
        let failure: unknown = new Error(`No bridge holds thread ${threadId}`);
        for (const bridge of bridges) {
          try {
            await bridge.notice(threadId, key, text);
            return;
          } catch (error) {
            failure = error;
          }
        }
        throw failure;
      },
      busy: async (conversationId) => {
        const threadId = await threadOf(conversationId);
        return (
          threadId !== undefined &&
          [...bridges].some((bridge) => bridge.working(threadId))
        );
      },
    },
    views: {
      show: async (conversationId, view, opening) => {
        const threadId = await threadOf(conversationId);
        if (threadId === undefined) {
          return;
        }
        let failure: unknown = new Error(`No bridge holds thread ${threadId}`);
        for (const bridge of bridges) {
          try {
            await bridge.showJob(threadId, view, opening);
            return;
          } catch (error) {
            failure = error;
          }
        }
        throw failure;
      },
    },
  });
  const outputs = createScriptOutputs({
    directory: join(
      bb.storage.experimental_directory(),
      SCRIPT_OUTPUTS_DIRECTORY,
    ),
  });
  let scriptWorkers = SCRIPT_WORKERS;
  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts,
    jobs,
    outputs,
    maxWorkers: () => scriptWorkers,
  });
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
    projectOf: async (threadId) =>
      (await bb.sdk.threads.get({ threadId })).projectId,
    made: {
      machines: (threadId) =>
        bb.sdk.hosts.list({ ownerThreadId: threadId, includeCreating: true }),
      environments: (threadId) =>
        bb.sdk.environments.list({
          heldBy: `thread:${threadId}`,
          limit: 100,
        }),
      machineName: async (hostId) =>
        (await bb.sdk.hosts.get({ hostId }).catch(() => null))?.name ?? hostId,
    },
    log: (message, detail) => {
      log(message, detail);
    },
    waits: testSeam,
    callerEnded: (callId) => {
      const parent = parentCallIdOf(callId);
      return parent !== undefined && scripts.hasEnded(parent);
    },
    scriptStopped: (callId) => {
      const parent = parentCallIdOf(callId);
      return parent === undefined ? undefined : jobs.stopRequested(parent);
    },
    scriptDeadline: (callId) => {
      const parent = parentCallIdOf(callId);
      const life = parent === undefined ? undefined : jobs.lifetimeOf(parent);
      return life?.limit === "job" ? life.deadline : undefined;
    },
  });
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
  const bbTool = createBbTool({
    sdk: () => bb.sdk,
    threadOf,
    providerId: PROVIDER_ID,
  });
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
  const webSearch = createWebSearchTool({
    signIn: (providerId, signal) =>
      agentModels.credentialFor(providerId, signal),
    fetch: (url, init) => (testSeam().fetch ?? fetch)(url, init),
  });
  const tools: AgentTool[] = [
    waitTool,
    webSearch,
    ...machineTools.tools,
    ...createJobTools(jobs),
    outputs.tool,
    bbTool,
    skillTool,
  ];
  const shownPictures = createShownPictures({
    write: (conversationId, picture) =>
      attachments.write(conversationId, picture),
    log,
  });
  const toolsExtension = {
    name: "bb.tools",
    tools: tools.map((entry) => entry.tool),
    hooks: [attachments.hook, ...shownPictures.hooks],
  };
  const bridges = new Set<PiBridge>();
  const pickers = new Set<() => void>();
  const refreshModels = () => {
    for (const refresh of pickers) {
      refresh();
    }
  };
  signIns.store.onChange(refreshModels);
  const remote =
    process.env.BB_HARNESS_REMOTE_MODELS === "0" || process.env.VITEST
      ? undefined
      : followCatalog({
          directory: bb.storage.experimental_directory(),
          log,
          publish(value) {
            catalog.replace(value);
            refreshModels();
            bb.rpc.experimental_invalidate([SIGN_INS_TAG]);
          },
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
      const idle = createIdleCompaction({
        harness: () => server.current(),
        models: () => agentModels.models,
        threadOf: (conversationId) => server.threadOf(conversationId),
        tokens: readIdleTokens,
        rest: restOf,
        working: (threadId) => bridge.working(threadId),
        shape: attachments.shape,
        compacted: (threadId, entryId) =>
          bridge.compactedAtRest(threadId, entryId),
        log,
        afterMs: () => testSeam().idleAfterMs ?? IDLE_AFTER_MS,
      });
      const ownTools = {
        ...toolsExtension,
        hooks: [...toolsExtension.hooks, ...idle.hooks],
      };
      const promptSections = createPromptSections({
        harness: () => server.current(),
        resolveModel: (ref) =>
          agentModels.models.getModel(ref.provider, ref.modelId),
        install: (extension) => {
          server.install(extension);
        },
      });
      const server = createServerHarness({
        directory: bb.storage.experimental_directory(),
        extensions: [
          ownTools,
          ...codeMode.extensions,
          promptSections.coreExtension,
        ],
        resolveModels: () => agentModels.models,
        compaction: {
          modelOverrides: largeWindowOverrides(() => agentModels.models),
          ...(testSeam().keepRecentTokens === undefined
            ? {}
            : { keepRecentTokens: testSeam().keepRecentTokens }),
        },
        stream: { cacheRetention: CACHE_RETENTION },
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
          settingsFor: (options, current) =>
            agentModels.settingsFor(options, current),
          contextWindowOf: agentModels.contextWindowOf,
          sessionOptionsFor: (model) => agentModels.accountOptionsFor(model),
        },
        nested,
        idle,
        jobs,
        outputs,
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
        restorePrompt: (harness, conversationId) =>
          promptSections.restore(harness, conversationId),
        agentChange: async ({
          conversation,
          model,
          pluginToolExtensions,
          instructions,
        }) => {
          const chosen = await settings.get();
          const mode = toCodeMode(chosen.toolMode);
          scriptWorkers = chosen.scriptWorkers ?? SCRIPT_WORKERS;
          const toolExtensions = [ownTools, ...pluginToolExtensions];
          const codeChange = codeMode.agentChange(mode, toolExtensions);
          const prompt = await promptSections.prepareTurn({
            conversation,
            model,
            mode,
            core: systemPromptFor(mode, { webSearch: true }),
            more: instructions,
            toolExtensions,
          });
          const baseExtensions = Array.isArray(codeChange.extensions)
            ? codeChange.extensions
            : [];
          return {
            ...codeChange,
            extensions: [...baseExtensions, ...prompt.extensions],
            instructions: null,
            environmentUpdate: prompt.environmentUpdate,
          };
        },
      });
      bridges.add(bridge);
      const refreshPickers = (): void => host.modelsChanged();
      pickers.add(refreshPickers);
      return {
        ...bridge,
        listModels: async () => agentModels.listCatalog(),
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
    remote?.dispose();
    machineTools.dispose();
    signIns.dispose();
    registered.dispose();
    jobs.dispose();
    void codeMode.close().catch(() => undefined);
  });
}
