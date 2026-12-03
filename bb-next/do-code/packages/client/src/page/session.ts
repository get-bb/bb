// Who is signed in, as the page knows them, and their hub: the threads the page follows, the
// composer's commands and the answers to requests (hub.ts), reached through the page's host
// (host.ts). `hold` keeps the person's hub while the page's connection is up.
import type { PageHost } from "./host.ts";
import type { PersonHubs, Viewer } from "./viewer.ts";
import { createLooks, type Looks } from "../panels/index.ts";
import { followWorkspaceByTopic, threadEventsByTopic } from "./topics.ts";
import { createPersonHubs, type FollowWorkspace, type ThreadEvents } from "./hub.ts";
import type { ThreadViews } from "./threadViews.ts";
import type { ThreadCommands } from "./threadCommands.ts";
import type { Threads } from "../thread.ts";
import type { ThreadRows } from "../threadRows.ts";
import { createUploads } from "./uploads.ts";

export type SessionOptions = {
  /** The people's hubs. Without them: the deployment's own threads. */
  hubs?: PersonHubs;
  /** How to hear a workspace's events; see `FollowWorkspace`. Without it: the member's topic. */
  followWorkspace?: FollowWorkspace;
  /** How to follow a thread; see `ThreadEvents`. Without it: the thread's topic. */
  threadEvents?: ThreadEvents;
  /** How long the person's hub outlives the page's connection (a test's: none). Default a minute. */
  lingerMs?: number;
  /** Told when the backend was not reached for the person's list; see `PersonHubsOptions`. */
  unreachable?: () => void;
  /** The person's rows as the page keeps them for its sidebar; see `PersonHubsOptions.rows`. */
  rows?: (viewer: Viewer) => ThreadRows;
  /** The threads the page follows for its timeline; see `PersonHubsOptions.threads`. */
  threads?: (viewer: Viewer) => Threads;
};

export type Session = {
  /**
   * Who is signed in: the member the platform opened the frame for, known from its `init`. With
   * `fresh`, Do Code's backend must answer for them first (the page's connection asks that of
   * each try): it rejects when the backend cannot be reached.
   */
  viewer(fresh?: boolean): Promise<Viewer | undefined>;
  /**
   * Keep what the page keeps for this person (their hub) while its connection is up; what is
   * returned lets go of it (`@do-code/client`'s connection).
   */
  hold(viewer: Viewer): () => void;
  /**
   * What the threads it follows hold and say happened, for the page's panels: the open thread's
   * resources, and when its repository may have changed (`@do-code/client`'s panels).
   */
  readonly looks: Looks;
  /** The person's threads as the page's timeline draws them (threadViews.ts). */
  views(viewer: Viewer): ThreadViews;
  /** The composer's commands, as this person (threadCommands.ts). */
  commands(viewer: Viewer): ThreadCommands;
};

/**
 * What the page's connection asks of the backend on each try, to know it answers: the inbox, as
 * the sidebar reads it. Cheap, and the first thing the page reads anyway.
 */
const ANSWERS = { op: "threads.list", input: { scope: "inbox", archived: false } } as const;

export function createSession(host: PageHost, options: SessionOptions = {}): Session {
  const looks = createLooks();
  const uploads = createUploads();
  const followWorkspace = options.followWorkspace ?? followWorkspaceByTopic(host);
  const threadEvents = options.threadEvents ?? threadEventsByTopic(host);
  const hubs =
    options.hubs ??
    createPersonHubs({
      looks,
      uploads,
      followWorkspace,
      threadEvents,
      ...(options.lingerMs === undefined ? {} : { lingerMs: options.lingerMs }),
      ...(options.unreachable === undefined ? {} : { unreachable: options.unreachable }),
      ...(options.rows === undefined ? {} : { rows: options.rows }),
      ...(options.threads === undefined ? {} : { threads: options.threads }),
    });
  const found: Viewer = {
    user: host.me,
    workspace: host.workspace,
    call: (op, input, callOptions) => host.call(op, input, callOptions),
  };
  const viewer = async (fresh = false): Promise<Viewer | undefined> => {
    if (fresh) await found.call(ANSWERS.op, ANSWERS.input);
    return found;
  };

  return {
    looks,
    views: (viewer) => hubs.views(viewer),
    commands: (viewer) => hubs.commands(viewer),
    viewer,
    hold: (viewer) => hubs.hold?.(viewer) ?? (() => {}),
  };
}
