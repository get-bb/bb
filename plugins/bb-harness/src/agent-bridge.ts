import { join } from "node:path";
import type {
  ConversationId,
  Conversation,
  Extension,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import type {
  Client,
  People,
  ServerBridge,
  ServerBridgeHost,
} from "@get-bb/plugin";
import {
  runtimeSchema,
  settingsSchema,
  turnSchema,
  type AgentProfile,
  type AgentProgram,
  type AgentProgramResult,
  type AgentTool as ProfileTool,
  type AgentDocuments,
} from "../contract.js";
import { progressTool } from "./agent-progress.js";
import { agentHooks } from "./agent-hooks.js";
import { createAgentRuntime } from "./agent-runtime.js";
import { executeProgram, programCall, programPrefix } from "./agent-program.js";
import { agentFlow } from "./agent-flow.js";
import { agentDocuments } from "./agent-documents.js";
import { agentAccess, type Capability } from "./agent-access.js";
import { createShownPictures } from "./shown-pictures.js";
import { systemPromptFor, splitInstructionSections } from "./system-prompt.js";
import {
  createStopLedger,
  type MachineTools,
  type StopLedger,
} from "./machine-tools.js";
import { type ServerHarness } from "./harness.js";
import { type PiBridge } from "./bridge.js";
import {
  createAttachments,
  type Attachments,
  type AttachmentsArgs,
} from "./attachments.js";
import { pictureSight } from "./read-pictures.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";
import { waitTool, type AgentTool } from "./tools.js";
import {
  createBbTool,
  createScopedBbTool,
  type BbToolArgs,
} from "./bb-tool.js";
import {
  SCRIPT_TOOL_NAME,
  SCRIPT_PRESENTER,
  type CodeMode,
  type ScriptWorkers,
} from "./code-mode.js";
import { SCRIPT_JOB_TOOL_NAME } from "./script-jobs.js";
import {
  createScriptRuntime,
  type ScriptMachineBindings,
} from "./script-runtime.js";
import type { AgentModels } from "./models.js";

export interface ActiveAgent {
  usesHarnessTools: boolean;
  ready: Promise<MountedAgent | null>;
}
interface MountedAgent extends PiBridge {
  runProgram(
    thread: string,
    program: AgentProgram,
  ): Promise<AgentProgramResult>;
  unarchived(threadId: string): Promise<void>;
}

interface Runtime {
  providerId: string;
  directory: string;
  signal: AbortSignal;
  models: AgentModels;
  host: ServerBridgeHost;
  profile: AgentProfile;
  actAs: Client<typeof People>["actAs"];
  check(threadId: string): Promise<void>;
  shrink: AttachmentsArgs["shrink"];
  search: AgentTool;
  sdk: BbToolArgs["sdk"];
  workers?: ScriptWorkers;
  toolMode(): CodeMode;
  held(threadId: string): Promise<boolean>;
  resources?(
    bindings: ScriptMachineBindings & {
      attachments: Attachments;
      stops: StopLedger;
      threadOf: ServerHarness["threadOf"];
    },
  ): {
    machines: MachineTools;
    skills: AgentTool;
    browser: ProfileTool;
    subagents: ProfileTool[];
  };
  log: (message: string, detail?: unknown) => void;
  pickers: Set<() => void>;
  active: Map<string, ActiveAgent>;
}

const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  description: z.string().min(1),
  replay: z.enum(["unsafe", "safe"]).default("unsafe"),
  executionMode: z.enum(["parallel", "sequential"]).optional(),
  outputLimits: z
    .strictObject({
      maxBytes: z.int().positive().optional(),
      maxLines: z.int().positive().optional(),
      retain: z.enum(["head", "tail"]).optional(),
    })
    .optional(),
});
const resultSchema = z.union([
  z.string(),
  z.strictObject({
    text: z.string(),
    isError: z.boolean().optional(),
    terminate: z.boolean().optional(),
  }),
]);
const closing = new Map<string, Promise<void>>();
export function agentBridge(args: Runtime): ServerBridge {
  const { providerId, active, models, profile, host, log } = args;
  if (!/^[a-zA-Z0-9_-]+$/.test(providerId) || active.has(providerId))
    throw new Error("Invalid or already mounted agent provider");
  const directory = join(args.directory, "agents", providerId);
  const lifetime = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, args.signal]);
  signal.throwIfAborted();
  let server: ServerHarness;
  async function allowed(threadId: string) {
    signal.throwIfAborted();
    await args.check(threadId);
    signal.throwIfAborted();
  }
  const threadOf = async (id: Parameters<ServerHarness["threadOf"]>[0]) =>
    server.threadOf(id);
  const attachments = createAttachments({
    threadOf,
    sight: (model) => pictureSight(models.models, model),
    shrink: args.shrink,
  });
  const settings = settingsSchema.parse(profile.settings ?? {});
  const instructions = z.string().parse(profile.instructions);
  const delivery = z
    .strictObject({
      mode: z.literal("final"),
      progress: z.boolean().optional(),
      quietResponse: z.string().trim().min(1).max(128).optional(),
    })
    .optional()
    .parse(profile.delivery);
  async function scoped<T>(
    id: ConversationId,
    fn: (thread: string) => T | Promise<T>,
  ): Promise<T> {
    const thread = await threadOf(id);
    if (!thread) throw new Error("Detached agent");
    await allowed(thread);
    const value = await args.actAs({ thread }, async () => fn(thread));
    signal.throwIfAborted();
    return value;
  }
  const stops = createStopLedger();
  const policy = runtimeSchema.parse(profile.runtime ?? {});
  const usesHarnessTools = policy === "bb-harness";
  const backgroundJobs = usesHarnessTools || policy.backgroundJobs;
  const scripts =
    !usesHarnessTools && policy.toolMode === "direct" && !backgroundJobs
      ? undefined
      : createScriptRuntime({
          directory,
          backgroundJobs,
          workers: args.workers,
          stops,
          stopLeftover: (memos) => resources?.machines.stopLeftover(memos),
          held: args.held,
          check: allowed,
          log,
        });
  const resources = args.resources?.({
    stops,
    attachments,
    threadOf,
    ...scripts?.machine,
  });
  const actions = new Map<string, Capability>();
  const unprompted = new Set<string>();
  const access = agentAccess(profile, host, actions, unprompted, scoped);
  const presenters = new Map<string, AgentTool["presenter"]>();
  const groups = new Map<Capability, ToolRegistration[]>();
  const customTools: ToolRegistration[] = [];
  function add({ tool, presenter }: AgentTool, key?: Capability) {
    if (presenters.has(tool.name))
      throw new Error("Duplicate agent tool: " + tool.name);
    presenters.set(tool.name, presenter);
    const guarded: ToolRegistration = {
      ...tool,
      execute: (input, api, context) =>
        scoped(api.conversationId, async (thread) => {
          if (key) await access.check(thread, key);
          signal.throwIfAborted();
          context.abortSignal?.throwIfAborted();
          return tool.execute(input, api, context);
        }),
    };
    if (!key) {
      unprompted.add(tool.name);
      customTools.push(guarded);
      return;
    }
    actions.set(tool.name, key);
    const tools = groups.get(key) ?? [];
    tools.push(guarded);
    groups.set(key, tools);
  }

  async function withDocuments<T>(
    conversation: Conversation,
    abort: AbortSignal,
    run: (docs: AgentDocuments, lease: AbortSignal) => Promise<T>,
  ) {
    const lifetime = new AbortController();
    const lease = AbortSignal.any([abort, lifetime.signal]);
    try {
      lease.throwIfAborted();
      return await run(agentDocuments(conversation, lease), lease);
    } finally {
      lifetime.abort();
    }
  }
  function typedTool(custom: ProfileTool, capability?: Capability) {
    const options = toolSchema.parse(custom);
    const tool: ToolRegistration = {
      ...options,
      parameters: structuredClone(custom.parameters),
      async execute(input, api, context) {
        const threadId = await threadOf(api.conversationId);
        if (!threadId) throw new Error("Detached conversation");
        const conversation = await server.conversationOf(threadId);
        if (conversation?.id !== api.conversationId)
          throw new Error("Detached conversation");
        const abort = context.abortSignal
          ? AbortSignal.any([signal, context.abortSignal])
          : signal;
        return withDocuments(conversation, abort, async (documents, lease) => {
          const { model } = await api.agent(context);
          if (!model) throw new Error("No active model");
          lease.throwIfAborted();
          const result = resultSchema.parse(
            await custom.execute(input, {
              threadId,
              documents,
              model: { ...model },
              callId: api.callId,
              ...(api.callId.startsWith(programPrefix)
                ? { program: true }
                : {}),
              signal: lease,
              output(text) {
                lease.throwIfAborted();
                api.output(text);
              },
            }),
          );
          lease.throwIfAborted();
          const { text, isError, terminate } =
            typeof result === "string" ? { text: result } : result;
          return {
            output: [{ type: "text" as const, text }],
            ...(isError ? { isError } : {}),
            ...(terminate ? { control: { terminate } } : {}),
          };
        });
      },
    };
    add({ tool, presenter: DEFAULT_TOOL_PRESENTER }, capability);
  }
  if (scripts) {
    presenters.set(SCRIPT_TOOL_NAME, SCRIPT_PRESENTER);
    unprompted.add(SCRIPT_TOOL_NAME);
    if (backgroundJobs) {
      presenters.set(SCRIPT_JOB_TOOL_NAME, DEFAULT_TOOL_PRESENTER);
      unprompted.add(SCRIPT_JOB_TOOL_NAME);
    }
    add(waitTool);
    for (const tool of scripts.tools) add(tool);
    const sdkTool = usesHarnessTools ? createBbTool : createScopedBbTool;
    add(sdkTool({ sdk: args.sdk, threadOf, providerId }), "bbSdk");
  }
  add(args.search, "webSearch");
  if (resources) {
    for (const entry of resources.machines.tools) {
      switch (entry.tool.name) {
        case "machines":
        case "thread_environments":
          add(entry, "machines");
          break;
        case "bash":
          add(entry, "shell");
          break;
        case "read":
        case "write":
        case "edit":
        case "save_attachment":
          add(entry, "filesystem");
          break;
      }
    }
    add(resources.skills, "skills");
    typedTool(resources.browser, "browser");
    for (const tool of resources.subagents) typedTool(tool, "subagents");
  }
  if (delivery?.progress) add(progressTool(delivery.quietResponse));
  for (const custom of profile.tools ?? []) typedTool(custom);

  const shown = createShownPictures({
    write: (id, picture) => attachments.write(id, picture),
    log,
  });
  const extension: Extension = {
    name: "bb.restricted-agent",
    tools: customTools,
    tasks: [programCall],
    hooks: [
      attachments.hook,
      ...shown.hooks,
      ...agentHooks(profile.hooks ?? {}, scoped),
      ...(usesHarnessTools ? [] : [access.approval]),
    ],
  };
  const base = profile.flow
    ? [extension, agentFlow(profile.flow, scoped, signal)]
    : [extension];
  const toolsets = Array.from(groups, ([key, tools]) => ({
    key,
    extension: { name: "bb.agent-tools." + key, tools },
  }));
  async function authorizedTurn<
    T extends Parameters<ServerBridge["turnStart"]>[0],
  >(turn: T) {
    const thread = turn.threadId;
    await allowed(thread);
    const enabled = await args.actAs({ thread }, () => access.enabled(thread));
    return enabled.pluginTools
      ? turn
      : { ...turn, dynamicTools: [], dynamicToolNamespaces: [] };
  }
  function mount() {
    const runtime = createAgentRuntime({
      directory,
      models,
      log,
      signal,
      settings,
      attachments,
      scripts,
      host: {
        ...host,
        emit(id, deltas) {
          if (!signal.aborted) host.emit(id, deltas);
        },
      },
      extensions: [...base, ...toolsets.map((group) => group.extension)],
      bridge: {
        delivery,
        presenters,
        stops,
        stopLeftover: resources?.machines.stopLeftover,
      },
      async pluginCall(request) {
        const thread = request.threadId;
        await allowed(thread);
        return args.actAs({ thread }, async () => {
          await access.check(thread, "pluginTools");
          signal.throwIfAborted();
          request.signal?.throwIfAborted();
          return host.callTool(request);
        });
      },
      async prepare({
        conversation,
        model,
        pluginToolExtensions,
        instructions: extra,
      }) {
        const { turn, enabled } = await scoped(
          conversation.id,
          async (thread) => {
            const enabled = await access.enabled(thread);
            const turn = await withDocuments(
              conversation,
              signal,
              async (documents) =>
                turnSchema.parse(
                  (await profile.prepareTurn?.(
                    thread,
                    { ...model },
                    documents,
                  )) ?? {},
                ),
            );
            return { turn, enabled };
          },
        );
        const more = Object.entries(turn.sections ?? {}).map(
          ([key, content]) => ({ key: "agent-" + key, content }),
        );
        if (enabled.pluginTools)
          more.push(
            ...splitInstructionSections(extra).filter(
              (section) =>
                section.key.startsWith("plugin_") &&
                section.key.includes("_tool_"),
            ),
          );
        const toolExtensions = [
          ...base,
          ...toolsets.filter(({ key }) => enabled[key]).map((t) => t.extension),
          ...(enabled.pluginTools ? pluginToolExtensions : []),
        ];
        const mode = usesHarnessTools ? args.toolMode() : policy.toolMode;
        return {
          core: usesHarnessTools
            ? systemPromptFor(mode, { webSearch: true, more: instructions })
            : instructions,
          mode,
          more,
          toolExtensions,
          context: turn.context,
          change: {
            maxTurns: turn.maxTurns ?? null,
            compaction: turn.compaction ?? null,
          },
        };
      },
    });
    server = runtime.server;
    return {
      ...runtime.bridge,
      async runProgram(threadId: string, program: AgentProgram) {
        await allowed(threadId);
        if (
          !usesHarnessTools ||
          !scripts ||
          args.toolMode() === "direct" ||
          !profile.programTools
        )
          throw new Error(
            "This agent requires Code Mode enabled for programs.",
          );
        return executeProgram({
          server,
          threadId,
          program,
          signal,
          workers: args.workers,
          names: profile.programTools,
          pluginTools: profile.programPluginTools
            ? runtime.pluginTools
            : undefined,
          async check() {
            await allowed(threadId);
            if (args.toolMode() === "direct")
              throw new Error("Code Mode disabled.");
          },
          forget: scripts.forgetProgram,
        });
      },
      async unarchived(threadId: string) {
        await scripts?.unarchived(threadId);
      },
    };
  }
  const ready = Promise.resolve(closing.get(directory)).then(() =>
    signal.aborted ? null : mount(),
  );
  void ready.catch((error) => log("Unable to mount agent provider", error));
  active.set(providerId, { ready, usesHarnessTools });
  const live = async () => {
    const runtime = await ready;
    signal.throwIfAborted();
    if (!runtime) throw new Error("Agent provider stopped");
    return runtime;
  };
  const refresh = () => {
    if (!signal.aborted) host.modelsChanged();
  };
  args.pickers.add(refresh);
  let stopping: Promise<void> | undefined;
  function dispose() {
    if (stopping) return stopping;
    args.pickers.delete(refresh);
    active.delete(providerId);
    lifetime.abort();
    stopping = (async () => {
      try {
        await (await ready)?.dispose?.();
      } finally {
        resources?.machines.dispose();
        await scripts?.close();
      }
    })();
    closing.set(directory, stopping);
    void stopping.then(
      () => {
        if (closing.get(directory) === stopping) closing.delete(directory);
      },
      (e) => log("Agent failed to close", e),
    );
    return stopping;
  }
  args.signal.addEventListener(
    "abort",
    () => {
      void dispose();
    },
    { once: true },
  );
  return {
    async listModels() {
      signal.throwIfAborted();
      return models.listCatalog();
    },
    async threadStart(p) {
      await allowed(p.threadId);
      return (await live()).threadStart(p);
    },
    async threadResume(p) {
      await allowed(p.threadId);
      return (await live()).threadResume(p);
    },
    async turnStart(p) {
      const turn = await authorizedTurn(p);
      return (await live()).turnStart(turn);
    },
    async turnSteer(p) {
      const turn = await authorizedTurn(p);
      return (await live()).turnSteer!(turn);
    },
    async backgroundScriptStop(p) {
      await allowed(p.threadId);
      return (await live()).backgroundScriptStop!(p);
    },
    async threadStop(p) {
      return (await live()).threadStop(p);
    },
    async recoverThreads({ threads }) {
      const accepted = [];
      for (const thread of threads) {
        try {
          await allowed(thread.threadId);
          accepted.push(thread);
        } catch (error) {
          log("Agent recovery refused", error);
        }
      }
      return (await live()).recoverThreads!({ threads: accepted });
    },
    dispose,
  };
}
