// The page: who is signed in, and every store the web app reads for them (their rows, the
// threads it follows, panels, settings, search, pages, uploads, the composer's commands), made
// once per person for the life of the page. The page's connection (`@do-code/client`'s
// connection) holds what the page follows for the person through `hold`. The page reaches Do
// Code's backend as the person through its host: in bb next's frame, the platform's calls and
// topics (`frameHost`, frame.ts). Nothing is kept in the browser: a frame has no storage of
// its own, and what the page holds lives for the life of the frame.
import { createPanels, type Panels } from "../panels/index.ts";
import { createAppSettings, type AppSettingsStore } from "../appSettings.ts";
import { createThreadRows, type ThreadRows } from "../threadRows.ts";
import { createThreadSearch, type ThreadSearch } from "../search.ts";
import { createPullRequestLinks, type PullRequestLinks } from "../pullRequestLinks.ts";
import { createPages, type Pages } from "../pages.ts";
import { createUploads, type Uploads } from "../uploads.ts";
import { CallError, runCall, Unreached } from "./calls.ts";
import { createSession, type Session, type SessionOptions } from "./session.ts";
import type { Viewer } from "./viewer.ts";
import { followWorkspaceByTopic, threadEventsByTopic } from "./topics.ts";
import { shareFollow } from "./sharedFollow.ts";
import { createThreads, type Threads } from "../thread.ts";
import type { ThreadViews } from "./threadViews.ts";
import type { WorkspaceEvent } from "@do-code/protocol";
import type { ThreadCommands } from "./threadCommands.ts";
export type {
  LaunchInput,
  SendInput,
  SentAttachment,
  ThreadCommands,
  ThreadInput,
} from "./threadCommands.ts";
import type { PageHost, SessionUser } from "./host.ts";
export type { PageHost, SessionUser, TopicHandlers } from "./host.ts";
export { DO_CODE_API, frameHost, NOT_AVAILABLE_YET } from "./frame.ts";
export { CallError, Unreached } from "./calls.ts";
export type { Viewer } from "./viewer.ts";

/**
 * What watches the page's connection take hold of what it follows and let go of it: the page's
 * tests put theirs in `__doCodeConnectionTaps`.
 */
type ConnectionTap = (what: "opened" | "closed") => void;
const connectionTapOf = (): ConnectionTap | undefined => {
  const taps = (globalThis as { __doCodeConnectionTaps?: ConnectionTap[] }).__doCodeConnectionTaps;
  if (taps === undefined || taps.length === 0) return undefined;
  return (what) => {
    for (const tap of taps) tap(what);
  };
};

export type Page = {
  /** Who is signed in: the member the platform opened the frame for. */
  signedIn(): Promise<SessionUser | undefined>;
  /**
   * The workspace the frame was opened in, where every thread the page starts lives (home.ts),
   * and what the platform calls it.
   */
  readonly workspace: { id: string; name: string | undefined };
  /**
   * An operation of Do Code's API, by name, as the person: for the parts of the web app that
   * call one by themselves (settings pages, panels). Rejects as `PageHost.call` does.
   */
  call(op: string, input: unknown): Promise<unknown>;
  /**
   * Hear the workspace as the person's tab does (the member's topic, shared with the rows):
   * resolves with what stops it, or undefined where it could not be followed.
   */
  followWorkspace(
    workspaceId: string,
    handlers: { event(event: WorkspaceEvent): void; closed(): void },
  ): Promise<(() => void) | undefined>;
  /**
   * One try of the page's connection (`@do-code/client`'s connection): Do Code's backend must
   * answer, and what the page follows for the person is held until the returned function is
   * called. Undefined when the browser is offline or the backend was not reached.
   */
  hold(): Promise<(() => void) | undefined>;
  /**
   * Told each time the page loses the backend: a call of its own did not reach it, the frame's
   * link to the platform dropped, the browser went offline, or the page is going away. The
   * page's connection is down then.
   */
  onDropped(listener: () => void): () => void;
  /**
   * The signed-in person's threads as the page keeps them (`@do-code/client`'s rows): the
   * sidebar's, and the hub's for every thread it follows. Undefined when nobody is signed in.
   * A page that cannot reach the gateway is answered as whoever was signed in last.
   */
  threadRows(): Promise<ThreadRows | undefined>;
  /**
   * The signed-in person's panels of their threads (`@do-code/client`'s panels: terminals,
   * files, repositories), told by the hub what its threads hold and what happens in them.
   * Undefined when nobody is signed in.
   */
  panels(): Promise<Panels | undefined>;
  /**
   * The signed-in person's settings and the deployment's models (`@do-code/client`'s
   * `createAppSettings`), one store for the life of the page. Undefined when nobody is signed in.
   */
  appSettings(): Promise<AppSettingsStore | undefined>;
  /**
   * The signed-in person's search of what was said in their threads (`@do-code/client`'s
   * `createThreadSearch`: `history.search`, matched to their rows). Undefined when nobody is.
   */
  threadSearch(): Promise<ThreadSearch | undefined>;
  /**
   * The signed-in person's linking and unlinking of pull requests on their threads
   * (`@do-code/client`'s `createPullRequestLinks`), over their rows. Undefined when nobody is.
   */
  pullRequestLinks(): Promise<PullRequestLinks | undefined>;
  /**
   * The signed-in person's links to what the page shows of their threads: pictures, files,
   * visuals, media and uploads (`@do-code/client`'s `createPages`: `pages.link`). Undefined when
   * nobody is signed in.
   */
  pages(): Promise<Pages | undefined>;
  /**
   * The signed-in person's uploads of files they attach to a draft (`@do-code/client`'s
   * `createUploads`: `uploads.place`, `uploads.delete`). Undefined when nobody is signed in.
   */
  uploads(): Promise<Uploads | undefined>;
  /**
   * The signed-in person's threads as the page's timeline draws them: each thread the page has
   * open, followed on its socket (`@do-code/client`'s `createThreads`), as the app's views
   * read it (threadViews.ts). Undefined when nobody is signed in.
   */
  threadViews(): Promise<ThreadViews | undefined>;
  /**
   * The signed-in person's composer commands (threadCommands.ts): sending, starting a thread,
   * configuring it and its queue, on the gateway's `threads.*` operations. Undefined when nobody
   * is signed in.
   */
  threadCommands(): Promise<ThreadCommands | undefined>;
};

/**
 * How long the page's connection waits to hear from a backend that is away before it asks it
 * anyway: within the connection's fifteen seconds for one try.
 */
const AWAY_ASK_AFTER_MS = 12_000;

/** Make the page. */
export function createPage(
  given: PageHost,
  options: SessionOptions = {},
): Page & { session: Session } {
  const dropped = new Set<() => void>();
  /** The page lost the backend: its connection says so, and tries again. */
  const drop = () => {
    for (const listener of [...dropped]) listener();
  };
  /**
   * The backend is away: a call did not reach it, or a thread at work went quiet. Asking a
   * backend that is away is a failed request in the browser's console, and the platform does not
   * tell a frame when it is back, so the page's connection asks nothing until the backend is
   * heard from again (anything it publishes on a topic: a thread's `reread` first, when it
   * starts again), or `AWAY_ASK_AFTER_MS` have gone by.
   */
  let away: { heard: Promise<void>; back: () => void } | undefined;
  const markAway = () => {
    if (away !== undefined) return;
    let back = () => {};
    const heard = new Promise<void>((resolve) => (back = resolve));
    away = { heard, back };
  };
  const goneAway = () => {
    markAway();
    drop();
  };
  const heardFrom = () => {
    const was = away;
    away = undefined;
    was?.back();
  };
  /** While away, wait to hear from the backend first, for at most `AWAY_ASK_AFTER_MS`. */
  const whenBack = async () => {
    if (away === undefined) return;
    const waited = away.heard;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      waited,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, AWAY_ASK_AFTER_MS))),
    ]);
    clearTimeout(timer);
  };
  // Every event on a topic is the backend heard from; a call made while it is away waits for it.
  const host: PageHost = {
    ...given,
    call: async (op, input) => {
      await whenBack();
      return given.call(op, input);
    },
    subscribe: (topic, key, handlers) =>
      given.subscribe(topic, key, {
        ...handlers,
        event: (event) => {
          heardFrom();
          handlers.event(event);
        },
      }),
  };
  // The frame's link to the platform: lost while it reconnects (its subscriptions resume from
  // where they were by themselves, and the page's connection takes hold again).
  host.onState?.((state) => {
    if (state === "reconnecting") drop();
  });
  // The rows and the people share the member's topic.
  const follow = shareFollow(followWorkspaceByTopic(host));
  /** The rows of the person signed in: one store for the life of the page. */
  let kept: { userId: string; rows: ThreadRows } | undefined;
  const rowsFor = (first: Viewer): ThreadRows => {
    if (kept?.userId === first.user.id) return kept.rows;
    kept?.rows.close();
    const viewer = first;
    const rows = createThreadRows({
      me: viewer.user.id,
      call: (op, input, callOptions) => runCall(viewer, { op, input }, callOptions),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      follow: (workspaceId, handlers) => follow(viewer, workspaceId, handlers),
      unreachable: goneAway,
      workspace: viewer.workspace,
    });
    kept = { userId: viewer.user.id, rows };
    return rows;
  };
  const threadEvents = threadEventsByTopic(host, { unreachable: goneAway });
  /** The threads the person signed in has open: one store for the life of the page, as the rows. */
  let threadsKept: { userId: string; threads: Threads } | undefined;
  const threadsFor = (viewer: Viewer): Threads => {
    if (threadsKept?.userId === viewer.user.id) return threadsKept.threads;
    threadsKept?.threads.close();
    const threads = createThreads({
      call: (op, input) => runCall(viewer, { op, input }),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      events: (threadId, signal) => threadEvents(viewer, threadId, signal),
      // The person may no longer read it: their row is read again, which takes it away.
      closed: (threadId) =>
        void rowsFor(viewer)
          .refresh(threadId)
          .catch(() => {}),
    });
    threadsKept = { userId: viewer.user.id, threads };
    return threads;
  };
  /** The panels of the person signed in: one for the life of the page, as the rows. */
  let panelsKept: { userId: string; panels: Panels } | undefined;
  const panelsFor = (viewer: Viewer): Panels => {
    if (panelsKept?.userId === viewer.user.id) return panelsKept.panels;
    const panels = createPanels({
      call: (op, input) => runCall(viewer, { op, input }),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      looks: session.looks,
    });
    panelsKept = { userId: viewer.user.id, panels };
    return panels;
  };
  /** The settings of the person signed in: one for the life of the page, as the rows. */
  let settingsKept: { userId: string; settings: AppSettingsStore } | undefined;
  const settingsFor = (viewer: Viewer): AppSettingsStore => {
    if (settingsKept?.userId === viewer.user.id) return settingsKept.settings;
    settingsKept?.settings.close();
    const settings = createAppSettings({ call: (op, input) => runCall(viewer, { op, input }) });
    settingsKept = { userId: viewer.user.id, settings };
    return settings;
  };
  /** The composer's commands of the person signed in: one for the life of the page, as the rows. */
  let commandsKept: { userId: string; commands: ThreadCommands } | undefined;
  const commandsFor = (viewer: Viewer): ThreadCommands => {
    if (commandsKept?.userId === viewer.user.id) return commandsKept.commands;
    const commands = session.commands(viewer);
    commandsKept = { userId: viewer.user.id, commands };
    return commands;
  };
  const session = createSession(host, {
    unreachable: goneAway,
    rows: rowsFor,
    threads: threadsFor,
    ...options,
  });
  // A browser that goes offline has lost the backend: the page's connection says it is
  // reconnecting, and connects again once the backend answers.
  const page = globalThis as unknown as {
    addEventListener?: (type: string, listener: () => void) => void;
  };
  page.addEventListener?.("offline", drop);
  // A page that goes away lets go of the backend.
  page.addEventListener?.("pagehide", () => {
    // A message sent a moment before the page went may not have left it yet (the hub had not
    // come to it): it is sent now, as it is, to land once by its id.
    commandsKept?.commands.flush();
    kept?.rows.flush();
    drop();
  });
  return {
    session,
    signedIn: async () => (await session.viewer())?.user,
    workspace: { id: host.workspace, name: host.workspaceName },
    call: (op, input) =>
      host.call(op, input).catch((error: unknown) => {
        if (error instanceof Unreached) goneAway();
        throw error;
      }),
    async followWorkspace(workspaceId, handlers) {
      const viewer = await session.viewer();
      return viewer === undefined ? undefined : follow(viewer, workspaceId, handlers);
    },
    async threadRows() {
      const viewer = await session.viewer().catch(() => undefined);
      return viewer === undefined ? undefined : rowsFor(viewer);
    },
    async threadViews() {
      const viewer = await session.viewer().catch(() => undefined);
      return viewer === undefined ? undefined : session.views(viewer);
    },
    async panels() {
      const viewer = await session.viewer().catch(() => undefined);
      return viewer === undefined ? undefined : panelsFor(viewer);
    },
    async appSettings() {
      const viewer = await session.viewer().catch(() => undefined);
      return viewer === undefined ? undefined : settingsFor(viewer);
    },
    async threadSearch() {
      const viewer = await session.viewer().catch(() => undefined);
      if (viewer === undefined) return undefined;
      return createThreadSearch({
        call: (op, input) => runCall(viewer, { op, input }),
        rows: rowsFor(viewer),
      });
    },
    async pullRequestLinks() {
      const viewer = await session.viewer().catch(() => undefined);
      if (viewer === undefined) return undefined;
      return createPullRequestLinks({
        rows: rowsFor(viewer),
        state: (threadId) => threadsFor(viewer).state(threadId),
      });
    },
    async threadCommands() {
      const viewer = await session.viewer().catch(() => undefined);
      return viewer === undefined ? undefined : commandsFor(viewer);
    },
    async pages() {
      const viewer = await session.viewer().catch(() => undefined);
      if (viewer === undefined) return undefined;
      return createPages({ call: (op, input) => runCall(viewer, { op, input }) });
    },
    async uploads() {
      const viewer = await session.viewer().catch(() => undefined);
      if (viewer === undefined) return undefined;
      return createUploads({ call: (op, input) => runCall(viewer, { op, input }) });
    },
    async hold() {
      if ((globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false)
        return undefined;
      // Away: the call below waits to hear from it first, within the connection's time for one
      // try (the host's `call`).
      // Not reached: the try is refused with the reason, which the page shows.
      const viewer = await session.viewer(true).catch((error: unknown) => {
        if (error instanceof Unreached) markAway();
        throw error;
      });
      if (viewer === undefined) return undefined;
      // The hub is kept while the connection is up, and lingers a while after it lets go.
      const release = session.hold(viewer);
      connectionTapOf()?.("opened");
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        release();
        connectionTapOf()?.("closed");
      };
    },
    onDropped(listener) {
      dropped.add(listener);
      return () => void dropped.delete(listener);
    },
  };
}
