import { scopedThreadKey } from "~/model/environment";
import type { ScopedThreadRef } from "@do-code/shared/types";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import ChatView from "./ChatView";
import {
  resolveDraftPromotionNavigationTarget,
  threadHasStarted,
} from "./ChatView.logic";
import { waitForDraftHeroTransition } from "./chat/draftHeroTransition";
import { ShellMain } from "./shell/ShellMain";
import { ThreadNoAccess, useTeammateThread } from "./docode/people/hooks"; // do-code
import { accessOf, usePeople } from "./docode/people/store"; // do-code
import {
  finalizePromotedDraftThreadByRef,
  markPromotedDraftThreadByRef,
  useBackgroundDraftSubmissionPending,
  useComposerDraftStore,
} from "../composerDraftStore";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import {
  useEnvironmentThreadRefs,
  useThreadRefs,
  useQuietThreadShell,
} from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  followsUnlistedThread,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteTarget,
  type UnlistedThreadDetail,
} from "../threadRoutes";
import { useThreadChat } from "../state/threadViews";

/**
 * Plain server threads are unkeyed, so navigating between them reuses one instance as ChatView
 * expects. Rendered by the `_chat` layout rather than by the two leaf routes, since an element
 * only survives a route swap when the same parent renders it.
 */
export function ThreadRouteView({ target }: { target: ThreadRouteTarget }) {
  const navigate = useNavigate();
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const threadRefs = useThreadRefs();
  // Promotion can begin before the server creates the reserved thread.
  const inferredThreadRef = draftSession
    ? (threadRefs.find((ref) => ref.threadId === draftSession.threadId) ?? null)
    : null;
  const serverThreadRef: ScopedThreadRef | null =
    target.kind === "server" ? target.threadRef : inferredThreadRef;
  const serverThread = useQuietThreadShell(serverThreadRef);
  const backgroundSubmissionPending = useBackgroundDraftSubmissionPending(
    target.kind === "draft" ? serverThreadRef : null,
  );
  const canonicalThreadRef =
    target.kind === "draft"
      ? resolveDraftPromotionNavigationTarget({
          serverThreadRef,
          serverThread,
          backgroundSubmissionPending,
        })
      : null;

  const shellStatus = useEnvironmentShellStatus();
  const serverThreadShell = serverThread;
  const environmentThreadRefs = useEnvironmentThreadRefs();
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  const promotedDraftId = useComposerDraftStore((store) =>
    target.kind === "server" ? store.getDraftIdByRef(target.threadRef) : null,
  );
  // The draft record is removed once the promoted thread has started, which
  // is after the route swap. Latch the key so the element that carried the
  // draft keeps its identity for as long as this thread stays on screen.
  const [chatViewKey, setChatViewKey] = useState<{
    threadKey: string;
    key: string;
  } | null>(null);
  const serverThreadKey =
    target.kind === "server" ? scopedThreadKey(target.threadRef) : null;
  const nextChatViewKey =
    serverThreadKey === null
      ? null
      : chatViewKey?.threadKey === serverThreadKey
        ? chatViewKey
        : promotedDraftId
          ? { threadKey: serverThreadKey, key: promotedDraftId }
          : null;
  if (nextChatViewKey !== chatViewKey) {
    setChatViewKey(nextChatViewKey);
  }
  const environmentHasDraftThreads = useComposerDraftStore((store) =>
    serverThreadRef ? store.hasDraftThreads() : false,
  );
  // do-code: see `useTeammateThread`. Asked of a thread the shell does not list, whatever its
  // own detail says: a thread made private while a teammate read it keeps the detail the page
  // already had. (A thread the shell lists is left to its detail: the shell can lag a new one.)
  const doCodeTeammate = useTeammateThread(
    target.kind === "server" ? target.threadRef.threadId : null,
    target.kind === "server" &&
      bootstrapComplete &&
      draftThread === null &&
      serverThreadShell === null,
  );
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  // do-code: only one known to be theirs to read (`followsUnlistedThread`): one that is not, or
  // not yet, is not subscribed to (refused, 403).
  const people = usePeople();
  const unlistedThreadRef =
    target.kind === "server" &&
    serverThreadShell === null &&
    draftThread === null &&
    followsUnlistedThread({
      teammate: doCodeTeammate,
      access: accessOf(people, target.threadRef.threadId),
    })
      ? target.threadRef
      : null;
  const unlistedThreadState = useEnvironmentThread(
    unlistedThreadRef?.threadId ?? null,
  );
  const unlistedThreadChat = useThreadChat(unlistedThreadRef?.threadId ?? null);
  const unlistedThreadDetail: UnlistedThreadDetail =
    unlistedThreadChat.state === undefined ||
    unlistedThreadChat.summary === undefined
      ? unlistedThreadState
      : {
          ...unlistedThreadState,
          held: { archived: unlistedThreadChat.summary.archivedAt != null },
        };
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
  });
  const serverThreadStarted = threadHasStarted(serverThreadShell);
  // do-code: an archived thread is its creator's to open (marked archived, with Unarchive); to
  // anyone else it is not here, as one not theirs to open is. Nothing is drawn until whose it is
  // is known.
  const archivedFor =
    target.kind === "server" && renderState === "archived"
      ? accessOf(people, target.threadRef.threadId)
      : null;
  const environmentHasAnyThreads =
    environmentThreadRefs.length > 0 || environmentHasDraftThreads;

  useEffect(() => {
    if (!inferredThreadRef || draftSession?.promotedTo) {
      return;
    }
    markPromotedDraftThreadByRef(inferredThreadRef);
  }, [draftSession?.promotedTo, inferredThreadRef]);

  useEffect(() => {
    if (!canonicalThreadRef) {
      return;
    }
    let cancelled = false;
    void waitForDraftHeroTransition().then(() => {
      if (cancelled) {
        return;
      }
      void navigate({
        to: "/$threadId",
        params: buildThreadRouteParams(canonicalThreadRef),
        replace: true,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [canonicalThreadRef, navigate]);

  useEffect(() => {
    if (target.kind !== "draft" || draftSession || canonicalThreadRef) {
      return;
    }
    void navigate({ to: "/", replace: true });
  }, [canonicalThreadRef, draftSession, navigate, target.kind]);

  useEffect(() => {
    if (target.kind !== "server" || !bootstrapComplete) {
      return;
    }
    // Navigation already resolved onto this path, so a drop aimed here
    // passed its landing check; once the thread reads as missing it can
    // never be attached, release it even when there is nowhere to redirect.
    // do-code: it may be a teammate's thread, asked for below.
    if (renderState === "missing" && doCodeTeammate !== "none") return;
    if (renderState === "missing") {
      const { clearPendingFileDropsForThread } =
        useSidebarPendingFileDropStore.getState();
      clearPendingFileDropsForThread(target.threadRef);
      if (environmentHasAnyThreads) {
        void navigate({ to: "/", replace: true });
      }
    }
  }, [
    bootstrapComplete,
    doCodeTeammate,
    environmentHasAnyThreads,
    navigate,
    renderState,
    target,
  ]);

  useEffect(() => {
    if (target.kind !== "server" || !serverThreadStarted || !draftThread) {
      return;
    }
    finalizePromotedDraftThreadByRef(target.threadRef);
  }, [draftThread, serverThreadStarted, target]);

  let view: React.ReactNode = null;
  if (target.kind === "draft") {
    if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    }
  } else if (
    renderState === "ready" ||
    (renderState === "loading" && serverThreadShell !== null) ||
    archivedFor === "write"
  ) {
    view = (
      <ChatView
        key={nextChatViewKey?.key}
        threadId={target.threadRef.threadId}
        routeKind="server"
      />
    );
  }

  // do-code: a thread this person may not read says so, in place of a blank page.
  if (archivedFor === "read") view = <ThreadNoAccess reason="archived" />;
  else if (doCodeTeammate === "no-access") view = <ThreadNoAccess />;
  return <ShellMain>{view}</ShellMain>;
}
