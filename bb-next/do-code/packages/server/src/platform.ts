import type { PluginDefinition } from "@do-code/plugin"
import type { Drain } from "./drain.ts"
import type { ActorNamespace, AppDatabase, BlobStore } from "@do-code/runtime"
import type { Config } from "./config.ts"
import type { DeploymentModels } from "./models.ts"
import type { ModelOffload } from "./model-offload.ts"

/** The signed-in person of a request. */
export type SessionUser = {
  id: string
  email: string
  name: string
  image?: string | null | undefined
  /** Whether the address is known to be theirs: a social sign-in vouches for it. */
  emailVerified?: boolean | undefined
}

/** The daemon as `apps/daemon/build.mjs` built it. */
export type DaemonBundle = {
  /** Changes exactly when the daemon's code does. */
  readonly version: string
  /** Of `bundle`, in hex, so that a daemon updating itself does not install half a download. */
  readonly sha256: string
  readonly bundle: string
}

/** Everything the server code needs from its runtime. One implementation per target. */
export type Platform = {
  readonly target: "node" | "cloudflare"
  readonly config: Config
  /** The deployment's environment, as trusted plugins read their own settings from it. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Accounts, workspaces, members and the directory of threads. */
  readonly db: AppDatabase
  /** The native handle Better Auth's database adapter takes: a D1 binding or a `DatabaseSync`. */
  readonly authDatabase: unknown
  /**
   * True where one request must not wait on what another started (Cloudflare Workers): each
   * check of who is signed in then uses a Better Auth instance of its own. See `getAuth`.
   */
  readonly authPerRequest?: boolean
  /** One actor per thread, named by the thread's id. */
  readonly threads: ActorNamespace
  /** One actor per workspace, named by the workspace's id. */
  readonly workspaces: ActorNamespace
  /**
   * One actor per paired computer, named by the computer's id: it holds the socket of the daemon
   * a person runs on their own machine.
   */
  readonly computers: ActorNamespace
  /**
   * Files people uploaded for a message they have not sent yet, kept under `<user id>/<upload
   * id>`. A thread takes a message's files into its own blobs when the message is sent.
   */
  readonly uploads: BlobStore
  /**
   * The daemon this deployment hands out at `/daemon.js`. Undefined when it was not built, and
   * then there is nothing to download.
   */
  readonly daemon?: () => Promise<DaemonBundle | undefined>
  readonly models: DeploymentModels
  /**
   * Where threads' requests to a model are made instead of in the thread's own actor
   * (`model-offload.ts`). Left out, a thread makes them itself.
   */
  readonly modelOffload?: ModelOffload
  /** Where a server drains before it stops (Node): threads hold new requests and calls there. */
  readonly drain?: Drain
  /** The plugins compiled into the deployment, in the order they are loaded. */
  readonly plugins: readonly PluginDefinition[]
  /**
   * Who a request is from. Left out, sessions are Better Auth's. A test, or a deployment behind
   * something that has already signed people in, supplies its own.
   */
  readonly authenticate?: (request: Request) => Promise<SessionUser | undefined>
  /**
   * What a page under its link (`pages.ts`) is served as: the page an agent or a plugin wrote,
   * with whatever the app that frames it puts in (its theme, its keys). Left out, as it is.
   */
  readonly decoratePage?: (html: string) => string
  readonly onReport?: (error: unknown) => void
}
