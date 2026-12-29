import { HarnessAgents } from "./contract.js";
import { agentBridge } from "./src/agent-bridge.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConversationId } from "@earendil-works/pi-durable";
import {
  Agents,
  Environments,
  Hosts,
  People,
  Providers,
  Storage,
  Threads,
  AiServices,
  Skills,
} from "@get-bb/plugin";
import { AgentSkills, Sdk } from "@get-bb/plugin/bb-only";
import { definePlugin, type ServerContext } from "@get-bb/plugin/server";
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
import { PoolRoute } from "bb-plugin-account-pool/contract";
import { UsageSources } from "bb-plugin-bb--provider-usage/contract";
import { createGoogleUsage } from "./src/google-usage.js";
import { followCatalog, liveCatalog } from "./src/remote-catalog.js";
import { createAgentModels } from "./src/models.js";
import { accountPoolFrom } from "./src/sign-ins/account-pool.js";
import { SIGN_INS_TAG, SignInsService } from "./src/sign-ins/contract.js";
import { createSignIns, signInsService } from "./src/sign-ins/service.js";
import { systemPromptFor } from "./src/system-prompt.js";
import { createBbTool } from "./src/bb-tool.js";
import {
  createServerHarness,
  testSeam,
  type ServerHarness,
} from "./src/harness.js";
import { MachineHost } from "./src/machine-contract.js";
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
import {
  createPictureShrinker,
  pictureWorkerUrl,
} from "./src/picture-shrinker.js";
import { createJobTools } from "./src/job-tools.js";
import { createScriptJobs } from "./src/script-jobs.js";
import { createScriptOutputs } from "./src/script-outputs.js";
import { createScriptSpool } from "./src/script-spool.js";
import { createPluginTools } from "./src/plugin-tools.js";
import { createPromptSections } from "./src/prompt-sections.js";
import { pictureSight } from "./src/read-pictures.js";
import { createShownPictures } from "./src/shown-pictures.js";
import { createSkillTool } from "./src/skill-tool.js";
import { asAgentOf, waitTool, type AgentTool } from "./src/tools.js";
import { createWebSearchTool } from "./src/web-search.js";

const SCRIPT_JOBS_DIRECTORY = "script-jobs";
const SCRIPT_OUTPUTS_DIRECTORY = "script-outputs";

const inject = [
  Agents,
  Environments,
  Hosts,
  MachineHost,
  People,
  Providers,
  Sdk,
  Skills,
  Storage,
  Threads,
] as const;
const optional = [AgentSkills, AiServices, PoolRoute, UsageSources] as const;
const provides = [SignInsService, HarnessAgents] as const;
const settings = { ...codeModeSettings, ...idleCompactionSettings } as const;

export default definePlugin({
  experiment: EXPERIMENT_KEY,
  inject,
  optional,
  provides,
  settings,
  apply,
});

function apply(
  ctx: ServerContext<
    typeof inject,
    typeof provides,
    typeof optional,
    typeof settings
  >,
): void {
  ctx.on("agents/configure", (context) => ({
    tools: [],
    skills: context.provider.id === PROVIDER_ID ? [SDK_SKILL] : [],
  }));
  const directory = ctx.storage.directory();
  const echo = createEchoModels();
  const machines = createMachines(async () => {
    const all = await ctx.hosts.list();
    if ((await ctx.people.role("bb")) === "admin") return all;
    const roles = await Promise.all(
      all.map(({ id }) => ctx.people.role({ machine: id })),
    );
    return all.filter((_, index) => {
      const role = roles[index];
      return role === "editor" || role === "admin";
    });
  });
  const log = (message: string, detail?: unknown): void => {
    ctx.log.warn(
      detail === undefined
        ? message
        : `${message}: ${detail instanceof Error ? detail.message : String(detail)}`,
    );
  };
  const catalog = liveCatalog();
  const signIns = createSignIns({
    wrapProvider: catalog.wrap,
    directory,
    agentName: "bb",
    log,
    accountPool: accountPoolFrom(ctx),
  });
  const provided = ctx.provide(SignInsService, signInsService(signIns));
  signIns.store.onChange(() => provided.refreshTags([SIGN_INS_TAG]));
  const agentModels = createAgentModels({
    echo: echo.models,
    offerEcho: () => process.env.BB_HARNESS_ECHO === "1",
    providers: signIns.providers,
    store: signIns.store,
  });
  ctx.inject([AiServices], ({ aiServices }) => {
    aiServices.register(aiServiceDeclaration(agentModels));
  });
  const googleUsage = createGoogleUsage({
    store: signIns.store,
    credentialOfAccount: agentModels.credentialOfAccount,
    fetch: (url, init) => (testSeam().fetch ?? fetch)(url, init),
  });
  ctx.inject([UsageSources], (child) => {
    child.on("bb--provider-usage/list", googleUsage.list);
    child.on("bb--provider-usage/read", googleUsage.read);
  });
  const stops = createStopLedger();
  const readIdleTokens = async (): Promise<number> =>
    idleTokensOf(ctx.settings.idleCompactTokens);
  const restOf = async (threadId: string): Promise<Rest> => {
    const thread = await ctx.threads.get(threadId);
    if (thread.archivedAt !== null) {
      return "archived";
    }
    if (thread.status !== "idle" || thread.queuedMessageCount > 0) {
      return "busy";
    }
    const [interactions, { backgroundTasks }] = await Promise.all([
      ctx.threads.interactions.list(threadId),
      ctx.threads.tasks.list(threadId),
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
    spool: createScriptSpool(join(directory, SCRIPT_JOBS_DIRECTORY)),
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
      held: async (conversationId) => {
        const threadId = await threadOf(conversationId);
        return (
          threadId !== undefined &&
          (await ctx.threads.get(threadId)).archivedAt !== null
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
    directory: join(directory, SCRIPT_OUTPUTS_DIRECTORY),
  });
  let scriptWorkers = SCRIPT_WORKERS;
  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts,
    jobs,
    outputs,
    maxWorkers: () => scriptWorkers,
  });
  const pictureShrinker = createPictureShrinker(
    pictureWorkerUrl(dirname(fileURLToPath(import.meta.url))),
  );
  const attachments = createAttachments({
    threadOf: (conversationId) => threadOf(conversationId),
    sight: (model) => pictureSight(agentModels.models, model),
    shrink: (bytes, limits) => pictureShrinker.shrink(bytes, limits),
  });
  const machineTools = createMachineTools({
    attachments,
    client: ctx.bbHarnessMachine,
    machines,
    stops,
    threadOf: (conversationId) => threadOf(conversationId),
    projectOf: async (threadId) => (await ctx.threads.get(threadId)).projectId,
    made: {
      machines: (threadId) =>
        ctx.hosts.list({ ownerThreadId: threadId, includeCreating: true }),
      environments: (threadId) =>
        ctx.environments.list({
          heldBy: `thread:${threadId}`,
          limit: 100,
        }),
      machineName: async (hostId) =>
        (await ctx.hosts.get(hostId).catch(() => null))?.name ?? hostId,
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
    sdk: () => ctx.sdk,
    threadOf,
    providerId: PROVIDER_ID,
  });
  let agentsGetSkills = false;
  ctx.inject([AgentSkills], () => {
    agentsGetSkills = true;
    return () => {
      agentsGetSkills = false;
    };
  });
  const skillTool = createSkillTool({
    enabled: () => agentsGetSkills,
    skills: () => ctx.skills,
    threadOf,
    projectOf: async (conversationId) => {
      const threadId = await threadOf(conversationId);
      return threadId === undefined
        ? undefined
        : (await ctx.threads.get(threadId)).projectId;
    },
    machines,
    client: ctx.bbHarnessMachine,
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
  ].map((entry) => ({
    ...entry,
    tool: asAgentOf(threadOf, ctx.people.actAs, entry.tool),
  }));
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
  const agents = new Map<string, Promise<PiBridge | null>>();
  ctx.provide(HarnessAgents, (caller) => ({
    createBridge(host, profile) {
      const providerId = caller.plugin;
      const signal = AbortSignal.any([caller.signal, ctx.signal]);
      return agentBridge({
        providerId,
        signal,
        directory,
        models: agentModels,
        host,
        profile,
        actAs: ctx.people.actAs,
        shrink: (bytes, limits) => pictureShrinker.shrink(bytes, limits),
        search: webSearch,
        log,
        pickers,
        active: agents,
        async check(threadId) {
          const thread = await ctx.threads.get(threadId);
          if (thread.providerId !== providerId || thread.archivedAt !== null)
            throw new Error("Not an active thread of this provider");
          await ctx.people.actAs({ thread: threadId }, () =>
            ctx.people.requireOwner(),
          );
        },
      });
    },
  }));
  const refreshModels = () => {
    for (const refresh of pickers) {
      refresh();
    }
  };
  signIns.store.onChange(refreshModels);
  if (process.env.BB_HARNESS_REMOTE_MODELS !== "0" && !process.env.VITEST) {
    ctx.effect(() => {
      const remote = followCatalog({
        directory,
        log,
        publish(value) {
          catalog.replace(value);
          refreshModels();
          provided.refreshTags([SIGN_INS_TAG]);
        },
      });
      return () => remote.dispose();
    });
  }
  ctx.on("threads/deleted", async ({ thread }) => {
    const agent = agents.get(thread.providerId);
    if (agent) await (await agent)?.threadDeleted(thread.id);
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
  ctx.on("threads/unarchived", async ({ thread }) => {
    if (thread.providerId !== providerDeclaration.id) {
      return;
    }
    for (const harness of harnesses) {
      const conversation = await harness.conversationOf(thread.id);
      if (conversation !== undefined) {
        jobs.tellHeld(conversation.id);
      }
    }
  });
  const registered = ctx.providers.register({
    ...providerDeclaration,
    placement: "server",
    serverBridge: (host) => {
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
        directory,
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
          const mode = toCodeMode(ctx.settings.toolMode);
          scriptWorkers = ctx.settings.scriptWorkers;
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
  ctx.effect(() => () => {
    machineTools.dispose();
    signIns.dispose();
    registered.dispose();
    jobs.dispose();
    void codeMode.close().catch(() => undefined);
    void pictureShrinker.close().catch(() => undefined);
  });
}
