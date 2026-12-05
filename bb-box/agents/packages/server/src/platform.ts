import type { PluginDefinition } from "@bb-box/agents-plugin";
import type { MemberEvent, ThreadTopicItem } from "@bb-box/agents-protocol";
import type { Drain } from "./drain.ts";
import type {
  ActorNamespace,
  AppDatabase,
  BlobStore,
} from "@bb-box/agents-runtime";
import type { Config } from "./config.ts";
import type { DeploymentModels } from "./models.ts";

/** Where what changes is told to the people following it: bb box's topics. */
export type Live = {
  /** One item of a thread, on its `thread` topic; resolves once the platform has taken it. */
  thread(threadId: string, item: ThreadTopicItem): Promise<unknown>;
  /** One event for one member, on their `member` topic. */
  member(userId: string, event: MemberEvent): Promise<void>;
  /**
   * End a member's subscription to a thread's topic, or everyone's (`userId` null): they may no
   * longer read it. Whether they may subscribe again is asked anew each time.
   */
  revoke(
    threadId: string,
    userId: string | null,
    message: string,
  ): Promise<void>;
};

/** Everything the server code needs from its runtime (`platform.node.ts`). */
export type Platform = {
  readonly target: "node";
  readonly config: Config;
  /** The deployment's environment, as trusted plugins read their own settings from it. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The people and the directory of threads. */
  readonly db: AppDatabase;
  /** One actor per thread, named by the thread's id. */
  readonly threads: ActorNamespace;
  /** The stores (`store/ids.ts`): the server's, and each person's own. */
  readonly stores: ActorNamespace;
  /**
   * Files people uploaded for a message they have not sent yet, kept under `<user id>/<upload
   * id>`. A thread takes a message's files into its own blobs when the message is sent.
   */
  readonly uploads: BlobStore;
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
  /** Where events go. Left out, nobody outside the process hears them (Agents' own tests). */
  readonly live?: Live;
};
