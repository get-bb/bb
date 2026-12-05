import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "~/model/state/shell";
import type { EnvironmentThreadStatus } from "~/model/state/threads";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "~/model/state/entities";
import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import type {
  OrchestrationV2ProjectedTurnItem,
  ThreadId,
} from "@bb-box/agents-shared/types";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "./projects";
import { allEnvironmentProjectSnapshotsReadyAtom } from "./shell";
import { environmentThreadDetails, environmentThreadShells } from "./threads";
import {
  loadThreadPast,
  threadChatFamily,
  threadSubthreadsFamily,
  type ThreadChat,
} from "./threadViews";
import {
  createThreadTimeline,
  NO_TIMELINE_HISTORY,
  newTimelineWindow,
  type ThreadTimeline,
  type ThreadTimelineHistory,
} from "../threadTimelineList";
import type { Subthread } from "../threadSubthreads";
import { waitForAtomValue } from "./waitForAtomValue";

const EMPTY_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_VISIBLE_TURN_ITEMS: ReadonlyArray<OrchestrationV2ProjectedTurnItem> =
  Object.freeze([]);

const EMPTY_THREAD_REFS_ATOM = Atom.make(EMPTY_THREAD_REFS).pipe(
  Atom.withLabel("web-thread-refs:empty"),
);
const EMPTY_THREAD_SHELLS_ATOM = Atom.make<
  ReadonlyArray<EnvironmentThreadShell>
>(Object.freeze([])).pipe(Atom.withLabel("web-thread-shells:empty"));
const EMPTY_THREAD_SHELL_ATOM = Atom.make<EnvironmentThreadShell | null>(
  null,
).pipe(Atom.withLabel("web-thread-shell:empty"));
const EMPTY_THREAD_STATUS_ATOM = Atom.make<EnvironmentThreadStatus>(
  "empty",
).pipe(Atom.withLabel("web-thread-status:empty"));
const EMPTY_VISIBLE_TURN_ITEMS_ATOM = Atom.make(EMPTY_VISIBLE_TURN_ITEMS).pipe(
  Atom.withLabel("web-thread-visible-turn-items:empty"),
);
const EMPTY_THREAD_HISTORY_ATOM = Atom.make(NO_TIMELINE_HISTORY).pipe(
  Atom.withLabel("web-thread-history:empty"),
);

export function useThreadRefs(enabled = true): ReadonlyArray<ScopedThreadRef> {
  return useAtomValue(
    enabled ? environmentThreadShells.threadRefsAtom : EMPTY_THREAD_REFS_ATOM,
  );
}

export function useEnvironmentThreadRefs(): ReadonlyArray<ScopedThreadRef> {
  return useAtomValue(environmentThreadShells.environmentThreadRefsAtom);
}

export function useThreadShells(
  enabled = true,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(
    enabled
      ? environmentThreadShells.threadShellsAtom
      : EMPTY_THREAD_SHELLS_ATOM,
  );
}

export function useAllEnvironmentProjectSnapshotsReady(): boolean {
  return useAtomValue(allEnvironmentProjectSnapshotsReadyAtom);
}

/** The server's one workspace, the app's "No project"; null until the threads have arrived. */
export function useProject(): EnvironmentProject | null {
  return useAtomValue(environmentProjects.projectAtom);
}

export function useThreadShell(
  ref: ScopedThreadRef | null,
): EnvironmentThreadShell | null {
  return useAtomValue(
    ref === null
      ? EMPTY_THREAD_SHELL_ATOM
      : environmentThreadShells.threadShellAtom(ref),
  );
}

/** The shell without its streaming timestamps; see quietThreadShellAtom. */
export function useQuietThreadShell(
  ref: ScopedThreadRef | null,
): EnvironmentThreadShell | null {
  return useAtomValue(
    ref === null
      ? EMPTY_THREAD_SHELL_ATOM
      : environmentThreadShells.quietThreadShellAtom(ref),
  );
}

export function useThreadStatus(
  ref: ScopedThreadRef | null,
): EnvironmentThreadStatus {
  return useAtomValue(
    ref === null
      ? EMPTY_THREAD_STATUS_ATOM
      : environmentThreadDetails.statusAtom(ref),
  );
}

export function resolveThreadDetailRef(
  ref: ScopedThreadRef | null,
  options: {
    shellExists: boolean;
    waitForShell: boolean;
  },
): ScopedThreadRef | null {
  return ref !== null && (!options.waitForShell || options.shellExists)
    ? ref
    : null;
}

/**
 * Where a long thread's shown rows begin: a fresh one each time the thread's timeline is drawn
 * anew, as the window is set anew then.
 */
const windowFamily = Atom.family((threadId: string) =>
  Atom.make(() => newTimelineWindow()).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-thread-window:${threadId}`),
  ),
);
/** How many times the reader paged in rows before the window (`loadEarlierThreadHistory`). */
const pagedInFamily = Atom.family((threadId: string) =>
  Atom.make(0).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-thread-paged-in:${threadId}`),
  ),
);

/**
 * What watches a thread's timeline: the browser specs put theirs in `__agentsTimelineTaps`
 * (harness.ts, `onTimeline`), and are told the items of the rows it shows, as JSON, each time
 * they change. Nothing else reads them.
 */
type TimelineTap = (threadId: string, items: string) => void;
function tapTimeline(
  threadId: string,
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
) {
  const taps = (globalThis as { __agentsTimelineTaps?: TimelineTap[] })
    .__agentsTimelineTaps;
  if (taps === undefined || taps.length === 0) return;
  const items = JSON.stringify(rows.map((row) => row.item));
  for (const tap of taps) tap(threadId, items);
}

/**
 * A thread's timeline, made from its own state (threadTimelineList.ts): its rows in order, a long
 * thread's latest only until the reader pages in what came before, then the pages of its past,
 * and what it says of what came before them.
 */
const threadTimelineFamily = Atom.family((threadId: string) => {
  const timelineOf = createThreadTimeline();
  let rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem> | undefined;
  return Atom.make((get): ThreadTimeline => {
    const timeline = timelineOf(
      get(threadChatFamily(threadId)),
      get(windowFamily(threadId)),
      get(pagedInFamily(threadId)),
    );
    if (timeline.rows !== rows) tapTimeline(threadId, timeline.rows);
    rows = timeline.rows;
    return timeline;
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-thread-timeline:${threadId}`),
  );
});

const threadTimelineRowsFamily = Atom.family((threadId: string) =>
  Atom.make((get) => get(threadTimelineFamily(threadId)).rows).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-thread-timeline-rows:${threadId}`),
  ),
);
const threadTimelineHistoryFamily = Atom.family((threadId: string) =>
  Atom.make((get) => get(threadTimelineFamily(threadId)).history).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`web-thread-timeline-history:${threadId}`),
  ),
);

export function useThreadVisibleTurnItems(
  ref: ScopedThreadRef | null,
): ReadonlyArray<OrchestrationV2ProjectedTurnItem> {
  return useAtomValue(
    ref === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : threadTimelineRowsFamily(ref.threadId),
  );
}

export function useThreadHistory(
  ref: ScopedThreadRef | null,
): ThreadTimelineHistory {
  return useAtomValue(
    ref === null
      ? EMPTY_THREAD_HISTORY_ATOM
      : threadTimelineHistoryFamily(ref.threadId),
  );
}

/** Page in what came before a thread's window, then its past (`Threads.loadPast`). */
export async function loadEarlierThreadHistory(threadId: string) {
  if (appAtomRegistry.get(threadTimelineFamily(threadId)).windowed) {
    // With the next frame, as a thread's change is drawn (state/threadViews.ts): the timeline
    // has heard the scroll that brought the reader to the top by then, and keeps them there.
    // Paged in at once, within the click, it still took the reader for one at the end, and
    // took them back to it.
    await nextFrame();
    appAtomRegistry.update(pagedInFamily(threadId), (count) => count + 1);
    return { _tag: "loaded" as const };
  }
  return loadThreadPast(threadId);
}

const nextFrame = () =>
  new Promise<void>((resolve) =>
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(() => resolve())
      : setTimeout(resolve, 0),
  );

export function readProject(): EnvironmentProject | null {
  return appAtomRegistry.get(environmentProjects.projectAtom);
}

export function waitForProject(
  timeoutMs = 10_000,
): Promise<EnvironmentProject> {
  const current = readProject();
  if (current !== null) return Promise.resolve(current);

  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | null = null;
    const timeout = setTimeout(() => {
      unsubscribe?.();
      reject(new Error("The project did not appear in the desktop app."));
    }, timeoutMs);
    const finish = (project: EnvironmentProject | null) => {
      if (project === null) return;
      clearTimeout(timeout);
      unsubscribe?.();
      resolve(project);
    };
    unsubscribe = appAtomRegistry.subscribe(
      environmentProjects.projectAtom,
      finish,
    );
    finish(readProject());
  });
}

export function readThreadShell(
  ref: ScopedThreadRef,
): EnvironmentThreadShell | null {
  return appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
}

export function waitForThreadShell(
  ref: ScopedThreadRef,
  timeoutMs = 5_000,
): Promise<boolean> {
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadShells.threadShellAtom(ref),
    predicate: (thread) => thread !== null,
    timeoutMs,
  });
}

export function readEnvironmentThreadRefs(): ReadonlyArray<ScopedThreadRef> {
  return appAtomRegistry.get(environmentThreadShells.environmentThreadRefsAtom);
}

export function readThreadShells(): ReadonlyArray<EnvironmentThreadShell> {
  return appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
}

function shellParentThreadId(
  thread: Pick<EnvironmentThreadShell, "lineage">,
): ThreadId | null {
  return thread.lineage.parentThreadId;
}

/**
 * The live shells the panel's immediate relationships can reach: the thread,
 * its parent, its children, and the sub-threads it started. Keeps its array while those shells are unchanged, so
 * another thread streaming in the same environment does not re-render the panel.
 */
/** Exported for tests. */
export function selectThreadRelationshipShells(
  threadId: ThreadId,
  /** The thread's own parent, once its state is held (its summary's); undefined before. */
  ownParentThreadId: ThreadId | null | undefined,
  subthreads: ReadonlyArray<Pick<Subthread, "childThreadId">>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  const named = new Set<string>([threadId]);
  if (ownParentThreadId != null) named.add(ownParentThreadId);
  for (const subthread of subthreads) named.add(subthread.childThreadId);
  const current = threads.find((thread) => thread.id === threadId);
  const currentParentId =
    current === undefined ? null : shellParentThreadId(current);
  if (currentParentId !== null) named.add(currentParentId);
  return threads.filter(
    (thread) =>
      named.has(thread.id) || shellParentThreadId(thread) === threadId,
  );
}

const ownParentThreadIdOf = (chat: ThreadChat): ThreadId | null | undefined =>
  chat.state === undefined || chat.summary === undefined
    ? undefined
    : (chat.summary.parentId as ThreadId | null);

const relationshipShellsAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ReadonlyArray<EnvironmentThreadShell> = [];
  return Atom.make((get) => {
    const next = selectThreadRelationshipShells(
      ref.threadId,
      ownParentThreadIdOf(get(threadChatFamily(ref.threadId))),
      get(threadSubthreadsFamily(ref.threadId)),
      get(environmentThreadShells.environmentThreadsAtom),
    );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-thread-relationship-shells:${key}`));
});

export function useThreadRelationshipShells(
  ref: ScopedThreadRef,
): ReadonlyArray<EnvironmentThreadShell> {
  return useAtomValue(relationshipShellsAtomFamily(threadKey(ref)));
}
