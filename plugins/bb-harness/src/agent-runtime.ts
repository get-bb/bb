import type { ServerBridgeHost } from "@get-bb/plugin";
import type { Extension } from "@earendil-works/pi-durable";
import type { AgentSettings } from "../contract.js";
import {
  createServerHarness,
  type ServerHarness,
  type ServerHarnessArgs,
} from "./harness.js";
import {
  createPiBridge,
  reportProblem,
  type PiBridgeArgs,
  type PiBridge,
  type TurnAgentInput,
  type TurnAgentChange,
} from "./bridge.js";
import {
  createPromptSections,
  type PreparePromptTurnArgs,
} from "./prompt-sections.js";
import { createPluginTools, type PluginToolsArgs } from "./plugin-tools.js";
import { largeWindowOverrides } from "./compact-at.js";
import { CACHE_RETENTION } from "./cache-lifetimes.js";
import type { AgentModels } from "./models.js";
import type { ScriptRuntime } from "./script-runtime.js";
import type { Attachments } from "./attachments.js";

interface TurnPlan extends Pick<
  PreparePromptTurnArgs,
  "mode" | "core" | "more" | "toolExtensions"
> {
  change?: Pick<TurnAgentChange, "maxTurns" | "compaction">;
  context?: string;
}

interface AgentRuntimeArgs {
  directory: string;
  host: ServerBridgeHost;
  models: AgentModels;
  log: ServerHarnessArgs["log"];
  extensions: readonly Extension[];
  settings?: AgentSettings;
  attachments: Attachments;
  scripts?: ScriptRuntime;
  pluginCall?: PluginToolsArgs["callTool"];
  prepare(turn: TurnAgentInput): Promise<TurnPlan>;
  bridge: Pick<
    PiBridgeArgs,
    "presenters" | "idle" | "delivery" | "stops" | "stopLeftover"
  >;
  keepRecentTokens?: number;
  signal: AbortSignal;
}

export function createAgentRuntime(args: AgentRuntimeArgs): {
  server: ServerHarness;
  bridge: PiBridge;
  pluginTools: PiBridgeArgs["pluginTools"];
} {
  const { models, host, attachments, log, signal, scripts } = args;
  signal.throwIfAborted();
  const prompts = createPromptSections({
    harness: () => server.current(),
    resolveModel: (ref) => models.models.getModel(ref.provider, ref.modelId),
    install: (ext) => server.install(ext),
  });
  const { stream, ...settings } = args.settings ?? {};
  const server = createServerHarness({
    directory: args.directory,
    extensions: [
      ...args.extensions,
      ...(scripts?.codeMode.extensions ?? []),
      prompts.coreExtension,
    ],
    settings,
    resolveModels: () => models.models,
    compaction: {
      modelOverrides: largeWindowOverrides(() => models.models),
      ...(args.keepRecentTokens === undefined
        ? {}
        : { keepRecentTokens: args.keepRecentTokens }),
    },
    stream: { cacheRetention: CACHE_RETENTION, ...stream },
    onReport: reportProblem(log),
    onReopenedLate: () => {
      if (!signal.aborted)
        void bridge
          .reconcileAfterLateReopen()
          .catch((error) => log("Agent recovery failed", error));
    },
    log,
  });
  attachments.use(host);
  const pluginTools = args.pluginCall
    ? createPluginTools({
        callTool: args.pluginCall,
        threadOf: (id) => server.threadOf(id),
        install: (ext) => server.install(ext),
        ownToolNames: new Set(args.bridge.presenters.keys()),
        log,
      })
    : undefined;
  const bridge = createPiBridge({
    ...args.bridge,
    ...scripts?.bridge(server),
    harness: server,
    host,
    log,
    agent: {
      settingsFor: (options, current) => models.settingsFor(options, current),
      contextWindowOf: models.contextWindowOf,
      sessionOptionsFor: (model) => models.accountOptionsFor(model),
    },
    messageFor: attachments.messageFor,
    pluginTools,
    restorePrompt: prompts.restore,
    async agentChange(turn) {
      const { change, context, ...plan } = await args.prepare(turn);
      signal.throwIfAborted();
      const prompt = await prompts.prepareTurn({
        ...plan,
        conversation: turn.conversation,
        model: turn.model,
      });
      signal.throwIfAborted();
      const tools = scripts?.codeMode.agentChange(
        plan.mode,
        plan.toolExtensions,
      );
      const base = Array.isArray(tools?.extensions)
        ? tools.extensions
        : plan.toolExtensions;
      const environmentUpdate = [
        prompt.environmentUpdate,
        context && "<turn-context>\n" + context + "\n</turn-context>",
      ]
        .filter(Boolean)
        .join("\n\n");
      return {
        ...change,
        ...tools,
        extensions: [...base, ...prompt.extensions],
        instructions: null,
        environmentUpdate: environmentUpdate || undefined,
      };
    },
  });
  const unmount = scripts?.mount({ server, bridge });
  return {
    server,
    pluginTools,
    bridge: {
      ...bridge,
      async dispose() {
        unmount?.();
        await bridge.dispose?.();
      },
    },
  };
}
