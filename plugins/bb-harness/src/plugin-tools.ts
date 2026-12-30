import { createHash } from "node:crypto";
import {
  defineDoc,
  defineExtension,
  hook,
  ToolTask,
  type Conversation,
  type ConversationId,
  type Extension,
  type Harness,
  type JsonObject,
  type ToolExecutionResult,
  type ToolNamespace,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ServerBridge, ServerBridgeHost } from "@get-bb/plugin";
import { PI_CONTEXT } from "./harness.js";
import { DEFAULT_TOOL_PRESENTER, type ToolPresenter } from "./translate.js";

export type OfferedPluginTool = Parameters<
  ServerBridge["turnStart"]
>[0]["dynamicTools"][number] & {
  namespace?: ToolNamespace;
};

type CallTool = ServerBridgeHost["callTool"];
type ToolCallResponse = Awaited<ReturnType<CallTool>>;
type ToolOutput = NonNullable<ToolExecutionResult["output"]>;

export const PLUGIN_TOOLS_NAMESPACE = {
  name: "plugins",
  description:
    "Tools that bb's plugins add. They run inside the bb server, not on a machine, and take no `machine`.",
};

export const RESTART_CUT_CODE = "interrupted_by_restart";
const HARNESS_CUT_CODE = "interrupted";
const EXTENSION_PREFIX = "bb.plugin-tool";
const NAMESPACE_EXTENSION_PREFIX = "bb.plugin-tool-namespace";
const DATA_URL = /^data:([^;,]+);base64,(.*)$/su;

export function isPluginToolExtension(name: string) {
  return name.startsWith(EXTENSION_PREFIX + "/");
}

export function restartCutText(toolName: string): string {
  return `Tool ${toolName} was interrupted by a restart of bb. It may or may not have taken effect, and it was not called again. Find out what it did before you call it again.`;
}

export function toolItemIdOf(callId: string): string {
  return `tool:${callId}`;
}

const PluginToolsDoc = defineDoc<{
  tools: JsonObject[];
  namespaces?: JsonObject[];
}>({
  kind: "bb.plugin-tools",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ tools: [] }),
  checkpointWhen: () => true,
});

function storable(tool: OfferedPluginTool): OfferedPluginTool {
  return JSON.parse(JSON.stringify(tool)) as OfferedPluginTool;
}

function parametersOf(tool: OfferedPluginTool): object {
  const schema = tool.inputSchema;
  return typeof schema === "object" && schema !== null
    ? schema
    : { type: "object", properties: {} };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function namespaceNameOf(tool: OfferedPluginTool): string {
  return tool.namespace?.name ?? PLUGIN_TOOLS_NAMESPACE.name;
}

export function sortOfferedPluginTools(
  tools: readonly OfferedPluginTool[],
): OfferedPluginTool[] {
  return [...tools].sort((left, right) => {
    const byNamespace = compareStrings(
      namespaceNameOf(left),
      namespaceNameOf(right),
    );
    return byNamespace !== 0
      ? byNamespace
      : compareStrings(left.name, right.name);
  });
}

export function pluginToolExtensionName(tool: OfferedPluginTool): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify(
        tool.namespace === undefined
          ? [tool.description, tool.inputSchema ?? null]
          : [tool.description, tool.inputSchema ?? null, tool.namespace],
      ),
    )
    .digest("hex")
    .slice(0, 16);
  return `${EXTENSION_PREFIX}/${tool.name}/${digest}`;
}

export function pluginToolNamespaceExtensionName(
  namespace: ToolNamespace,
): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([namespace.name, namespace.description]))
    .digest("hex")
    .slice(0, 16);
  return `${NAMESPACE_EXTENSION_PREFIX}/${namespace.name}/${digest}`;
}

export function toolResultOf(response: ToolCallResponse): ToolExecutionResult {
  const output: ToolOutput = response.contentItems.map((item) => {
    if (item.type === "inputText") {
      return { type: "text", text: item.text };
    }
    const data = DATA_URL.exec(item.imageUrl);
    return data?.[1] === undefined || data[2] === undefined
      ? { type: "text", text: `[image: ${item.imageUrl}]` }
      : { type: "image", mimeType: data[1], data: data[2] };
  });
  return { output, isError: !response.success };
}

export interface PluginToolsArgs {
  callTool: CallTool;
  threadOf(conversationId: ConversationId): Promise<string | undefined>;
  install(extension: Extension): void;
  ownToolNames: ReadonlySet<string>;
  log(message: string, detail?: unknown): void;
}

export interface PluginTools {
  use(
    conversationId: ConversationId,
    offered: readonly OfferedPluginTool[],
    namespaces?: readonly ToolNamespace[],
  ): readonly Extension[];
  remember(harness: Harness, conversation: Conversation): Promise<void>;
  restore(harness: Harness, conversationId: ConversationId): Promise<void>;
  presenterFor(
    conversationId: ConversationId,
    toolName: string,
  ): ToolPresenter | undefined;
  forget(conversationId: ConversationId): void;
}

interface UsedTools {
  tools: OfferedPluginTool[];
  namespaces: ToolNamespace[];
  extensions: Extension[];
  stored: string | null;
}

export function createPluginTools(args: PluginToolsArgs): PluginTools {
  const installed = new Map<string, Extension>();
  const used = new Map<ConversationId, UsedTools>();
  const reported = new Set<string>();

  function reportOnce(key: string, message: string): void {
    if (reported.has(key)) {
      return;
    }
    reported.add(key);
    args.log(message);
  }

  function extensionFor(offered: OfferedPluginTool): Extension {
    const name = pluginToolExtensionName(offered);
    const known = installed.get(name);
    if (known !== undefined) {
      return known;
    }
    const toolName = offered.name;
    const tool: ToolRegistration = {
      name: toolName,
      description: offered.description,
      parameters: parametersOf(offered),
      replay: "unsafe",
      execute: async (input, api, context) => {
        const threadId = await args.threadOf(api.conversationId);
        if (threadId === undefined) {
          throw new Error(
            `Tool ${toolName} was not called: this conversation has no bb thread`,
          );
        }
        return toolResultOf(
          await args.callTool({
            threadId,
            providerTurnId: null,
            callId: toolItemIdOf(api.callId),
            tool: toolName,
            arguments: input,
            ...(context.abortSignal === undefined
              ? {}
              : { signal: context.abortSignal }),
          }),
        );
      },
    };
    const extension = defineExtension({
      name,
      namespace: offered.namespace ?? PLUGIN_TOOLS_NAMESPACE,
      tools: [tool],
      hooks: [
        hook(ToolTask, {
          afterTool(call, result) {
            if (
              call.name !== toolName ||
              result.diagnostics?.some(
                (diagnostic) => diagnostic.code === HARNESS_CUT_CODE,
              ) !== true
            ) {
              return undefined;
            }
            return {
              output: [],
              isError: true,
              diagnostics: [
                {
                  severity: "error",
                  code: RESTART_CUT_CODE,
                  message: restartCutText(toolName),
                },
              ],
            };
          },
        }),
      ],
    });
    installed.set(name, extension);
    args.install(extension);
    return extension;
  }

  function namespaceExtensionFor(namespace: ToolNamespace): Extension {
    const name = pluginToolNamespaceExtensionName(namespace);
    const known = installed.get(name);
    if (known !== undefined) {
      return known;
    }
    const extension = defineExtension({ name, namespace });
    installed.set(name, extension);
    args.install(extension);
    return extension;
  }

  function acceptedNamespaces(
    namespaces: readonly ToolNamespace[],
  ): ToolNamespace[] {
    const byName = new Map<string, ToolNamespace>();
    for (const namespace of namespaces) {
      if (
        namespace.name === PLUGIN_TOOLS_NAMESPACE.name ||
        byName.has(namespace.name)
      ) {
        continue;
      }
      byName.set(namespace.name, {
        name: namespace.name,
        description: namespace.description,
      });
    }
    return [...byName.values()].sort((left, right) =>
      compareStrings(left.name, right.name),
    );
  }

  function accepted(
    offered: readonly OfferedPluginTool[],
  ): OfferedPluginTool[] {
    const kept: OfferedPluginTool[] = [];
    const names = new Set<string>();
    for (const tool of offered) {
      if (args.ownToolNames.has(tool.name)) {
        reportOnce(
          `own:${tool.name}`,
          `a plugin's tool named "${tool.name}" is not offered to bb harness: the agent has a tool of its own with that name`,
        );
        continue;
      }
      if (names.has(tool.name)) {
        reportOnce(
          `twice:${tool.name}`,
          `a plugin's tool named "${tool.name}" was sent twice for one thread: the first one is offered`,
        );
        continue;
      }
      names.add(tool.name);
      kept.push(storable(tool));
    }
    return sortOfferedPluginTools(kept);
  }

  function set(
    conversationId: ConversationId,
    tools: OfferedPluginTool[],
    namespaces: ToolNamespace[],
    stored: string | null,
  ): UsedTools {
    const grouped = new Set(tools.map(namespaceNameOf));
    const entry: UsedTools = {
      tools,
      namespaces,
      extensions: [
        ...tools.map(extensionFor),
        ...namespaces
          .filter((namespace) => !grouped.has(namespace.name))
          .map(namespaceExtensionFor),
      ],
      stored,
    };
    used.set(conversationId, entry);
    return entry;
  }

  return {
    use(conversationId, offered, namespaces = []) {
      return set(
        conversationId,
        accepted(offered),
        acceptedNamespaces(namespaces),
        used.get(conversationId)?.stored ?? null,
      ).extensions;
    },

    async remember(harness, conversation) {
      const entry = used.get(conversation.id);
      if (entry === undefined) {
        return;
      }
      const wanted = JSON.stringify([entry.tools, entry.namespaces]);
      if (entry.stored === wanted) {
        return;
      }
      const stored = await harness.snapshot(
        PluginToolsDoc,
        conversation.id,
        PI_CONTEXT,
      );
      if (
        JSON.stringify([stored?.tools ?? [], stored?.namespaces ?? []]) !==
        wanted
      ) {
        await conversation.commit(async (tx) => {
          const doc = await tx.doc(PluginToolsDoc, conversation.id);
          doc.tools = entry.tools as unknown as JsonObject[];
          doc.namespaces = entry.namespaces as unknown as JsonObject[];
        }, PI_CONTEXT);
      }
      entry.stored = wanted;
    },

    async restore(harness, conversationId) {
      if (used.has(conversationId)) {
        return;
      }
      const stored = await harness.snapshot(
        PluginToolsDoc,
        conversationId,
        PI_CONTEXT,
      );
      const tools = accepted(
        (stored?.tools ?? []) as unknown as OfferedPluginTool[],
      );
      const namespaces = acceptedNamespaces(
        (stored?.namespaces ?? []) as unknown as ToolNamespace[],
      );
      set(
        conversationId,
        tools,
        namespaces,
        JSON.stringify([tools, namespaces]),
      );
    },

    presenterFor(conversationId, toolName) {
      const tool = used
        .get(conversationId)
        ?.tools.find((candidate) => candidate.name === toolName);
      if (tool === undefined) {
        return undefined;
      }
      const { presentation } = tool;
      return presentation === undefined
        ? DEFAULT_TOOL_PRESENTER
        : { ...DEFAULT_TOOL_PRESENTER, presentation: () => presentation };
    },

    forget(conversationId) {
      used.delete(conversationId);
    },
  };
}
