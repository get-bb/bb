import { join } from "node:path";
import type {
  ConversationId,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { z } from "zod";
import type {
  Client,
  People,
  ServerBridge,
  ServerBridgeHost,
} from "@get-bb/plugin";
import { settingsSchema, turnSchema, type AgentProfile } from "../contract.js";
import { agentHooks } from "./agent-hooks.js";
import { createPromptSections } from "./prompt-sections.js";
import { createServerHarness, type ServerHarness } from "./harness.js";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import { createAttachments, type AttachmentsArgs } from "./attachments.js";
import { largeWindowOverrides } from "./compact-at.js";
import { CACHE_RETENTION } from "./cache-lifetimes.js";
import { pictureSight } from "./read-pictures.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";
import type { AgentTool } from "./tools.js";
import type { AgentModels } from "./models.js";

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
  log: (message: string, detail?: unknown) => void;
  pickers: Set<() => void>;
  active: Map<string, Promise<PiBridge | null>>;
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
  attachments.use(host);
  const { stream, ...settings } = settingsSchema.parse(profile.settings ?? {});
  const instructions = z.string().parse(profile.instructions);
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
  const tools: AgentTool[] = [];
  if (profile.webSearch === true) {
    const { tool, presenter } = args.search;
    tools.push({
      presenter,
      tool: {
        ...tool,
        execute: (input, api, context) =>
          scoped(api.conversationId, () => tool.execute(input, api, context)),
      },
    });
  }
  for (const custom of profile.tools ?? []) {
    const options = toolSchema.parse(custom);
    if (tools.some((t) => t.tool.name === options.name))
      throw new Error("Duplicate agent tool: " + options.name);
    const tool: ToolRegistration = {
      ...options,
      parameters: structuredClone(custom.parameters),
      execute: (input, api, context) =>
        scoped(api.conversationId, async (threadId) => {
          const callSignal = context.abortSignal
            ? AbortSignal.any([signal, context.abortSignal])
            : signal;
          callSignal.throwIfAborted();
          const result = resultSchema.parse(
            await custom.execute(input, {
              threadId,
              callId: api.callId,
              signal: callSignal,
              output(text) {
                callSignal.throwIfAborted();
                api.output(text);
              },
            }),
          );
          callSignal.throwIfAborted();
          const { text, isError, terminate } =
            typeof result === "string" ? { text: result } : result;
          return {
            output: [{ type: "text", text }],
            ...(isError ? { isError } : {}),
            ...(terminate ? { control: { terminate } } : {}),
          };
        }),
    };
    tools.push({ tool, presenter: DEFAULT_TOOL_PRESENTER });
  }
  const extension = {
    name: "bb.restricted-agent",
    tools: tools.map(({ tool }) => tool),
    hooks: [attachments.hook, ...agentHooks(profile.hooks ?? {}, scoped)],
  };
  const prompts = createPromptSections({
    harness: () => server.current(),
    resolveModel: (ref) => models.models.getModel(ref.provider, ref.modelId),
    install: (ext) => server.install(ext),
  });
  let bridge: PiBridge;
  function mount() {
    server = createServerHarness({
      directory,
      extensions: [extension, prompts.coreExtension],
      settings,
      resolveModels: () => models.models,
      compaction: { modelOverrides: largeWindowOverrides(() => models.models) },
      stream: { cacheRetention: CACHE_RETENTION, ...stream },
      onReport: reportProblem(log),
      onReopenedLate: () => {
        if (!signal.aborted)
          void bridge
            .reconcileAfterLateReopen()
            .catch((e) => log("Agent recovery failed", e));
      },
      log,
    });
    bridge = createPiBridge({
      harness: server,
      host: {
        ...host,
        emit(id, deltas) {
          if (!signal.aborted) host.emit(id, deltas);
        },
      },
      log,
      presenters: new Map(
        tools.map(({ tool, presenter }) => [tool.name, presenter]),
      ),
      agent: {
        settingsFor: (options, current) => models.settingsFor(options, current),
        contextWindowOf: models.contextWindowOf,
        sessionOptionsFor: (model) => models.accountOptionsFor(model),
      },
      messageFor: attachments.messageFor,
      restorePrompt: prompts.restore,
      agentChange: async ({ conversation, model }) => {
        const turn = turnSchema.parse(
          (await scoped(conversation.id, (thread) =>
            profile.prepareTurn?.(thread, { ...model }),
          )) ?? {},
        );
        const prompt = await prompts.prepareTurn({
          conversation,
          model,
          mode: "direct",
          core: instructions,
          more: Object.entries(turn.sections ?? {}).map(([key, content]) => ({
            key: "agent-" + key,
            content,
          })),
          toolExtensions: [extension],
        });
        signal.throwIfAborted();
        const environmentUpdate = [
          prompt.environmentUpdate,
          turn.context &&
            "<turn-context>\n" + turn.context + "\n</turn-context>",
        ]
          .filter(Boolean)
          .join("\n\n");
        return {
          instructions: null,
          extensions: [extension, ...prompt.extensions],
          environmentUpdate: environmentUpdate || undefined,
          maxTurns: turn.maxTurns ?? null,
          compaction: turn.compaction ?? null,
        };
      },
    });

    return bridge;
  }
  const ready = Promise.resolve(closing.get(directory)).then(() =>
    signal.aborted ? null : mount(),
  );
  void ready.catch((error) => log("Unable to mount agent provider", error));
  active.set(providerId, ready);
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
    stopping = ready.then(async (runtime) => {
      await runtime?.dispose?.();
    });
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
      await allowed(p.threadId);
      return (await live()).turnStart(p);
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
