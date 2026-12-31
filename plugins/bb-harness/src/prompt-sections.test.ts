import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
  type ConversationId,
  type Extension,
  type ModelRef,
  type ToolNamespace,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ServerBridgeHost } from "@get-bb/plugin";
import {
  defineAgentDocument,
  agentTool,
  type AgentProfile,
} from "../contract.js";
import { agentBridge } from "./agent-bridge.js";
import { createBbTool } from "./bb-tool.js";
import { CACHE_RETENTION } from "./cache-lifetimes.js";
import {
  createCodeMode,
  createScriptLedger,
  renderCodemodeBuiltinsSection,
  renderCodemodeNamespacesSection,
} from "./code-mode.js";
import { createJobTools } from "./job-tools.js";
import { createMachineTools, createStopLedger } from "./machine-tools.js";
import {
  createPluginTools,
  PLUGIN_TOOLS_NAMESPACE,
  pluginToolExtensionName,
  pluginToolNamespaceExtensionName,
  type OfferedPluginTool,
} from "./plugin-tools.js";
import {
  attachEnvironmentUpdate,
  createPromptSections,
  supportsMidConvoSystemMessages,
} from "./prompt-sections.js";
import { createScriptJobs } from "./script-jobs.js";
import { createScriptOutputs } from "./script-outputs.js";
import { createSkillTool } from "./skill-tool.js";
import { systemPromptFor } from "./system-prompt.js";
import { waitTool } from "./tools.js";
import { createWebSearchTool } from "./web-search.js";

const CTX = BACKGROUND_CONTEXT;

interface CapturedRequest {
  label: string;
  body: Record<string, unknown>;
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(events.join("")));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

interface MockToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

function mockFetchFor(
  api: string,
  captured: CapturedRequest[],
  labelRef: { label: string },
  scriptedCalls?: Map<string, MockToolCall>,
) {
  let seq = 0;
  return async (
    _url: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    seq += 1;
    const body =
      init?.body !== undefined
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : {};
    captured.push({ label: labelRef.label, body });

    const call = scriptedCalls?.get(labelRef.label);
    if (call !== undefined) {
      scriptedCalls?.delete(labelRef.label);
    }

    const replyText = labelRef.label.startsWith("compact")
      ? "## Goal\nContinue work.\n\n## Critical Context\n- compacted"
      : `reply ${seq}`;

    if (api === "anthropic-messages") {
      const contentEvents =
        call !== undefined
          ? [
              `event: content_block_start\ndata: ${JSON.stringify({
                type: "content_block_start",
                index: 0,
                content_block: {
                  type: "tool_use",
                  id: call.id,
                  name: call.name,
                  input: {},
                },
              })}\n\n`,
              `event: content_block_delta\ndata: ${JSON.stringify({
                type: "content_block_delta",
                index: 0,
                delta: {
                  type: "input_json_delta",
                  partial_json: JSON.stringify(call.input),
                },
              })}\n\n`,
              `event: content_block_stop\ndata: ${JSON.stringify({
                type: "content_block_stop",
                index: 0,
              })}\n\n`,
            ]
          : [
              `event: content_block_start\ndata: ${JSON.stringify({
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "" },
              })}\n\n`,
              `event: content_block_delta\ndata: ${JSON.stringify({
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: replyText },
              })}\n\n`,
              `event: content_block_stop\ndata: ${JSON.stringify({
                type: "content_block_stop",
                index: 0,
              })}\n\n`,
            ];
      return sseResponse([
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: `msg_${seq}`,
            type: "message",
            role: "assistant",
            model: String(body.model ?? "claude"),
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: 1000,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
        })}\n\n`,
        ...contentEvents,
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: {
            stop_reason: call !== undefined ? "tool_use" : "end_turn",
            stop_sequence: null,
          },
          usage: { output_tokens: 10 },
        })}\n\n`,
        `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
      ]);
    }

    if (api === "openai-responses") {
      const itemId = `msg_${seq}`;
      const respId = `resp_${seq}`;
      return sseResponse([
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: { id: respId, status: "in_progress" },
        })}\n\n`,
        `event: response.output_item.added\ndata: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: {
            type: "message",
            id: itemId,
            role: "assistant",
            status: "in_progress",
            content: [],
          },
        })}\n\n`,
        `event: response.content_part.added\ndata: ${JSON.stringify({
          type: "response.content_part.added",
          item_id: itemId,
          output_index: 0,
          content_index: 0,
          part: { type: "output_text", text: "" },
        })}\n\n`,
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          item_id: itemId,
          output_index: 0,
          content_index: 0,
          delta: replyText,
        })}\n\n`,
        `event: response.output_item.done\ndata: ${JSON.stringify({
          type: "response.output_item.done",
          output_index: 0,
          item: {
            type: "message",
            id: itemId,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: replyText }],
          },
        })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: respId,
            status: "completed",
            usage: {
              input_tokens: 1000,
              output_tokens: 10,
              total_tokens: 1010,
            },
          },
        })}\n\n`,
      ]);
    }

    if (api === "openai-completions") {
      return sseResponse([
        `data: ${JSON.stringify({
          id: `chatcmpl_${seq}`,
          object: "chat.completion.chunk",
          created: 1700000000,
          model: String(body.model ?? "gpt"),
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: replyText },
              finish_reason: null,
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          id: `chatcmpl_${seq}`,
          object: "chat.completion.chunk",
          created: 1700000000,
          model: String(body.model ?? "gpt"),
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        })}\n\n`,
        `data: [DONE]\n\n`,
      ]);
    }

    return sseResponse([
      `data: ${JSON.stringify({
        candidates: [
          {
            content: { role: "model", parts: [{ text: replyText }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 1000,
          candidatesTokenCount: 10,
          totalTokenCount: 1010,
        },
      })}\n\n`,
    ]);
  };
}

function buildRealBuiltInTools(): {
  tools: ToolRegistration[];
  dispose(): void;
} {
  const machineTools = createMachineTools({
    attachments: {
      read: () => Promise.reject(new Error("unused")),
      write: () => Promise.reject(new Error("unused")),
    },
    client: {} as never,
    machines: {
      list: () => Promise.resolve([]),
      resolve: () => Promise.reject(new Error("unused")),
    } as never,
    stops: createStopLedger(),
    threadOf: () => Promise.resolve("thr_1"),
    projectOf: () => Promise.resolve("proj_1"),
    made: {
      machines: () => Promise.resolve([]),
      environments: () => Promise.resolve([]),
      machineName: (id) => Promise.resolve(id),
    },
    log: () => {},
  });
  const jobs = createScriptJobs({
    spool: {
      create: () => Promise.resolve(""),
      append: () => Promise.resolve(0),
      read: () =>
        Promise.resolve({
          text: "",
          nextOffset: 0,
          totalBytes: 0,
          droppedBytes: 0,
          more: false,
        }),
      remove: () => Promise.resolve(),
    } as never,
    harness: () => Promise.reject(new Error("unused")),
    stopRequested: () => false,
    stopLeftover: () => {},
    log: () => {},
    notices: {
      deliver: () => Promise.resolve(),
      busy: () => Promise.resolve(false),
      held: () => false,
    },
    views: { show: () => Promise.resolve() },
  });
  const outputs = createScriptOutputs({
    directory: "/tmp/bbh-prompt-sections-test-outputs",
  });
  const bbTool = createBbTool({
    sdk: () => ({}),
    threadOf: () => Promise.resolve("thr_1"),
    providerId: "bb-harness",
  });
  const skillTool = createSkillTool({
    enabled: () => true,
    threadOf: async () => undefined,
    skills: () => ({
      list: () => Promise.resolve({ skills: [] }),
      getContent: () => Promise.resolve({ content: "" }),
      listFiles: () => Promise.resolve({ files: [], truncated: false }),
    }),
    projectOf: () => Promise.resolve("proj_1"),
    machines: {
      list: () => Promise.resolve([]),
      resolve: () => Promise.reject(new Error("unused")),
    } as never,
    client: {} as never,
  });
  const webSearch = createWebSearchTool({
    signIn: () => Promise.resolve(undefined),
    fetch: () => Promise.resolve(new Response("ok")),
  });

  const tools: ToolRegistration[] = [
    waitTool.tool,
    webSearch.tool,
    ...machineTools.tools.map((entry) => entry.tool),
    ...createJobTools(jobs).map((entry) => entry.tool),
    outputs.tool.tool,
    bbTool.tool,
    skillTool.tool,
  ];
  return {
    tools,
    dispose() {
      machineTools.dispose();
      jobs.dispose();
    },
  };
}

function makeOffered(
  name: string,
  options: { description?: string; namespace?: ToolNamespace } = {},
): OfferedPluginTool {
  return {
    name,
    description: options.description ?? `Execute ${name} in bb.`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Target identifier." },
      },
      required: ["id"],
    },
    ...(options.namespace === undefined
      ? {}
      : { namespace: options.namespace }),
  };
}

function pluginInstructions(parts: {
  memory?: string;
  connect?: string | null;
  gateway?: string;
  guide?: string;
}): string {
  const blocks: string[] = [];
  if (parts.gateway !== undefined) {
    blocks.push(
      'The following instructions come from the BB plugin "bb--mcp-gateway":',
      parts.gateway,
    );
  }
  if (parts.guide !== undefined) {
    blocks.push(
      'The following instructions come from the BB plugin "bb-guide":',
      parts.guide,
    );
  }
  if (parts.connect !== undefined && parts.connect !== null) {
    blocks.push(
      'The following instructions come from the BB plugin "connect":',
      parts.connect,
    );
  }
  if (parts.memory !== undefined) {
    blocks.push(
      'The following instructions come from the BB plugin "memory":',
      parts.memory,
    );
  }
  return blocks.join("\n\n");
}

function systemTextOf(api: string, body: Record<string, unknown>): string {
  if (api === "anthropic-messages") {
    const system = body.system;
    if (typeof system === "string") {
      return system;
    }
    if (Array.isArray(system)) {
      return system
        .map((block) =>
          typeof block === "object" && block !== null && "text" in block
            ? String((block as { text: unknown }).text)
            : "",
        )
        .join("\n\n");
    }
    return "";
  }
  if (api === "openai-responses") {
    const input = Array.isArray(body.input) ? body.input : [];
    const first = input.find(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "role" in item &&
        "content" in item &&
        typeof (item as { content: unknown }).content === "string" &&
        ((item as { role: unknown }).role === "developer" ||
          (item as { role: unknown }).role === "system"),
    ) as { content: string } | undefined;
    return first?.content ?? "";
  }
  if (api === "openai-completions") {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const first = messages[0] as { content?: unknown } | undefined;
    return typeof first?.content === "string"
      ? first.content
      : JSON.stringify(first ?? null);
  }
  const sysInst = body.systemInstruction as
    | { parts?: { text?: string }[] }
    | undefined;
  return (sysInst?.parts ?? []).map((part) => part.text ?? "").join("\n\n");
}

function conversationItemsOf(
  api: string,
  body: Record<string, unknown>,
): unknown[] {
  if (api === "openai-responses") {
    return Array.isArray(body.input) ? body.input : [];
  }
  if (api === "google-generative-ai") {
    return Array.isArray(body.contents) ? body.contents : [];
  }
  return Array.isArray(body.messages) ? body.messages : [];
}

function normalizeCacheMarkers(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeCacheMarkers);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const objVal = value as Record<string, unknown>;
  if (
    objVal.role === "user" &&
    Array.isArray(objVal.content) &&
    objVal.content.length === 1
  ) {
    const only = objVal.content[0] as Record<string, unknown> | undefined;
    if (only?.type === "text" && typeof only.text === "string") {
      return { role: "user", content: only.text };
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(objVal)) {
    if (key === "cache_control") {
      continue;
    }
    out[key] = normalizeCacheMarkers(item);
  }
  return out;
}

function extractText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(extractText).join("\n");
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).map(extractText).join("\n");
  }
  return "";
}

function buildMockModels(
  ref: ModelRef,
  captured: CapturedRequest[],
  labelRef: { label: string },
  scriptedCalls?: Map<string, MockToolCall>,
) {
  const inner = createModels();
  if (ref.provider === "anthropic") {
    inner.setProvider(anthropicProvider());
  } else if (ref.provider === "openai") {
    inner.setProvider(openaiProvider());
  } else if (ref.provider === "openrouter") {
    inner.setProvider(openrouterProvider());
  } else if (ref.provider === "google") {
    inner.setProvider(googleProvider());
  }
  const resolved = inner.getModel(ref.provider, ref.modelId);
  if (resolved === undefined) {
    throw new Error(`Unknown test model ${ref.provider}/${ref.modelId}`);
  }
  const mockFetch = mockFetchFor(
    resolved.api,
    captured,
    labelRef,
    scriptedCalls,
  );
  const models = new Proxy(inner, {
    get(target, key) {
      if (
        key === "stream" ||
        key === "streamSimple" ||
        key === "complete" ||
        key === "completeSimple"
      ) {
        const original = target[key].bind(target) as (
          model: Model<Api>,
          context: never,
          options?: Record<string, unknown>,
        ) => unknown;
        return (
          model: Model<Api>,
          context: never,
          options?: Record<string, unknown>,
        ) =>
          original(model, context, {
            ...options,
            apiKey: "sk-test-mock",
            fetch: mockFetch,
          });
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return { models, resolved };
}

async function createWireHarness(
  ref: ModelRef,
  options: {
    scriptedCalls?: Map<string, MockToolCall>;
    toolResults?: Map<string, string>;
  } = {},
) {
  const captured: CapturedRequest[] = [];
  const labelRef = { label: "" };
  const { models, resolved } = buildMockModels(
    ref,
    captured,
    labelRef,
    options.scriptedCalls,
  );
  const builtIn = buildRealBuiltInTools();
  const ownTools = defineExtension({
    name: "bb.tools",
    tools: builtIn.tools,
  });
  const registry = createRegistry();
  const codeMode = createCodeMode({
    hooks: [],
    scripts: createScriptLedger(),
  });
  const pluginTools = createPluginTools({
    callTool: async (request) => ({
      success: true,
      contentItems: [
        {
          type: "inputText",
          text:
            options.toolResults?.get(request.tool) ??
            `called ${request.tool} with ${JSON.stringify(request.arguments)}`,
        },
      ],
    }),
    threadOf: () => Promise.resolve("thr_wire"),
    install: (extension) => {
      registry.install(extension);
    },
    ownToolNames: new Set(builtIn.tools.map((tool) => tool.name)),
    log: () => {},
  });
  let harness!: Harness;
  const promptSections = createPromptSections({
    harness: () => Promise.resolve(harness),
    resolveModel: (modelRef) =>
      models.getModel(modelRef.provider, modelRef.modelId),
    install: (extension) => {
      registry.install(extension);
    },
  });
  registry.install(ownTools);
  for (const extension of codeMode.extensions) {
    registry.install(extension);
  }
  registry.install(promptSections.coreExtension);

  harness = await Harness.open(
    new MemoryStorage(),
    {
      models,
      registry,
      settings: {
        stream: { cacheRetention: CACHE_RETENTION },
        compaction: { keepRecentTokens: 1 },
      },
    },
    CTX,
  );
  const conversation = await harness.createConversation(
    {
      ownership: { kind: "ownerless" },
      agent: { model: ref, thinkingLevel: "medium" },
    },
    CTX,
  );

  async function runTurn(turn: {
    label: string;
    user: string;
    offeredTools: readonly OfferedPluginTool[];
    toolNamespaces?: readonly ToolNamespace[];
    instructions: string;
    mode?: "code-only" | "both" | "direct";
  }) {
    const mode = turn.mode ?? "code-only";
    labelRef.label = turn.label;
    const pluginExts = pluginTools.use(
      conversation.id,
      turn.offeredTools,
      turn.toolNamespaces,
    );
    const toolExtensions = [ownTools, ...pluginExts];
    const codeChange = codeMode.agentChange(mode, toolExtensions);
    const prompt = await promptSections.prepareTurn({
      conversation,
      model: ref,
      mode,
      core: systemPromptFor(mode, { webSearch: true }),
      more: turn.instructions,
      toolExtensions,
    });
    const baseExtensions = Array.isArray(codeChange.extensions)
      ? codeChange.extensions
      : [];
    await conversation.configure(
      {
        ...codeChange,
        extensions: [...baseExtensions, ...prompt.extensions],
        instructions: null,
      },
      CTX,
    );
    const submission = await conversation.submit(
      {
        type: "input",
        content: attachEnvironmentUpdate(turn.user, prompt.environmentUpdate),
      },
      CTX,
    );
    const settled = await submission.wait(CTX);
    expect(settled.status).toBe("done");
    return {
      environmentUpdate: prompt.environmentUpdate,
    };
  }

  return {
    harness,
    conversation,
    resolved,
    captured,
    labelRef,
    pluginTools,
    promptSections,
    runTurn,
    async close() {
      await harness.close(CTX);
      await codeMode.close();
      builtIn.dispose();
    },
  };
}

describe("append-only codemode catalog and tool sorting", () => {
  it("sorts plugin tools deterministically by (namespace, name) so reordering yields identical text", () => {
    const installed: Extension[] = [];
    const pluginTools = createPluginTools({
      callTool: () => Promise.resolve({ success: true, contentItems: [] }),
      threadOf: () => Promise.resolve("thr_1"),
      install: (extension) => {
        installed.push(extension);
      },
      ownToolNames: new Set(["bash", "codemode"]),
      log: () => {},
    });
    const linear: ToolNamespace = {
      name: "linear",
      description: "Linear issue tracker.",
    };
    const github: ToolNamespace = {
      name: "github",
      description: "GitHub repositories and PRs.",
    };
    const setA = [
      makeOffered("note"),
      makeOffered("linear__list", { namespace: linear }),
      makeOffered("ask"),
      makeOffered("github__pr", { namespace: github }),
      makeOffered("linear__create", { namespace: linear }),
    ];
    const setB = [setA[4]!, setA[0]!, setA[3]!, setA[2]!, setA[1]!];

    const extsA = pluginTools.use(1 as ConversationId, setA);
    const extsB = pluginTools.use(2 as ConversationId, setB);

    expect(extsA.map((ext) => ext.name)).toEqual(extsB.map((ext) => ext.name));
    expect(extsA.map((ext) => ext.tools?.[0]?.name)).toEqual([
      "github__pr",
      "linear__create",
      "linear__list",
      "ask",
      "note",
    ]);
    expect(renderCodemodeNamespacesSection(extsA)).toBe(
      renderCodemodeNamespacesSection(extsB),
    );
  });

  it("pins all 15 built-in tools in full, never evicts jobs_output/script_output with 30+ MCP tools, and keeps namespaced tools out of inline declarations", () => {
    const builtIn = buildRealBuiltInTools();
    try {
      const ownExt = defineExtension({
        name: "bb.tools",
        tools: builtIn.tools,
      });
      const mcpNamespaces: ToolNamespace[] = [
        PLUGIN_TOOLS_NAMESPACE,
        {
          name: "github",
          description: "GitHub repositories and pull requests.",
        },
        { name: "linear", description: "Linear issue tracker." },
        { name: "posthog", description: "PostHog product analytics." },
      ];
      const namespacedTools: ToolRegistration[] = [
        ...Array.from({ length: 12 }, (_, index) =>
          defineTool({
            name: `plugin_tool_${index + 1}`,
            description: `Plugin tool ${index + 1} description.`,
            parameters: obj({ target: str() }),
            execute: () => Promise.resolve({ output: [] }),
          }),
        ),
        ...["github", "linear", "posthog"].flatMap((ns) =>
          Array.from({ length: 12 }, (_, index) =>
            defineTool({
              name: `${ns}__op_${index + 1}`,
              description: `Run operation ${index + 1} on ${ns}.`,
              parameters: obj({ id: str(), query: str() }),
              execute: () => Promise.resolve({ output: [] }),
            }),
          ),
        ),
      ];
      const namespacedExts: Extension[] = namespacedTools.map((tool) => {
        const nsName = tool.name.includes("__")
          ? tool.name.split("__")[0]
          : "plugins";
        const namespace = mcpNamespaces.find(
          (candidate) => candidate.name === nsName,
        );
        return defineExtension({
          name: `ext.${tool.name}`,
          namespace,
          tools: [tool],
        });
      });

      const allExtensions = [ownExt, ...namespacedExts];
      const allTools = [...builtIn.tools, ...namespacedTools];
      const builtinsText = renderCodemodeBuiltinsSection(
        allTools,
        allExtensions,
        [],
      );
      const namespacesText = renderCodemodeNamespacesSection(allExtensions);

      expect(builtinsText).toBeDefined();
      expect(namespacesText).toBeDefined();
      for (const tool of builtIn.tools) {
        expect(builtinsText, tool.name).toContain(`### \`${tool.name}\``);
      }
      expect(builtinsText).toContain("### `jobs_output`");
      expect(builtinsText).toContain("### `script_output`");
      expect(builtinsText).not.toContain("Tools scripts can call:");
      expect(builtinsText).not.toContain("plugin_tool_1");
      expect(builtinsText).not.toContain("linear__op_1");
      expect(namespacesText).toBe(
        [
          'Namespaces of tools scripts can call; a namespace is not a tool, api("<namespace>") shows its tools:',
          "- github: GitHub repositories and pull requests.",
          "- linear: Linear issue tracker.",
          `- plugins: ${PLUGIN_TOOLS_NAMESPACE.description}`,
          "- posthog: PostHog product analytics.",
        ].join("\n"),
      );

      const editedTool = defineTool({
        name: "linear__op_1",
        description: "COMPLETELY DIFFERENT description after edit.",
        parameters: obj({ id: str(), filter: str(), extra: str() }),
        execute: () => Promise.resolve({ output: [] }),
      });
      const editedExts = [
        ownExt,
        ...namespacedExts
          .filter((ext) => ext.name !== "ext.linear__op_2")
          .map((ext) =>
            ext.name === "ext.linear__op_1"
              ? defineExtension({
                  name: "ext.linear__op_1_v2",
                  namespace: mcpNamespaces[2],
                  tools: [editedTool],
                })
              : ext,
          ),
        defineExtension({
          name: "ext.linear__approved_new",
          namespace: mcpNamespaces[2],
          tools: [
            defineTool({
              name: "linear__approved_new",
              description: "Newly approved tool.",
              parameters: obj({ id: str() }),
              execute: () => Promise.resolve({ output: [] }),
            }),
          ],
        }),
      ];
      const editedTools = editedExts.flatMap((ext) => ext.tools ?? []);
      expect(renderCodemodeBuiltinsSection(editedTools, editedExts, [])).toBe(
        builtinsText,
      );
      expect(renderCodemodeNamespacesSection(editedExts)).toBe(namespacesText);
    } finally {
      builtIn.dispose();
    }
  });

  it("adds exactly one line and mutates zero existing lines when adding namespaces past 16", () => {
    const makeNsExt = (index: number): Extension =>
      defineExtension({
        name: `mcp.${String(index).padStart(2, "0")}`,
        namespace: {
          name: `srv_${String(index).padStart(2, "0")}`,
          description: `Server ${index} provides rich tools for operations: ${"x".repeat(260)}`,
        },
        tools: [],
      });

    const twenty = Array.from({ length: 20 }, (_, index) => makeNsExt(index));
    const twentyOne = [...twenty, makeNsExt(20)];
    const beforeLines = (renderCodemodeNamespacesSection(twenty) ?? "").split(
      "\n",
    );
    const afterLines = (renderCodemodeNamespacesSection(twentyOne) ?? "").split(
      "\n",
    );

    expect(afterLines).toHaveLength(beforeLines.length + 1);
    expect(afterLines.slice(0, beforeLines.length)).toEqual(beforeLines);
    expect(afterLines.at(-1)).toMatch(/^- srv_20: /u);
  });
});

describe("tier detection", () => {
  it("classifies Tier 1/2 models as supporting mid-conversation system messages and Tier 3 models as frozen", () => {
    const models = createModels();
    models.setProvider(anthropicProvider());
    models.setProvider(openaiProvider());
    models.setProvider(openrouterProvider());
    models.setProvider(googleProvider());

    expect(
      supportsMidConvoSystemMessages(
        models.getModel("anthropic", "claude-opus-5-5"),
      ),
    ).toBe(true);
    expect(
      supportsMidConvoSystemMessages(models.getModel("openai", "gpt-6.2-sol")),
    ).toBe(true);
    expect(
      supportsMidConvoSystemMessages(models.getModel("openai", "gpt-5.4")),
    ).toBe(true);
    expect(
      supportsMidConvoSystemMessages(
        models.getModel("openrouter", "openai/gpt-6.2-sol"),
      ),
    ).toBe(true);

    expect(
      supportsMidConvoSystemMessages(
        models.getModel("anthropic", "claude-opus-4-7"),
      ),
    ).toBe(false);
    expect(
      supportsMidConvoSystemMessages(
        models.getModel("openrouter", "anthropic/claude-opus-5.5"),
      ),
    ).toBe(false);
    expect(
      supportsMidConvoSystemMessages(
        models.getModel("google", "gemini-4-carbon"),
      ),
    ).toBe(false);
    expect(
      supportsMidConvoSystemMessages(models.getModel("openai", "gpt-5.2")),
    ).toBe(false);
  });
});

describe("wire payloads on Tier 1 and Tier 2 models", () => {
  for (const ref of [
    { provider: "anthropic", modelId: "claude-opus-5-5" },
    { provider: "openai", modelId: "gpt-6.2-sol" },
    { provider: "openai", modelId: "gpt-5.4" },
    { provider: "openrouter", modelId: "openai/gpt-6.2-sol" },
  ] satisfies ModelRef[]) {
    it(`${ref.provider}/${ref.modelId}: preserves prefix and sends only the changed plugin section or namespace section`, async () => {
      const rig = await createWireHarness(ref);
      try {
        const api = rig.resolved.api;
        const basePlugins = [makeOffered("note"), makeOffered("ask")];
        const baseInstructions = pluginInstructions({
          gateway: "bb is connected to these MCP servers: bbox (bbox).",
          guide: "Run bb status to inspect the current thread.",
          connect: "Viewing remotely at https://bee.getbb.app.",
          memory: "Memory index\n- mem_1: initial fact",
        });

        await rig.runTurn({
          label: "T1-initial",
          user: "turn one",
          offeredTools: basePlugins,
          instructions: baseInstructions,
        });
        const t1System = systemTextOf(api, rig.captured[0]!.body);
        expect(t1System).toContain("### `jobs_output`");
        expect(t1System).toContain("### `script_output`");
        expect(t1System).not.toContain("### `note`");
        expect(t1System).toContain("- plugins:");

        await rig.runTurn({
          label: "T2-steady",
          user: "turn two",
          offeredTools: basePlugins,
          instructions: baseInstructions,
        });
        if (api === "anthropic-messages") {
          expect(rig.captured[1]!.body.thread).toMatchObject({
            type: "continue",
          });
          expect(rig.captured[1]!.body.system).toBeUndefined();
          expect(rig.captured[1]!.body.tools).toBeUndefined();
        } else {
          expect(rig.captured[1]!.body.tools).toEqual(
            rig.captured[0]!.body.tools,
          );
          expect(systemTextOf(api, rig.captured[1]!.body)).toBe(t1System);
        }

        const reorderedAndEdited = [
          makeOffered("ask", { description: "Edited ask description." }),
          makeOffered("note"),
          makeOffered("approved_tool"),
        ];
        await rig.runTurn({
          label: "T3-tool-churn-same-ns",
          user: "turn three",
          offeredTools: reorderedAndEdited,
          instructions: baseInstructions,
        });
        const t3Items = conversationItemsOf(api, rig.captured[2]!.body);
        const t3Json = JSON.stringify(t3Items);
        expect(t3Json).not.toContain("Updated system prompt section");
        expect(t3Json).not.toContain("approved_tool");

        await rig.runTurn({
          label: "T4-memory-add",
          user: "turn four",
          offeredTools: reorderedAndEdited,
          instructions: pluginInstructions({
            gateway: "bb is connected to these MCP servers: bbox (bbox).",
            guide: "Run bb status to inspect the current thread.",
            connect: "Viewing remotely at https://bee.getbb.app.",
            memory: "Memory index\n- mem_1: initial fact\n- mem_2: added fact",
          }),
        });
        const t4Body = rig.captured[3]!.body;
        if (api === "anthropic-messages") {
          expect(t4Body.thread).toMatchObject({ type: "continue" });
          const delta = extractText(t4Body.messages);
          expect(delta).toContain(
            'Updated system prompt section "plugin_memory"',
          );
          expect(delta).toContain("mem_2: added fact");
          expect(delta).not.toContain("Run bb status");
          expect(delta).not.toContain("bee.getbb.app");
          expect(delta).not.toContain("You are bb harness");
        } else {
          expect(systemTextOf(api, t4Body)).toBe(t1System);
          const t4Items = conversationItemsOf(api, t4Body);
          const t3Len = conversationItemsOf(api, rig.captured[2]!.body).length;
          const added = extractText(t4Items.slice(t3Len));
          expect(added).toContain(
            'Updated system prompt section "plugin_memory"',
          );
          expect(added).toContain("mem_2: added fact");
          expect(added).not.toContain("Run bb status");
          expect(added).not.toContain("You are bb harness");
        }

        await rig.runTurn({
          label: "T5-connect-removed",
          user: "turn five",
          offeredTools: reorderedAndEdited,
          instructions: pluginInstructions({
            gateway: "bb is connected to these MCP servers: bbox (bbox).",
            guide: "Run bb status to inspect the current thread.",
            connect: null,
            memory: "Memory index\n- mem_1: initial fact\n- mem_2: added fact",
          }),
        });
        const t5Body = rig.captured[4]!.body;
        const t5Delta =
          api === "anthropic-messages"
            ? extractText(t5Body.messages)
            : extractText(
                conversationItemsOf(api, t5Body).slice(
                  conversationItemsOf(api, t4Body).length,
                ),
              );
        expect(t5Delta).toContain(
          'Removed system prompt section "plugin_connect"',
        );
        expect(t5Delta).not.toContain("mem_2: added fact");
        expect(t5Delta).not.toContain("You are bb harness");

        const linear: ToolNamespace = {
          name: "linear",
          description: "Linear issue tracker.",
        };
        await rig.runTurn({
          label: "T6-gateway-and-namespace",
          user: "turn six",
          offeredTools: [
            ...reorderedAndEdited,
            makeOffered("linear__list_issues", { namespace: linear }),
          ],
          instructions: pluginInstructions({
            gateway:
              "bb is connected to these MCP servers: bbox (bbox), linear (Linear).",
            guide: "Run bb status to inspect the current thread.",
            connect: null,
            memory: "Memory index\n- mem_1: initial fact\n- mem_2: added fact",
          }),
        });
        const t6Body = rig.captured[5]!.body;
        const t6Delta =
          api === "anthropic-messages"
            ? extractText(t6Body.messages)
            : extractText(
                conversationItemsOf(api, t6Body).slice(
                  conversationItemsOf(api, t5Body).length,
                ),
              );
        expect(t6Delta).toContain(
          'Updated system prompt section "codemode-namespaces"',
        );
        expect(t6Delta).toContain("- linear: Linear issue tracker.");
        expect(t6Delta).toContain(
          'Updated system prompt section "plugin_bb--mcp-gateway"',
        );
        expect(t6Delta).not.toContain("### `jobs_output`");
        expect(t6Delta).not.toContain("You are bb harness");
        expect(t6Delta).not.toContain("linear__list_issues");
      } finally {
        await rig.close();
      }
    }, 30_000);
  }
});

describe("MCP connection namespaces from a tool source", () => {
  for (const ref of [
    { provider: "anthropic", modelId: "claude-opus-5-5" },
    { provider: "openai", modelId: "gpt-5.4" },
    { provider: "anthropic", modelId: "claude-opus-4-7" },
    { provider: "openai", modelId: "gpt-5.2" },
  ] satisfies ModelRef[]) {
    it(`${ref.provider}/${ref.modelId}: keeps a running thread's prompt byte-identical while a connection's tools are added, removed, described anew or all gone`, async () => {
      const rig = await createWireHarness(ref);
      try {
        const api = rig.resolved.api;
        const docs: ToolNamespace = {
          name: "docs",
          description: "Tools of the MCP connection Docs.",
        };
        const notes: ToolNamespace = {
          name: "notes",
          description: "Tools of the MCP connection Notes.",
        };
        const instructions = pluginInstructions({
          guide: "Run bb status to inspect the current thread.",
          connect: null,
          memory: "Memory index\n- mem_1: initial fact",
        });
        const turns: Array<readonly OfferedPluginTool[]> = [
          [
            makeOffered("note"),
            makeOffered("docs__search", { namespace: docs }),
            makeOffered("docs__fetch", { namespace: docs }),
          ],
          [
            makeOffered("docs__search", {
              namespace: docs,
              description: "Docs: search, described anew by the server.",
            }),
            makeOffered("docs__create", { namespace: docs }),
            makeOffered("note"),
            makeOffered("notes__add", { namespace: notes }),
          ],
          [
            makeOffered("note"),
            makeOffered("notes__add", { namespace: notes }),
          ],
          [makeOffered("note")],
        ];
        let t1System = "";
        let t1Tools = "";
        for (const [index, offeredTools] of turns.entries()) {
          const turn = await rig.runTurn({
            label: `T${index + 1}`,
            user: `turn ${index + 1}`,
            offeredTools,
            toolNamespaces: [notes, docs],
            instructions,
          });
          expect(turn.environmentUpdate).toBeUndefined();
          const body = rig.captured[index]!.body;
          if (index === 0) {
            t1System = systemTextOf(api, body);
            t1Tools = JSON.stringify(body.tools);
            expect(t1System).toContain(
              "- docs: Tools of the MCP connection Docs.",
            );
            expect(t1System).toContain(
              "- notes: Tools of the MCP connection Notes.",
            );
            expect(t1System).not.toContain("docs__search");
            continue;
          }
          expect(JSON.stringify(conversationItemsOf(api, body))).not.toContain(
            "Updated system prompt section",
          );
          if (
            api === "anthropic-messages" &&
            typeof body.thread === "object" &&
            body.thread !== null &&
            (body.thread as { type?: unknown }).type === "continue"
          ) {
            expect(body.system).toBeUndefined();
            expect(body.tools).toBeUndefined();
          } else {
            expect(systemTextOf(api, body)).toBe(t1System);
            expect(JSON.stringify(body.tools)).toBe(t1Tools);
          }
        }
      } finally {
        await rig.close();
      }
    });
  }
});

describe("wire payloads on Tier 3 models (freeze-and-append + compaction)", () => {
  for (const ref of [
    { provider: "anthropic", modelId: "claude-opus-4-7" },
    { provider: "openrouter", modelId: "anthropic/claude-opus-5.5" },
    { provider: "google", modelId: "gemini-4-carbon" },
    { provider: "openai", modelId: "gpt-5.2" },
  ] satisfies ModelRef[]) {
    it(`${ref.provider}/${ref.modelId}: freezes system prompt and codemode catalog, appends <environment-update>, and re-snapshots after compaction`, async () => {
      const rig = await createWireHarness(ref);
      try {
        const api = rig.resolved.api;
        const basePlugins = [makeOffered("note"), makeOffered("ask")];
        const baseInstructions = pluginInstructions({
          gateway: "bb is connected to these MCP servers: bbox (bbox).",
          guide: "Run bb status to inspect the current thread.",
          connect: "Viewing remotely at https://bee.getbb.app.",
          memory: "Memory index\n- mem_1: initial fact",
        });

        const t1 = await rig.runTurn({
          label: "T1-initial",
          user: "turn one",
          offeredTools: basePlugins,
          instructions: baseInstructions,
        });
        expect(t1.environmentUpdate).toBeUndefined();
        const t1System = systemTextOf(api, rig.captured[0]!.body);
        const t1Tools = JSON.stringify(rig.captured[0]!.body.tools);

        const expectFrozenPrefix = (
          body: Record<string, unknown>,
          expectedSystem: string,
        ) => {
          if (
            api === "anthropic-messages" &&
            typeof body.thread === "object" &&
            body.thread !== null &&
            (body.thread as { type?: unknown }).type === "continue"
          ) {
            expect(body.system).toBeUndefined();
            expect(body.tools).toBeUndefined();
            return;
          }
          expect(systemTextOf(api, body)).toBe(expectedSystem);
          expect(JSON.stringify(body.tools)).toBe(t1Tools);
        };

        const t2 = await rig.runTurn({
          label: "T2-steady",
          user: "turn two",
          offeredTools: basePlugins,
          instructions: baseInstructions,
        });
        expect(t2.environmentUpdate).toBeUndefined();
        expectFrozenPrefix(rig.captured[1]!.body, t1System);

        const t3 = await rig.runTurn({
          label: "T3-tool-churn-same-ns",
          user: "turn three",
          offeredTools: [
            makeOffered("ask", { description: "Edited description." }),
            makeOffered("approved_extra"),
          ],
          instructions: baseInstructions,
        });
        expect(t3.environmentUpdate).toBeUndefined();
        expectFrozenPrefix(rig.captured[2]!.body, t1System);

        const linear: ToolNamespace = {
          name: "linear",
          description: "Linear issue tracker.",
        };
        const t4Tools = [
          makeOffered("ask", { description: "Edited description." }),
          makeOffered("approved_extra"),
          makeOffered("linear__list_issues", { namespace: linear }),
        ];
        const t4Instructions = pluginInstructions({
          gateway:
            "bb is connected to these MCP servers: bbox (bbox), linear (Linear).",
          guide: "Run bb status to inspect the current thread.",
          connect: null,
          memory: "Memory index\n- mem_1: initial fact\n- mem_2: added fact",
        });
        const t4 = await rig.runTurn({
          label: "T4-changes",
          user: "turn four",
          offeredTools: t4Tools,
          instructions: t4Instructions,
        });
        expect(t4.environmentUpdate).toBeDefined();
        expect(t4.environmentUpdate).toContain("<environment-update>");
        expect(t4.environmentUpdate).toContain(
          "Updated instructions (plugin_memory):",
        );
        expect(t4.environmentUpdate).toContain("mem_2: added fact");
        expect(t4.environmentUpdate).toContain(
          "Removed instructions (plugin_connect):",
        );
        expect(t4.environmentUpdate).toContain(
          "Updated instructions (plugin_bb--mcp-gateway):",
        );
        expect(t4.environmentUpdate).toContain(
          'Added codemode namespace "linear": Linear issue tracker. (discover its tools with api("linear")).',
        );
        expect(t4.environmentUpdate).not.toContain("Run bb status");
        expect(t4.environmentUpdate).not.toContain("You are bb harness");
        expectFrozenPrefix(rig.captured[3]!.body, t1System);
        const t3Prefix = conversationItemsOf(api, rig.captured[2]!.body);
        const t4Items = conversationItemsOf(api, rig.captured[3]!.body);
        if (
          api !== "anthropic-messages" ||
          rig.captured[3]!.body.thread === undefined
        ) {
          expect(
            normalizeCacheMarkers(t4Items.slice(0, t3Prefix.length)),
          ).toEqual(normalizeCacheMarkers(t3Prefix));
        }

        const t5 = await rig.runTurn({
          label: "T5-steady-after-delta",
          user: "turn five",
          offeredTools: t4Tools,
          instructions: t4Instructions,
        });
        expect(t5.environmentUpdate).toBeUndefined();
        expectFrozenPrefix(rig.captured[4]!.body, t1System);

        rig.labelRef.label = "compact";
        const compactTask = await rig.conversation.compact(
          "Compact for test",
          CTX,
        );
        const settledCompact = await rig.harness.waitForTask(compactTask, CTX);
        expect(settledCompact.state.outcome.status).toBe("completed");
        if (
          settledCompact.state.outcome.status === "completed" &&
          settledCompact.state.outcome.result.submissionId !== undefined
        ) {
          const compactSub = await rig.harness.submission(
            settledCompact.state.outcome.result.submissionId,
            CTX,
          );
          await compactSub?.wait(CTX);
        }

        const beforeT6Count = rig.captured.length;
        const t6 = await rig.runTurn({
          label: "T6-post-compaction",
          user: "turn six",
          offeredTools: t4Tools,
          instructions: t4Instructions,
        });
        expect(t6.environmentUpdate).toBeUndefined();
        const t6System = systemTextOf(api, rig.captured[beforeT6Count]!.body);
        expect(t6System).not.toBe(t1System);
        expect(t6System).toContain("mem_2: added fact");
        expect(t6System).toContain("- linear: Linear issue tracker.");
        expect(t6System).toContain("linear (Linear)");
        expect(t6System).not.toContain("bee.getbb.app");

        const beforeT7Count = rig.captured.length;
        const t7 = await rig.runTurn({
          label: "T7-frozen-again-after-compaction",
          user: "turn seven",
          offeredTools: t4Tools,
          instructions: pluginInstructions({
            gateway:
              "bb is connected to these MCP servers: bbox (bbox), linear (Linear).",
            guide: "Run bb status to inspect the current thread.",
            connect: null,
            memory:
              "Memory index\n- mem_1: initial fact\n- mem_2: added fact\n- mem_3: post-compact",
          }),
        });
        expect(t7.environmentUpdate).toContain("mem_3: post-compact");
        expectFrozenPrefix(rig.captured[beforeT7Count]!.body, t6System);
      } finally {
        await rig.close();
      }
    }, 30_000);
  }

  it("keeps newly added namespaced tools immediately callable and discoverable via api() in QuickJS while Tier 3 system prompt stays frozen", async () => {
    const scriptedCalls = new Map<string, MockToolCall>([
      [
        "T2-call-new-namespace",
        {
          id: "toolu_1",
          name: "codemode",
          input: {
            code: 'const doc = await api("linear"); const res = await tools.linear__list_issues({ id: "ENG-1" }); return { doc, res };',
          },
        },
      ],
    ]);
    const rig = await createWireHarness(
      { provider: "openrouter", modelId: "anthropic/claude-opus-5.5" },
      {
        scriptedCalls,
        toolResults: new Map([["linear__list_issues", "issue ENG-1 open"]]),
      },
    );
    try {
      const api = rig.resolved.api;
      await rig.runTurn({
        label: "T1-before-linear",
        user: "start",
        offeredTools: [makeOffered("note")],
        instructions: pluginInstructions({ guide: "Use bb." }),
      });
      const t1System = systemTextOf(api, rig.captured[0]!.body);
      expect(t1System).not.toContain("linear");

      const linear: ToolNamespace = {
        name: "linear",
        description: "Linear issue tracker.",
      };
      const t2 = await rig.runTurn({
        label: "T2-call-new-namespace",
        user: "check linear",
        offeredTools: [
          makeOffered("note"),
          makeOffered("linear__list_issues", { namespace: linear }),
        ],
        instructions: pluginInstructions({ guide: "Use bb." }),
      });
      expect(t2.environmentUpdate).toContain(
        'Added codemode namespace "linear"',
      );
      expect(rig.captured.length).toBeGreaterThanOrEqual(3);
      for (const req of rig.captured) {
        expect(systemTextOf(api, req.body)).toBe(t1System);
      }
      const afterToolBody = JSON.stringify(rig.captured.at(-1)!.body.messages);
      expect(afterToolBody).toContain("issue ENG-1 open");
      expect(afterToolBody).toContain("linear__list_issues");
    } finally {
      await rig.close();
    }
  }, 30_000);

  it("restores dynamic section extensions after a restart from persisted PromptStateDoc", async () => {
    const rig = await createWireHarness({
      provider: "anthropic",
      modelId: "claude-opus-5-5",
    });
    try {
      await rig.runTurn({
        label: "T1-before-restart",
        user: "hello",
        offeredTools: [],
        instructions: pluginInstructions({
          guide: "Use bb status.",
          memory: "Memory index\n- mem_1: kept",
        }),
      });
      const reinstalled: Extension[] = [];
      const fresh = createPromptSections({
        harness: () => Promise.resolve(rig.harness),
        resolveModel: () => rig.resolved,
        install: (extension) => {
          reinstalled.push(extension);
        },
      });
      await fresh.restore(rig.harness, rig.conversation.id);
      expect(reinstalled.map((ext) => ext.name)).toEqual([
        "bb.prompt-section/plugin_bb-guide",
        "bb.prompt-section/plugin_memory",
      ]);
    } finally {
      await rig.close();
    }
  });

  it("restores a namespace with no tools after a restart, as the thread last had it", async () => {
    const rig = await createWireHarness({
      provider: "anthropic",
      modelId: "claude-opus-5-5",
    });
    try {
      const docs: ToolNamespace = {
        name: "docs",
        description: "Tools of the MCP connection Docs.",
      };
      await rig.runTurn({
        label: "T1-before-restart",
        user: "hello",
        offeredTools: [makeOffered("note")],
        toolNamespaces: [docs],
        instructions: "",
      });
      await rig.pluginTools.remember(rig.harness, rig.conversation);
      const reinstalled: Extension[] = [];
      const fresh = createPluginTools({
        callTool: () => Promise.resolve({ success: true, contentItems: [] }),
        threadOf: () => Promise.resolve("thr_wire"),
        install: (extension) => {
          reinstalled.push(extension);
        },
        ownToolNames: new Set(),
        log: () => {},
      });
      await fresh.restore(rig.harness, rig.conversation.id);
      expect(reinstalled.map((extension) => extension.name)).toEqual([
        pluginToolExtensionName(makeOffered("note")),
        pluginToolNamespaceExtensionName(docs),
      ]);
    } finally {
      await rig.close();
    }
  });

  it("upgrades an existing raw Pi instructions section without replaying its old clock", async () => {
    const rig = await createWireHarness({
      provider: "google",
      modelId: "gemini-4-carbon",
    });
    try {
      await rig.conversation.configure(
        { instructions: "legacy clock", extensions: [] },
        CTX,
      );
      const first = await rig.conversation.submit(
        { type: "input", content: "first" },
        CTX,
      );
      expect((await first.wait(CTX)).status).toBe("done");
      expect(systemTextOf(rig.resolved.api, rig.captured[0]!.body)).toContain(
        "legacy clock",
      );
      const next = await rig.runTurn({
        label: "upgraded",
        user: "second",
        offeredTools: [],
        instructions: "stable memory",
        mode: "direct",
      });
      expect(next.environmentUpdate).toBeUndefined();
      const system = systemTextOf(rig.resolved.api, rig.captured[1]!.body);
      expect(system).toContain("stable memory");
      expect(system).not.toContain("legacy clock");
    } finally {
      await rig.close();
    }
  });

  it("re-snapshots a Tier 3 frozen prompt when toolMode switches between code-only and direct", async () => {
    const rig = await createWireHarness({
      provider: "openrouter",
      modelId: "anthropic/claude-opus-5.5",
    });
    try {
      const api = rig.resolved.api;
      await rig.runTurn({
        label: "T1-code-only",
        user: "one",
        offeredTools: [],
        instructions: "",
        mode: "code-only",
      });
      expect(systemTextOf(api, rig.captured[0]!.body)).toContain("codemode");

      const t2 = await rig.runTurn({
        label: "T2-direct",
        user: "two",
        offeredTools: [],
        instructions: "",
        mode: "direct",
      });
      expect(t2.environmentUpdate).toBeUndefined();
      const t2System = systemTextOf(api, rig.captured[1]!.body);
      expect(t2System).not.toContain("<codemode>");
      expect(t2System).not.toContain("\`codemode\`");
    } finally {
      await rig.close();
    }
  });
});

describe("plugin agent bridge on the wire", () => {
  it("closes document leases, retains updates between turns and bounds replayable verification passes", async () => {
    const counter = defineAgentDocument({
      name: "steps",
      schema: z.strictObject({ n: z.int() }),
      initial: () => ({ n: 0 }),
    });
    const seen: number[] = [];
    let stale: (() => Promise<unknown>) | undefined;
    const completed = vi.fn();
    const verify = vi.fn(() => ({ continue: "Verify the result once." }));
    const ref = { provider: "anthropic", modelId: "claude-opus-5-5" };
    const rig = fixture(ref, {
      instructions: "Count steps.",
      async prepareTurn(_, __, documents) {
        seen.push((await documents.read(counter)).n);
        return {};
      },
      tools: [
        agentTool({
          name: "step",
          description: "Take one step.",
          input: z.strictObject({}),
          async execute(_, { documents, model }) {
            expect(model).toMatchObject(ref);
            await documents.update(counter, ({ n }) => ({ n: n + 1 }));
            stale = () => documents.read(counter);
            return "done";
          },
        }),
      ],
      flow: { maxContinuations: 1, onYield: verify, afterRun: completed },
    });
    try {
      rig.calls.set("first", { name: "step", id: "call_step", input: {} });
      await rig.run("first", "second");
      await vi.waitFor(() => expect(completed).toHaveBeenCalledTimes(2));
      expect(seen).toEqual([0, 1]);
      expect(verify).toHaveBeenCalledTimes(2);
      expect(rig.captured).toHaveLength(5);
      await expect(stale!()).rejects.toThrow();
    } finally {
      await rig.close();
    }
  });
  function fixture(
    ref: ModelRef,
    profile: AgentProfile,
    optionsForAgent: {
      quietInput?: string;
      sdk?: () => unknown;
      approve?: ServerBridgeHost["requestInteraction"];
      dynamicTools?: OfferedPluginTool[];
      callTool?: ServerBridgeHost["callTool"];
      check?: (threadId: string) => void;
    } = {},
  ) {
    const directory = mkdtempSync(join(tmpdir(), "agent-bridge-"));
    const captured: CapturedRequest[] = [];
    const label = { label: "" };
    const calls = new Map<string, MockToolCall>();
    const { models, resolved } = buildMockModels(ref, captured, label, calls);
    const boundaries: string[] = [];
    const threadId = "thr_agent";
    const jobs = new Map<string, string>();
    const options = {
      permissionMode: "full",
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    } as const;
    const bridge = agentBridge({
      providerId: "example",
      directory,
      signal: new AbortController().signal,
      profile,
      check: async (id) => {
        expect(id).toBe(threadId);
        optionsForAgent.check?.(id);
      },
      actAs: async (who, run) => {
        expect(who).toEqual({ thread: threadId });
        return run();
      },
      models: {
        models,
        list: () => [],
        listCatalog: () => ({ models: [], selectedOnlyModels: [] }),
        settingsFor: () => ({ model: ref }),
        refFor: () => ref,
        accountOptionsFor: () => [],
        contextWindowOf: () => resolved.contextWindow,
        credentialFor: async () => undefined,
        credentialOfAccount: async () => undefined,
      },
      host: {
        emit: (_, batch) => {
          for (const d of batch) {
            if (d.kind === "turn.boundary") boundaries.push(d.status);
            if (
              (d.kind === "item.open" || d.kind === "item.close") &&
              d.item.type === "backgroundTask" &&
              d.item.script
            )
              jobs.set(d.item.script.jobId, d.item.taskStatus);
          }
        },
        modelsChanged: () => {},
        requestInteraction:
          optionsForAgent.approve ??
          (async () => {
            throw Error("Unexpected question");
          }),
        callTool:
          optionsForAgent.callTool ??
          (async () => {
            throw Error("Unexpected plugin tool");
          }),
        async readAttachment() {
          throw Error("Unexpected attachment");
        },
        async writeAttachment() {
          throw Error("Unexpected attachment");
        },
      },
      async shrink() {
        throw Error("Unexpected attachment");
      },
      search: { ...waitTool, tool: { ...waitTool.tool, name: "web_search" } },
      toolMode: () => "code-only",
      sdk: optionsForAgent.sdk ?? (() => ({})),
      held: async () => false,
      log: () => {},
      active: new Map(),
      pickers: new Set(),
    });
    return {
      captured,
      calls,
      api: resolved.api,
      bridge,
      jobs,
      threadId,
      async run(...inputs: string[]) {
        const { providerThreadId } = await bridge.threadStart({
          threadId,
          options,
          instructionMode: "append",
          dynamicTools: [],
        });
        for (const [i, text] of inputs.entries()) {
          label.label = text;
          await bridge.turnStart({
            threadId,
            providerThreadId,
            options,
            dynamicTools: optionsForAgent.dynamicTools ?? [],
            clientRequestId: "creq_" + String(i + 2).repeat(10),
            input: [
              {
                type: "text",
                text,
                mentions: [],
                ...(text === optionsForAgent.quietInput
                  ? { visibility: "agent-only" as const }
                  : {}),
              },
            ],
          });
          await vi.waitFor(() => expect(boundaries[i]).toBe("completed"), {
            interval: 5,
          });
        }
      },
      async close() {
        await bridge.dispose?.();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  }

  for (const ref of [
    { provider: "openai", modelId: "gpt-5.2" },
    { provider: "google", modelId: "gemini-4-carbon" },
    { provider: "anthropic", modelId: "claude-opus-5-5" },
  ]) {
    it(
      ref.provider + ": stable prefix through clock ticks and memory edits",
      async () => {
        let n = 0;
        const rig = fixture(ref, {
          instructions: "stable agent policy",
          tools: [
            agentTool({
              name: "read_note",
              description: "Read a note",
              input: z.strictObject({ title: z.string() }),
              execute: async ({ title }) => title,
            }),
          ],
          prepareTurn() {
            n++;
            return {
              sections: {
                memory: n < 3 ? "initial memory" : "updated memory",
                persona: "stable persona",
              },
              context: "clock " + n,
            };
          },
        });
        try {
          await rig.run("first", "second", "third");
          expect(rig.captured).toHaveLength(3);
          const first = rig.captured[0]!.body;
          const prefix = systemTextOf(rig.api, first);
          expect(prefix).toContain("initial memory");
          expect(prefix).not.toContain("clock");
          expect(JSON.stringify(first.tools)).toContain("read_note");
          for (const [i, { body }] of rig.captured.entries()) {
            const items = conversationItemsOf(rig.api, body);
            expect(extractText(items)).toContain("clock " + (i + 1));
            if (i === 0) continue;
            if (ref.provider === "anthropic") {
              expect(body.thread).toMatchObject({ type: "continue" });
              expect(body.system).toBeUndefined();
              expect(body.tools).toBeUndefined();
            } else {
              expect(systemTextOf(rig.api, body)).toEqual(prefix);
              expect(body.tools).toEqual(first.tools);
              const prev = conversationItemsOf(
                rig.api,
                rig.captured[i - 1]!.body,
              );
              expect(
                normalizeCacheMarkers(items.slice(0, prev.length)),
              ).toEqual(normalizeCacheMarkers(prev));
            }
            if (i === 2) expect(extractText(items)).toContain("updated memory");
          }
        } finally {
          await rig.close();
        }
      },
    );
  }
  it.each([
    { provider: "openai", modelId: "gpt-5.2" },
    { provider: "openai", modelId: "gpt-5.4" },
    { provider: "openai", modelId: "gpt-6.2-sol" },
    { provider: "google", modelId: "gemini-4-carbon" },
    { provider: "anthropic", modelId: "claude-opus-4-7" },
    { provider: "anthropic", modelId: "claude-opus-5-5" },
    { provider: "openrouter", modelId: "openai/gpt-6.2-sol" },
    { provider: "openrouter", modelId: "anthropic/claude-opus-5.5" },
  ])(
    "$provider/$modelId: inherited codemode preserves the prefix through learning, planning and quiet follow-ups",
    async (ref) => {
      let turn = 0;
      const rig = fixture(
        ref,
        {
          runtime: "bb-harness",
          instructions: "Personal agent policy",
          capabilities: () => ({
            webSearch: turn !== 1,
            bbSdk: true,
            pluginTools: true,
          }),
          delivery: { mode: "final", quietResponse: "NO_UPDATE" },
          prepareTurn() {
            ++turn;
            return {
              context: "clock " + turn,
              sections: {
                access: turn === 2 ? "search off" : "search on",
                title: turn < 2 ? "untitled" : "Clover",
                learning: turn < 2 ? "none" : "morning reminders",
                goal: turn < 3 ? "none" : "water tomatoes",
                plan:
                  turn === 3
                    ? "follow-up tomorrow"
                    : turn === 4
                      ? "check complete"
                      : "none",
              },
            };
          },
        },
        { quietInput: "scheduled", dynamicTools: [makeOffered("note")] },
      );
      try {
        await rig.run("start", "learn", "plan", "scheduled");
        expect(rig.captured).toHaveLength(4);
        const first = rig.captured[0]!.body;
        expect(JSON.stringify(first.tools ?? first.input)).toContain(
          "codemode",
        );
        if (ref.modelId === "gpt-5.4")
          expect(first.tools).toMatchObject([{ name: "codemode" }]);
        expect(systemTextOf(rig.api, first)).not.toContain("clock 1");
        for (const [i, request] of rig.captured.entries()) {
          const body = request.body;
          const items = conversationItemsOf(rig.api, body);
          expect(extractText(items)).toContain("clock " + (i + 1));
          if (!i) continue;
          const prev = conversationItemsOf(rig.api, rig.captured[i - 1]!.body);
          const continued = ref.provider === "anthropic";
          if (continued) {
            expect(body.thread).toMatchObject({ type: "continue" });
            expect(body.system).toBeUndefined();
            expect(body.tools).toBeUndefined();
          } else {
            expect(body.prompt_cache_key).toEqual(first.prompt_cache_key);
            expect(body.prompt_cache_options).toEqual(
              first.prompt_cache_options,
            );
            expect(systemTextOf(rig.api, body)).toEqual(
              systemTextOf(rig.api, first),
            );
            expect(body.tools).toEqual(first.tools);
            expect(prev.length).toBeGreaterThan(0);
            const history = items.slice(0, prev.length);
            if (ref.provider === "openrouter")
              expect(normalizeCacheMarkers(history)).toEqual(
                normalizeCacheMarkers(prev),
              );
            else expect(history).toEqual(prev);
          }
          expect(
            extractText(continued ? items : items.slice(prev.length)),
          ).toContain(
            ["", "morning reminders", "follow-up tomorrow", "check complete"][
              i
            ]!,
          );
        }
      } finally {
        await rig.close();
      }
    },
  );

  it.each(["both", "code-only"] as const)(
    "reviews each nested SDK use in %s, including revocation while awaiting approval",
    async (toolMode) => {
      let enabled = true;
      const list = vi.fn(async () => [{ id: "thr_mine" }]);
      const questions: string[] = [];
      const rig = fixture(
        { provider: "anthropic", modelId: "claude-opus-5-5" },
        {
          instructions: "Use scripts.",
          runtime: { toolMode, backgroundJobs: true },
          capabilities: () => ({ bbSdk: enabled }),
        },
        {
          sdk: () => ({ threads: { list } }),
          async approve({ threadId, payload }) {
            expect(threadId).toBe("thr_agent");
            if (payload.kind !== "user_question")
              throw Error("Unexpected interaction");
            questions.push(payload.questions[0]!.prompt);
            if (questions.length === 3) enabled = false;
            return {
              kind: "user_answer",
              answers: {
                authorize: {
                  selected: [questions.length === 2 ? "deny" : "allow"],
                },
              },
            };
          },
        },
      );
      try {
        rig.calls.set("run", {
          name: "codemode",
          id: "call_script",
          input: {
            code: `
          await tools.jobs_list({});
          await tools.bb({method:"help"});
          const own = await tools.bb({method:"self"});
          const results = [];
          for(let i=0;i<3;i++) {
            try { results.push(await tools.bb({method:"threads.list", args:{limit:i+1}})); }
            catch (e) { results.push(e.message); }
          }
          return [own,results];`,
          },
        });
        await rig.run("run");
        expect(questions).toHaveLength(3);
        questions.forEach((question, i) => {
          expect(question).toContain("threads.list");
          expect(question).toContain('"limit": ' + (i + 1));
        });
        expect(list).toHaveBeenCalledTimes(1);
        const result = JSON.stringify(rig.captured.at(-1)?.body);
        expect(result).toContain("thr_mine");
        expect(result).toContain("thr_agent");
        expect(result).toContain("declined");
        expect(result).toContain("capability disabled: bbSdk");
        const offered = JSON.stringify(rig.captured[0]?.body.tools);
        expect(offered).toContain("codemode");
        expect(offered.includes('"name":"jobs_stop"')).toBe(
          toolMode === "both",
        );
      } finally {
        await rig.close();
      }
    },
  );

  it("rechecks the thread owner after approving a nested plugin call", async () => {
    let owner = true;
    const callTool = vi.fn(async () => ({ success: true, contentItems: [] }));
    const rig = fixture(
      { provider: "anthropic", modelId: "claude-opus-5-5" },
      {
        instructions: "Use scripts.",
        runtime: { toolMode: "both" },
        capabilities: { pluginTools: true },
      },
      {
        check() {
          if (!owner) throw Error("Owner changed");
        },
        async approve() {
          owner = false;
          return {
            kind: "user_answer",
            answers: { authorize: { selected: ["allow"] } },
          };
        },
        dynamicTools: [
          {
            name: "inspect",
            description: "Inspect",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        callTool,
      },
    );
    try {
      rig.calls.set("run", {
        name: "codemode",
        id: "call_inspect",
        input: { code: "return await tools.inspect({});" },
      });
      await rig.run("run");
      expect(JSON.stringify(rig.captured.at(-1)?.body)).toContain(
        "Owner changed",
      );
      expect(callTool).not.toHaveBeenCalled();
    } finally {
      await rig.close();
    }
  });

  it("checks a detached SDK call and routes the completion to the same agent", async () => {
    const list = vi.fn(async () => [{ id: "thr_background" }]);
    const prompts: string[] = [];
    const rig = fixture(
      { provider: "anthropic", modelId: "claude-opus-5-5" },
      {
        instructions: "Use scripts.",
        runtime: { toolMode: "both", backgroundJobs: true },
        capabilities: { bbSdk: true },
      },
      {
        sdk: () => ({ threads: { list } }),
        async approve({ threadId }) {
          prompts.push(threadId);
          return {
            kind: "user_answer",
            answers: { authorize: { selected: ["allow"] } },
          };
        },
      },
    );
    try {
      rig.calls.set("run", {
        name: "codemode",
        id: "call_background",
        input: {
          yield_after_ms: 0,
          code: 'await tools.wait({seconds:0.25}); return await tools.bb({method:"threads.list",args:{limit:1}});',
        },
      });
      await rig.run("run");
      await vi.waitFor(
        () =>
          expect(JSON.stringify(rig.captured.at(-1)?.body)).toContain(
            "thr_background",
          ),
        { timeout: 5000 },
      );
      expect(prompts).toEqual([rig.threadId]);
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      await rig.close();
    }
  }, 10000);

  it("hands off a script without a question and stops its background task through the agent bridge", async () => {
    const rig = fixture(
      { provider: "anthropic", modelId: "claude-opus-5-5" },
      {
        instructions: "Run a script.",
        runtime: { toolMode: "both", backgroundJobs: true },
      },
    );
    try {
      rig.calls.set("run", {
        name: "codemode",
        id: "call_wait",
        input: { code: "await tools.wait({seconds: 30});", yield_after_ms: 0 },
      });
      await rig.run("run");
      await vi.waitFor(() =>
        expect([...rig.jobs.values()]).toEqual(["running"]),
      );
      const jobId = [...rig.jobs.keys()][0]!;
      await expect(
        rig.bridge.backgroundScriptStop!({ threadId: rig.threadId, jobId }),
      ).resolves.toEqual({ stopped: true });
      await vi.waitFor(() => expect(rig.jobs.get(jobId)).toBe("stopped"));
    } finally {
      await rig.close();
    }
  });

  it("gates typed tools, observes results and usage, and scopes callbacks to the thread", async () => {
    const executed: string[] = [];
    const outcomes: boolean[] = [];
    const end = vi.fn();
    const response = vi.fn();
    const rig = fixture(
      { provider: "anthropic", modelId: "claude-opus-5-5" },
      {
        instructions: "Use tools",
        tools: ["allowed", "denied"].map((name) =>
          agentTool({
            name,
            description: name,
            input: z.strictObject({ value: z.int() }),
            async execute({ value }, { threadId, output }) {
              output("running");
              executed.push(threadId + ":" + value);
              return "done";
            },
          }),
        ),
        hooks: {
          beforeTool: (_, call) =>
            call.name === "denied" ? { block: "not permitted" } : undefined,
          afterTool: (_, __, result) => {
            outcomes.push(result.isError);
          },
          onRunEnd: end,
          afterResponse: response,
        },
      },
    );
    try {
      for (const name of ["allowed", "denied"])
        rig.calls.set(name, { name, id: "call_" + name, input: { value: 4 } });
      await rig.run("allowed", "denied");
      expect(executed).toEqual(["thr_agent:4"]);
      expect(outcomes).toEqual([false, true]);
      expect(response).toHaveBeenCalledWith(
        "thr_agent",
        expect.objectContaining({
          usage: expect.objectContaining({ cacheRead: expect.any(Number) }),
        }),
      );
      expect(end).toHaveBeenCalledTimes(2);
    } finally {
      await rig.close();
    }
  });
});
