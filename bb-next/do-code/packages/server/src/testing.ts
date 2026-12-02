import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { PluginDefinition } from "@do-code/plugin"
import { readSse, type ThreadEvent, type ThreadState } from "@do-code/protocol"
import { reduceThread } from "@do-code/protocol"
import {
  createNodeDeployment,
  type NodeDeployment,
  type NodeDeploymentOptions,
} from "./platform.node.ts"
import type { SessionUser } from "./platform.ts"

/** Header a test names its signed-in person in, where the deployment was told to trust it. */
export const TEST_USER_HEADER = "x-test-user"

export type TestDeployment = NodeDeployment & {
  /** Make a person, as signing up would. */
  person(id: string, name?: string): Promise<SessionUser>
  /** Call the gateway as a person. */
  request(userId: string | null, method: string, path: string, body?: unknown): Promise<Response>
  /** Call the gateway as a person and read the JSON it answers, failing on an error status. */
  api<T>(userId: string, method: string, path: string, body?: unknown): Promise<T>
  /** Follow a thread until `done` says so, and resolve with what a client would then show. */
  follow(
    userId: string,
    threadId: string,
    done: (state: ThreadState) => boolean,
    timeoutMs?: number,
  ): Promise<ThreadState>
}

/** The deployments made here that have not been closed. */
const open = new Set<{ close(): Promise<void> }>()

/**
 * Close every deployment made here that is still open. A suite closes its own; this is for
 * the one it did not get to, because a test or a hook failed first: its timers, its databases
 * and the daemons of its sandboxes would otherwise outlive the run.
 */
export async function closeTestDeployments(): Promise<void> {
  await Promise.all([...open].map((deployment) => deployment.close().catch(() => undefined)))
}

// Under vitest that happens by itself when a test file ends, after the file's own hooks.
if (process.env.VITEST !== undefined) {
  const { afterAll } = await import("vitest")
  try {
    afterAll(closeTestDeployments)
  } catch {
    // Loaded where no test file is being collected: there is nothing to hook to.
  }
}

/**
 * A deployment on Node in a temporary directory, with the echo model and a sign-in that takes
 * a header's word for who is asking. For tests of the server and of plugins. It is closed when
 * the test file that made it ends, if the file has not closed it by then.
 */
export async function createTestDeployment(
  options: {
    plugins?: readonly PluginDefinition[]
    env?: Record<string, string | undefined>
    dataDir?: string
    /**
     * Unload every idle thread and workspace before each request, so that nothing can lean on
     * what an actor happened to keep in memory. Default: on when `DOCODE_TEST_EVICT` is `1`.
     */
    evictBetweenCalls?: boolean
    /** What a thread's actor is given as its host, to watch its wake-ups or fail its store. */
    threadHost?: NodeDeploymentOptions["threadHost"]
    /**
     * Have threads' requests to a model made off their actors, as on Cloudflare. Default: on
     * when `DOCODE_TEST_OFFLOAD` is `1`, so that any suite can be run that way.
     */
    offloadModels?: NodeDeploymentOptions["offloadModels"]
  } = {},
): Promise<TestDeployment> {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), "docode-test-"))
  const people = new Map<string, SessionUser>()
  const deployment = createNodeDeployment({
    dataDir,
    // Everything the deployment keeps, machines that are folders on this computer included,
    // stays in its own temporary directory.
    // The echo model writes a hundred times as fast as it does for a person, so that a turn
    // takes as long as its work. A test that needs a reply to take a while says how fast.
    env: {
      DOCODE_BASE_URL: "http://docode.test",
      DOCODE_DATA_DIR: dataDir,
      DOCODE_ECHO_TOKENS_PER_SECOND: "6000",
      // The echo model pays for a session on a place here, as it needs no sign-in: a test of
      // who pays turns it off, and signs in to stand-in providers instead.
      DOCODE_ECHO_PAYS: "1",
      ...options.env,
    },
    plugins: options.plugins ?? [],
    ...(options.threadHost === undefined ? {} : { threadHost: options.threadHost }),
    ...(options.offloadModels !== undefined
      ? { offloadModels: options.offloadModels }
      : process.env.DOCODE_TEST_OFFLOAD === "1"
        ? { offloadModels: {} }
        : {}),
    authenticate: async (request) => {
      const id = request.headers.get(TEST_USER_HEADER)
      return id === null ? undefined : people.get(id)
    },
    onReport: (error) => console.error("[test deployment]", error),
  })
  // The part of Better Auth's tables that the server reads, which a real sign-up would have made.
  const db = deployment.platform.db
  await db.run(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await db.run("CREATE TABLE IF NOT EXISTS account (accountId TEXT, providerId TEXT, userId TEXT)")
  const evicting = options.evictBetweenCalls ?? process.env.DOCODE_TEST_EVICT === "1"
  const request: TestDeployment["request"] = async (userId, method, path, body) => {
    if (evicting) await deployment.evict()
    return deployment.fetch(
      new Request(`http://docode.test${path}`, {
        method,
        headers: {
          ...(userId === null ? {} : { [TEST_USER_HEADER]: userId }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  }
  // Closed once, however many times it is asked: by the suite, and by the hook above.
  let closing: Promise<void> | undefined
  const tracked = {
    close: () =>
      (closing ??= deployment.close().finally(() => {
        open.delete(tracked)
      })),
  }
  open.add(tracked)
  return {
    ...deployment,
    close: tracked.close,
    request,
    async person(id, name = id[0]!.toUpperCase() + id.slice(1)) {
      const user: SessionUser = { id, name, email: `${id}@example.com`, emailVerified: true }
      people.set(id, user)
      await db.run(
        "INSERT OR REPLACE INTO user (id, name, email, emailVerified) VALUES (?, ?, ?, 1)",
        id,
        name,
        user.email,
      )
      return user
    },
    async api<T>(userId: string, method: string, path: string, body?: unknown) {
      const response = await request(userId, method, path, body)
      if (!response.ok) {
        throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`)
      }
      return (response.status === 204 ? null : await response.json()) as T
    },
    async follow(userId, threadId, done, timeoutMs = 15_000) {
      const controller = new AbortController()
      const response = await deployment.fetch(
        new Request(`http://docode.test/api/v1/threads/${threadId}/events`, {
          headers: { [TEST_USER_HEADER]: userId },
          signal: controller.signal,
        }),
      )
      if (!response.ok || response.body === null) {
        throw new Error(`The thread's events answered ${response.status}`)
      }
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let state: ThreadState | undefined
      try {
        for await (const event of readSse<ThreadEvent>(response.body)) {
          state = reduceThread(state, event)
          if (state !== undefined && done(state)) return state
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error
      } finally {
        clearTimeout(timer)
        controller.abort()
      }
      throw new Error(
        `The thread did not get there in ${timeoutMs} ms. Last seen: ${JSON.stringify(state)?.slice(0, 2000)}`,
      )
    },
  }
}
