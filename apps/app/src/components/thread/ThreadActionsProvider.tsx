import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { formatChildThreadCount } from "@/lib/child-thread-copy";
import { shellPresentActionSheet } from "@/lib/native-shell";
import { useNativeGlassChrome } from "@/lib/native-chrome";
import { useLocation } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSetAtom, useStore } from "jotai";
import type { ExperimentalThreadRequests } from "@get-bb/plugin-sdk";
import { appToast } from "@/components/ui/app-toast";
import {
  closePanesForThreadsAtom,
  type ClosePanesForThreadsResult,
} from "@/lib/split-layout/atoms";
import type { Thread } from "@bb/domain";
import {
  useArchiveThreadAndChildren,
  useDeleteThread,
  useMarkThreadRead,
  useMarkThreadUnread,
  usePinThread,
  useUnarchiveThread,
  useUnpinThread,
  useUpdateThread,
} from "@/hooks/mutations/thread-state-mutations";
import { sdk } from "@/lib/sdk";
import { getPluginBoundSdk } from "@/lib/plugin-bound-sdk";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useRouteState } from "@/hooks/useRouteState";
import { useDialogState } from "@bb/shared-ui/use-dialog-state";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { useRenameController } from "@bb/shared-ui/inline-rename";
import { RenameControllerProvider } from "@/components/sidebar/SidebarInlineRename";
import type {
  ThreadDeleteDialogProps,
  ThreadDeleteDialogTarget,
} from "@/components/dialogs/ThreadDeleteDialog";
import type {
  ThreadArchiveDialogProps,
  ThreadArchiveDialogTarget,
} from "@/components/dialogs/ThreadArchiveDialog";
import { defineSplit } from "@/lib/define-split";
import { ArchivedThreadToastDescription } from "@/components/thread/ArchivedThreadToastDescription";
import { destroyPersistedBrowserViewsForThread } from "@/components/secondary-panel/browserViewVisibilityCoordinator";
import { getThreadReadToggleAction } from "@bb/client-core";
import {
  getRootComposeRoutePath,
  getThreadLocationPath,
  getThreadRouteThreadId,
} from "@/lib/route-paths";
import { getDesktopBrowserApi } from "@/lib/bb-desktop";
import { useRouteNavigate } from "@/components/ui/app-route-anchor";
import { lookupCachedThread, resolveThread } from "@/lib/cached-thread";
import { CORE_THREAD_ACTIONS } from "@/lib/thread-actions/core-thread-actions";
import { ThreadActionCollectors } from "@/lib/thread-actions/thread-action-registry";
import { planThreadSelection } from "@/lib/thread-selection-plan";
import type { ThreadCascadeAction } from "@bb/server-contract";
import { threadRequestsAtom } from "@/lib/thread-requests";
import { openThread } from "@/lib/split-layout/openThread";

export interface ThreadActionsContextValue {
  archiveEnvironmentThreads: (environmentId: string) => Promise<void>;
  requestArchive: (thread: Thread) => void;
  requestArchiveThreads: (threads: readonly Thread[]) => void;
  renameThreadAsync: (threadId: string, title: string) => Promise<void>;
  requestDelete: (thread: Thread) => void;
  requestDeleteThreads: (threads: readonly Thread[]) => void;
  unarchiveThread: (thread: Thread) => void;
  togglePin: (thread: Thread) => void;
  toggleRead: (thread: Thread) => void;
}

const ThreadActionsContext = createContext<ThreadActionsContextValue | null>(
  null,
);

export function useThreadActions(): ThreadActionsContextValue {
  const value = useContext(ThreadActionsContext);
  if (!value) {
    throw new Error(
      "useThreadActions must be used within a <ThreadActionsProvider>",
    );
  }
  return value;
}

interface ThreadActionsProviderProps {
  children: ReactNode;
}

interface ArchiveDialogRequest extends ThreadArchiveDialogTarget {
  roots: readonly Thread[];
}

interface DeleteDialogRequest extends ThreadDeleteDialogTarget {
  roots: readonly Thread[];
  cascadeThreadIdsByRootId: ReadonlyMap<string, readonly string[]>;
}

const ThreadDeleteDialog = defineSplit<
  ThreadDeleteDialogProps<DeleteDialogRequest>
>({
  id: "thread-delete-dialog",
  tier: "preload",
  load: () =>
    import("@/components/dialogs/ThreadDeleteDialog").then(
      (module) => module.ThreadDeleteDialog<DeleteDialogRequest>,
    ),
  loading: () => null,
  mountWhen: (props) => props.target !== null,
  keepMounted: true,
});

const ThreadArchiveDialog = defineSplit<
  ThreadArchiveDialogProps<ArchiveDialogRequest>
>({
  id: "thread-archive-dialog",
  tier: "preload",
  load: () =>
    import("@/components/dialogs/ThreadArchiveDialog").then(
      (module) => module.ThreadArchiveDialog<ArchiveDialogRequest>,
    ),
  loading: () => null,
  mountWhen: (props) => props.target !== null,
  keepMounted: true,
});

function describeThreadCount(count: number): string {
  return count === 1 ? "1 thread" : `${count} threads`;
}

const ARCHIVE_UNDO_TOAST_DURATION_MS = 10_000;

async function restoreArchivedThreads(
  archivedThreadIds: readonly string[],
  unarchiveThread: (threadId: string) => Promise<unknown>,
  afterRestore: () => void,
): Promise<void> {
  try {
    for (const threadId of [...archivedThreadIds].reverse())
      await unarchiveThread(threadId);
    afterRestore();
  } catch (error) {
    showMutationErrorToast({
      error,
      fallbackMessage: "Failed to restore archived threads",
    });
  }
}

interface DialogSettlement {
  resolve: () => void;
  open: boolean;
  performing: boolean;
}

function finishSettlement(settlement: DialogSettlement): void {
  if (!settlement.open && !settlement.performing) settlement.resolve();
}

interface DialogSettlements {
  begin: () => Promise<void>;
  closed: () => void;
  perform: (run: () => Promise<void>) => Promise<void>;
}

function createDialogSettlements(): DialogSettlements {
  let current: DialogSettlement | null = null;
  const close = (settlement: DialogSettlement | null) => {
    if (settlement === null) return;
    settlement.open = false;
    finishSettlement(settlement);
  };
  return {
    begin: () => {
      close(current);
      return new Promise<void>((resolve) => {
        current = { resolve, open: true, performing: false };
      });
    },
    closed: () => close(current),
    perform: async (run) => {
      const settlement = current;
      if (settlement === null) return run();
      settlement.performing = true;
      try {
        await run();
      } finally {
        settlement.performing = false;
        finishSettlement(settlement);
      }
    },
  };
}

const DELETE_ACTION_SHEET_ENTRY = "delete";

function describeDeleteActionSheet(target: DeleteDialogRequest) {
  const single = target.threads.length === 1;
  const label = single ? "thread" : `${String(target.threads.length)} threads`;
  const children = target.childThreadCount
    ? `${single ? "Its" : "Their"} ${formatChildThreadCount(target.childThreadCount)} will be deleted too. `
    : "";
  return {
    title: `Delete ${label}?`,
    message: `${children}This action cannot be undone.`,
    entries: [
      {
        id: DELETE_ACTION_SHEET_ENTRY,
        label: `Delete ${label}`,
        destructive: true,
      },
    ],
  };
}

function hasRunningWork(thread: Thread): boolean {
  return (
    thread.archivedAt === null &&
    (thread.status === "starting" ||
      thread.status === "active" ||
      thread.status === "stopping")
  );
}

export function ThreadActionsProvider({
  children,
}: ThreadActionsProviderProps) {
  const confirmThreadArchive =
    useSystemConfig().data?.generalSettings.confirmThreadArchive ?? true;
  const navigate = useRouteNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const viewedRoute = `${location.pathname}${location.search}${location.hash}`;
  const viewedRouteRef = useRef(viewedRoute);
  useEffect(() => {
    viewedRouteRef.current = viewedRoute;
  }, [viewedRoute]);
  const { threadId: viewedThreadId } = useRouteState();
  const viewedThreadIdRef = useRef(viewedThreadId);
  useEffect(() => {
    viewedThreadIdRef.current = viewedThreadId;
  }, [viewedThreadId]);
  const closePanesForThreads = useSetAtom(closePanesForThreadsAtom);
  const archiveThreadAndChildrenMutation = useArchiveThreadAndChildren();
  const unarchiveThreadMutation = useUnarchiveThread();
  const markThreadRead = useMarkThreadRead();
  const markThreadUnread = useMarkThreadUnread();
  const pinThread = usePinThread();
  const unpinThread = useUnpinThread();
  const deleteThread = useDeleteThread();
  const inlineRenameThread = useUpdateThread({ showErrorToast: false });
  const threadActionContextAbortRef = useRef<AbortController | null>(null);
  const { mutateAsync: archiveThreadAndChildrenMutateAsync } =
    archiveThreadAndChildrenMutation;
  const { mutate: unarchiveMutate } = unarchiveThreadMutation;
  const { mutate: markReadMutate } = markThreadRead;
  const { mutate: markUnreadMutate } = markThreadUnread;
  const { mutate: pinMutate } = pinThread;
  const { mutate: unpinMutate } = unpinThread;
  const { mutateAsync: deleteMutateAsync } = deleteThread;
  const { mutateAsync: inlineRenameMutateAsync } = inlineRenameThread;

  const renameController = useRenameController();
  const deleteDialog = useDialogState<DeleteDialogRequest>();
  const archiveDialog = useDialogState<ArchiveDialogRequest>();

  const presentsNativeSheet =
    useNativeGlassChrome() &&
    getThreadRouteThreadId(location.pathname) !== null;
  const [deleteSettlements] = useState(createDialogSettlements);
  const [archiveSettlements] = useState(createDialogSettlements);
  const {
    onClose: onCloseDeleteDialog,
    onOpen: openDeleteDialog,
    onOpenChange: onDeleteDialogOpenChange,
  } = deleteDialog;
  const {
    onClose: onCloseArchiveDialog,
    onOpen: openArchiveDialog,
    onOpenChange: onArchiveDialogOpenChange,
  } = archiveDialog;
  const closeDeleteDialog = useCallback(() => {
    onCloseDeleteDialog();
    deleteSettlements.closed();
  }, [deleteSettlements, onCloseDeleteDialog]);
  const closeArchiveDialog = useCallback(() => {
    onCloseArchiveDialog();
    archiveSettlements.closed();
  }, [archiveSettlements, onCloseArchiveDialog]);
  const changeDeleteDialogOpen = useCallback(
    (open: boolean) => {
      onDeleteDialogOpenChange(open);
      if (!open) deleteSettlements.closed();
    },
    [deleteSettlements, onDeleteDialogOpenChange],
  );
  const changeArchiveDialogOpen = useCallback(
    (open: boolean) => {
      onArchiveDialogOpenChange(open);
      if (!open) archiveSettlements.closed();
    },
    [archiveSettlements, onArchiveDialogOpenChange],
  );

  useEffect(() => {
    return () => {
      threadActionContextAbortRef.current?.abort();
      threadActionContextAbortRef.current = null;
    };
  }, []);

  const syncNavigationAfterClose = useCallback(
    (result: ClosePanesForThreadsResult, navigateAway: () => void) => {
      if (result.removedAny && result.focusedRoute !== null) {
        if (result.focusedRoute.threadId !== viewedThreadIdRef.current) {
          navigate(getThreadLocationPath(result.focusedRoute), {
            replace: true,
          });
        }
        return;
      }
      navigateAway();
    },
    [navigate],
  );

  const renameThreadAsync = useCallback(
    async (threadId: string, title: string) => {
      await inlineRenameMutateAsync({ id: threadId, title });
    },
    [inlineRenameMutateAsync],
  );

  const { start: startRename } = renameController;
  const requestRename = useCallback(
    (thread: Thread) => {
      void startRename({
        kind: "thread",
        id: thread.id,
        name: getThreadDisplayTitle(thread),
        label: "Thread name",
        onSave: (title) => renameThreadAsync(thread.id, title),
        ownerKey: "thread-actions",
        presentation: "dialog",
      });
    },
    [renameThreadAsync, startRename],
  );

  const claimThreadActionContextAbortController =
    useCallback((): AbortController => {
      threadActionContextAbortRef.current?.abort();
      const controller = new AbortController();
      threadActionContextAbortRef.current = controller;
      return controller;
    }, []);

  const claimSelectionPlan = useCallback(
    async (threads: readonly Thread[], action: ThreadCascadeAction) => {
      const controller = claimThreadActionContextAbortController();
      try {
        const plan = await planThreadSelection({
          threads,
          action,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return null;
        if (threadActionContextAbortRef.current === controller) {
          threadActionContextAbortRef.current = null;
        }
        return plan;
      } catch (error) {
        if (controller.signal.aborted) return null;
        showMutationErrorToast({
          error,
          fallbackMessage: "Failed to check thread state",
        });
        return null;
      }
    },
    [claimThreadActionContextAbortController],
  );

  const performDeleteThreads = useCallback(
    async (request: DeleteDialogRequest) => {
      const results = await Promise.allSettled(
        request.roots.map((root) =>
          deleteMutateAsync({ id: root.id, childThreadsConfirmed: true }),
        ),
      );
      const removedThreadIds = request.roots.flatMap((root, index) =>
        results[index]?.status === "fulfilled"
          ? [root.id, ...(request.cascadeThreadIdsByRootId.get(root.id) ?? [])]
          : [],
      );
      if (removedThreadIds.length > 0) closeDeleteDialog();
      for (const threadId of removedThreadIds) {
        destroyPersistedBrowserViewsForThread({
          desktopBrowser: getDesktopBrowserApi(),
          threadId,
        });
      }
      if (removedThreadIds.length === 0) return;
      syncNavigationAfterClose(closePanesForThreads(removedThreadIds), () => {
        const viewed = viewedThreadIdRef.current;
        if (viewed !== undefined && removedThreadIds.includes(viewed)) {
          navigate(getRootComposeRoutePath());
        }
      });
    },
    [
      closeDeleteDialog,
      closePanesForThreads,
      deleteMutateAsync,
      navigate,
      syncNavigationAfterClose,
    ],
  );

  const planAndRequestDeleteThreads = useCallback(
    async (threads: readonly Thread[]) => {
      if (threads.length === 0) return;
      const plan = await claimSelectionPlan(threads, "delete");
      if (plan === null) return;
      const settled = deleteSettlements.begin();
      const target: DeleteDialogRequest = {
        threads,
        roots: plan.roots,
        cascadeThreadIdsByRootId: plan.cascadeThreadIdsByRootId,
        ...(plan.childThreadCount > 0
          ? { childThreadCount: plan.childThreadCount }
          : {}),
      };
      const sheet = presentsNativeSheet
        ? shellPresentActionSheet(describeDeleteActionSheet(target))
        : null;
      if (sheet === null) {
        openDeleteDialog(target);
        await settled;
        return;
      }
      if ((await sheet) === DELETE_ACTION_SHEET_ENTRY) {
        await deleteSettlements.perform(() => performDeleteThreads(target));
      }
      deleteSettlements.closed();
      await settled;
    },
    [
      claimSelectionPlan,
      deleteSettlements,
      openDeleteDialog,
      performDeleteThreads,
      presentsNativeSheet,
    ],
  );

  const requestDeleteThreads = useCallback(
    (threads: readonly Thread[]) => void planAndRequestDeleteThreads(threads),
    [planAndRequestDeleteThreads],
  );

  const requestDelete = useCallback(
    (thread: Thread) => requestDeleteThreads([thread]),
    [requestDeleteThreads],
  );

  const confirmDelete = useCallback(
    (target: DeleteDialogRequest) =>
      void deleteSettlements.perform(() => performDeleteThreads(target)),
    [deleteSettlements, performDeleteThreads],
  );

  const unarchiveThreadAction = useCallback(
    (thread: Thread) => {
      unarchiveMutate({ id: thread.id });
    },
    [unarchiveMutate],
  );

  const { mutateAsync: archiveEnvironmentMutateAsync } = useMutation({
    meta: { lifecycleOperation: "archive_thread", showErrorToast: false },
    mutationFn: (environmentId: string) =>
      getPluginBoundSdk(
        sdk,
        "thread-list",
        queryClient,
      ).environments.archiveThreads({ environmentId }),
  });

  const presentArchivedThreads = useCallback(
    (
      archivedThreadIds: readonly string[],
      toastId: string,
      singleThread: Thread | null,
    ) => {
      const browserSdk = getPluginBoundSdk(sdk, "thread-list", queryClient);
      const displacedThreadId = viewedThreadIdRef.current;
      const displaced =
        displacedThreadId !== undefined &&
        archivedThreadIds.includes(displacedThreadId);
      const closeResult = closePanesForThreads([...archivedThreadIds]);
      syncNavigationAfterClose(closeResult, () => {
        const viewed = viewedThreadIdRef.current;
        if (viewed && archivedThreadIds.includes(viewed))
          navigate(getRootComposeRoutePath());
      });
      const destination = displaced
        ? closeResult.focusedRoute !== null
          ? getThreadLocationPath(closeResult.focusedRoute)
          : getRootComposeRoutePath()
        : null;
      const previousRoute = viewedRouteRef.current;
      if (destination !== null) viewedRouteRef.current = destination;
      appToast.success(
        singleThread !== null || archivedThreadIds.length === 1
          ? "Thread archived"
          : "Threads archived",
        {
          description: singleThread ? (
            <ArchivedThreadToastDescription
              archivedThreadCount={archivedThreadIds.length}
              threadTitle={getThreadDisplayTitle(singleThread)}
              onOpenThread={() => {
                openThread({
                  navigate,
                  projectId: singleThread.projectId,
                  threadId: singleThread.id,
                });
                appToast.dismiss(toastId);
              }}
            />
          ) : (
            `Archived ${describeThreadCount(archivedThreadIds.length)}`
          ),
          cancel: {
            label: "Undo",
            onClick: () => {
              void restoreArchivedThreads(
                archivedThreadIds,
                (threadId) => browserSdk.threads.unarchive({ threadId }),
                () => {
                  if (
                    destination !== null &&
                    viewedRouteRef.current === destination
                  )
                    navigate(previousRoute);
                },
              );
            },
          },
          duration: ARCHIVE_UNDO_TOAST_DURATION_MS,
          id: toastId,
        },
      );
    },
    [queryClient, closePanesForThreads, syncNavigationAfterClose, navigate],
  );

  const archiveEnvironmentThreads = useCallback(
    async (environmentId: string) => {
      try {
        const response = await archiveEnvironmentMutateAsync(environmentId);
        if (response.archivedThreadIds.length === 0) return;
        presentArchivedThreads(
          response.archivedThreadIds,
          `environment-archived-${environmentId}`,
          null,
        );
      } catch (error) {
        showMutationErrorToast({
          error,
          fallbackMessage: "Failed to archive environment threads",
        });
        throw error;
      }
    },
    [archiveEnvironmentMutateAsync, presentArchivedThreads],
  );

  const performArchiveThreads = useCallback(
    async ({ threads, roots }: ArchiveDialogRequest) => {
      const results = await Promise.allSettled(
        roots.map((root) =>
          archiveThreadAndChildrenMutateAsync({ id: root.id }),
        ),
      );
      closeArchiveDialog();
      const failure = results.find((result) => result.status === "rejected");
      if (failure !== undefined) {
        showMutationErrorToast({
          error: failure.reason,
          fallbackMessage: "Failed to archive some threads",
          lifecycleOperation: "archive_thread",
        });
      }
      const archivedThreadIds = [
        ...new Set(
          results.flatMap((result) =>
            result.status === "fulfilled" ? result.value.archivedThreadIds : [],
          ),
        ),
      ];
      if (archivedThreadIds.length === 0) return;
      const singleThread = threads.length === 1 ? (threads[0] ?? null) : null;
      presentArchivedThreads(
        archivedThreadIds,
        singleThread
          ? `thread-archived-${singleThread.id}`
          : `threads-archived-${roots.map((root) => root.id).join("-")}`,
        singleThread,
      );
    },
    [
      archiveThreadAndChildrenMutateAsync,
      closeArchiveDialog,
      presentArchivedThreads,
    ],
  );

  const planAndArchiveThreads = useCallback(
    async (threads: readonly Thread[]) => {
      const active = threads.filter((thread) => thread.archivedAt === null);
      if (active.length === 0) return;
      const plan = await claimSelectionPlan(active, "archive");
      if (plan === null) return;
      const request: ArchiveDialogRequest = {
        threads: active,
        roots: plan.roots,
        childThreadCount: plan.childThreadCount,
        stopsRunningWork:
          active.some(hasRunningWork) ||
          [...plan.cascadeThreadIdsByRootId.values()].some((threadIds) =>
            threadIds.some((threadId) => {
              const thread = lookupCachedThread(queryClient, threadId);
              return thread !== null && hasRunningWork(thread);
            }),
          ),
      };
      if (confirmThreadArchive && plan.childThreadCount > 0) {
        const settled = archiveSettlements.begin();
        openArchiveDialog(request);
        await settled;
      } else {
        await performArchiveThreads(request);
      }
    },
    [
      archiveSettlements,
      claimSelectionPlan,
      confirmThreadArchive,
      openArchiveDialog,
      performArchiveThreads,
      queryClient,
    ],
  );

  const requestArchiveThreads = useCallback(
    (threads: readonly Thread[]) => void planAndArchiveThreads(threads),
    [planAndArchiveThreads],
  );

  const requestArchive = useCallback(
    (thread: Thread) => requestArchiveThreads([thread]),
    [requestArchiveThreads],
  );

  const confirmArchive = useCallback(
    (target: ArchiveDialogRequest) =>
      void archiveSettlements.perform(() => performArchiveThreads(target)),
    [archiveSettlements, performArchiveThreads],
  );

  const resolveRequestedThreads = useCallback(
    async (
      threadIds: readonly string[],
      fallbackMessage: string,
    ): Promise<Thread[] | null> => {
      try {
        return await Promise.all(
          [...new Set(threadIds)].map((threadId) =>
            resolveThread(queryClient, threadId),
          ),
        );
      } catch (error) {
        showMutationErrorToast({ error, fallbackMessage });
        return null;
      }
    },
    [queryClient],
  );

  const latestRequestFlows = useRef({
    planAndArchiveThreads,
    planAndRequestDeleteThreads,
    resolveRequestedThreads,
  });
  useLayoutEffect(() => {
    latestRequestFlows.current = {
      planAndArchiveThreads,
      planAndRequestDeleteThreads,
      resolveRequestedThreads,
    };
  });
  const [threadRequests] = useState<ExperimentalThreadRequests>(() => ({
    requestArchive: async (threadIds) => {
      const flows = latestRequestFlows.current;
      const threads = await flows.resolveRequestedThreads(
        threadIds,
        threadIds.length === 1
          ? "Failed to archive thread."
          : "Failed to archive threads.",
      );
      if (threads !== null) await flows.planAndArchiveThreads(threads);
    },
    requestDelete: async (threadIds) => {
      const flows = latestRequestFlows.current;
      const threads = await flows.resolveRequestedThreads(
        threadIds,
        threadIds.length === 1
          ? "Failed to delete thread."
          : "Failed to delete threads.",
      );
      if (threads !== null) await flows.planAndRequestDeleteThreads(threads);
    },
  }));
  const store = useStore();
  useLayoutEffect(() => {
    store.set(threadRequestsAtom, threadRequests);
    return () => {
      if (store.get(threadRequestsAtom) === threadRequests) {
        store.set(threadRequestsAtom, null);
      }
    };
  }, [store, threadRequests]);

  const toggleRead = useCallback(
    (thread: Thread) => {
      if (getThreadReadToggleAction(thread) === "mark_unread") {
        markUnreadMutate(
          { threadId: thread.id },
          {
            onError: (error) => {
              showMutationErrorToast({
                error,
                fallbackMessage: "Failed to mark thread unread",
              });
            },
          },
        );
        return;
      }
      markReadMutate(
        { threadId: thread.id },
        {
          onError: (error) => {
            showMutationErrorToast({
              error,
              fallbackMessage: "Failed to mark thread read",
            });
          },
        },
      );
    },
    [markReadMutate, markUnreadMutate],
  );

  const togglePin = useCallback(
    (thread: Thread) => {
      if (thread.pinnedAt !== null) {
        unpinMutate({ id: thread.id });
        return;
      }
      pinMutate({ id: thread.id });
    },
    [pinMutate, unpinMutate],
  );

  const value = useMemo<ThreadActionsContextValue>(
    () => ({
      archiveEnvironmentThreads,
      renameThreadAsync,
      requestArchive,
      requestArchiveThreads,
      requestDelete,
      requestDeleteThreads,
      unarchiveThread: unarchiveThreadAction,
      togglePin,
      toggleRead,
    }),
    [
      archiveEnvironmentThreads,
      renameThreadAsync,
      requestArchive,
      requestArchiveThreads,
      requestDelete,
      requestDeleteThreads,
      togglePin,
      toggleRead,
      unarchiveThreadAction,
    ],
  );

  const requestRenameById = (threadId: string) => {
    resolveThread(queryClient, threadId).then(
      (thread) => window.setTimeout(() => requestRename(thread), 0),
      (error: unknown) =>
        showMutationErrorToast({
          error,
          fallbackMessage: "Failed to rename thread.",
        }),
    );
  };

  return (
    <ThreadActionsContext.Provider value={value}>
      <ThreadActionCollectors
        coreRegistrations={CORE_THREAD_ACTIONS}
        requestRename={requestRenameById}
      />
      <RenameControllerProvider controller={renameController}>
        {children}
      </RenameControllerProvider>
      <ThreadDeleteDialog
        target={deleteDialog.target}
        pending={deleteThread.isPending}
        onOpenChange={changeDeleteDialogOpen}
        onDelete={confirmDelete}
      />
      <ThreadArchiveDialog
        target={archiveDialog.target}
        pending={archiveThreadAndChildrenMutation.isPending}
        onOpenChange={changeArchiveDialogOpen}
        onArchive={confirmArchive}
      />
    </ThreadActionsContext.Provider>
  );
}
