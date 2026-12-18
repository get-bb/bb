import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { PluginMessageDirectiveMessage } from "@get-bb/plugin-sdk";
import { useAtomValue } from "jotai";
import {
  codeFencePicksAtom,
  messageDirectivePicksAtom,
} from "@/lib/plugin-choice-picks";
import {
  createRememberedAutomaticMap,
  useExclusiveBootState,
} from "@/lib/plugin-replacement-preference";
import {
  usePluginFrontendLoadingDeadlineReached,
  usePluginFrontendsSettled,
} from "@/lib/plugin-frontend-boot-state";
import {
  usePluginSlotKind,
  type PluginMessageDirectiveSlot,
} from "@/lib/plugin-slots";
import {
  buildCodeFenceRendererRegistry,
  codeFenceRendererWinners,
  CodeFenceRendererHost,
  CodeFenceRendererRegistryProvider,
  useCodeFenceRendererRegistry,
} from "./markdown-code-fence-renderers.js";
import {
  buildMessageDirectiveRegistry,
  CODEX_FILE_CITATION,
  MessageDirectiveRegistryProvider,
  useMessageDirectiveRegistry,
  type MarkdownMessageDirectives,
  type MessageDirectiveRegistry,
  type UnclaimedMessageDirectivePolicy,
} from "./markdown-message-directives.js";

interface MessageDirectiveRegistryInputs {
  bbPluginIds: ReadonlySet<string>;
  picks: Readonly<Record<string, string>>;
  settledOnce: boolean;
  slots: readonly PluginMessageDirectiveSlot[];
  unclaimed: UnclaimedMessageDirectivePolicy;
}

const rememberedCodeFenceRenderers = createRememberedAutomaticMap(
  "bb.code-fence-resolved",
);

let latestMessageDirectiveRegistry: {
  inputs: MessageDirectiveRegistryInputs;
  registry: MessageDirectiveRegistry;
} | null = null;

function resolveMessageDirectiveRegistry(
  inputs: MessageDirectiveRegistryInputs,
): MessageDirectiveRegistry {
  const latest = latestMessageDirectiveRegistry;
  if (
    latest !== null &&
    latest.inputs.bbPluginIds === inputs.bbPluginIds &&
    latest.inputs.picks === inputs.picks &&
    latest.inputs.settledOnce === inputs.settledOnce &&
    latest.inputs.slots === inputs.slots &&
    latest.inputs.unclaimed === inputs.unclaimed
  ) {
    return latest.registry;
  }
  const registry = buildMessageDirectiveRegistry(inputs.slots, {
    unclaimed: inputs.unclaimed,
    picks: inputs.picks,
    boot: { bbPluginIds: inputs.bbPluginIds, settledOnce: inputs.settledOnce },
  });
  latestMessageDirectiveRegistry = { inputs, registry };
  return registry;
}

export function MessageSlotRegistriesProvider({
  children,
}: {
  children: ReactNode;
}) {
  const messageDirectiveSlots = usePluginSlotKind("messageDirectives");
  const codeFenceRendererSlots = usePluginSlotKind("codeFenceRenderers");
  const directivePicks = useAtomValue(messageDirectivePicksAtom);
  const codeFencePicks = useAtomValue(codeFencePicksAtom);
  const { bbPluginIds, settledOnce } = useExclusiveBootState();
  const settled = usePluginFrontendsSettled();
  const messageDirectiveRegistry = resolveMessageDirectiveRegistry({
    bbPluginIds,
    picks: directivePicks,
    settledOnce,
    slots: messageDirectiveSlots,
    unclaimed: settled ? "literal" : "hold",
  });
  const loadingDeadlineReached = usePluginFrontendLoadingDeadlineReached();
  const [rememberedCodeFenceWinners] = useState(() =>
    rememberedCodeFenceRenderers.read(),
  );
  const codeFenceRendererRegistry = useMemo(
    () =>
      buildCodeFenceRendererRegistry(
        codeFenceRendererSlots,
        codeFencePicks,
        { bbPluginIds, settledOnce: settledOnce || loadingDeadlineReached },
        rememberedCodeFenceWinners,
      ),
    [
      bbPluginIds,
      codeFencePicks,
      codeFenceRendererSlots,
      loadingDeadlineReached,
      rememberedCodeFenceWinners,
      settledOnce,
    ],
  );
  useEffect(() => {
    if (settledOnce) {
      rememberedCodeFenceRenderers.write(
        codeFenceRendererWinners(codeFenceRendererRegistry),
      );
    }
  }, [codeFenceRendererRegistry, settledOnce]);
  return (
    <CodeFenceRendererRegistryProvider registry={codeFenceRendererRegistry}>
      <MessageDirectiveRegistryProvider registry={messageDirectiveRegistry}>
        {children}
      </MessageDirectiveRegistryProvider>
    </CodeFenceRendererRegistryProvider>
  );
}

const EMPTY_DIRECTIVE_REGISTRY: MessageDirectiveRegistry = {
  directives: new Map(),
  unclaimed: "literal",
};

export function useMessageDirectives(
  message: PluginMessageDirectiveMessage,
  openWorkspaceFile: MarkdownMessageDirectives["openWorkspaceFile"],
  content: string,
): MarkdownMessageDirectives | undefined {
  const registry = useMessageDirectiveRegistry() ?? EMPTY_DIRECTIVE_REGISTRY;
  const enabled =
    registry.directives.size > 0 ||
    registry.unclaimed === "hold" ||
    content.includes(`:${CODEX_FILE_CITATION}{`);
  return useMemo(
    () => (enabled ? { registry, message, openWorkspaceFile } : undefined),
    [enabled, registry, message, openWorkspaceFile],
  );
}

export function MessageCodeFences({
  children,
  message,
  streaming,
}: {
  children: ReactNode;
  message: PluginMessageDirectiveMessage;
  streaming: boolean;
}) {
  const registry = useCodeFenceRendererRegistry();
  if (registry === null) {
    return children;
  }
  return (
    <CodeFenceRendererHost
      registry={registry}
      message={message}
      streaming={streaming}
    >
      {children}
    </CodeFenceRendererHost>
  );
}
