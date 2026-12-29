import { useMemo } from "react";
import { toast } from "sonner";
import {
  Navigate,
  Providers,
  Threads,
  type Client,
  type ThreadsView,
} from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import {
  appendQuoteToDraft,
  copyToClipboard,
  MESSAGE_ACTION_GROUPS as GROUPS,
  showErrorToast,
  type ComposerApi,
  type ComposerAttachment,
  type MessageActionDataInput,
  type ThreadChatMessageReference,
} from "@get-bb/plugin/ui";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";
import { useThread } from "../use-thread.js";

function copyableText(message: ThreadChatMessageReference): string {
  return message.role === "user" ? message.text.trim() : message.text;
}

function hasCopyableContent(message: ThreadChatMessageReference): boolean {
  return copyableText(message).length > 0 || message.imageUrls.length > 0;
}

async function copyMessage(
  message: ThreadChatMessageReference,
  announceSuccess: boolean,
): Promise<boolean> {
  const text = copyableText(message);
  const imageUrl = message.imageUrls[0];
  if (
    await copyToClipboard(
      imageUrl === undefined ? { text } : { text, imageUrl },
    )
  ) {
    if (announceSuccess) toast.success("Copied");
    return true;
  }
  if (
    imageUrl !== undefined &&
    text.length > 0 &&
    (await copyToClipboard({ text }))
  ) {
    toast.success("Copied text; image could not be copied");
    return true;
  }
  toast.error("Failed to copy");
  return false;
}

function addToChat(
  composer: ComposerApi,
  text: string,
  attachments: readonly ComposerAttachment[] = [],
): void {
  if (
    window.matchMedia(COMPACT_VIEWPORT_QUERY).matches &&
    document.activeElement instanceof HTMLElement
  ) {
    document.activeElement.blur();
  }
  composer.replace((current) => appendQuoteToDraft(current, text, attachments));
  composer.focus();
}

function useFork({ threadId }: MessageActionDataInput) {
  const thread = useThread(threadId);
  const navigate = useService(Navigate);
  const providers = useObserve(useService(Providers).observe()).data ?? [];
  const isForkable =
    thread !== null &&
    thread.environmentId !== null &&
    thread.archivedAt === null &&
    providers.some(
      (provider) =>
        provider.id === thread.providerId && provider.capabilities.supportsFork,
    );
  return useMemo(() => ({ isForkable, navigate }), [isForkable, navigate]);
}

const forksInFlight = new Set<string>();

export function addMessageActions({
  navigate,
  threads,
  threadsView,
}: {
  navigate: Client<typeof Navigate, "app">;
  threads: Client<typeof Threads, "app">;
  threadsView: Client<typeof ThreadsView, "app">;
}): void {
  threadsView.messageAction.add({
    id: "copyLink",
    title: "Copy link",
    icon: "Link",
    placement: "menu",
    group: GROUPS.copy,
    order: 10,
    item: ({ message }) =>
      message.settled
        ? {
            label: "Copy link",
            async run() {
              const url = new URL(
                navigate.threadHref(message.threadId, {
                  messageSeq: message.messageSeq,
                }),
                window.location.origin,
              ).toString();
              if (await copyToClipboard({ text: url })) {
                toast.success("Message link copied");
              } else {
                toast.error("Failed to copy message link");
              }
            },
          }
        : null,
  });
  threadsView.messageAction.add({
    id: "copy",
    title: "Copy message",
    icon: "Copy",
    group: GROUPS.copy,
    order: 20,
    item: ({ message }) =>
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
  threadsView.messageAction.add({
    id: "edit",
    title: "Edit message",
    icon: "Edit",
    group: GROUPS.edit,
    order: 10,
    item: ({ requestEdit }) =>
      requestEdit === null
        ? null
        : { label: "Edit message", run: () => requestEdit() },
  });
  threadsView.messageAction.add({
    id: "addToChat",
    title: "Add to chat",
    icon: "MessageSquarePlus",
    placement: "menu",
    group: GROUPS.compose,
    order: 10,
    item: ({ message, composer }) =>
      composer !== null &&
      (hasCopyableContent(message) || message.attachments.length > 0)
        ? {
            label: "Add to chat",
            run: () =>
              addToChat(composer, copyableText(message), message.attachments),
          }
        : null,
  });
  threadsView.messageAction.add({
    id: "addSelectionToChat",
    title: "Add to chat",
    icon: "MessageSquarePlus",
    group: GROUPS.compose,
    order: 10,
    selectionItem: ({ selection, composer }) =>
      composer === null
        ? null
        : {
            label: "Add to chat",
            run: () => addToChat(composer, selection.markdown),
          },
  });
  threadsView.messageAction.add({
    id: "fork",
    title: "Fork into new thread",
    icon: "Fork",
    placement: "menu",
    group: GROUPS.branch,
    order: 10,
    useData: useFork,
    item: ({ message, composer, data }) =>
      message.role !== "assistant" || composer === null || !data.isForkable
        ? null
        : {
            label: "Fork into new thread",
            async run() {
              const threadId = message.threadId;
              if (forksInFlight.has(threadId)) return;
              forksInFlight.add(threadId);
              try {
                const fork = await threads.fork(threadId, {
                  sourceSeqEnd: message.sourceSeqEnd,
                  origin: "app",
                });
                data.navigate.toThread(fork.id);
              } catch (error) {
                showErrorToast({
                  error,
                  fallbackMessage: "Failed to fork thread.",
                });
              } finally {
                forksInFlight.delete(threadId);
              }
            },
          },
  });
}
