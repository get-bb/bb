// agents: the pages an agent pins beside a thread with its `panel` tool. The list is asked of the
// backend (`pages.panels`), again whenever the thread's
// timeline moves or its stream says the panels changed (the thread's `agentsBeside.panels`), and
// never by the clock: a page left open on a thread where nothing happens asks nothing. Each panel
// is a tab of the right panel: a `file` surface with an attachment whose id names the panel, which
// the app already knows how to keep, order and close. The page is shown in the app's own frame for
// an agent's page (sandboxed, no origin of the app's, in the app's theme). A tab a person closed
// is offered again in the right panel's launcher and "+" menu (`useAgentsClosedTabs`).
import { frameStorage } from "@bb-box/agents-client/frameStorage";
import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import { XIcon } from "~/lib/icons";
import { CallError } from "@bb-box/agents-client/page";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useTheme } from "~/hooks/useTheme";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import type { ChatFileAttachment } from "~/types";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import type { ExtraSurfaceAction } from "../RightPanelTabs";
import { getAgentsJson } from "./agentsAsk";
import { thisPage } from "../../page";
import { closedTabsOf } from "./AgentsPanels.logic";
import { usePeopleReads } from "../agents/people/hooks";

export interface AgentsThreadPanel {
  readonly id: string;
  readonly title: string;
  /** Moves each time the agent rewrites the page: the frame is loaded again when it does. */
  readonly updatedAt: number;
  /** The page under a signed link of this origin; null where the server could sign none. */
  readonly url: string | null;
  readonly expiresAt: number;
}

/** What is beside a thread: the agent's panels. */
interface Beside {
  readonly panels: ReadonlyArray<AgentsThreadPanel>;
}

const NO_TABS: ReadonlyArray<string> = [];
const NO_ACTIONS: ReadonlyArray<ExtraSurfaceAction> = [];
/** A list is taken again once its links have less than this left of their quarter of an hour. */
const LINK_MIN_LIFE_MS = 5 * 60_000;
const PANEL_PREFIX = "agents-panel-";
const unlinked = ({
  url: _url,
  expiresAt: _expiresAt,
  ...panel
}: AgentsThreadPanel) => panel;

/**
 * The tab a right-panel attachment stands for (a panel of the agent's), as `AgentsPanelFrame`
 * takes it; null for any other attachment.
 */
export const agentsPanelOfAttachment = (attachmentId: string): string | null =>
  attachmentId.startsWith(PANEL_PREFIX) ? attachmentId : null;

const attachmentOf = (id: string, title: string): ChatFileAttachment => ({
  type: "file",
  id,
  // The tab is named by the last part of a path.
  name: title.replace(/[/\\]/g, " ").trim() || id,
  mimeType: "text/html",
  sizeBytes: 0,
  htmlRender: true,
});

// What each thread was last known to have beside it, shared by the tabs and the frames.
const listed = new Map<string, Beside>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * The tabs that were opened for each thread: one a person closed with the tab bar's "x" is not
 * opened again by itself, and is offered where a surface is added (`useAgentsClosedTabs`). For
 * the agent's panels this is kept with the browser, as the tabs themselves are, so a reload
 * does not bring a closed one back.
 */
const SEEN_KEY = "agents:panel-tabs:v1";
const seenByThread = new Map<string, Set<string>>();
function readSeen(): Record<string, string[]> {
  try {
    const kept: unknown = JSON.parse(frameStorage.getItem(SEEN_KEY) ?? "{}");
    return kept !== null && typeof kept === "object"
      ? (kept as Record<string, string[]>)
      : {};
  } catch {
    return {};
  }
}
function seenOf(threadId: string): Set<string> {
  let seen = seenByThread.get(threadId);
  if (seen === undefined) {
    const kept = readSeen()[threadId];
    seen = new Set(Array.isArray(kept) ? kept : []);
    seenByThread.set(threadId, seen);
  }
  return seen;
}
function keepSeen(threadId: string, seen: ReadonlySet<string>) {
  const panels = [...seen].filter((id) => id.startsWith(PANEL_PREFIX));
  try {
    const kept = readSeen();
    if (JSON.stringify(kept[threadId] ?? []) === JSON.stringify(panels)) return;
    if (panels.length === 0) delete kept[threadId];
    else kept[threadId] = panels;
    frameStorage.setItem(SEEN_KEY, JSON.stringify(kept));
  } catch {
    // Storage that cannot be written: closed tabs are remembered for this page load.
  }
}

// The latest question asked about each thread: an answer to an earlier one is not kept.
const begun = new Map<string, number>();

const linksLast = (
  items: ReadonlyArray<{ url: string | null; expiresAt: number }>,
) =>
  items.every(
    (one) => one.url !== null && one.expiresAt - Date.now() > LINK_MIN_LIFE_MS,
  );

/**
 * Ask what is beside a thread. `panelsMark` is the thread's `agentsBeside.panels` where known:
 * "" says it has none, and they are not asked for.
 */
async function askBeside(threadId: string, panelsMark?: string): Promise<void> {
  const turn = (begun.get(threadId) ?? 0) + 1;
  begun.set(threadId, turn);
  const body =
    panelsMark === ""
      ? { panels: [] }
      : await getAgentsJson<{ panels?: ReadonlyArray<AgentsThreadPanel> }>(
          `/pages/panels/${encodeURIComponent(threadId)}`,
        );
  if (body === null || begun.get(threadId) !== turn) return;
  const known = listed.get(threadId);
  const next: Beside = { panels: body.panels ?? [] };
  // Every answer signs its links anew. The same panels with links that still have a while to
  // run are the list as it is known, so nothing is drawn again for it.
  if (
    known !== undefined &&
    JSON.stringify(known.panels.map(unlinked)) ===
      JSON.stringify(next.panels.map(unlinked)) &&
    known.panels.every(
      (panel) =>
        panel.url !== null && panel.expiresAt - Date.now() > LINK_MIN_LIFE_MS,
    )
  ) {
    return;
  }
  listed.set(threadId, next);
  for (const listener of listeners) listener();
}

/** Every tab the thread should have, by its attachment's id. */
const tabsOf = (beside: Beside) =>
  // A panel the agent pins is shown at once.
  beside.panels.map((panel) => ({
    id: `${PANEL_PREFIX}${panel.id}`,
    attachment: attachmentOf(`${PANEL_PREFIX}${panel.id}`, panel.title),
    activate: true,
  }));

/** Make the thread's tabs those of what is beside it: a new one is opened, a gone one closed. */
function syncTabs(ref: ScopedThreadRef, beside: Beside) {
  const store = useRightPanelStore.getState();
  const seen = seenOf(ref.threadId);
  const wanted = tabsOf(beside);
  const ids = new Set(wanted.map((tab) => tab.attachment.id));
  const open = new Set<string>();
  for (const surface of selectThreadRightPanelState(store.byThreadKey, ref)
    .surfaces) {
    if (surface.kind !== "file" || surface.attachment === undefined) continue;
    if (agentsPanelOfAttachment(surface.attachment.id) === null) continue;
    if (ids.has(surface.attachment.id)) open.add(surface.attachment.id);
    else store.closeSurface(ref, surface.id);
  }
  // What is gone is forgotten, so a panel pinned again under the same id gets a tab again.
  for (const id of seen) if (!ids.has(id)) seen.delete(id);
  for (const { attachment, activate } of wanted) {
    // A tab a person closed stays closed, whatever the agent then calls the panel.
    if (!open.has(attachment.id) && seen.has(attachment.id)) continue;
    seen.add(attachment.id);
    // A tab that is there takes a new title in place: it is not closed and opened again.
    store.putAgentsTab(ref, attachment, activate && !open.has(attachment.id));
  }
  keepSeen(ref.threadId, seen);
}

// What each thread's list was last asked at (`useAgentsPanelTabs`'s `signal`), so that a thread
// opened again, with nothing changed beside it meanwhile, is not asked again.
const askedAt = new Map<string, string>();

/**
 * Keeps what is beside the open thread as tabs of its right panel, and answers with those
 * tabs. `signal` is what moves when they may have: the status of the thread's last run (a
 * tab's `when` follows it) and its `agentsBeside.panels` mark; null until the thread is read,
 * and nothing is asked before. Opened again with the same signal, the thread is not asked again
 * while the links of what is known of it have a while to run.
 */
export function useAgentsPanelTabs(
  threadRef: ScopedThreadRef | null,
  signal: { readonly run: string; readonly panels: string | undefined } | null,
): ReadonlyArray<string> {
  const threadId = threadRef?.threadId ?? null;
  const beside = useSyncExternalStore(subscribe, () =>
    threadId === null ? undefined : listed.get(threadId),
  );
  const panelsMark = signal?.panels;
  const signalKey =
    signal === null ? null : `${signal.run}:${signal.panels ?? "?"}`;
  useEffect(() => {
    if (threadId === null || signalKey === null) return;
    const known = listed.get(threadId);
    if (
      askedAt.get(threadId) === signalKey &&
      known !== undefined &&
      linksLast(known.panels)
    ) {
      return;
    }
    askedAt.set(threadId, signalKey);
    void askBeside(threadId, panelsMark).catch(() => undefined);
  }, [threadId, signalKey, panelsMark]);
  useEffect(() => {
    if (threadId === null) return;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      void askBeside(threadId).catch(() => undefined);
    };
    // A panel that came, went or was rewritten is said by the thread's stream (`signal`), to
    // every page that has the thread open, so nothing is asked by the clock. A window that was
    // hidden asks once when it is looked at again: its links may have run out meanwhile.
    document.addEventListener("visibilitychange", ask);
    return () => document.removeEventListener("visibilitychange", ask);
  }, [threadId]);
  useEffect(() => {
    if (threadId === null || beside === undefined) return;
    syncTabs({ threadId } satisfies ScopedThreadRef, beside);
  }, [threadId, beside]);
  if (beside === undefined) return NO_TABS;
  return tabsOf(beside).map((tab) => tab.attachment.id);
}

/**
 * The thread's panels whose tab a person closed, as entries for the right panel's launcher and
 * "+" menu. Choosing one opens its tab again, in front; being open, it is no longer among the
 * closed. A panel has the icon its tab has.
 */
export function useAgentsClosedTabs(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<ExtraSurfaceAction> {
  const threadId = threadRef?.threadId ?? null;
  const beside = useSyncExternalStore(subscribe, () =>
    threadId === null ? undefined : listed.get(threadId),
  );
  const surfaces = useRightPanelStore(
    (state) =>
      selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const { resolvedTheme } = useTheme();
  return useMemo(() => {
    if (threadId === null || beside === undefined) return NO_ACTIONS;
    const ref = { threadId } satisfies ScopedThreadRef;
    const open = new Set(
      surfaces.flatMap((surface) =>
        surface.kind === "file" && surface.attachment !== undefined
          ? [surface.attachment.id]
          : [],
      ),
    );
    // What was seen changes only as the list or the tabs do (`syncTabs`), so it is read here.
    return closedTabsOf(tabsOf(beside), open, seenOf(threadId)).map(
      ({ id, attachment }) => ({
        id,
        label: attachment.name,
        icon: (className?: string) => (
          <PierreEntryIcon
            pathValue={attachment.name}
            kind="file"
            theme={resolvedTheme}
            {...(className === undefined ? {} : { className })}
          />
        ),
        onClick: () =>
          useRightPanelStore.getState().putAgentsTab(ref, attachment, true),
      }),
    );
  }, [threadId, beside, surfaces, resolvedTheme]);
}

const BUTTON =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60";

/** What a tab of `agentsPanelOfAttachment` shows: the agent's panel. */
export function AgentsPanelFrame(props: {
  threadRef: ScopedThreadRef;
  panelId: string;
}) {
  const { threadId } = props.threadRef;
  const beside = useSyncExternalStore(subscribe, () => listed.get(threadId));
  // A link lasts a quarter of an hour and the list is not asked for by the clock: a tab that
  // is shown once its link has run out asks for the list again, once.
  const shown = beside?.panels.find(
    (one) => one.id === props.panelId.slice(PANEL_PREFIX.length),
  );
  const ranOut =
    shown !== undefined &&
    !(shown.url !== null && shown.expiresAt > Date.now());
  useEffect(() => {
    if (ranOut) void askBeside(threadId).catch(() => undefined);
  }, [threadId, props.panelId, ranOut]);
  return (
    <AgentPanelFrame
      threadRef={props.threadRef}
      panelId={props.panelId.slice(PANEL_PREFIX.length)}
    />
  );
}

/**
 * One panel's page with what a person can do with it: close it, for everyone, if the thread is
 * theirs to change. A reader may still close its tab for themselves, in the tab bar.
 */
function AgentPanelFrame(props: {
  threadRef: ScopedThreadRef;
  panelId: string;
}) {
  const { threadId } = props.threadRef;
  const reads = usePeopleReads(threadId);
  const panels = useSyncExternalStore(subscribe, () =>
    listed.get(threadId),
  )?.panels;
  const panel = panels?.find((one) => one.id === props.panelId);
  const [problem, setProblem] = useState<string | null>(null);
  // The page keeps the link it was loaded from until the agent rewrites it: a link is signed
  // anew each time the list is asked for, and a new address alone must not load the page again.
  const [shown, setShown] = useState<{ updatedAt: number; url: string } | null>(
    null,
  );
  // A link that ran out while the window was hidden is not loaded: a new list is on its way.
  if (
    panel &&
    panel.url !== null &&
    shown?.updatedAt !== panel.updatedAt &&
    panel.expiresAt > Date.now()
  ) {
    setShown({ updatedAt: panel.updatedAt, url: panel.url });
  }
  if (panel === undefined) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {panels === undefined ? null : "This panel was closed."}
      </div>
    );
  }
  const close = async () => {
    setProblem(null);
    try {
      await thisPage().call("panels.close", { threadId, panelId: panel.id });
    } catch (error) {
      setProblem(
        error instanceof CallError
          ? error.message
          : "The panel could not be closed.",
      );
      return;
    }
    await askBeside(threadId).catch(() => undefined);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-agents-panel={panel.id}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2 text-xs">
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {problem ?? panel.title}
        </span>
        {reads ? null : (
          <button
            type="button"
            className={BUTTON}
            title="Close this panel for everyone in the thread"
            onClick={() => void close()}
          >
            <XIcon className="size-3.5" />
            Close
          </button>
        )}
      </div>
      {shown === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
          This panel cannot be shown here.
        </div>
      ) : (
        <HtmlRenderDocument
          key={shown.updatedAt}
          src={shown.url}
          title={panel.title}
          className="min-h-0 w-full flex-1 border-0"
        />
      )}
    </div>
  );
}
