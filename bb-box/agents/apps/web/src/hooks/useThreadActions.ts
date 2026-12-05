import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "~/model/environment";
import {
  settlePromise,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import { canSnooze, threadWokeAt } from "~/model/state/threadSettled";
import { threadRuntimeCanArchive } from "~/model/state/models";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  type ScopedThreadRef,
  ThreadId,
} from "@bb-box/agents-shared/types";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { useRouter } from "@tanstack/react-router";

import {
  getFallbackThreadIdAfterDelete,
  pinOrderKeyBetween,
} from "../components/Sidebar.logic";
import { useComposerDraftStore } from "../composerDraftStore";
import { readEnvironmentScope } from "../state/session";
import * as threadRowCommands from "../state/threadRowCommands";
import { useNewThreadHandler } from "./useHandleNewThread";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { readLocalApi } from "../localApi";
import {
  readEnvironmentThreadRefs,
  readThreadShell,
  readThreadShells,
} from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { stackedThreadToast, toastManager } from "~/toasts";
import {
  confirmWithWorktrees,
  keepWorktrees,
} from "../components/agents/threadWorktrees"; // agents
import { accessOf, peopleState } from "../components/agents/people/store"; // agents
import { useClientSettings } from "./useSettings";
import * as ThreadUndo from "./threadUndo";
import { showThreadUndoNotice } from "./showThreadUndoNotice";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

export class ThreadArchiveBlockedError extends Schema.TaggedError<ThreadArchiveBlockedError>()(
  "ThreadArchiveBlockedError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return "Cannot archive while the provider is active.";
  }
}

export class ThreadSnoozeBlockedError extends Schema.TaggedError<ThreadSnoozeBlockedError>()(
  "ThreadSnoozeBlockedError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return "This thread is waiting on you. Respond to the pending request before snoozing it.";
  }
}

function topOfPinnedRunOrderKey(): string | undefined {
  let firstKey: string | null = null;
  for (const shell of readThreadShells()) {
    if (shell.pinnedAt == null || shell.pinOrderKey == null) continue;
    if (firstKey === null || shell.pinOrderKey < firstKey)
      firstKey = shell.pinOrderKey;
  }
  return pinOrderKeyBetween(null, firstKey) ?? undefined;
}

export async function requestThreadUnpinConfirmation(input: {
  enabled: boolean;
  title: string;
  confirm: ((message: string) => Promise<boolean>) | null;
}) {
  const { confirm } = input;
  if (!input.enabled || confirm === null) {
    return AsyncResult.success(true);
  }

  return settlePromise(() =>
    confirm(
      [
        `Unpin thread "${input.title}"?`,
        "This will move the thread out of your pinned section.",
      ].join("\n"),
    ),
  );
}

export async function navigateAfterThreadDeletion(
  navigate: () => Promise<void>,
) {
  const result = await settlePromise(navigate);
  if (result._tag === "Failure") {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Thread deleted, but navigation failed",
        description:
          error instanceof Error ? error.message : "An error occurred.",
      }),
    );
  }
}

function useMarkThreadUnread() {
  const markThreadUnreadLocal = useUiStateStore(
    (state) => state.markThreadUnread,
  );
  return (target: ScopedThreadRef) => {
    const thread = readThreadShell(target);
    markThreadUnreadLocal(
      scopedThreadKey(target),
      thread?.latestRun?.completedAt,
    );
  };
}

export function useAcknowledgeThreadWoke() {
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  return (target: ScopedThreadRef, wokeAt: string) => {
    markThreadVisited(scopedThreadKey(target), wokeAt);
  };
}

function threadOperationFailure(target: ScopedThreadRef) {
  return readEnvironmentScope(AuthOrchestrationOperateScope)
    ? null
    : AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            message: "This connection cannot change threads.",
            requiredScope: AuthOrchestrationOperateScope,
          }),
        ),
      );
}

export function useThreadActions() {
  const archiveThreadMutation = useOrchestrationCommand(
    threadRowCommands.archive,
    {
      reportFailure: false,
    },
  );
  const unarchiveThreadMutation = useOrchestrationCommand(
    threadRowCommands.unarchive,
    {
      reportFailure: false,
    },
  );
  const deleteThreadMutation = useOrchestrationCommand(
    threadRowCommands.deleteThread,
    {
      reportFailure: false,
    },
  );
  const settleThreadMutation = useOrchestrationCommand(
    threadRowCommands.settle,
    {
      reportFailure: false,
    },
  );
  const unsettleThreadMutation = useOrchestrationCommand(
    threadRowCommands.unsettle,
    {
      reportFailure: false,
    },
  );
  const pinThreadMutation = useOrchestrationCommand(threadRowCommands.pin, {
    reportFailure: false,
  });
  const unpinThreadMutation = useOrchestrationCommand(threadRowCommands.unpin, {
    reportFailure: false,
  });
  const setThreadAutoSettleMutation = useOrchestrationCommand(
    threadRowCommands.setAutoSettle,
    {
      reportFailure: false,
    },
  );
  const reorderPinnedThreadMutation = useOrchestrationCommand(
    threadRowCommands.reorderPin,
    {
      reportFailure: false,
    },
  );
  const reorderActiveThreadMutation = useOrchestrationCommand(
    threadRowCommands.reorderActive,
    {
      reportFailure: false,
    },
  );
  const snoozeThreadMutation = useOrchestrationCommand(
    threadRowCommands.snooze,
    {
      reportFailure: false,
    },
  );
  const unsnoozeThreadMutation = useOrchestrationCommand(
    threadRowCommands.unsnooze,
    {
      reportFailure: false,
    },
  );
  const markThreadUnread = useMarkThreadUnread();
  const sidebarThreadSortOrder = useClientSettings(
    (settings) => settings.sidebarThreadSortOrder,
  );
  const confirmThreadDelete = useClientSettings(
    (settings) => settings.confirmThreadDelete,
  );
  const confirmThreadUnpin = useClientSettings(
    (settings) => settings.confirmThreadUnpin,
  );
  const clearComposerDraftForThread = useComposerDraftStore(
    (store) => store.clearDraftThread,
  );
  const clearTerminalUiState = useTerminalUiStateStore(
    (state) => state.clearTerminalUiState,
  );
  const markThreadVisited = useUiStateStore((state) => state.markThreadVisited);
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();

  const resolveThreadTarget = (target: ScopedThreadRef) => {
    const thread = readThreadShell(target);
    if (!thread) {
      return null;
    }
    return {
      thread,
      threadRef: target,
    };
  };
  const getCurrentRouteThreadRef = () => {
    const currentRouteParams =
      router.state.matches[router.state.matches.length - 1]?.params ?? {};
    return resolveThreadRouteRef(currentRouteParams);
  };

  const unarchiveThread = async (
    target: ScopedThreadRef,
    opts: { navigate?: boolean } = {},
  ) => {
    ThreadUndo.invalidate("archive", scopedThreadKey(target));
    const result = await unarchiveThreadMutation({ threadId: target.threadId });
    if (result._tag === "Failure") {
      return result;
    }
    if (opts.navigate) {
      return settlePromise(() =>
        router.navigate({
          to: "/$threadId",
          params: buildThreadRouteParams(target),
        }),
      );
    }
    return result;
  };

  const archiveThread = async (
    target: ScopedThreadRef,
    opts: { onArchived?: () => void } = {},
  ) => {
    const resolved = resolveThreadTarget(target);
    if (!resolved) return AsyncResult.success(undefined);
    const { thread, threadRef } = resolved;
    if (!threadRuntimeCanArchive(thread.runtime)) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadArchiveBlockedError({
            threadId: threadRef.threadId,
          }),
        ),
      );
    }

    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const shouldNavigateToDraft =
      currentRouteThreadRef?.threadId === threadRef.threadId;
    const action = ThreadUndo.begin("archive", scopedThreadKey(threadRef));
    const archiveResult = await archiveThreadMutation({
      threadId: threadRef.threadId,
    });
    if (archiveResult._tag === "Failure") {
      action.finish();
      return archiveResult;
    }
    const wokeAt = threadWokeAt(thread, { now: new Date().toISOString() });
    if (wokeAt !== null) {
      markThreadVisited(scopedThreadKey(threadRef), wokeAt);
    }
    opts.onArchived?.();
    showThreadUndoNotice({
      action: "Archived",
      claim: action,
      undo: () =>
        unarchiveThread(threadRef, { navigate: shouldNavigateToDraft }),
      failureTitle: "Failed to undo archive",
    });

    if (shouldNavigateToDraft) {
      const navigationResult = await settlePromise(() => handleNewThread());
      if (navigationResult._tag === "Failure") {
        return navigationResult;
      }
      return archiveResult;
    }

    return archiveResult;
  };

  const deleteThread = async (
    target: ScopedThreadRef,
    opts: { deletedThreadKeys?: ReadonlySet<string> } = {},
  ) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const resolved = resolveThreadTarget(target);
    if (!resolved) {
      const result = await deleteThreadMutation({ threadId: target.threadId });
      return result;
    }
    const { threadRef } = resolved;
    const threads = readEnvironmentThreadRefs().flatMap((ref) => {
      const shell = readThreadShell(ref);
      return shell === null ? [] : [shell];
    });
    const deletedIds =
      opts.deletedThreadKeys && opts.deletedThreadKeys.size > 0
        ? new Set<ThreadId>(
            [...opts.deletedThreadKeys].flatMap((threadKey) => {
              const ref = parseScopedThreadKey(threadKey);
              return ref ? [ref.threadId] : [];
            }),
          )
        : undefined;
    const deletedThreadIds = deletedIds ?? new Set<ThreadId>();
    const currentRouteThreadRef = getCurrentRouteThreadRef();
    const shouldNavigateToFallback =
      currentRouteThreadRef?.threadId === threadRef.threadId;
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads,
      deletedThreadId: threadRef.threadId,
      deletedThreadIds,
      sortOrder: sidebarThreadSortOrder,
      // agents: to a thread of their own, not a teammate's they read.
      isOwn: (threadId) => accessOf(peopleState(), threadId) === "write",
    });
    const deleteResult = await deleteThreadMutation({
      threadId: threadRef.threadId,
    });
    if (deleteResult._tag === "Failure") {
      return deleteResult;
    }
    releaseComposerDraftUploads(threadRef);
    clearComposerDraftForThread(threadRef);
    clearTerminalUiState(threadRef);

    if (shouldNavigateToFallback) {
      const fallbackThread = fallbackThreadId
        ? readThreadShell(scopeThreadRef(fallbackThreadId))
        : null;
      await navigateAfterThreadDeletion(() =>
        fallbackThread
          ? router.navigate({
              to: "/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(fallbackThread.id)),
              replace: true,
            })
          : router.navigate({ to: "/", replace: true }),
      );
    }

    return deleteResult;
  };

  const unsettleThread = async (target: ScopedThreadRef) => {
    ThreadUndo.invalidate("settle", scopedThreadKey(target));
    // reason "user" pins the thread active: auto-settle (PR merged /
    // inactivity) stays suppressed until real activity clears the pin.
    return unsettleThreadMutation({
      threadId: target.threadId,
      reason: "user",
    });
  };

  const setThreadAutoSettle = async (
    target: ScopedThreadRef,
    enabled: boolean,
  ) => {
    return setThreadAutoSettleMutation({ threadId: target.threadId, enabled });
  };

  const pinThread = async (
    target: ScopedThreadRef,
    opts: { orderKey?: string } = {},
  ) => {
    // orderKey rides only to servers that decode it; pre-reorder servers get the bare pin they
    // understand and the thread stays keyless.
    const orderKey = opts.orderKey ?? topOfPinnedRunOrderKey();
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    return pinThreadMutation({
      threadId: target.threadId,
      ...(orderKey !== undefined ? { orderKey } : {}),
    });
  };

  const unpinThread = async (target: ScopedThreadRef) => {
    const thread = readThreadShell(target);
    const orderKey = thread?.pinOrderKey ?? undefined;
    const action = ThreadUndo.begin("pin", scopedThreadKey(target));
    const result = await unpinThreadMutation({ threadId: target.threadId });
    if (result._tag === "Success" && action.isCurrent()) {
      showThreadUndoNotice({
        action: "Unpinned",
        claim: action,
        undo: () =>
          pinThread(target, orderKey === undefined ? {} : { orderKey }),
        failureTitle: "Failed to undo unpin",
      });
    } else {
      action.finish();
    }
    return result;
  };

  const settleThread = async (target: ScopedThreadRef) => {
    const resolved = resolveThreadTarget(target);
    const wokeAt = resolved
      ? threadWokeAt(resolved.thread, { now: new Date().toISOString() })
      : null;
    // Settling also drops the pin and the snooze server-side, so Undo
    // has to put those back as well.
    const pinOrderKey =
      resolved?.thread.pinnedAt != null ? resolved.thread.pinOrderKey : null;
    const wasPinned = resolved?.thread.pinnedAt != null;
    const snoozedUntil = resolved?.thread.snoozedUntil ?? null;
    // An older unpin/snooze Undo would re-pin or re-snooze, and the server
    // treats either as a promotion that un-settles; settling supersedes them.
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    ThreadUndo.invalidate("snooze", scopedThreadKey(target));
    const action = ThreadUndo.begin("settle", scopedThreadKey(target));
    const result = await settleThreadMutation({ threadId: target.threadId });
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    if (wokeAt !== null) {
      markThreadVisited(scopedThreadKey(target), wokeAt);
    }
    showThreadUndoNotice({
      action: "Settled",
      claim: action,
      undo: async () => {
        const unsettled = await unsettleThread(target);
        if (unsettled._tag !== "Success") return unsettled;
        if (wasPinned) {
          const pinned = await pinThread(
            target,
            pinOrderKey == null ? {} : { orderKey: pinOrderKey },
          );
          if (pinned._tag !== "Success") return pinned;
        }
        if (snoozedUntil !== null) {
          return snoozeThreadMutation({
            threadId: target.threadId,
            snoozedUntil,
          });
        }
        return unsettled;
      },
      failureTitle: "Failed to undo settle",
    });
    return result;
  };

  const confirmAndUnpinThread = async (target: ScopedThreadRef) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const localApi = readLocalApi();
    const resolved = resolveThreadTarget(target);
    const confirmationResult = await requestThreadUnpinConfirmation({
      enabled: confirmThreadUnpin,
      title: resolved?.thread.title ?? "this thread",
      confirm: localApi ? (message) => localApi.dialogs.confirm(message) : null,
    });
    if (confirmationResult._tag === "Failure") {
      return confirmationResult;
    }
    if (!confirmationResult.value) {
      return AsyncResult.success(undefined);
    }
    return unpinThread(target);
  };

  const reorderPinnedThread = async (
    target: ScopedThreadRef,
    orderKey: string,
  ) => {
    ThreadUndo.invalidate("pin", scopedThreadKey(target));
    return reorderPinnedThreadMutation({ threadId: target.threadId, orderKey });
  };

  const reorderActiveThread = async (
    target: ScopedThreadRef,
    orderKey: string,
  ) => {
    return reorderActiveThreadMutation({ threadId: target.threadId, orderKey });
  };

  const unsnoozeThread = async (target: ScopedThreadRef) => {
    ThreadUndo.invalidate("snooze", scopedThreadKey(target));
    return unsnoozeThreadMutation({
      threadId: target.threadId,
      reason: "user",
    });
  };

  const snoozeThread = async (
    target: ScopedThreadRef,
    snoozedUntil: string,
  ) => {
    const resolved = resolveThreadTarget(target);
    if (
      resolved &&
      !canSnooze(resolved.thread, { now: new Date().toISOString() })
    ) {
      return AsyncResult.failure(
        Cause.fail(
          new ThreadSnoozeBlockedError({
            threadId: resolved.threadRef.threadId,
          }),
        ),
      );
    }
    const action = ThreadUndo.begin("snooze", scopedThreadKey(target));
    const result = await snoozeThreadMutation({
      threadId: target.threadId,
      snoozedUntil,
    });
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    showThreadUndoNotice({
      action: "Snoozed",
      claim: action,
      undo: () => unsnoozeThread(target),
      failureTitle: "Failed to wake thread",
    });
    return result;
  };

  const confirmAndDeleteThread = async (target: ScopedThreadRef) => {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const localApi = readLocalApi();
    const resolved = resolveThreadTarget(target);

    if (confirmThreadDelete && localApi) {
      const title = resolved?.thread.title ?? "this thread";
      const confirmationResult = await settlePromise(() =>
        confirmWithWorktrees({
          message: [
            `Delete thread "${title}"?`,
            "This permanently clears conversation history for this thread.",
          ].join("\n"),
          threadIds: [target.threadId],
          destructive: true,
          remove: true,
        }),
      );
      if (confirmationResult._tag === "Failure") {
        return confirmationResult;
      }
      if (!confirmationResult.value.confirmed) {
        return AsyncResult.success(undefined);
      }
      if (confirmationResult.value.remove === false)
        await keepWorktrees(target.threadId);
    }

    return deleteThread(target);
  };

  return {
    archiveThread,
    unarchiveThread,
    deleteThread,
    confirmAndDeleteThread,
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    setThreadAutoSettle,
  };
}
