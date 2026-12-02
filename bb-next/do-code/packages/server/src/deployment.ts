import { AsyncLocalStorage } from "node:async_hooks"
import {
  API_PREFIX,
  audit,
  channels as channelsContract,
  type AuditRecord,
  type Caller,
  createDoorTable,
  doorInput,
  doorResponse,
  DOOR_HEADER,
  APP_PLUGIN_HEADER,
  type Door,
  errorResponse,
  fail,
  models,
  type Op,
  OpError,
  threadNeed,
  OPS_PREFIX,
  pages as pagesContract,
  plugins as pluginsContract,
  SYSTEM_CALLER,
  threads,
  timeline,
  push,
  uploads as uploadsContract,
  users,
  workspaces,
} from "@do-code/plugin"
import {
  BodyTooLarge,
  CONNECT_PATH,
  declaredTooLarge,
  personalWorkspaceId,
  readLimited,
} from "@do-code/protocol"
import type { Actor, ActorHost } from "@do-code/runtime"
import { migrateAppDatabase } from "./app/schema.ts"
import { PICTURE_PATH, readPicture } from "./app/pictures.ts"
import {
  agentRefusal,
  peopleOfWorkspace,
  readersOfThread,
  roleIn,
  threadAccess,
  threadRefusal,
} from "./app/teams.ts"
import { accessEnded } from "./gateway/streams.ts"
import { ACCOUNT_PATH, authMethods, getAuth, getUser } from "./auth.ts"
import { listWorkspaces } from "./app/teams.ts"
import { createOAuth, MCP_PATH } from "./mcp/oauth.ts"
import { serveMcp } from "./mcp/server.ts"
import { APP_ORIGIN_HEADER, CALLER_HEADER, encodeCaller, readCaller } from "./caller.ts"
import { implementCore } from "./gateway/core.ts"
import { threadDirectory } from "./gateway/directory.ts"
import type { Platform, SessionUser } from "./platform.ts"
import { createRealm, type RealmHost, realmLog } from "./realm.ts"
import { serveMachineDoor } from "./machine-doors.ts"
import { deploymentPageReads, implementPages, linkSecret, servePage } from "./pages.ts"
import { implementUploads, receiveUpload } from "./uploads.ts"
import {
  openPreviewSocket,
  PREVIEW_USE_EVERY_MS,
  type PreviewDeps,
  type PreviewSocket,
  previewAddress,
  previewStore,
  seldom,
  servePreview,
  VIA_PREVIEW_HEADER,
} from "./previews.ts"
import { callActor, tell } from "./rpc.ts"
import { type AppCalls, createThreadActor } from "./thread/actor.ts"
import { idleTokensOf } from "./thread/idle-compaction.ts"
import { createWorkspaceActor } from "./workspace/actor.ts"

/** A message can carry a few scaled-down pictures with its words. */
const MAX_BODY_BYTES = 3 * 1024 * 1024
/** The app's own part taking this long to start in an isolate is said in the log. */
const SLOW_START_MS = 50

/**
 * What trusted plugins read their settings from. The auth secret is there even where it was
 * made on first start and not set by hand: what a plugin keeps sealed is sealed under it.
 */
const envFor = (platform: Platform): Readonly<Record<string, string | undefined>> => ({
  ...platform.env,
  DOCODE_AUTH_SECRET: platform.env.DOCODE_AUTH_SECRET ?? platform.config.authSecret,
})

const CORE_CONTRACTS = [
  workspaces,
  channelsContract,
  threads,
  models,
  users,
  push,
  audit,
  pluginsContract,
  timeline,
  pagesContract,
  uploadsContract,
]

const json = (value: unknown, status = 200) => Response.json(value, { status })
const refuse = (status: number, error: string, code: string) => json({ error, code }, status)

/** `GET`: who the request's session is, `{ user: { id, name, email, image } | null }`. */
const SESSION_USER_PATH = "/api/v1/session"

/** Where a member's browser connects to hear what changes in a workspace. */
const SOCKET_PATH = /^\/api\/v1\/workspaces\/([^/]+)\/socket$/
const EVENTS_PATH = /^\/api\/v1\/threads\/([^/]+)\/events$/
/** The same events over a WebSocket, one a frame: for a follower that should not hold the thread's actor in memory. */
const THREAD_SOCKET_PATH = /^\/api\/v1\/threads\/([^/]+)\/socket$/
export { CONNECT_PATH }
/**
 * What the daemon asks before it has a token, and so before anyone could be signed in on that
 * computer. Each is answered by an operation of the plugin that owns paired computers, called
 * as nobody: the pairing's own secrets are what guards them.
 */
const DAEMON_CALLS: Readonly<Record<string, string>> = {
  "/api/computers/pair/start": "machines.pairStart",
  "/api/computers/pair/poll": "machines.pairPoll",
  "/api/computers/enroll": "machines.enroll",
}
const DAEMON_AUTH = "machines.daemonAuth"
/** The daemon asks without a session, so the call is the deployment's own. */
const AS_DAEMON: Caller = { ...SYSTEM_CALLER, door: "http", via: ["daemon"] }
/**
 * How a program that is not the app signs in: `Authorization: Bearer docode_...`, an API token.
 * Tokens are a plugin's (the `tokens` contract), found by name as the daemon's operations are:
 * in a deployment without that plugin a bearer token is simply refused.
 */
const TOKEN_PREFIX = "docode_"
const TOKEN_RESOLVE = "tokens.resolve"
const TOKEN_CONTRACT = "tokens."
/**
 * An agent signed in through the MCP server's OAuth holds a token of the mcp plugin's, which
 * acts as an API token does.
 */
const MCP_TOKEN_PREFIX = "docode_mcp_"
const MCP_RESOLVE = "mcp.resolve"
const MCP_CONTRACT = "mcp."
/** Where an installed plugin's routes are called from outside: workspace, plugin, route. */
const HOOK_PATH = /^\/api\/v1\/hooks\/([^/]+)\/([^/]+)\/([^/]+)$/
const MAX_HOOK_BYTES = 1024 * 1024
/** Whoever calls a plugin's route: nobody we know. The op is internal, so only this can call it. */
const AS_OUTSIDE: Caller = { ...SYSTEM_CALLER, door: "http", via: ["hook"] }
/** Headers a plugin's route is not shown: ours, and the proxy's. */
const HOOK_HEADERS_KEPT_BACK =
  /^(cookie|authorization|proxy-authorization|host|connection|x-forwarded-.*|forwarded|cf-.*|x-real-ip)$/
/** Headers a plugin's route may answer with. It can never set a cookie or send anyone elsewhere. */
const HOOK_HEADERS_SENT = new Set(["content-type", "content-language", "retry-after"])
const AS_GATEWAY: Caller = { ...SYSTEM_CALLER, door: "http", via: ["gateway"] }
type ResolvedToken = {
  tokenId: string
  userId: string
  workspaceId: string
  scope: string
  /** An MCP sign-in's: `read-only` or `full-access`. */
  access?: string
}

/**
 * One deployment: the gateway, and the factories of its actors. Built from a platform, which is
 * what a runtime provides; everything else is the same code on Node and on Cloudflare.
 */
export type Deployment = {
  readonly platform: Platform
  /** The gateway: authenticates, decides access, and carries each call to where it runs. */
  fetch(request: Request): Promise<Response>
  /**
   * Resolves once the gateway's work that no call is waiting for is done: what listeners
   * started on an event, as deleting a thread's sandboxes at their provider once the thread is
   * gone. A Worker is stopped when it has answered unless it is told to wait for this.
   */
  settled(): Promise<void>
  threadActor(host: ActorHost): Actor
  workspaceActor(host: ActorHost): Actor
  /**
   * Check a request to join a workspace's socket, and resolve with the request to hand its
   * actor: the same one, saying who is asking. Undefined when it is not a member's.
   */
  admitToWorkspace(request: Request): Promise<{ workspaceId: string; request: Request } | undefined>
  /**
   * The same for a socket that follows a thread: the person signed in, from one of the app's
   * own pages, who may read it. Undefined when the thread is not theirs to read.
   */
  admitToThread(request: Request): Promise<{ threadId: string; request: Request } | undefined>
  /**
   * End a thread socket that was attached after its person stopped being allowed to read:
   * asked once the thread holds it, as a stream is asked about again once it is held.
   */
  stillAdmitted(threadId: string, request: Request): Promise<boolean>
  /**
   * Check a daemon's request to connect, by the token it was given when its computer was paired.
   * Resolves with the computer whose link takes the socket, or undefined when the token is not
   * one: never issued, or its computer has been removed.
   */
  admitDaemon(request: Request): Promise<{ computerId: string; request: Request } | undefined>
  /**
   * A WebSocket asked of a preview's host, opened to the machine's port: accept the browser's
   * socket with its `protocol` and hand it to `attach`. Undefined when the host is no preview's,
   * and a `Response` when the socket is refused.
   */
  previewSocket(request: Request): Promise<PreviewSocket | Response | undefined>
  /** Runs operations as a caller, for code inside the deployment. */
  readonly app: AppCalls
  /**
   * Let go of what the gateway's plugins hold: for a process that closes its deployment and
   * goes on living. The actors are the platform's to close.
   */
  dispose(): Promise<void>
}

export function createDeployment(platform: Platform): Deployment {
  const pluginEnv = envFor(platform)
  const address = previewAddress(platform.env)
  const previews: PreviewDeps = {
    address,
    store: previewStore(platform.db, address),
    computers: platform.computers,
    now: () => Date.now(),
  }
  /** What came through a preview is a machine's server asking, and is never answered as the app. */
  const loop = (request: Request) =>
    request.headers.has(VIA_PREVIEW_HEADER)
      ? refuse(508, "A preview cannot load the app itself", "forbidden")
      : undefined
  /**
   * What is kept is the realm and never the promise of one. On Workers what a request starts
   * belongs to that request: when it ends early nothing it was waiting for arrives, and a promise
   * it left behind never settles. So a request that finds no realm builds its own, and the first
   * to finish is kept.
   */
  let realm: RealmHost | undefined
  /**
   * Notes sent on the way that nothing waits for: a line of the audit log, word of an event.
   * A request waits for its own before it answers, because a runtime may drop what is still in
   * flight once the answer has gone.
   */
  const notes = new AsyncLocalStorage<Promise<unknown>[]>()
  const later = (note: Promise<unknown>) => void notes.getStore()?.push(note)
  /**
   * Someone looking at a preview is using the machine behind it: the thread is told, so that a
   * sandbox of its own is not stopped as idle under them. Seldom, and never a write for every
   * request: once for a machine every `PREVIEW_USE_EVERY_MS`, and the thread writes it down no
   * more often than that itself. Without the machines plugin there is nothing to tell.
   */
  const lookedAt = seldom(PREVIEW_USE_EVERY_MS, previews.now)
  previews.used = (preview) => {
    if (!lookedAt(`${preview.threadId}\n${preview.machineId}`)) return
    later(
      (async () => {
        const op = (await catalogued()).ops.get("machines.noteUse")
        if (op === undefined) return
        const input = { threadId: preview.threadId, machineId: preview.machineId }
        await (await appRealm()).call(AS_GATEWAY, op, input as never)
      })().catch(() => {
        // The preview was served all the same; the next use past the interval tells it again.
      }),
    )
  }
  /** The address the app was last reached at, for a link handed to someone. */
  let origin = platform.config.baseUrl ?? "http://localhost"

  const audited = (entry: AuditRecord) => {
    // What happens in a workspace is kept there. What has no workspace, such as starting one,
    // is not kept: the workspace that results holds its own record from then on.
    if (entry.caller.workspace === null) return
    later(
      tell(platform.workspaces.get(entry.caller.workspace), "/audit", { entry }, platform.onReport),
    )
  }

  const appRealm = async (): Promise<RealmHost> => {
    if (realm !== undefined) return realm
    {
      const began = Date.now()
      await migrateAppDatabase(platform.db)
      const migrated = Date.now()
      const host = createRealm({
        realm: "app",
        plugins: platform.plugins,
        now: () => Date.now(),
        log: realmLog((error) => platform.onReport?.(error)),
        record: audited,
        home: (op) => op.scope === "app",
        forward: async (op, input, call) => {
          if (op.scope === "thread") {
            const threadId = (input as { threadId?: unknown } | null)?.threadId
            if (typeof threadId !== "string") fail("invalid", `${op.name} needs a threadId`)
            // The agent of a session on a place reaches another thread only where everyone in
            // the place could read it (`agentAudience`), whatever the person it answers may.
            const refused = await agentRefusal(platform.db, call.caller, threadId as string)
            if (refused !== null) throw new OpError(refused.code, refused.message)
            return callActor(platform.threads.get(threadId as string), op, input, call)
          }
          const named = (input as { workspaceId?: string } | null)?.workspaceId
          // What a person keeps for themselves is in their own workspace, whichever workspace
          // they are asking about: a plugin that names it there is taken at its word.
          const own = call.caller.user !== null && named === personalWorkspaceId(call.caller.user)
          const workspaceId = own ? named : (call.caller.workspace ?? named)
          if (typeof workspaceId !== "string") fail("invalid", `${op.name} needs a workspace`)
          return callActor(platform.workspaces.get(workspaceId as string), op, input, call)
        },
        emitted: (event, payload, userId) => {
          const workspaceId = (payload as { workspaceId?: unknown } | null)?.workspaceId
          if (typeof workspaceId !== "string") return
          later(
            tell(
              platform.workspaces.get(workspaceId),
              "/emit",
              { name: event.name, payload, userId },
              platform.onReport,
            ),
          )
        },
        db: platform.db,
        env: pluginEnv,
        computers: platform.computers,
        person: (userId) => directory.person(userId),
      })
      implementCore(host, platform, () => origin)
      implementPages(host, platform)
      implementUploads(host, platform)
      await host.start()
      // On Workers every isolate does this once, an object that was woken included, and the
      // call that needed the app's own part first waits for it: one line when it was slow.
      if (Date.now() - began >= SLOW_START_MS) {
        const fields = { ms: Date.now() - began, migrate: migrated - began }
        console.log(`[app] slow start ${JSON.stringify(fields)}`)
      }
      return (realm ??= host)
    }
  }

  const app: AppCalls = {
    call: async (caller, op, input, signal) =>
      (await appRealm()).call(caller, op, input as never, signal),
  }

  /** Every operation of the deployment, core's and the plugins', by name and by REST door. */
  const catalogue = async () => {
    const host = await appRealm()
    const ops = new Map<string, Op>()
    const add = (members: Readonly<Record<string, { type: string; name: string }>>) => {
      for (const member of Object.values(members)) {
        if (member.type === "op") ops.set(member.name, member as Op)
      }
    }
    for (const contract of CORE_CONTRACTS) add(contract)
    for (const { members } of host.kernel.contracts()) add(members)
    return { ops, doors: createDoorTable([...ops.values()]) }
  }
  const directory = threadDirectory(() => platform)
  let known: Awaited<ReturnType<typeof catalogue>> | undefined
  const catalogued = async () => (known ??= await catalogue())

  /**
   * Who is calling, decided here from the session and the app database and never from what the
   * client says: which workspace the call is for, what the person is there, and whether they may
   * reach the thread it names.
   */
  const callerFor = async (
    request: Request,
    user: SessionUser,
    op: Op,
    input: Record<string, unknown>,
  ): Promise<Caller> => {
    const threadId = typeof input.threadId === "string" ? input.threadId : null
    const said = request.headers.get(DOOR_HEADER)
    const door: Door = said === "app" || said === "cli" ? said : "http"
    const plugin = request.headers.get(APP_PLUGIN_HEADER)
    // The app's word for which of its plugins asked, not proof.
    const via = plugin !== null && /^[a-z][a-z0-9-]*$/.test(plugin) ? [`app:${plugin}`] : []
    if (threadId !== null) {
      const access = await threadAccess(platform.db, user.id, threadId)
      if (access === undefined) fail("not_found", "There is no such thread")
      // Every operation on a thread is held here to what the person is in it, by its kind:
      // reading is any member's, writing is its owner's and collaborators'.
      const refused = threadRefusal(access!, threadNeed(op))
      if (refused !== null) throw new OpError("forbidden", refused)
      return {
        user: user.id,
        role: access!.role,
        door,
        workspace: access!.workspaceId,
        thread: threadId,
        person: true,
        via,
      }
    }
    const workspaceId =
      typeof input.workspaceId === "string" ? input.workspaceId : personalWorkspaceId(user.id)
    const role = await roleIn(platform.db, user.id, workspaceId)
    if (role === undefined) fail("not_found", "There is no such workspace")
    return {
      user: user.id,
      role: role!,
      door,
      workspace: workspaceId,
      thread: null,
      person: true,
      via,
    }
  }

  /** Whether an operation's input has a field of this name. */
  const takes = (op: Op, field: string): boolean =>
    Object.hasOwn((op.input as { properties?: object }).properties ?? {}, field)

  const bearerToken = (request: Request): string | undefined => {
    const header = request.headers.get("authorization") ?? ""
    const secret = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
    return secret.startsWith(TOKEN_PREFIX) ? secret : undefined
  }

  /** The token a secret is, if it is one whose person is still in its workspace. */
  const tokenOf = async (secret: string): Promise<ResolvedToken | undefined> => {
    const ask = async (name: string): Promise<ResolvedToken | null> => {
      const resolve = (await catalogued()).ops.get(name)
      if (resolve === undefined) return null
      return (await app.call(AS_GATEWAY, resolve, { secret }).catch((error: unknown) => {
        // No plugin implements it here: the same as no such token.
        if (error instanceof OpError && error.code === "unimplemented") return null
        throw error
      })) as ResolvedToken | null
    }
    // An API token's random part can begin as an MCP sign-in's does, once in many millions.
    const found =
      (secret.startsWith(MCP_TOKEN_PREFIX) ? await ask(MCP_RESOLVE) : null) ??
      (await ask(TOKEN_RESOLVE))
    if (found === null || typeof found?.userId !== "string") return undefined
    // What the person is in the workspace is read now: one who has left it has no token there.
    if ((await roleIn(platform.db, found.userId, found.workspaceId)) === undefined) return undefined
    return found
  }

  /**
   * The caller of a request made with an API token: the person who made the token, held to what
   * the token allows. It acts in its one workspace only and as a member there, a `read` token
   * only reads, and no token reaches the tokens themselves, so that one cannot mint another.
   * What the person is in the workspace is read now, not when the token was made: somebody who
   * has left it has no token there.
   */
  const tokenCaller = async (
    secret: string,
    op: Op,
    input: Record<string, unknown>,
  ): Promise<Caller | Response> => {
    const unknown = () => refuse(401, "That API token is not valid", "unauthenticated")
    const found = await tokenOf(secret)
    if (found === undefined) return unknown()
    const scope = found.scope === "write" ? "write" : "read"
    const forbid = (message: string) => refuse(403, message, "forbidden")
    if (
      op.allow === "owner" ||
      op.name.startsWith(TOKEN_CONTRACT) ||
      op.name.startsWith(MCP_CONTRACT)
    ) {
      return forbid(`${op.name} cannot be called with an API token`)
    }
    if (scope === "read" && op.kind !== "read") {
      return forbid(`This API token can only read, and ${op.name} is a write`)
    }
    const elsewhere = () => forbid("This API token is for another workspace")
    // Whatever else the call names, a workspace it names must be the token's: a thread of this
    // workspace is no way to reach into another one the person happens to be in.
    if (typeof input.workspaceId === "string" && input.workspaceId !== found.workspaceId) {
      return elsewhere()
    }
    const threadId = typeof input.threadId === "string" ? input.threadId : null
    let thread: string | null = null
    if (threadId !== null) {
      const access = await threadAccess(platform.db, found.userId, threadId)
      if (access === undefined) fail("not_found", "There is no such thread")
      if (access!.workspaceId !== found.workspaceId) return elsewhere()
      // A token is its maker as a member: it writes where they do, and manages nothing more.
      const refused = threadRefusal({ ...access!, role: "member" }, threadNeed(op))
      if (refused !== null) return forbid(refused)
      thread = threadId
    } else if (typeof input.workspaceId === "string") {
      // Already checked to be the token's.
    } else if (takes(op, "workspaceId")) {
      // A call that names no workspace is for the token's, not for the person's own.
      input.workspaceId = found.workspaceId
    } else if (op.scope === "app" && op.kind !== "read" && !takes(op, "threadId")) {
      // A write that runs here and takes neither a workspace nor a thread changes something of
      // the person's that is not this workspace's: their account, an invitation, a new workspace.
      return forbid(`${op.name} is not about one workspace, so no API token can call it`)
    }
    return {
      user: found.userId,
      // A token acts as a member, whatever its person is: what only an admin may do (install
      // code, change what needs approval, add a webhook) is done signed in, not by a secret
      // kept in some other program.
      role: "member",
      door: "http",
      workspace: found.workspaceId,
      thread,
      person: true,
      via: [`token:${found.tokenId}`],
      token: { id: found.tokenId, scope, workspaceId: found.workspaceId },
    }
  }

  const body = async (request: Request): Promise<Request> => {
    if (request.method === "GET" || request.method === "HEAD" || request.body === null) {
      return request
    }
    // Every person's requests share this process's memory, so a body is read only up to a limit.
    if (declaredTooLarge(request.headers, MAX_BODY_BYTES)) {
      throw new OpError("invalid_input", "That is too large to send.")
    }
    try {
      const bytes = await readLimited(request.body, MAX_BODY_BYTES)
      return new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: bytes.slice().buffer,
      })
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        throw new OpError("invalid_input", "That is too large to send.")
      }
      throw new OpError("invalid_input", "The request was cut off before it was complete.")
    }
  }

  const serveOperation = async (request: Request, url: URL): Promise<Response> => {
    const host = await appRealm()
    const { ops, doors } = await catalogued()
    let op: Op | undefined
    let input: Record<string, unknown>
    const limited = await body(request)
    if (url.pathname.startsWith(OPS_PREFIX) && request.method === "POST") {
      op = ops.get(decodeURIComponent(url.pathname.slice(OPS_PREFIX.length)))
      if (op === undefined || op.internal)
        return refuse(404, "There is no such operation", "not_found")
      input = await doorInput(op, limited, {})
    } else {
      const match = doors.match(request.method, url.pathname)
      if (match === null) return refuse(404, "Not found", "not_found")
      op = match.op
      input = await doorInput(op, limited, match.params)
    }
    const secret = bearerToken(request)
    if (secret !== undefined) {
      const caller = await tokenCaller(secret, op, input)
      if (caller instanceof Response) return caller
      return doorResponse(op, await host.call(caller, op, input as never, request.signal))
    }
    const user = await getUser(platform, request)
    if (user === undefined) return refuse(401, "Sign in first", "unauthenticated")
    const caller = await callerFor(request, user, op, input)
    const result = await host.call(caller, op, input as never, request.signal)
    return doorResponse(op, result)
  }

  /** The app's own pages only: a browser sends cookies to any site that asks. */
  const sameOrigin = (request: Request): boolean => {
    const from = request.headers.get("origin")
    if (from === null) return true
    const allowed = new URL(platform.config.baseUrl ?? request.url).origin
    return from === allowed || from === new URL(request.url).origin
  }

  const admitToWorkspace: Deployment["admitToWorkspace"] = async (request) => {
    const match = SOCKET_PATH.exec(new URL(request.url).pathname)
    if (match === null || !sameOrigin(request)) return undefined
    let workspaceId: string
    try {
      workspaceId = decodeURIComponent(match[1]!)
    } catch {
      return undefined
    }
    const user = await getUser(platform, request)
    if (user === undefined) return undefined
    const role = await roleIn(platform.db, user.id, workspaceId)
    if (role === undefined) return undefined
    const headers = new Headers(request.headers)
    headers.set(
      CALLER_HEADER,
      encodeCaller({
        user: user.id,
        role,
        door: "app",
        workspace: workspaceId,
        thread: null,
        person: true,
        via: [],
      }),
    )
    return { workspaceId, request: new Request(request, { headers }) }
  }

  const admitToThread: Deployment["admitToThread"] = async (request) => {
    const match = THREAD_SOCKET_PATH.exec(new URL(request.url).pathname)
    if (match === null || !sameOrigin(request)) return undefined
    let threadId: string
    try {
      threadId = decodeURIComponent(match[1]!)
    } catch {
      return undefined
    }
    const user = await getUser(platform, request)
    if (user === undefined) return undefined
    const access = await threadAccess(platform.db, user.id, threadId)
    if (access === undefined) return undefined
    // Built from nothing but the upgrade, so that who is asking is only what this gateway says.
    const headers = new Headers({
      [CALLER_HEADER]: encodeCaller({
        user: user.id,
        role: access.role,
        door: "app",
        workspace: access.workspaceId,
        thread: threadId,
        person: true,
        via: [],
      }),
      [APP_ORIGIN_HEADER]: new URL(platform.config.baseUrl ?? request.url).origin,
    })
    const upgrade = request.headers.get("upgrade")
    if (upgrade !== null) headers.set("upgrade", upgrade)
    return { threadId, request: new Request("http://thread/socket", { headers }) }
  }

  const stillAdmitted: Deployment["stillAdmitted"] = async (threadId, request) => {
    const userId = readCaller(request)?.user ?? null
    if (userId === null) return false
    if ((await threadAccess(platform.db, userId, threadId)) !== undefined) return true
    // The thread ends what it holds of theirs, this socket with it.
    await platform.threads
      .get(threadId)
      .fetch(
        new Request("http://thread/cut", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ drop: [userId] }),
        }),
      )
      .catch((error) => platform.onReport?.(error))
    return false
  }

  const admitDaemon: Deployment["admitDaemon"] = async (request) => {
    if (new URL(request.url).pathname !== CONNECT_PATH) return undefined
    const header = request.headers.get("authorization") ?? ""
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
    if (token === "") return undefined
    const op = (await catalogued()).ops.get(DAEMON_AUTH)
    if (op === undefined) return undefined
    const found = (await app.call(AS_DAEMON, op, { token })) as { computerId?: string | null }
    if (typeof found?.computerId !== "string") return undefined
    return { computerId: found.computerId, request }
  }

  /**
   * The installer a person pipes to `sh` on a computer they want to pair. It fetches the daemon
   * from this same deployment and starts it, which begins pairing.
   */
  const installScript = (): Response => {
    const script = `#!/bin/sh
# Pairs this computer with ${origin}.
set -eu
command -v node >/dev/null 2>&1 || { echo "Node.js 20 or newer is required: https://nodejs.org" >&2; exit 1; }
DIR="\${DOCODE_DAEMON_DIR:-$HOME/.do-code}"
mkdir -p "$DIR/bin"
curl -fsSL "${origin}/daemon.js" -o "$DIR/bin/daemon.cjs"
chmod 755 "$DIR/bin/daemon.cjs"
echo "Installed the daemon to $DIR/bin/daemon.cjs"
echo "To keep it running in the background later: node $DIR/bin/daemon.cjs ${origin} --install-service"
exec node "$DIR/bin/daemon.cjs" "${origin}" "$@"
`
    return new Response(script, {
      headers: { "content-type": "text/x-shellscript; charset=utf-8" },
    })
  }

  /** What the daemon and its installer ask for. Undefined when the request is not one of theirs. */
  const serveDaemon = async (request: Request, url: URL): Promise<Response | undefined> => {
    if (request.method === "GET" && url.pathname === "/install.sh") return installScript()
    if (
      request.method === "GET" &&
      (url.pathname === "/daemon.js" || url.pathname === "/api/daemon-version")
    ) {
      const daemon = await platform.daemon?.()
      if (daemon === undefined) {
        return refuse(404, "This deployment was built without the daemon", "not_found")
      }
      // A daemon asks which one is served when it connects and now and then after, and fetches
      // the one at `/daemon.js` when it is not the one it is running.
      if (url.pathname === "/api/daemon-version") {
        return Response.json(
          { version: daemon.version, sha256: daemon.sha256 },
          { headers: { "cache-control": "no-cache" } },
        )
      }
      return new Response(daemon.bundle, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
      })
    }
    const name = request.method === "POST" ? DAEMON_CALLS[url.pathname] : undefined
    if (name !== undefined) {
      const op = (await catalogued()).ops.get(name)
      if (op === undefined) return refuse(404, "This deployment pairs no computers", "not_found")
      const said: unknown = await (await body(request)).json().catch(() => undefined)
      const input = typeof said === "object" && said !== null && !Array.isArray(said) ? said : {}
      // The address the person opens to confirm is this deployment's, never the daemon's word.
      return json(await app.call(AS_DAEMON, op, { ...input, origin }))
    }
    // A route of an installed plugin, called from outside with no session. Everything about
    // it is default-deny: the plugin's manifest says which routes and methods exist (the op
    // answers 404 and 405 itself), the body is capped, the plugin is told nothing meant for
    // this server, and of what it answers only a status, a body and a few headers go out.
    const hook = HOOK_PATH.exec(url.pathname)
    if (hook !== null) {
      const empty = (status: number) => new Response(null, { status })
      const op = (await catalogued()).ops.get("installed.inbound")
      if (op === undefined) return empty(404)
      let bytes: Uint8Array = new Uint8Array()
      if (request.body !== null) {
        if (declaredTooLarge(request.headers, MAX_HOOK_BYTES)) return empty(413)
        try {
          bytes = await readLimited(request.body, MAX_HOOK_BYTES)
        } catch {
          return empty(413)
        }
      }
      const headers: Record<string, string> = {}
      request.headers.forEach((value, name) => {
        const lower = name.toLowerCase()
        // A browser's session with this server, and how the request reached us, stay here.
        if (HOOK_HEADERS_KEPT_BACK.test(lower)) return
        headers[lower] = value
      })
      // The body goes in untouched, so that a signature over it can be checked: as text where
      // it is text, and as base64 where it is not.
      let text: string
      let encoding: "text" | "base64" = "text"
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch {
        let binary = ""
        for (const byte of bytes) binary += String.fromCharCode(byte)
        text = btoa(binary)
        encoding = "base64"
      }
      let answer: { status: number; headers: Record<string, string>; body: string }
      try {
        answer = (await app.call(AS_OUTSIDE, op, {
          workspaceId: decodeURIComponent(hook[1]!),
          pluginId: decodeURIComponent(hook[2]!),
          name: decodeURIComponent(hook[3]!),
          request: {
            method: request.method,
            path: url.pathname,
            query: Object.fromEntries(url.searchParams),
            headers,
            body: text,
            encoding,
          },
        })) as typeof answer
      } catch {
        // No such workspace, or anything else: nothing is said about why.
        return empty(404)
      }
      const out = new Headers()
      for (const [name, value] of Object.entries(answer.headers)) {
        if (HOOK_HEADERS_SENT.has(name.toLowerCase())) out.set(name, value)
      }
      // The address is on the app's own origin: whatever a plugin answers is never run as a
      // page of ours, and never guessed to be something other than what it says.
      out.set("x-content-type-options", "nosniff")
      out.set("content-security-policy", "sandbox; default-src 'none'")
      out.set("cache-control", "no-store")
      const bodiless = answer.status === 204 || answer.status === 304
      return new Response(bodiless ? null : answer.body, { status: answer.status, headers: out })
    }
    if (url.pathname === CONNECT_PATH) {
      const dialling = request.headers.get("upgrade")?.toLowerCase() === "websocket"
      if (!dialling && !request.headers.has("authorization")) {
        return new Response("Expected a WebSocket", { status: 426 })
      }
      const admitted = await admitDaemon(request)
      if (admitted === undefined) return new Response("Unauthorized", { status: 401 })
      if (!dialling) {
        // A daemon asking whether the connection it has is one this server has. It asks here,
        // at the address, because what answers on its socket may no longer be what the address
        // leads to (`liveness.ts`).
        const status = await platform.computers
          .get(admitted.computerId)
          .fetch(new Request("http://computer/status"))
        const { online } = (await status.json()) as { online?: boolean }
        return Response.json(
          { online: online === true },
          { headers: { "cache-control": "no-store" } },
        )
      }
      // Straight to the computer's link: only the object that accepts a socket can hibernate
      // with it. On Node the HTTP server owns the upgrade and never comes through here.
      return platform.computers.get(admitted.computerId).fetch(admitted.request)
    }
    return undefined
  }

  const oauth = createOAuth({
    secret: pluginEnv.DOCODE_AUTH_SECRET,
    origin: (request) =>
      platform.config.baseUrl?.replace(/\/+$/, "") ?? new URL(request.url).origin,
    user: (request) => getUser(platform, request),
    workspaces: async (user) =>
      (await listWorkspaces(platform.db, user)).map(({ id, name }) => ({ id, name })),
    call: async (name, input) => {
      const op = (await catalogued()).ops.get(name)
      if (op === undefined) throw new OpError("not_found", "This deployment has no MCP server")
      return app.call(AS_GATEWAY, op, input)
    },
    installed: async () => (await catalogued()).ops.has(MCP_RESOLVE),
  })

  /**
   * `/mcp`, for an agent with a bearer token: one its OAuth sign-in gave it, or an API token.
   * Every tool is an operation called as that token would call it over REST, so what an agent
   * can do here is exactly what the token allows there.
   */
  const mcpEndpoint = async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return oauth.serve(request, new URL(request.url))
    const { ops } = await catalogued()
    if (!ops.has(MCP_RESOLVE)) return refuse(404, "This deployment has no MCP server", "not_found")
    const unauthorized = (message: string, invalid: boolean) =>
      new Response(JSON.stringify({ error: message, code: "unauthenticated" }), {
        status: 401,
        headers: {
          "content-type": "application/json",
          "www-authenticate": oauth.challenge(request, invalid ? "invalid_token" : undefined),
          "access-control-allow-origin": "*",
          "access-control-expose-headers": "www-authenticate",
        },
      })
    const secret = bearerToken(request)
    if (secret === undefined) return unauthorized("Sign in first", false)
    const found = await tokenOf(secret)
    if (found === undefined) return unauthorized("That token is not valid", true)
    const host = await appRealm()
    return serveMcp(request, {
      ops: async () => (await catalogued()).ops,
      access: found.access ?? (found.scope === "write" ? "full-access" : "read-only"),
      version: "1.0.0",
      call: async (name, given, signal) => {
        const op = ops.get(name)
        if (op === undefined || op.internal)
          throw new OpError("not_found", `There is no ${name} here`)
        const input = { ...given }
        const caller = await tokenCaller(secret, op, input)
        if (caller instanceof Response) {
          const said = (await caller.json().catch(() => ({}))) as { error?: string }
          throw new OpError("forbidden", said.error ?? "That is not allowed")
        }
        return host.call(caller, op, input as never, signal)
      },
    })
  }

  const fetch = (request: Request): Promise<Response> => {
    const pending: Promise<unknown>[] = []
    return notes.run(pending, async () => {
      try {
        return await handle(request)
      } finally {
        await Promise.allSettled(pending)
      }
    })
  }

  /** What a page under its link is read as (`pages.ts`). */
  const pageReads = deploymentPageReads({ platform, realm: appRealm })

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const looped = loop(request)
    if (looped !== undefined) return looped
    // A preview's host is the machine's server, whatever the path: nothing of the app is there.
    const preview = await servePreview(request, previews).catch((error: unknown) => {
      platform.onReport?.(error)
      return refuse(502, "The machine did not answer", "unavailable")
    })
    if (preview !== undefined) return preview
    if (platform.config.baseUrl === undefined) origin = url.origin
    try {
      if (url.pathname === "/api/health") return json({ ok: true })
      const daemon = await serveDaemon(request, url)
      if (daemon !== undefined) return daemon
      if (url.pathname === "/api/auth-methods") return json(authMethods(platform))
      // Who this browser is signed in as, or nobody: the page's front asks it before anything
      // else (a 401 would be printed in the console of the sign-in page).
      if (url.pathname === SESSION_USER_PATH && request.method === "GET") {
        const user = await getUser(platform, request)
        return Response.json(
          {
            user:
              user === undefined
                ? null
                : { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
          },
          { headers: { "cache-control": "no-store" } },
        )
      }
      // The MCP server, and the OAuth sign-in agents reach it through.
      if (oauth.handles(url.pathname)) return await oauth.serve(request, url)
      if (url.pathname === MCP_PATH) return await mcpEndpoint(request)
      // Accounts are Better Auth's, under their own prefix.
      if (url.pathname.startsWith(`${ACCOUNT_PATH}/`)) {
        if (platform.authenticate !== undefined) return refuse(404, "Not found", "not_found")
        return (await getAuth(platform)).handler(request)
      }
      // A page, a picture or a file under its signed link, and a place to post an upload to:
      // the signature is the whole permission, as no cookie can be relied on there.
      const page = await servePage(request, {
        secret: linkSecret(platform),
        reads: pageReads,
        decoratePage: platform.decoratePage,
      })
      if (page !== undefined) return page
      const upload = await receiveUpload(request, platform)
      if (upload !== undefined) return upload
      if (!url.pathname.startsWith(`${API_PREFIX}/`)) return refuse(404, "Not found", "not_found")
      // A state-changing request from another site's page is refused, whatever cookies it carries.
      if (request.method !== "GET" && request.method !== "HEAD" && !sameOrigin(request)) {
        return refuse(403, "That request came from somewhere else", "forbidden")
      }
      if (url.pathname === `${API_PREFIX}/kernel` && request.method === "GET") {
        const user = await getUser(platform, request)
        if (user === undefined) return refuse(401, "Sign in first", "unauthenticated")
        const { ops, doors } = await catalogued()
        return json({
          routes: doors.routes(),
          // Every operation callable from outside, with what a client needs to offer it: its
          // input as JSON Schema, and its doors. The CLI is built from this alone.
          ops: [...ops.values()]
            .filter((op) => !op.internal)
            .map((op) => ({
              name: op.name,
              kind: op.kind,
              scope: op.scope,
              ...(op.description === undefined ? {} : { description: op.description }),
              input: op.input,
              ...(op.doors.http === undefined ? {} : { http: op.doors.http }),
              ...(op.doors.cli === undefined
                ? {}
                : {
                    cli: {
                      path: op.doors.cli.path,
                      summary: op.doors.cli.summary,
                      ...(op.doors.cli.positionals === undefined
                        ? {}
                        : { positionals: op.doors.cli.positionals }),
                    },
                  }),
            })),
        })
      }
      // A person's own picture (app/pictures.ts), to anyone signed in: its address changes with it.
      const picture = PICTURE_PATH.exec(url.pathname)
      if (picture !== null && (request.method === "GET" || request.method === "HEAD")) {
        if ((await getUser(platform, request)) === undefined) {
          return refuse(401, "Sign in first", "unauthenticated")
        }
        const found = await readPicture(platform.db, decodeURIComponent(picture[1]!))
        if (found === undefined) return refuse(404, "There is no such picture", "not_found")
        return new Response(
          request.method === "HEAD" ? null : (found.bytes as Uint8Array<ArrayBuffer>),
          {
            headers: {
              "content-type": found.type,
              "content-length": String(found.bytes.length),
              "cache-control": "private, max-age=31536000, immutable",
              "x-content-type-options": "nosniff",
              "content-security-policy": "default-src 'none'",
            },
          },
        )
      }
      if (SOCKET_PATH.test(url.pathname)) {
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response("Expected a WebSocket", { status: 426 })
        }
        const admitted = await admitToWorkspace(request)
        if (admitted === undefined) return new Response("Unauthorized", { status: 401 })
        // The socket goes straight to the workspace's actor, which holds it.
        return platform.workspaces.get(admitted.workspaceId).fetch(admitted.request)
      }
      if (THREAD_SOCKET_PATH.test(url.pathname)) {
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response("Expected a WebSocket", { status: 426 })
        }
        const admitted = await admitToThread(request)
        if (admitted === undefined) return new Response("Unauthorized", { status: 401 })
        // The socket goes straight to the thread's actor, which holds it and can be unloaded
        // under it. Only a runtime whose actors accept sockets in `fetch` answers here.
        const accepted = await platform.threads.get(admitted.threadId).fetch(admitted.request)
        if (!(await stillAdmitted(admitted.threadId, admitted.request))) {
          return new Response("Unauthorized", { status: 401 })
        }
        return accepted
      }
      const events = EVENTS_PATH.exec(url.pathname)
      if (events !== null && request.method === "GET") {
        // A program follows a thread the way the app does. With a token it is its maker, as a
        // member, and only for a thread of the token's workspace; following is reading, so a
        // read token is enough.
        const secret = bearerToken(request)
        const token = secret === undefined ? undefined : await tokenOf(secret)
        if (secret !== undefined && token === undefined) {
          return refuse(401, "That API token is not valid", "unauthenticated")
        }
        const user = token === undefined ? await getUser(platform, request) : { id: token.userId }
        if (user === undefined) return refuse(401, "Sign in first", "unauthenticated")
        const threadId = decodeURIComponent(events[1]!)
        const access = await threadAccess(platform.db, user.id, threadId)
        if (access === undefined) return refuse(404, "There is no such thread", "not_found")
        if (token !== undefined && access.workspaceId !== token.workspaceId) {
          return refuse(403, "This API token is for another workspace", "forbidden")
        }
        // Built from nothing, so that who is asking is only ever what this gateway says.
        const stream = await platform.threads.get(threadId).fetch(
          new Request("http://thread/events", {
            headers: {
              [CALLER_HEADER]: encodeCaller({
                user: user.id,
                role: token === undefined ? access.role : "member",
                door: token === undefined ? "app" : "http",
                workspace: access.workspaceId,
                thread: threadId,
                person: true,
                via: token === undefined ? [] : [`token:${token.tokenId}`],
              }),
              [APP_ORIGIN_HEADER]: origin,
            },
            signal: request.signal,
          }),
        )
        // The thread now holds the stream as this person's, and ends it when they may no longer
        // read. Asked again here, so that a change since the first answer is not missed.
        if ((await threadAccess(platform.db, user.id, threadId)) === undefined) {
          await stream.body?.cancel().catch(() => undefined)
          return refuse(404, "There is no such thread", "not_found")
        }
        return stream
      }
      const door = await serveMachineDoor(request, url, {
        computers: platform.computers,
        // Following a terminal and loading a port are reading, as following the thread is.
        reader: async (asking, threadId) => {
          const secret = bearerToken(asking)
          const token = secret === undefined ? undefined : await tokenOf(secret)
          if (secret !== undefined && token === undefined) {
            return refuse(401, "That API token is not valid", "unauthenticated")
          }
          const user = token === undefined ? await getUser(platform, asking) : { id: token.userId }
          if (user === undefined) return refuse(401, "Sign in first", "unauthenticated")
          const access = await threadAccess(platform.db, user.id, threadId)
          if (access === undefined) return refuse(404, "There is no such thread", "not_found")
          if (token !== undefined && access.workspaceId !== token.workspaceId) {
            return refuse(403, "This API token is for another workspace", "forbidden")
          }
          return {
            user: user.id,
            role: token === undefined ? access.role : "member",
            door: token === undefined ? "app" : "http",
            workspace: access.workspaceId,
            thread: threadId,
            person: true,
            via: token === undefined ? [] : [`token:${token.tokenId}`],
          }
        },
        call: async (caller, name, input, signal) => {
          const op = (await catalogued()).ops.get(name)
          if (op === undefined) throw new OpError("not_found", "This deployment has no machines")
          return (await appRealm()).call(caller, op, input as never, signal)
        },
        accessEnded: (caller, threadId, signal) => accessEnded(platform, caller, threadId, signal),
      })
      if (door !== undefined) return door
      return await serveOperation(request, url)
    } catch (error) {
      if (!(error instanceof OpError)) platform.onReport?.(error)
      return errorResponse(error)
    }
  }

  return {
    platform,
    fetch,
    app,
    admitToWorkspace,
    admitToThread,
    stillAdmitted,
    admitDaemon,
    previewSocket: async (request) => loop(request) ?? openPreviewSocket(request, previews),
    settled: async () => {
      await realm?.settled()
    },
    async dispose() {
      const built = realm
      realm = undefined
      known = undefined
      await built?.dispose()
    },
    threadActor: (host) =>
      createThreadActor(host, {
        models: platform.models.models,
        ...(platform.models.authContext === undefined
          ? {}
          : { modelsAuth: platform.models.authContext }),
        defaultModel: platform.models.defaultModel,
        modelOptions: platform.models.options,
        ...(platform.modelOffload === undefined ? {} : { modelOffload: platform.modelOffload }),
        ...(platform.drain === undefined ? {} : { drain: platform.drain }),
        // On Node a row written costs nothing, and what was stored is what survives a crash.
        storeProgress: platform.target === "node",
        plugins: platform.plugins,
        directory,
        workspaces: platform.workspaces,
        threads: () => platform.threads,
        app: () => app,
        env: pluginEnv,
        computers: platform.computers,
        uploads: platform.uploads,
        onReport: (error) => platform.onReport?.(error),
        // For a test that waits for a wake-up: how often a thread with live work wakes itself.
        ...(Number(pluginEnv.DOCODE_KEEPALIVE_MS) > 0
          ? { keepAliveMs: Number(pluginEnv.DOCODE_KEEPALIVE_MS) }
          : {}),
        // For a test of a stop that the run does not answer: how long the stop waits for it.
        ...(Number(pluginEnv.DOCODE_STOP_WAIT_MS) > 0
          ? { stopWaitMs: Number(pluginEnv.DOCODE_STOP_WAIT_MS) }
          : {}),
        // For a test of a request that keeps being cut off: how often one is started (0: never).
        ...(/^\d+$/.test(pluginEnv.DOCODE_REQUEST_TRIES ?? "")
          ? { requestTries: Number(pluginEnv.DOCODE_REQUEST_TRIES) }
          : {}),
        // For a test of a request to the model that nothing comes of: how long it is waited for.
        ...(Number(pluginEnv.DOCODE_MODEL_IDLE_MS) > 0
          ? { modelIdleMs: Number(pluginEnv.DOCODE_MODEL_IDLE_MS) }
          : {}),
        // How large a thread at rest must be to be compacted while it is still cached (0: never).
        idleCompactTokens: idleTokensOf(pluginEnv.DOCODE_IDLE_COMPACT_TOKENS),
        // How long after its last answer such a thread is looked at: ten minutes, or a test's.
        ...(Number(pluginEnv.DOCODE_IDLE_COMPACT_MS) > 0
          ? { idleCompactMs: Number(pluginEnv.DOCODE_IDLE_COMPACT_MS) }
          : {}),
        // For a test of a plugin that holds a run up: how long its part is waited for.
        ...(Number(pluginEnv.DOCODE_PREPARE_WAIT_MS) > 0
          ? {
              prepareWaits: {
                sectionMs: Number(pluginEnv.DOCODE_PREPARE_WAIT_MS),
                hookMs: Number(pluginEnv.DOCODE_PREPARE_WAIT_MS),
                envMs: Number(pluginEnv.DOCODE_PREPARE_WAIT_MS),
              },
            }
          : {}),
      }),
    workspaceActor: (host) =>
      createWorkspaceActor(host, {
        plugins: platform.plugins,
        threads: () => platform.threads,
        app: () => app,
        env: pluginEnv,
        person: (userId) => directory.person(userId),
        readers: (threadId) => readersOfThread(platform.db, threadId),
        people: (workspaceId) => peopleOfWorkspace(platform.db, workspaceId),
        onReport: (error) => platform.onReport?.(error),
      }),
  }
}
