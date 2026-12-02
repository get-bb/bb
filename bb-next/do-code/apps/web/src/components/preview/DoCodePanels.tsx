// do-code: the pages an agent pins beside a thread with its `panel` tool. The list is asked of the
// server's API (`pages.panels`, `GET /api/v1/pages/panels/<threadId>`), again whenever the thread's
// timeline moves or its stream says the panels changed (the thread's `doCodeBeside.panels`), and
// never by the clock: a page left open on a thread where nothing happens asks nothing. Each panel
// is a tab of the right panel: a `file` surface with an attachment whose id names the panel, which
// the app already knows how to keep, order and close. The page is shown in the app's own frame for
// an agent's page (sandboxed, no origin of the app's, in the app's theme). The `sidePanel.tab`
// pages of installed plugins that apply to the thread are tabs the same way
// (DoCodePluginPages.tsx), a kept panel among them. A tab a person closed is offered again in the
// right panel's launcher and "+" menu (`useDoCodeClosedTabs`).
import type { ScopedThreadRef } from "@do-code/shared/types";
import { PinIcon, XIcon } from "~/lib/icons";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useTheme } from "~/hooks/useTheme";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import type { ChatFileAttachment } from "~/types";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import type { ExtraSurfaceAction } from "../RightPanelTabs";
import { toastManager } from "~/toasts";
import { getDoCodeJson } from "./doCodeAsk";
import { closedTabsOf } from "./DoCodePanels.logic";
import { peopleState, teamsOf } from "../docode/people/store";
import {
  askDoCodePluginTabs,
  DO_CODE_PLUGINS_CHANGED,
  doCodePluginPageIcon,
  doCodePluginPageKey,
  sameDoCodePluginPages,
  type DoCodePluginPage,
} from "./DoCodePluginPages";
import { DoCodePluginFrame } from "./DoCodePluginFrame";

export interface DoCodeThreadPanel {
  readonly id: string;
  readonly title: string;
  /** Moves each time the agent rewrites the page: the frame is loaded again when it does. */
  readonly updatedAt: number;
  /** The page under a signed link of this origin; null where the server could sign none. */
  readonly url: string | null;
  readonly expiresAt: number;
}

/** What is beside a thread: the agent's panels, and the installed plugins' pages for it. */
interface Beside {
  readonly panels: ReadonlyArray<DoCodeThreadPanel>;
  readonly pages: ReadonlyArray<DoCodePluginPage>;
}

const NO_TABS: ReadonlyArray<string> = [];
const NO_ACTIONS: ReadonlyArray<ExtraSurfaceAction> = [];
/** A list is taken again once its links have less than this left of their quarter of an hour. */
const LINK_MIN_LIFE_MS = 5 * 60_000;
const PANEL_PREFIX = "do-code-panel-";
const PLUGIN_PREFIX = "do-code-plugin-";
const unlinked = ({ url: _url, expiresAt: _expiresAt, ...panel }: DoCodeThreadPanel) => panel;

/**
 * The tab a right-panel attachment stands for (a panel of the agent's or a plugin's page), as
 * `DoCodePanelFrame` takes it; null for any other attachment.
 */
export const doCodePanelOfAttachment = (attachmentId: string): string | null =>
  attachmentId.startsWith(PANEL_PREFIX) || attachmentId.startsWith(PLUGIN_PREFIX)
    ? attachmentId
    : null;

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
 * opened again by itself, and is offered where a surface is added (`useDoCodeClosedTabs`). For
 * the agent's panels this is kept with the browser, as the tabs themselves are, so a reload
 * does not bring a closed one back; a plugin's page also comes back with a reload.
 */
const SEEN_KEY = "do-code:panel-tabs:v1";
const seenByThread = new Map<string, Set<string>>();
function readSeen(): Record<string, string[]> {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "{}");
    return kept !== null && typeof kept === "object" ? (kept as Record<string, string[]>) : {};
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
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(kept));
  } catch {
    // Storage that cannot be written: closed tabs are remembered for this page load.
  }
}

// The latest question asked about each thread: an answer to an earlier one is not kept.
const begun = new Map<string, number>();

// The plugins' tabs of the threads of one workspace (and one starter), where the server said no
// tab there has a `when`: every such thread has the same list, so a thread opened for the first
// time takes it from here rather than asking. Forgotten when a plugin is installed in the page
// and when the window is looked at again, which is when an install made elsewhere is looked for.
const pagesByScope = new Map<string, ReadonlyArray<DoCodePluginPage>>();
const forgetPluginTabs = () => pagesByScope.clear();

/**
 * Whose plugins run in a thread, as far as this page knows: its workspace and whether this
 * person started it (`pages.plugins` lists that workspace's plugins and, for its starter, their
 * own). Null where the page cannot tell, and the thread's list is asked for.
 */
function pluginScopeOf(threadId: string): string | null {
  const people = peopleState();
  if (!people.ready || people.me === null) return null;
  const thread = people.threads.get(threadId);
  if (thread !== undefined) {
    return `${thread.workspaceId}:${thread.ownerId === people.me.id ? "own" : "theirs"}`;
  }
  // A thread no team lists is the person's own. With a team, it may be a team's thread that its
  // list does not have yet.
  return teamsOf(people).length === 0 ? "personal" : null;
}

const linksLast = (items: ReadonlyArray<{ url: string | null; expiresAt: number }>) =>
  items.every((one) => one.url !== null && one.expiresAt - Date.now() > LINK_MIN_LIFE_MS);

/**
 * Ask what is beside a thread. `panelsMark` is the thread's `doCodeBeside.panels` where known:
 * "" says it has none, and they are not asked for. With `opening`, the plugins' tabs may be
 * those kept for the thread's workspace; otherwise they are asked for (something moved in the
 * thread, and an agent may have installed a plugin), and kept again.
 */
async function askBeside(
  threadId: string,
  panelsMark?: string,
  opening = false,
): Promise<void> {
  const turn = (begun.get(threadId) ?? 0) + 1;
  begun.set(threadId, turn);
  const scope = pluginScopeOf(threadId);
  const kept = scope === null || !opening ? undefined : pagesByScope.get(scope);
  const [body, pages] = await Promise.all([
    panelsMark === ""
      ? { panels: [] }
      : getDoCodeJson<{ panels?: ReadonlyArray<DoCodeThreadPanel> }>(
          `/api/v1/pages/panels/${encodeURIComponent(threadId)}`,
        ),
    kept !== undefined && linksLast(kept)
      ? kept
      : askDoCodePluginTabs(threadId)
          .then((answer) => {
            if (answer === null) return null;
            if (scope !== null && !answer.followsThread) pagesByScope.set(scope, answer.pages);
            return answer.pages;
          })
          .catch(() => null),
  ]);
  if (body === null || begun.get(threadId) !== turn) return;
  const known = listed.get(threadId);
  // With the plugins' pages not told and none known, nothing is concluded: tabs are closed
  // for what is gone, and a list that could not be read says nothing of that.
  if (pages === null && known === undefined) return;
  const next: Beside = { panels: body.panels ?? [], pages: pages ?? known?.pages ?? [] };
  // Every answer signs its links anew. The same panels and pages with links that still have a
  // while to run are the list as it is known, so nothing is drawn again for it.
  if (
    known !== undefined &&
    JSON.stringify(known.panels.map(unlinked)) === JSON.stringify(next.panels.map(unlinked)) &&
    known.panels.every(
      (panel) => panel.url !== null && panel.expiresAt - Date.now() > LINK_MIN_LIFE_MS,
    ) &&
    sameDoCodePluginPages(known.pages, next.pages)
  ) {
    return;
  }
  listed.set(threadId, next);
  for (const listener of listeners) listener();
}

/** Every tab the thread should have, by its attachment's id. */
const tabsOf = (beside: Beside) => [
  // A panel the agent pins is shown at once. A plugin's page is a tab that waits to be chosen.
  ...beside.panels.map((panel) => ({
    id: `${PANEL_PREFIX}${panel.id}`,
    attachment: attachmentOf(`${PANEL_PREFIX}${panel.id}`, panel.title),
    activate: true,
    page: null,
  })),
  ...beside.pages.map((page) => ({
    id: `${PLUGIN_PREFIX}${doCodePluginPageKey(page)}`,
    attachment: attachmentOf(`${PLUGIN_PREFIX}${doCodePluginPageKey(page)}`, page.title),
    activate: false,
    page,
  })),
];

/** Make the thread's tabs those of what is beside it: a new one is opened, a gone one closed. */
function syncTabs(ref: ScopedThreadRef, beside: Beside) {
  const store = useRightPanelStore.getState();
  const seen = seenOf(ref.threadId);
  const wanted = tabsOf(beside);
  const ids = new Set(wanted.map((tab) => tab.attachment.id));
  const open = new Set<string>();
  for (const surface of selectThreadRightPanelState(store.byThreadKey, ref).surfaces) {
    if (surface.kind !== "file" || surface.attachment === undefined) continue;
    if (doCodePanelOfAttachment(surface.attachment.id) === null) continue;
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
    store.putDoCodeTab(ref, attachment, activate && !open.has(attachment.id));
  }
  keepSeen(ref.threadId, seen);
}

// What each thread's list was last asked at (`useDoCodePanelTabs`'s `signal`), so that a thread
// opened again, with nothing changed beside it meanwhile, is not asked again.
const askedAt = new Map<string, string>();

/**
 * Keeps what is beside the open thread as tabs of its right panel, and answers with those
 * tabs. `signal` is what moves when they may have: the status of the thread's last run (a
 * tab's `when` follows it) and its `doCodeBeside.panels` mark; null until the thread is read,
 * and nothing is asked before. Opened again with the same signal, the thread is not asked again
 * while the links of what is known of it have a while to run.
 */
export function useDoCodePanelTabs(
  threadRef: ScopedThreadRef | null,
  signal: { readonly run: string; readonly panels: string | undefined } | null,
): ReadonlyArray<string> {
  const threadId = threadRef?.threadId ?? null;
  const beside = useSyncExternalStore(subscribe, () =>
    threadId === null ? undefined : listed.get(threadId),
  );
  const panelsMark = signal?.panels;
  const signalKey = signal === null ? null : `${signal.run}:${signal.panels ?? "?"}`;
  useEffect(() => {
    if (threadId === null || signalKey === null) return;
    const known = listed.get(threadId);
    if (
      askedAt.get(threadId) === signalKey &&
      known !== undefined &&
      linksLast(known.panels) &&
      linksLast(known.pages)
    ) {
      return;
    }
    const opening = !askedAt.has(threadId);
    askedAt.set(threadId, signalKey);
    void askBeside(threadId, panelsMark, opening).catch(() => undefined);
  }, [threadId, signalKey, panelsMark]);
  useEffect(() => {
    if (threadId === null) return;
    const ask = (event: Event) => {
      // An install made elsewhere is looked for when the window is looked at again, and one
      // made in this page is said: the plugins' tabs kept per workspace may be out of date.
      if (event.type === DO_CODE_PLUGINS_CHANGED) forgetPluginTabs();
      if (document.visibilityState !== "visible") return;
      if (event.type === "visibilitychange") forgetPluginTabs();
      void askBeside(threadId).catch(() => undefined);
    };
    // A panel that came, went or was rewritten is said by the thread's stream (`signal`), to
    // every page that has the thread open, so nothing is asked by the clock. A window that was
    // hidden asks once when it is looked at again: its links may have run out meanwhile.
    document.addEventListener("visibilitychange", ask);
    // And so does one where a plugin was just installed.
    window.addEventListener(DO_CODE_PLUGINS_CHANGED, ask);
    return () => {
      document.removeEventListener("visibilitychange", ask);
      window.removeEventListener(DO_CODE_PLUGINS_CHANGED, ask);
    };
  }, [threadId]);
  useEffect(() => {
    if (threadId === null || beside === undefined) return;
    syncTabs({ threadId } satisfies ScopedThreadRef, beside);
  }, [threadId, beside]);
  if (beside === undefined) return NO_TABS;
  return tabsOf(beside).map((tab) => tab.attachment.id);
}

/**
 * The thread's panels and plugin pages whose tab a person closed, as entries for the right
 * panel's launcher and "+" menu. Choosing one opens its tab again, in front; being open, it is
 * no longer among the closed. A plugin's page has its icon as the sidebar draws it, a panel the
 * icon its tab has.
 */
export function useDoCodeClosedTabs(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<ExtraSurfaceAction> {
  const threadId = threadRef?.threadId ?? null;
  const beside = useSyncExternalStore(subscribe, () =>
    threadId === null ? undefined : listed.get(threadId),
  );
  const surfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const { resolvedTheme } = useTheme();
  return useMemo(() => {
    if (threadId === null || beside === undefined) return NO_ACTIONS;
    const ref = { threadId } satisfies ScopedThreadRef;
    const open = new Set(
      surfaces.flatMap((surface) =>
        surface.kind === "file" && surface.attachment !== undefined ? [surface.attachment.id] : [],
      ),
    );
    // What was seen changes only as the list or the tabs do (`syncTabs`), so it is read here.
    return closedTabsOf(tabsOf(beside), open, seenOf(threadId)).map(({ id, attachment, page }) => {
      const PageIcon = page === null ? null : doCodePluginPageIcon(page.icon);
      return {
        id,
        label: page?.title ?? attachment.name,
        icon: (className?: string) =>
          PageIcon === null ? (
            <PierreEntryIcon
              pathValue={attachment.name}
              kind="file"
              theme={resolvedTheme}
              {...(className === undefined ? {} : { className })}
            />
          ) : (
            <PageIcon {...(className === undefined ? {} : { className })} />
          ),
        onClick: () => useRightPanelStore.getState().putDoCodeTab(ref, attachment, true),
      };
    });
  }, [threadId, beside, surfaces, resolvedTheme]);
}

const BUTTON =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-60";

/** What a tab of `doCodePanelOfAttachment` shows: the agent's panel, or a plugin's page. */
export function DoCodePanelFrame(props: { threadRef: ScopedThreadRef; panelId: string }) {
  const { threadId } = props.threadRef;
  const beside = useSyncExternalStore(subscribe, () => listed.get(threadId));
  // A link lasts a quarter of an hour and the list is not asked for by the clock: a tab that
  // is shown once its link has run out asks for the list again, once.
  const shown = props.panelId.startsWith(PLUGIN_PREFIX)
    ? beside?.pages.find(
        (one) => doCodePluginPageKey(one) === props.panelId.slice(PLUGIN_PREFIX.length),
      )
    : beside?.panels.find((one) => one.id === props.panelId.slice(PANEL_PREFIX.length));
  const ranOut = shown !== undefined && !(shown.url !== null && shown.expiresAt > Date.now());
  useEffect(() => {
    if (ranOut) void askBeside(threadId).catch(() => undefined);
  }, [threadId, props.panelId, ranOut]);
  if (!props.panelId.startsWith(PLUGIN_PREFIX)) {
    return (
      <AgentPanelFrame
        threadRef={props.threadRef}
        panelId={props.panelId.slice(PANEL_PREFIX.length)}
      />
    );
  }
  const key = props.panelId.slice(PLUGIN_PREFIX.length);
  const page = beside?.pages.find((one) => doCodePluginPageKey(one) === key);
  if (page === undefined) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {beside === undefined ? null : "This plugin is no longer installed."}
      </div>
    );
  }
  return <DoCodePluginFrame page={page} threadId={threadId} />;
}

/** One panel's page with what a person can do with it: keep it for themselves, or close it. */
function AgentPanelFrame(props: { threadRef: ScopedThreadRef; panelId: string }) {
  const { threadId } = props.threadRef;
  const panels = useSyncExternalStore(subscribe, () => listed.get(threadId))?.panels;
  const panel = panels?.find((one) => one.id === props.panelId);
  const [kept, setKept] = useState<"no" | "keeping" | "yes">("no");
  const [problem, setProblem] = useState<string | null>(null);
  // The page keeps the link it was loaded from until the agent rewrites it: a link is signed
  // anew each time the list is asked for, and a new address alone must not load the page again.
  const [shown, setShown] = useState<{ updatedAt: number; url: string } | null>(null);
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
  const path = `/api/v1/panels/${encodeURIComponent(threadId)}/${encodeURIComponent(panel.id)}`;
  const act = async (request: Promise<Response>, failed: string) => {
    setProblem(null);
    const response = await request.catch(() => null);
    if (response?.ok) return true;
    const said = (await response?.json().catch(() => null)) as { error?: unknown } | null;
    setProblem(typeof said?.error === "string" ? said.error : failed);
    return false;
  };
  const close = async () => {
    if (
      await act(
        fetch(path, { method: "DELETE", credentials: "include" }),
        "The panel could not be closed.",
      )
    ) {
      await askBeside(threadId).catch(() => undefined);
    }
  };
  const keep = async () => {
    setKept("keeping");
    const done = await act(
      fetch(`${path}/keep`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "me" }),
      }),
      "The panel could not be kept.",
    );
    setKept(done ? "yes" : "no");
    if (!done) return;
    // Said where the app says such things, and the kept page is a tab of the person's threads
    // from now on: this one's list is asked for again, and so is every other list of pages.
    toastManager.add({
      type: "success",
      title: `Kept “${panel.title}”`,
      description: "It is a page of your own now: a tab beside every thread you start.",
    });
    window.dispatchEvent(new Event(DO_CODE_PLUGINS_CHANGED));
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-do-code-panel={panel.id}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-2 text-xs">
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {problem ?? panel.title}
        </span>
        <button
          type="button"
          className={BUTTON}
          disabled={kept !== "no"}
          title="Keep this panel as a page of your own, past this thread"
          onClick={() => void keep()}
        >
          <PinIcon className="size-3.5" />
          {kept === "yes" ? "Kept" : "Keep"}
        </button>
        <button
          type="button"
          className={BUTTON}
          title="Close this panel for everyone in the thread"
          onClick={() => void close()}
        >
          <XIcon className="size-3.5" />
          Close
        </button>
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
