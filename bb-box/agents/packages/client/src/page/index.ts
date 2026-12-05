// The page: who is signed in, and every store the web app reads for them (their rows, the
// threads it follows, panels, settings, search, pages, uploads, the composer's commands), made
// once per person for the life of the page. The page's connection (`@bb-box/agents-client`'s
// connection) holds what the page follows for the person through `hold`. The page reaches Do
// Code's backend as the person through its host: in bb box's frame, the platform's calls and
// topics (`frameHost`, frame.ts). Nothing is kept in the browser: a frame has no storage of
// its own, and what the page holds lives for the life of the frame.
import { createPanels, type Panels } from "../panels/index.ts";
import { createAppSettings, type AppSettingsStore } from "../appSettings.ts";
import { createThreadRows, type ThreadRows } from "../threadRows.ts";
import { createThreadSearch, type ThreadSearch } from "../search.ts";
import {
  createPullRequestLinks,
  type PullRequestLinks,
} from "../pullRequestLinks.ts";
import { createPages, type Pages } from "../pages.ts";
import { createUploads, type Uploads } from "../uploads.ts";
import { CallError, GivenUp, runCall, Unreached } from "./calls.ts";
import { createSession, type Session, type SessionOptions } from "./session.ts";
import type { Viewer } from "./viewer.ts";
import { followMemberByTopic, threadEventsByTopic } from "./topics.ts";
import { shareFollow } from "./sharedFollow.ts";
import { createThreads, type Threads } from "../thread.ts";
import type { ThreadViews } from "./threadViews.ts";
import type { MemberEvent } from "@bb-box/agents-protocol";
import type { ThreadCommands } from "./threadCommands.ts";
export type {
  LaunchInput,
  SendInput,
  SentAttachment,
  ThreadCommands,
  ThreadInput,
} from "./threadCommands.ts";
import type { CallOptions, PageHost, SessionUser } from "./host.ts";
export type {
  CallOptions,
  PageHost,
  SessionUser,
  TopicHandlers,
} from "./host.ts";
export { AGENTS_API, frameHost, NOT_AVAILABLE_YET } from "./frame.ts";
export {
  CallError,
  GivenUp,
  isNotServed,
  NotServed,
  Unreached,
} from "./calls.ts";
export type { Viewer } from "./viewer.ts";

/**
 * What watches the page's connection take hold of what it follows and let go of it: the page's
 * tests put theirs in `__agentsConnectionTaps`.
 */
type ConnectionTap = (what: "opened" | "closed") => void;
const connectionTapOf = (): ConnectionTap | undefined => {
  const taps = (globalThis as { __agentsConnectionTaps?: ConnectionTap[] })
    .__agentsConnectionTaps;
  if (taps === undefined || taps.length === 0) return undefined;
  return (what) => {
    for (const tap of taps) tap(what);
  };
};

export type Page = {
  /** Who is signed in: the member the platform opened the frame for. */
  signedIn(): Promise<SessionUser | undefined>;
  /**
   * An operation of Agents' API, by name, as the person: for the parts of the web app that
   * call one by themselves (settings pages, panels). Rejects as `PageHost.call` does.
   */
  call(op: string, input: unknown, options?: CallOptions): Promise<unknown>;
  /**
   * Whether Agents' backend serves `op` here (`PageHost.serves`): what the web app offers a
   * person is what is served, so an action whose operation is not is not drawn.
   */
  serves(op: string): boolean;
  /** Whether Agents' backend is installed here (`PageHost.installed`). */
  readonly installed: boolean;
  /**
   * Hear the member's events as the person's tab does (the member's topic, shared with the
   * rows): resolves with what stops it, or undefined where it could not be followed.
   */
  followMember(handlers: {
    event(event: MemberEvent): void;
    closed(): void;
  }): Promise<(() => void) | undefined>;
  /**
   * Follow the person's computers in Machines (`PageHost.followComputers`): resolves with what
   * stops it, or undefined where Machines is not there to follow. Rejects where the platform
   * refused it, or could not be reached, for now.
   */
  followComputers(handlers: {
    changed(machine: string): void;
    gone(): void;
  }): Promise<(() => void) | undefined>;
  /**
   * One try of the page's connection (`@bb-box/agents-client`'s connection): Agents' backend must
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
   * Told when the backend is back after it was away: the platform runs it again, and the frame's
   * link to the platform is up. The page's connection tries again at once.
   */
  onBack(listener: () => void): () => void;
  /**
   * Told when the person may no longer read a thread the page had (its topic ended with
   * Forbidden, or it was refused as gone or not theirs). What the client held of it (its state,
   * its past, its row) is gone already; the web app drops what it holds itself (the thread's
   * draft). Not told when the backend could not be reached.
   */
  onLost(listener: (threadId: string) => void): () => void;
  /**
   * The signed-in person's threads as the page keeps them (`@bb-box/agents-client`'s rows): the
   * sidebar's, and the hub's for every thread it follows. Undefined when nobody is signed in.
   * A page that cannot reach the gateway is answered as whoever was signed in last.
   */
  threadRows(): Promise<ThreadRows | undefined>;
  /**
   * The signed-in person's panels of their threads (`@bb-box/agents-client`'s panels: terminals,
   * files, repositories), told by the hub what its threads hold and what happens in them.
   * Undefined when nobody is signed in.
   */
  panels(): Promise<Panels | undefined>;
  /**
   * The signed-in person's settings and the deployment's models (`@bb-box/agents-client`'s
   * `createAppSettings`), one store for the life of the page. Undefined when nobody is signed in.
   */
  appSettings(): Promise<AppSettingsStore | undefined>;
  /**
   * The signed-in person's search of what was said in their threads (`@bb-box/agents-client`'s
   * `createThreadSearch`: `history.search`, matched to their rows). Undefined when nobody is.
   */
  threadSearch(): Promise<ThreadSearch | undefined>;
  /**
   * The signed-in person's linking and unlinking of pull requests on their threads
   * (`@bb-box/agents-client`'s `createPullRequestLinks`), over their rows. Undefined when nobody is.
   */
  pullRequestLinks(): Promise<PullRequestLinks | undefined>;
  /**
   * The signed-in person's links to what the page shows of their threads: pictures, files,
   * visuals, media and uploads (`@bb-box/agents-client`'s `createPages`: `pages.link`). Undefined when
   * nobody is signed in.
   */
  pages(): Promise<Pages | undefined>;
  /**
   * The signed-in person's uploads of files they attach to a draft (`@bb-box/agents-client`'s
   * `createUploads`: `uploads.place`, `uploads.delete`). Undefined when nobody is signed in.
   */
  uploads(): Promise<Uploads | undefined>;
  /**
   * The signed-in person's threads as the page's timeline draws them: each thread the page has
   * open, followed on its socket (`@bb-box/agents-client`'s `createThreads`), as the app's views
   * read it (threadViews.ts). Undefined when nobody is signed in.
   */
  threadViews(): Promise<ThreadViews | undefined>;
  /**
   * The signed-in person's composer commands (threadCommands.ts): sending, starting a thread,
   * and its queue, on the gateway's `threads.*` operations. Undefined when nobody is signed in.
   */
  threadCommands(): Promise<ThreadCommands | undefined>;
};

/**
 * What waits to be sent while the backend is away: the page's reads, and its own notes of what
 * the person saw (`threads.markRead`, `threads.visit`), which lose nothing by waiting. Anything
 * else is something the person did (send, start, stop, answer, change a setting): it is sent at
 * once: held, it would keep the person waiting, and every place that makes one would need a way
 * to call it off. Sent to a backend that is away, the platform answers 502, which the browser prints
 * in its console; `threads.create` and `threads.send` are then sent again with the same request
 * id until the backend takes them (`runCall`), and the others say why they failed.
 */
const WAITS_WHILE_AWAY = new Set([
  "approvals.rules",
  "commands.list",
  "commands.output",
  "history.search",
  "machines.current",
  "machines.list",
  "machines.listDir",
  "machines.readFile",
  "machines.search",
  "machines.terminalList",
  "machines.terminalRead",
  "models.list",
  "pages.link",
  "resources.list",
  "resources.owned",
  "threads.access",
  "threads.flight",
  "threads.get",
  "threads.history",
  "threads.list",
  "threads.markRead",
  "threads.state",
  "threads.visit",
  "tools.list",
  "tools.thread",
  "uploads.about",
  "uploads.read",
  "users.appSettings",
  "users.current",
  "users.kept",
  "server.settings",
]);

/** Make the page. */
export function createPage(
  given: PageHost,
  options: SessionOptions = {},
): Page & { session: Session } {
  const dropped = new Set<() => void>();
  const lostListeners = new Set<(threadId: string) => void>();
  /** The page lost the backend: its connection says so, and tries again. */
  const drop = () => {
    for (const listener of [...dropped]) listener();
  };
  /**
   * The backend is away: the platform said it stopped (`onBackend`), or the frame's link to the
   * platform is down. Asking a backend that is away is a failed request in the browser's console,
   * so the page's reads (`WAITS_WHILE_AWAY`) wait until it is back: the platform says it is
   * running again, or the link is open again. A read that waits is given up, and never sent, when
   * what made it lets go (its `signal`) or the person leaves the thread it is about. A call that
   * did not reach the backend otherwise drops the page's connection, which tries again, but is
   * not taken for away: only the platform's word, or the link, says when it is back.
   */
  let away: { heard: Promise<void>; back: () => void } | undefined;
  const backListeners = new Set<() => void>();
  const goneAway = () => {
    if (away === undefined) {
      let back = () => {};
      const heard = new Promise<void>((resolve) => (back = resolve));
      away = { heard, back };
    }
    drop();
  };
  /** The platform runs the backend again and the link is up: what waited goes, and the page connects. */
  let linkUp = true;
  let running = true;
  const maybeBack = () => {
    if (!linkUp || !running || away === undefined) return;
    const was = away;
    away = undefined;
    was.back();
    for (const listener of [...backListeners]) listener();
  };
  /** While away, a read waits until the backend is back. Rejects with `GivenUp` when `signal` is aborted or the thread it is about is left first. */
  const whenBack = async (
    op: string,
    input: unknown,
    signal: AbortSignal | undefined,
  ) => {
    if (signal?.aborted) throw new GivenUp(op);
    if (away === undefined || !WAITS_WHILE_AWAY.has(op)) return;
    const waited = away.heard;
    const threadId = (input as { threadId?: unknown } | null | undefined)
      ?.threadId;
    await new Promise<void>((resolve, reject) => {
      const giveUp = () => {
        settle();
        reject(new GivenUp(op));
      };
      signal?.addEventListener("abort", giveUp, { once: true });
      const stopWatching =
        typeof threadId === "string"
          ? threadsKept?.threads.whenLeft(threadId, giveUp)
          : undefined;
      let settled = false;
      void waited.then(done);
      function settle() {
        if (settled) return false;
        settled = true;
        signal?.removeEventListener("abort", giveUp);
        stopWatching?.();
        return true;
      }
      function done() {
        if (settle()) resolve();
      }
    });
  };
  const host: PageHost = {
    ...given,
    call: async (op, input, callOptions) => {
      await whenBack(op, input, callOptions?.signal);
      return given.call(op, input, callOptions);
    },
  };
  // The frame's link to the platform (its event connection): while it reconnects the backend is
  // away to the page (its subscriptions resume by themselves, or are read again), and the page's
  // connection is down.
  host.onState?.((state) => {
    if (state === "reconnecting") {
      linkUp = false;
      goneAway();
    } else if (state === "live") {
      linkUp = true;
      maybeBack();
    }
  });
  // The platform's word on the backend: stopped, then running again. Back as a new start, its
  // topics' subscriptions are told events were missed (`gone`), and what follows them reads again.
  host.onBackend?.((state) => {
    if (state === "stopped") {
      running = false;
      goneAway();
    } else {
      running = true;
      maybeBack();
    }
  });
  /** Not reached, for a try of the page's connection made while the backend is away. */
  const awayNow = () =>
    new Unreached("users.current", "Agents' server cannot be reached.");
  // The rows and the people share the member's topic.
  const follow = shareFollow(followMemberByTopic(host));
  /** The rows of the person signed in: one store for the life of the page. */
  let kept: { userId: string; rows: ThreadRows } | undefined;
  const rowsFor = (first: Viewer): ThreadRows => {
    if (kept?.userId === first.user.id) return kept.rows;
    kept?.rows.close();
    const viewer = first;
    const rows = createThreadRows({
      me: viewer.user.id,
      call: (op, input, callOptions) =>
        runCall(viewer, { op, input }, callOptions),
      statusOf: (error) =>
        error instanceof CallError ? error.status : undefined,
      follow: (handlers) => follow(viewer, handlers),
      unreachable: drop,
      everyThread: true,
      // A thread being deleted is not read ahead (the sidebar's hover).
      deleting: (threadId) => threadsFor(viewer).deleting(threadId),
    });
    kept = { userId: viewer.user.id, rows };
    return rows;
  };
  const threadEvents = threadEventsByTopic(host, { unreachable: drop });
  /** The threads the person signed in has open: one store for the life of the page, as the rows. */
  let threadsKept: { userId: string; threads: Threads } | undefined;
  const threadsFor = (viewer: Viewer): Threads => {
    if (threadsKept?.userId === viewer.user.id) return threadsKept.threads;
    threadsKept?.threads.close();
    const threads = createThreads({
      call: (op, input, callOptions) =>
        runCall(viewer, { op, input }, callOptions),
      statusOf: (error) =>
        error instanceof CallError ? error.status : undefined,
      events: (threadId, signal) => threadEvents(viewer, threadId, signal),
      // The person may no longer read it: its row goes, and what the web app holds of it.
      lost: (threadId) => {
        rowsFor(viewer).lost(threadId);
        for (const listener of [...lostListeners]) listener(threadId);
      },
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
      statusOf: (error) =>
        error instanceof CallError ? error.status : undefined,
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
    const settings = createAppSettings({
      call: (op, input) => runCall(viewer, { op, input }),
    });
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
    unreachable: drop,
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
    serves: (op) => given.serves?.(op) ?? true,
    installed: given.installed ?? true,
    call: (op, input, callOptions) =>
      host.call(op, input, callOptions).catch((error: unknown) => {
        if (error instanceof Unreached) drop();
        throw error;
      }),
    async followMember(handlers) {
      const viewer = await session.viewer();
      return viewer === undefined ? undefined : follow(viewer, handlers);
    },
    followComputers: async (handlers) => given.followComputers?.(handlers),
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
      return createPages({
        call: (op, input) => runCall(viewer, { op, input }),
      });
    },
    async uploads() {
      const viewer = await session.viewer().catch(() => undefined);
      if (viewer === undefined) return undefined;
      return createUploads({
        call: (op, input) => runCall(viewer, { op, input }),
      });
    },
    async hold() {
      if (
        (globalThis as { navigator?: { onLine?: boolean } }).navigator
          ?.onLine === false
      )
        return undefined;
      // Away: the try fails at once, and the connection tries again when the backend is back
      // (`onBack`). Not reached: the try is refused with the reason, which the page shows.
      if (away !== undefined) throw awayNow();
      const viewer = await session.viewer(true);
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
    onBack(listener) {
      backListeners.add(listener);
      return () => void backListeners.delete(listener);
    },
    onLost(listener) {
      lostListeners.add(listener);
      return () => void lostListeners.delete(listener);
    },
  };
}
