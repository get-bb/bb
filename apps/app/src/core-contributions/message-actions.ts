import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  experimental_MESSAGE_ACTION_GROUPS as GROUPS,
  type ComposerAttachment,
  type ExperimentalMessageActionDataInput,
  type PluginComposerApi,
  type ThreadChatMessageReference,
} from "@get-bb/plugin-sdk";
import {
  definePluginApp,
  experimental_appendQuoteToDraft,
  experimental_copyToClipboard,
  experimental_showErrorToast,
  experimental_useProviders as useProviders,
  experimental_useThread as useThread,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";

function copyableText(message: ThreadChatMessageReference): string {
  return message.role === "user" ? message.text.trim() : message.text;
}

function hasCopyableContent(message: ThreadChatMessageReference): boolean {
  return (
    copyableText(message).length > 0 ||
    message.experimental_imageUrls.length > 0
  );
}

async function copyMessage(
  message: ThreadChatMessageReference,
  announceSuccess: boolean,
): Promise<boolean> {
  const text = copyableText(message);
  const imageUrl = message.experimental_imageUrls[0];
  if (
    await experimental_copyToClipboard(
      imageUrl === undefined ? { text } : { text, imageUrl },
    )
  ) {
    if (announceSuccess) toast.success("Copied");
    return true;
  }
  if (
    imageUrl !== undefined &&
    text.length > 0 &&
    (await experimental_copyToClipboard({ text }))
  ) {
    toast.success("Copied text; image could not be copied");
    return true;
  }
  toast.error("Failed to copy");
  return false;
}

function addToChat(
  composer: PluginComposerApi,
  text: string,
  attachments: readonly ComposerAttachment[] = [],
): void {
  if (
    window.matchMedia(COMPACT_VIEWPORT_QUERY).matches &&
    document.activeElement instanceof HTMLElement
  ) {
    document.activeElement.blur();
  }
  composer.replace((current) =>
    experimental_appendQuoteToDraft(current, text, attachments),
  );
  composer.focus();
}

async function readForkTip(
  sdk: ReturnType<typeof useSdk>,
  threadId: string,
  signal: AbortSignal,
) {
  const completions = new Map<string, number>();
  let beforeSeq: number | undefined;
  const limit = 8;
  while (!signal.aborted) {
    const page = await sdk.threads.events.list({
      threadId,
      types: ["turn/started", "turn/completed"],
      order: "desc",
      limit,
      beforeSeq,
      signal,
    });
    for (const event of page) {
      if (event.scope.kind !== "turn") continue;
      const { turnId } = event.scope;
      if (
        event.type === "turn/completed" &&
        event.data.providerThreadId !== null
      ) {
        completions.set(turnId, event.seq);
      }
      if (
        event.type === "turn/started" &&
        event.data.parentToolCallId === undefined
      ) {
        const end = completions.get(turnId);
        return end === undefined ? null : { start: event.seq, end };
      }
    }
    if (page.length < limit) break;
    beforeSeq = page.at(-1)?.seq;
  }
  return null;
}

function useForkable({ threadId }: ExperimentalMessageActionDataInput) {
  const { thread } = useThread(threadId);
  const { providers } = useProviders();
  const sdk = useSdk();
  const capabilities =
    thread !== null &&
    thread.environmentId !== null &&
    thread.archivedAt === null
      ? providers.find((provider) => provider.id === thread.providerId)
          ?.capabilities
      : undefined;
  const checkpoint =
    capabilities?.supportsFork && capabilities.supportsSessionRewind;
  const revision =
    capabilities?.supportsFork &&
    !checkpoint &&
    (thread?.status === "idle" || thread?.status === "error")
      ? thread.updatedAt
      : null;
  const [tip, setTip] = useState<{
    threadId: string;
    revision: number;
    range: Awaited<ReturnType<typeof readForkTip>>;
  } | null>(null);

  useEffect(() => {
    if (revision === null) return;
    const controller = new AbortController();
    void readForkTip(sdk, threadId, controller.signal).then(
      (range) => {
        if (!controller.signal.aborted) setTip({ threadId, revision, range });
      },
      () => {
        if (!controller.signal.aborted) setTip(null);
      },
    );
    return () => controller.abort();
  }, [revision, sdk, threadId]);

  if (checkpoint) return "checkpoint" as const;
  return tip?.threadId === threadId && tip.revision === revision
    ? tip.range
    : null;
}

const forksInFlight = new Set<string>();

export default definePluginApp((app) => {
  app.slots.messageAction({
    id: "copyLink",
    title: "Copy link",
    icon: "Link",
    experimental_placement: "menu",
    experimental_group: GROUPS.copy,
    experimental_order: 10,
    experimental_item: ({ message, navigate }) =>
      message.experimental_settled
        ? {
            label: "Copy link",
            async run() {
              const url = new URL(
                navigate.experimental_threadHref(message.threadId, {
                  messageSeq: message.experimental_messageSeq,
                }),
                window.location.origin,
              ).toString();
              if (await experimental_copyToClipboard({ text: url })) {
                toast.success("Message link copied");
              } else {
                toast.error("Failed to copy message link");
              }
            },
          }
        : null,
  });
  app.slots.messageAction({
    id: "copy",
    title: "Copy message",
    icon: "Copy",
    experimental_group: GROUPS.copy,
    experimental_order: 20,
    experimental_item: ({ message }) =>
      hasCopyableContent(message)
        ? {
            label: "Copy message",
            async run({ invokedFrom, confirm }) {
              if (await copyMessage(message, invokedFrom !== "button")) {
                confirm();
              }
            },
          }
        : null,
  });
  app.slots.messageAction({
    id: "edit",
    title: "Edit message",
    icon: "Edit",
    experimental_group: GROUPS.edit,
    experimental_order: 10,
    experimental_item: ({ requestEdit }) =>
      requestEdit === null
        ? null
        : { label: "Edit message", run: () => requestEdit() },
  });
  app.slots.messageAction({
    id: "addToChat",
    title: "Add to chat",
    icon: "MessageSquarePlus",
    experimental_placement: "menu",
    experimental_group: GROUPS.compose,
    experimental_order: 10,
    experimental_item: ({ message, composer }) =>
      composer !== null &&
      (hasCopyableContent(message) ||
        message.experimental_attachments.length > 0)
        ? {
            label: "Add to chat",
            run: () =>
              addToChat(
                composer,
                copyableText(message),
                message.experimental_attachments,
              ),
          }
        : null,
  });
  app.slots.messageAction({
    id: "addSelectionToChat",
    title: "Add to chat",
    icon: "MessageSquarePlus",
    experimental_group: GROUPS.compose,
    experimental_order: 10,
    experimental_selectionItem: ({ selection, composer }) =>
      composer === null
        ? null
        : {
            label: "Add to chat",
            run: () => addToChat(composer, selection.markdown),
          },
  });
  app.slots.messageAction({
    id: "fork",
    title: "Fork into new thread",
    icon: "Fork",
    experimental_placement: "menu",
    experimental_group: GROUPS.branch,
    experimental_order: 10,
    experimental_useData: useForkable,
    experimental_item: ({ message, composer, data: forkable, sdk, navigate }) =>
      message.role !== "assistant" ||
      composer === null ||
      forkable === null ||
      (forkable !== "checkpoint" &&
        (message.sourceSeqEnd < forkable.start ||
          message.sourceSeqEnd > forkable.end))
        ? null
        : {
            label: "Fork into new thread",
            async run() {
              const threadId = message.threadId;
              if (forksInFlight.has(threadId)) return;
              forksInFlight.add(threadId);
              try {
                const fork = await sdk.threads.fork({
                  sourceThreadId: threadId,
                  sourceSeqEnd: message.sourceSeqEnd,
                  origin: "app",
                });
                navigate.toThread(fork.id);
              } catch (error) {
                experimental_showErrorToast({
                  error,
                  fallbackMessage: "Failed to fork thread.",
                });
              } finally {
                forksInFlight.delete(threadId);
              }
            },
          },
  });
});
