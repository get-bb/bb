import { BrowserAutomation } from "bb-plugin-browser-automation/contract";
import { browserTool, delegationTools } from "./src/agent-actions.js";
import { createAgentRuntime } from "./src/agent-runtime.js";
import { HarnessAgents } from "./contract.js";
import { agentBridge, type ActiveAgent } from "./src/agent-bridge.js";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Client,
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
import { type PiBridge } from "./src/bridge.js";
import {
  EXPERIMENT_KEY,
  PROVIDER_ID,
  providerDeclaration,
  SDK_SKILL,
} from "./src/declaration.js";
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
import { testSeam } from "./src/harness.js";
import { MachineHost } from "./src/machine-contract.js";
import { createMachineTools, createStopLedger } from "./src/machine-tools.js";
import { createMachines } from "./src/machines.js";
import {
  codeModeSettings,
  createScriptWorkers,
  SCRIPT_PRESENTER,
  SCRIPT_TOOL_NAME,
  toCodeMode,
} from "./src/code-mode.js";
import {
  createScriptRuntime,
  type ScriptMachineBindings,
} from "./src/script-runtime.js";
import {
  createPictureShrinker,
  pictureWorkerUrl,
} from "./src/picture-shrinker.js";
import { pictureSight } from "./src/read-pictures.js";
import { createShownPictures } from "./src/shown-pictures.js";
import { createSkillTool } from "./src/skill-tool.js";
import { asAgentOf, waitTool, type AgentTool } from "./src/tools.js";
import { createWebSearchTool } from "./src/web-search.js";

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
const optional = [
  BrowserAutomation,
  AgentSkills,
  AiServices,
  PoolRoute,
  UsageSources,
] as const;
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
  const toolMode = () => toCodeMode(ctx.settings.toolMode);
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
  const workers = createScriptWorkers(() => ctx.settings.scriptWorkers);
  const held = async (threadId: string) =>
    (await ctx.threads.get(threadId)).archivedAt !== null;
  const scripts = createScriptRuntime({
    directory,
    backgroundJobs: true,
    workers,
    stops,
    stopLeftover: (memos) => machineTools.stopLeftover(memos),
    held,
    log,
  });
  const { threadOf } = scripts;
  const pictureShrinker = createPictureShrinker(
    pictureWorkerUrl(dirname(fileURLToPath(import.meta.url))),
  );
  const attachments = createAttachments({
    threadOf,
    sight: (model) => pictureSight(agentModels.models, model),
    shrink: (bytes, limits) => pictureShrinker.shrink(bytes, limits),
  });
  function machineSet(
    bindings: Pick<
      Parameters<typeof createMachineTools>[0],
      "attachments" | "stops" | "threadOf"
    > &
      ScriptMachineBindings,
  ) {
    return createMachineTools({
      ...bindings,
      client: ctx.bbHarnessMachine,
      machines,
      projectOf: async (threadId) =>
        (await ctx.threads.get(threadId)).projectId,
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
    });
  }
  const machineTools = machineSet({
    attachments,
    stops,
    threadOf,
    ...scripts.machine,
  });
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
  let browser: Client<typeof BrowserAutomation> | undefined;
  ctx.inject([BrowserAutomation], ({ browserAutomation }) => {
    browser = browserAutomation;
    return () => {
      browser = undefined;
    };
  });
  const skillFor = (
    threadOf: Parameters<typeof createSkillTool>[0]["threadOf"],
  ) =>
    createSkillTool({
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
    ...scripts.tools,
    bbTool,
    skillFor(threadOf),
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
  const agents = new Map<string, ActiveAgent>();
  ctx.on("agents/configure", (context) => {
    const id = context.provider.id;
    const shared = id === PROVIDER_ID || agents.get(id)?.usesHarnessTools;
    return { tools: [], skills: shared ? [SDK_SKILL] : [] };
  });
  ctx.provide(HarnessAgents, (caller) => ({
    async runProgram(threadId, program) {
      const agent = await agents.get(caller.plugin)?.ready;
      caller.signal.throwIfAborted();
      if (!agent) throw new Error("No mounted agent for this plugin.");
      return agent.runProgram(threadId, program);
    },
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
        sdk: () => ctx.sdk,
        workers,
        toolMode,
        held,
        resources(bindings) {
          return {
            machines: machineSet(bindings),
            skills: skillFor(bindings.threadOf),
            browser: browserTool(() => browser, machines),
            subagents: delegationTools(ctx.threads),
          };
        },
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
    if (agent) await (await agent.ready)?.threadDeleted(thread.id);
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
    const agent = agents.get(thread.providerId);
    if (agent) await (await agent.ready)?.unarchived(thread.id);
    if (thread.providerId === providerDeclaration.id)
      await scripts.unarchived(thread.id);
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
      const { server, bridge } = createAgentRuntime({
        directory,
        host,
        models: agentModels,
        attachments,
        log,
        signal: ctx.signal,
        extensions: [ownTools],
        scripts,
        keepRecentTokens: testSeam().keepRecentTokens,
        pluginCall: (request) => host.callTool(request),
        bridge: {
          presenters: new Map([
            ...tools.map(
              (entry) => [entry.tool.name, entry.presenter] as const,
            ),
            [SCRIPT_TOOL_NAME, SCRIPT_PRESENTER],
          ]),
          stops,
          stopLeftover: machineTools.stopLeftover,
          idle,
        },
        async prepare({ pluginToolExtensions, instructions }) {
          const mode = toolMode();
          const toolExtensions = [ownTools, ...pluginToolExtensions];
          return {
            mode,
            toolExtensions,
            more: instructions,
            core: systemPromptFor(mode, { webSearch: true }),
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
          await bridge.dispose?.();
        },
      };
    },
  });
  ctx.effect(() => () => {
    machineTools.dispose();
    signIns.dispose();
    registered.dispose();
    void scripts.close().catch(() => undefined);
    void pictureShrinker.close().catch(() => undefined);
  });
}
