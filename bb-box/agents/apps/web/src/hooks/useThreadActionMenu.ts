import { requestCustomSnooze } from "../components/CustomSnoozeDialog";
import { serves } from "~/served";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import { canSnooze, effectiveSnoozed } from "~/model/state/threadSettled";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@bb-box/agents-shared/types";

import { resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
} from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "~/toasts";
import {
  confirmWithWorktrees,
  keepWorktrees,
  removeWorktrees,
} from "../components/agents/threadWorktrees"; // agents
import * as threadRowCommands from "../state/threadRowCommands";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope } from "../state/session";
import { readThreadShell } from "../state/entities";
import { readLocalApi } from "../localApi";
import { threadRuntimeCanArchive } from "~/model/state/models";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { useNewThreadHandler } from "./useHandleNewThread";
import { useClientSettings } from "./useSettings";
import { useThreadActions } from "./useThreadActions";

function failureToast(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly projectCwd: string | null;
  readonly onStartRename: () => void;
}) {
  const { threadRef, onStartRename } = input;
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    archiveThread,
    deleteThread,
    markThreadUnread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(
    threadRowCommands.rename,
    {
      reportFailure: false,
    },
  );
  const handleNewThread = useNewThreadHandler();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  useCopyToClipboard<{ path: string }>({
    onCopy: ({ path }) => {
      toastManager.add({
        type: "success",
        title: "Path copied",
        description: path,
      });
    },
    onError: (error) => failureToast("Failed to copy path", error),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{
    branch: string;
  }>({
    target: "branch name",
    onCopy: ({ branch }) => {
      toastManager.add({
        type: "success",
        title: "Branch copied",
        description: branch,
      });
    },
    onError: (error) => failureToast("Failed to copy branch", error),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{
    threadId: ThreadId;
  }>({
    onCopy: ({ threadId }) => {
      toastManager.add({
        type: "success",
        title: "Thread ID copied",
        description: threadId,
      });
    },
    onError: (error) => failureToast("Failed to copy thread ID", error),
  });

  const openMenu = (position: { x: number; y: number }) => {
    if (threadRef === null) return;
    void (async () => {
      const api = readLocalApi();
      if (!api) return;
      const thread = readThreadShell(threadRef);
      if (!thread) return;
      const now = new Date();
      const isRegeneratingTitle = thread.titleRegeneration != null;
      const snoozePresets = resolveSnoozePresets(now, timestampFormat);
      const items = buildThreadActionMenuItems({
        canOperate: readEnvironmentScope(AuthOrchestrationOperateScope),
        branch: thread.branch ?? null,
        isPinned: thread.pinnedAt != null,
        isSettled: thread.settledOverride === "settled",
        autoSettleEnabled: thread.autoSettleDisabledAt == null,
        isSnoozed: effectiveSnoozed(thread, { now: now.toISOString() }),
        canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
        isRegeneratingTitle,
        isRunning: !threadRuntimeCanArchive(thread.runtime),
        snoozePresets,
        serves,
      });
      const clicked = await settlePromise(() =>
        api.contextMenu.show(items, position),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const action: ThreadActionMenuId = clicked.value;
      if (
        threadActionRequiresOperate(action) &&
        !readEnvironmentScope(AuthOrchestrationOperateScope)
      ) {
        failureToast(
          "Thread action unavailable",
          new Error("This connection cannot change threads."),
        );
        return;
      }
      if (action.startsWith("snooze:")) {
        const preset =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : snoozePresets.find(
                (candidate) => `snooze:${candidate.id}` === action,
              );
        if (!preset) return;
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(
            "Failed to snooze thread",
            squashAtomCommandFailure(result),
          );
        }
        return;
      }
      const reportFailure = async (
        title: string,
        run: () => Promise<AtomCommandResult<unknown, unknown>>,
      ) => {
        const result = await run();
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(title, squashAtomCommandFailure(result));
        }
      };
      switch (action) {
        case "new-thread-on-branch": {
          const result = await settlePromise(() =>
            handleNewThread({
              branch: thread.branch,
              worktreePath: thread.worktreePath,
              envMode: thread.worktreePath ? "worktree" : "local",
              startFromOrigin: false,
            }),
          );
          if (result._tag === "Failure") {
            failureToast(
              "Could not create thread",
              squashAtomCommandFailure(result),
            );
          }
          return;
        }
        case "settle":
          await reportFailure("Failed to settle thread", () =>
            settleThread(threadRef),
          );
          return;
        case "unsettle":
          await reportFailure("Failed to un-settle thread", () =>
            unsettleThread(threadRef),
          );
          return;
        case "unsnooze":
          await reportFailure("Failed to wake thread", () =>
            unsnoozeThread(threadRef),
          );
          return;
        case "pin":
          await reportFailure("Failed to pin thread", () =>
            pinThread(threadRef),
          );
          return;
        case "unpin": {
          await reportFailure("Failed to unpin thread", () =>
            confirmAndUnpinThread(threadRef),
          );
          return;
        }
        case "auto-settle:enabled":
        case "auto-settle:disabled":
          await reportFailure("Failed to update auto-settle", () =>
            setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
          );
          return;
        case "rename":
          onStartRename();
          return;
        case "regenerate-title":
          if (isRegeneratingTitle) return;
          await reportFailure("Failed to regenerate thread title", () =>
            updateThreadMetadata({
              threadId: threadRef.threadId,
              regenerateTitle: true,
            }),
          );
          return;
        case "mark-unread":
          markThreadUnread(threadRef);
          return;
        case "copy-branch":
          if (thread.branch) {
            copyBranchToClipboard(thread.branch, { branch: thread.branch });
          }
          return;
        case "copy-thread-id":
          copyThreadIdToClipboard(thread.id, { threadId: thread.id });
          return;
        case "archive": {
          let removeOwned = false;
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              confirmWithWorktrees({
                message: `Archive thread "${thread.title}"?`,
                threadIds: [threadRef.threadId],
                remove: false,
              }),
            );
            if (confirmed._tag === "Failure" || !confirmed.value.confirmed)
              return;
            removeOwned = confirmed.value.remove === true;
          }
          let didArchive = false;
          const result = await archiveThread(threadRef, {
            onArchived: () => {
              didArchive = true;
              if (removeOwned) void removeWorktrees(threadRef.threadId);
            },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            failureToast(
              didArchive
                ? "Thread archived, but navigation failed"
                : "Failed to archive thread",
              squashAtomCommandFailure(result),
            );
          }
          return;
        }
        case "delete": {
          if (confirmThreadDelete) {
            const confirmed = await settlePromise(() =>
              confirmWithWorktrees({
                message: [
                  `Delete thread "${thread.title}"?`,
                  "This permanently clears conversation history for this thread.",
                ].join("\n"),
                threadIds: [threadRef.threadId],
                destructive: true,
                remove: true,
              }),
            );
            if (confirmed._tag === "Failure" || !confirmed.value.confirmed)
              return;
            if (confirmed.value.remove === false)
              await keepWorktrees(threadRef.threadId);
          }
          const deleted = await deleteThread(threadRef);
          if (
            deleted._tag === "Failure" &&
            !isAtomCommandInterrupted(deleted) &&
            // A failure with the thread already gone is worktree cleanup
            // failing after a successful delete — deleteThread has toasted
            // that itself, and "Failed to delete thread" would be a lie.
            readThreadShell(threadRef) !== null
          ) {
            failureToast(
              "Failed to delete thread",
              squashAtomCommandFailure(deleted),
            );
          }
          return;
        }
        default:
          return;
      }
    })();
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  return { openMenu, closeMenu };
}
