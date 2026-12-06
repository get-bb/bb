import { scopedThreadKey } from "~/model/environment";
import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import { useNavigate } from "@tanstack/react-router";
import {
  Fragment,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import ChatView from "./ChatView";
import {
  resolveDraftPromotionNavigationTarget,
  threadHasStarted,
} from "./ChatView.logic";
import { waitForDraftHeroTransition } from "./chat/draftHeroTransition";
import { ShellMain } from "./shell/ShellMain";
import { ThreadNoAccess, useTeammateThread } from "./agents/people/hooks"; // agents
import { accessOf, usePeople } from "./agents/people/store"; // agents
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
import { dropViewPicture, holdViewPicture } from "../viewPicture";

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
  // agents: the view on screen, by its element's key. Each draft is a view of its own. A thread is
  // drawn in the view that is there when that view draws a thread already, whichever thread:
  // switching threads keeps one view (its list, its composer), which draws the next thread at
  // once (a view made anew is blank until its list has measured its rows). A draft's promotion
  // onto its thread keeps the draft's view, for as long as the thread stays on screen (the draft
  // record is removed once the thread has started, after the route swap). A thread opened from
  // any other draft gets a view of its own, and the draft's picture stays over it until it is
  // drawn (viewPicture.ts).
  const [shownView, setShownView] = useState<{
    kind: "draft" | "server";
    key: string;
  } | null>(null);
  const serverThreadKey =
    target.kind === "server" ? scopedThreadKey(target.threadRef) : null;
  const nextView: { kind: "draft" | "server"; key: string } =
    target.kind === "draft"
      ? { kind: "draft", key: target.draftId }
      : {
          kind: "server",
          key:
            shownView === null
              ? (promotedDraftId ?? serverThreadKey!)
              : shownView.kind === "server" || shownView.key === promotedDraftId
                ? shownView.key
                : serverThreadKey!,
        };
  if (nextView.kind !== shownView?.kind || nextView.key !== shownView.key) {
    setShownView(nextView);
  }
  // A draft's view leaving keeps its picture over the page (`ViewPictureOnLeave`): kept for
  // a thread drawn in a view of its own, dropped before it is painted for anything else.
  const mainRef = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  useLayoutEffect(
    () => () => {
      closing.current = true;
    },
    [],
  );
  useLayoutEffect(() => {
    if (nextView.kind !== "server") dropViewPicture();
  }, [nextView.kind, nextView.key]);
  const environmentHasDraftThreads = useComposerDraftStore((store) =>
    serverThreadRef ? store.hasDraftThreads() : false,
  );
  // agents: see `useTeammateThread`. Asked of a thread the shell does not list, whatever its
  // own detail says: a thread made private while a teammate read it keeps the detail the page
  // already had. (A thread the shell lists is left to its detail: the shell can lag a new one.)
  const agentsTeammate = useTeammateThread(
    target.kind === "server" ? target.threadRef.threadId : null,
    target.kind === "server" &&
      bootstrapComplete &&
      draftThread === null &&
      serverThreadShell === null,
  );
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  // agents: only one known to be theirs to read (`followsUnlistedThread`): one that is not, or
  // not yet, is not subscribed to (refused, 403).
  const people = usePeople();
  const unlistedThreadRef =
    target.kind === "server" &&
    serverThreadShell === null &&
    draftThread === null &&
    followsUnlistedThread({
      teammate: agentsTeammate,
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
  // agents: an archived thread is its creator's to open (marked archived, with Unarchive); to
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
    // agents: it may be a teammate's thread, asked for below.
    if (renderState === "missing" && agentsTeammate !== "none") return;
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
    agentsTeammate,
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
        <Fragment key={nextView.key}>
          <ViewPictureOnLeave closing={closing} mainRef={mainRef} />
          <ChatView
            draftId={target.draftId}
            threadId={draftSession.threadId}
            routeKind="draft"
            forceExpandedMobileComposer
          />
        </Fragment>
      );
    }
  } else if (
    renderState === "ready" ||
    (renderState === "loading" && serverThreadShell !== null) ||
    archivedFor === "write"
  ) {
    view = (
      <Fragment key={nextView.key}>
        <ChatView threadId={target.threadRef.threadId} routeKind="server" />
      </Fragment>
    );
  }

  // agents: a thread this person may not read says so, in place of a blank page.
  if (archivedFor === "read") view = <ThreadNoAccess reason="archived" />;
  else if (agentsTeammate === "no-access") view = <ThreadNoAccess />;
  return <ShellMain ref={mainRef}>{view}</ShellMain>;
}

/**
 * agents: drawn with a draft's view. As that view leaves (its key changes) for a thread's, a
 * picture of the main view as it is stays over the thread's view until that is drawn
 * (viewPicture.ts). A layout effect's cleanup runs before the leaving view is taken out of the
 * page, and before ThreadRouteView's layout effects, which drop the picture at once where no
 * thread takes the draft's place. Not taken when ThreadRouteView itself goes (`closing`, set by its
 * cleanup, which runs before its children's).
 */
function ViewPictureOnLeave(props: {
  closing: RefObject<boolean>;
  mainRef: RefObject<HTMLElement | null>;
}) {
  const { closing, mainRef } = props;
  useLayoutEffect(
    () => () => {
      if (!closing.current && mainRef.current !== null)
        holdViewPicture(mainRef.current);
    },
    [closing, mainRef],
  );
  return null;
}
