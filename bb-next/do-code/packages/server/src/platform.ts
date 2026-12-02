import type { PluginDefinition } from "@do-code/plugin";
import type { ThreadTopicEvent, WorkspaceEvent } from "@do-code/protocol";
import type { Drain } from "./drain.ts";
import type { ActorNamespace, AppDatabase, BlobStore } from "@do-code/runtime";
import type { Config } from "./config.ts";
import type { TheWorkspace } from "./app/teams.ts";
import type { DeploymentModels } from "./models.ts";

/** The daemon as `apps/daemon/build.mjs` built it. */
export type DaemonBundle = {
  /** Changes exactly when the daemon's code does. */
  readonly version: string;
  /** Of `bundle`, in hex, so that a daemon updating itself does not install half a download. */
  readonly sha256: string;
  readonly bundle: string;
};

/** Where what changes is told to the people following it: bb next's topics. */
export type Live = {
  /** One event of a thread, on its `thread` topic; resolves with the position it was given. */
  thread(threadId: string, event: ThreadTopicEvent): Promise<string>;
  /** One event for one member, on their `member` topic. */
  member(userId: string, event: WorkspaceEvent): Promise<void>;
  /**
   * End a member's subscription to a thread's topic, or everyone's (`userId` null): they may no
   * longer read it. Whether they may subscribe again is asked anew each time.
   */
  revoke(threadId: string, userId: string | null, message: string): Promise<void>;
};

/** Everything the server code needs from its runtime (`platform.node.ts`). */
export type Platform = {
  readonly target: "node";
  readonly config: Config;
  /** The deployment's environment, as trusted plugins read their own settings from it. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The workspace, its people and the directory of threads. */
  readonly db: AppDatabase;
  /** The one workspace this server is (bb next's `BB_WORKSPACE`). */
  readonly workspace: TheWorkspace;
  /** One actor per thread, named by the thread's id. */
  readonly threads: ActorNamespace;
  /** One actor per workspace, named by the workspace's id. */
  readonly workspaces: ActorNamespace;
  /**
   * One actor per paired computer, named by the computer's id: it holds the socket of the daemon
   * a person runs on their own machine.
   */
  readonly computers: ActorNamespace;
  /**
   * Files people uploaded for a message they have not sent yet, kept under `<user id>/<upload
   * id>`. A thread takes a message's files into its own blobs when the message is sent.
   */
  readonly uploads: BlobStore;
  /**
   * The daemon this deployment hands out at `/daemon.js`. Undefined when it was not built, and
   * then there is nothing to download.
   */
  readonly daemon?: () => Promise<DaemonBundle | undefined>;
  readonly models: DeploymentModels;
  /** Where a server drains before it stops: threads hold new requests and calls there. */
  readonly drain?: Drain;
  /** The plugins compiled into the deployment, in the order they are loaded. */
  readonly plugins: readonly PluginDefinition[];
  /**
   * What a page under its link (`pages.ts`) is served as: the page an agent or a plugin wrote,
   * with whatever the app that frames it puts in (its theme, its keys). Left out, as it is.
   */
  readonly decoratePage?: (html: string) => string;
  readonly onReport?: (error: unknown) => void;
  /** Where events go. Left out, nobody outside the process hears them (Do Code's own tests). */
  readonly live?: Live;
};
