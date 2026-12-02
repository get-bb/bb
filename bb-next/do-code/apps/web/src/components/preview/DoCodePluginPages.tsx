// do-code: the pages installed plugins add to the app. A `sidePanel.tab` page is a tab of the
// right panel in the threads the plugin runs in (see DoCodePanels.tsx); a `nav.item` page is a
// button of the rail at the far left (AppRail.tsx) and opens as a page of its own, with a count
// on it where the manifest names a `badge`. The server lists them (`pages.plugins`,
// `GET /api/v1/pages/plugins[?threadId=]`), each under a signed link, and puts the bridge at the
// top of the page: `bb.request(name, payload)` posts a message here, which is answered by asking
// the plugin's server part as the person looking, and `bb.host(name, payload)` is answered by
// the app itself (doCodePluginHost.ts).
import {
  ActivityIcon,
  BellIcon,
  BookOpenIcon,
  CalendarIcon,
  ChartColumnIcon,
  FileTextIcon,
  GitPullRequestIcon,
  GlobeIcon,
  InboxIcon,
  LayersIcon,
  ListIcon,
  PuzzleIcon,
  RadarIcon,
  RocketIcon,
  TargetIcon,
  type AppIcon,
} from "~/lib/icons";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { railBadgeCount } from "../AppRail.logic";
import { onPluginPublished } from "../docode/pluginSignals";

export interface DoCodePluginPage {
  /** The workspace the plugin is installed in: a team's, or the person's own. */
  readonly workspaceId: string;
  readonly pluginId: string;
  /** The plugin's name, and the entry's id and label in its manifest. */
  readonly plugin: string;
  readonly id: string;
  readonly title: string;
  readonly icon: string | null;
  /** Moves when the plugin is installed again: the frame is loaded again when it does. */
  readonly hash: string;
  readonly hasCode: boolean;
  /** A `nav.item`'s count: the plugin's `read` operation that answers `{ count }`. */
  readonly badge?: string;
  readonly url: string | null;
  readonly expiresAt: number;
}

const NONE: ReadonlyArray<DoCodePluginPage> = [];
/** Said on the window when something was installed here, so lists are asked for again. */
export const DO_CODE_PLUGINS_CHANGED = "do-code:plugins-changed";
/** A list is taken again once its links have less than this left of their quarter of an hour. */
const LINK_MIN_LIFE_MS = 5 * 60_000;

export const doCodePluginPageKey = (page: DoCodePluginPage) =>
  `${page.workspaceId}/${page.pluginId}/${page.id}`;

/** The names a manifest may give an entry's icon. Any other is drawn as a puzzle piece. */
const ICONS: Record<string, AppIcon> = {
  Activity: ActivityIcon,
  Bell: BellIcon,
  BookOpen: BookOpenIcon,
  Calendar: CalendarIcon,
  ChartColumn: ChartColumnIcon,
  FileText: FileTextIcon,
  GitPullRequest: GitPullRequestIcon,
  Globe: GlobeIcon,
  Inbox: InboxIcon,
  Layers: LayersIcon,
  List: ListIcon,
  Radar: RadarIcon,
  Rocket: RocketIcon,
  Target: TargetIcon,
};
/** A page's icon wherever the app lists it: the rail, and the right panel's "+" menu. */
export const doCodePluginPageIcon = (name: string | null): AppIcon =>
  (name !== null && Object.hasOwn(ICONS, name) ? ICONS[name] : undefined) ?? PuzzleIcon;

const unlinked = ({ url: _url, expiresAt: _expiresAt, ...page }: DoCodePluginPage) => page;
/** Whether a new answer says what is already known, under links that still have a while to run. */
export const sameDoCodePluginPages = (
  known: ReadonlyArray<DoCodePluginPage>,
  next: ReadonlyArray<DoCodePluginPage>,
) =>
  JSON.stringify(known.map(unlinked)) === JSON.stringify(next.map(unlinked)) &&
  known.every((page) => page.url !== null && page.expiresAt - Date.now() > LINK_MIN_LIFE_MS);

async function askPluginPages(threadId: string | null) {
  const response = await fetch(
    `/api/v1/pages/plugins${threadId === null ? "" : `?${new URLSearchParams({ threadId })}`}`,
    { credentials: "include" },
  );
  if (!response.ok) return null;
  return (await response.json()) as {
    pages?: ReadonlyArray<DoCodePluginPage>;
    followsThread?: boolean;
  };
}

/** A thread's tabs, or with no thread the sidebar's entries. Null when the server did not say. */
export async function askDoCodePluginPages(
  threadId: string | null,
): Promise<ReadonlyArray<DoCodePluginPage> | null> {
  const body = await askPluginPages(threadId);
  return body === null ? null : (body.pages ?? NONE);
}

/**
 * A thread's tabs, and whether they follow the thread (`followsThread`: some tab there has a
 * `when`) rather than its workspace alone. A server that does not say is taken to mean they do.
 */
export async function askDoCodePluginTabs(
  threadId: string,
): Promise<{ pages: ReadonlyArray<DoCodePluginPage>; followsThread: boolean } | null> {
  const body = await askPluginPages(threadId);
  if (body === null) return null;
  return { pages: body.pages ?? NONE, followsThread: body.followsThread ?? true };
}

// The rail's entries, shared by the rail and the page a button of it opens.
let nav: ReadonlyArray<DoCodePluginPage> | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
async function askNav(): Promise<void> {
  const next = await askDoCodePluginPages(null);
  if (next === null || (nav !== undefined && sameDoCodePluginPages(nav, next))) return;
  nav = next;
  for (const listener of listeners) listener();
}

/** The `nav.item` pages as last answered, asking nothing (`useDoCodePluginNav` asks). */
export function useKnownDoCodePluginNav(): ReadonlyArray<DoCodePluginPage> | undefined {
  return useSyncExternalStore(subscribe, () => nav);
}

/** Installed plugins' `nav.item` pages; undefined until the server has answered once. */
export function useDoCodePluginNav(
  /** Anything that changes when the list may have: the rail gives the page it is on. */
  signal = "",
): ReadonlyArray<DoCodePluginPage> | undefined {
  const pages = useSyncExternalStore(subscribe, () => nav);
  useEffect(() => {
    void askNav().catch(() => undefined);
  }, [signal]);
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState === "visible") void askNav().catch(() => undefined);
    };
    // Nothing pushes an install made somewhere else: the list is asked for again when the
    // window is looked at and when the person goes to another page (`signal`), and never by
    // the clock, so a page left open asks nothing.
    document.addEventListener("visibilitychange", ask);
    window.addEventListener(DO_CODE_PLUGINS_CHANGED, ask);
    return () => {
      document.removeEventListener("visibilitychange", ask);
      window.removeEventListener(DO_CODE_PLUGINS_CHANGED, ask);
    };
  }, []);
  return pages;
}

// The rail's counts. A `nav.item` with a `badge` names one of its plugin's `read` operations,
// which answers `{ count }`; it is asked through `installed.query` beside the plugin's
// workspace. Like the list, it is asked when the rail is drawn, when the window is looked at,
// when the person goes to another page, and when a page of the plugin says so
// (`bb.host("badge.refresh")`), and never by the clock.
/** Where a count is kept: one per operation, whichever of the plugin's entries name it. */
export const doCodePluginBadgeKey = (page: Pick<DoCodePluginPage, "workspaceId" | "pluginId" | "badge">) =>
  page.badge === undefined ? null : `${page.workspaceId}/${page.pluginId}/${page.badge}`;
/** Said on the window to have a plugin's counts asked again; `detail` names the plugin. */
export const DO_CODE_PLUGIN_BADGE_REFRESH = "do-code:plugin-badge-refresh";
export type DoCodePluginBadgeRefresh = { readonly workspaceId: string; readonly pluginId: string };

let counts: Readonly<Record<string, number>> = {};
const countListeners = new Set<() => void>();
const subscribeCounts = (listener: () => void) => {
  countListeners.add(listener);
  return () => countListeners.delete(listener);
};
const asking = new Map<string, Promise<void>>();

/**
 * Ask one count. One already on its way is waited for rather than asked twice, unless the
 * plugin said its count moved (`fresh`): that one may have been answered before the move, so
 * it is asked again once the first is in.
 */
function askCount(page: DoCodePluginPage, fresh = false): Promise<void> {
  const key = doCodePluginBadgeKey(page);
  if (key === null || page.badge === undefined) return Promise.resolve();
  const already = asking.get(key);
  if (already !== undefined) return fresh ? already.then(() => askCount(page)) : already;
  const asked = fetch(
    `/api/v1/installed/${encodeURIComponent(page.pluginId)}/queries/${encodeURIComponent(page.badge)}`,
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: page.workspaceId }),
    },
  )
    .then(async (response) => {
      if (!response.ok) return;
      const body = (await response.json().catch(() => null)) as { result?: unknown } | null;
      const count = railBadgeCount(body?.result);
      // A plugin that answers something else has no count drawn rather than an old one.
      if (counts[key] === (count ?? undefined)) return;
      const next = { ...counts };
      if (count === null) delete next[key];
      else next[key] = count;
      counts = next;
      for (const listener of countListeners) listener();
    })
    .catch(() => undefined)
    .finally(() => asking.delete(key));
  asking.set(key, asked);
  return asked;
}

/** Ask the counts of these entries again: all of them, or those of one plugin. */
export function refreshDoCodePluginBadges(
  pages: ReadonlyArray<DoCodePluginPage>,
  only?: DoCodePluginBadgeRefresh,
): Promise<void> {
  const seen = new Set<string>();
  const waits: Promise<void>[] = [];
  for (const page of pages) {
    const key = doCodePluginBadgeKey(page);
    if (key === null || seen.has(key)) continue;
    if (only !== undefined && (page.workspaceId !== only.workspaceId || page.pluginId !== only.pluginId)) {
      continue;
    }
    seen.add(key);
    waits.push(askCount(page, only !== undefined));
  }
  return Promise.all(waits).then(() => undefined);
}

/** The rail's counts as last answered, asking nothing (`useDoCodePluginBadges` asks). */
export function useKnownDoCodePluginBadges(): Readonly<Record<string, number>> {
  return useSyncExternalStore(subscribeCounts, () => counts);
}

/**
 * The rail's counts, by `doCodePluginBadgeKey`, asked for the entries given whenever `signal`
 * moves (the rail gives the page it is on), the window is looked at again, or a plugin's page
 * asks (`badge.refresh`).
 */
export function useDoCodePluginBadges(
  pages: ReadonlyArray<DoCodePluginPage> | undefined,
  signal = "",
): Readonly<Record<string, number>> {
  const known = useSyncExternalStore(subscribeCounts, () => counts);
  const latest = useRef(pages);
  useEffect(() => {
    latest.current = pages;
  });
  const badged = (pages ?? [])
    .map(doCodePluginBadgeKey)
    .filter((key) => key !== null)
    .join("|");
  useEffect(() => {
    if (badged === "") return;
    void refreshDoCodePluginBadges(latest.current ?? []);
  }, [badged, signal]);
  useEffect(() => {
    // A plugin that published beside its workspace may have moved its count.
    const stop = onPluginPublished(({ workspaceId, pluginId }) => {
      void refreshDoCodePluginBadges(latest.current ?? [], { workspaceId, pluginId });
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshDoCodePluginBadges(latest.current ?? []);
    };
    const onAsked = (event: Event) => {
      const detail = (event as CustomEvent<DoCodePluginBadgeRefresh>).detail;
      void refreshDoCodePluginBadges(latest.current ?? [], detail);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(DO_CODE_PLUGIN_BADGE_REFRESH, onAsked);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(DO_CODE_PLUGIN_BADGE_REFRESH, onAsked);
    };
  }, []);
  return known;
}
