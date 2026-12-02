import {
  definePlugin,
  doc,
  fail,
  type Manifest,
  type Op,
  parseManifest,
  statedEvents,
  threads,
  widened,
} from "@do-code/plugin"
import {
  BudgetExceeded,
  type Complete,
  type Decide,
  type SandboxedPlugin,
  sandboxedPlugin,
  statedOperations,
} from "@do-code/isolate"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import {
  isPersonalWorkspace,
  personalWorkspaceId,
  type TranscriptEntry,
  type TranscriptPage,
} from "@do-code/protocol"
import { type Fetch, guardedFetch, withTimeout } from "@do-code/runtime"
import type { Provider } from "@earendil-works/pi-ai/models"
import type { JsonObject } from "@earendil-works/pi-durable"
import { machines } from "../machines/contract.ts"
import { resources } from "../resources/contract.ts"
import { skills } from "../skills/contract.ts"
import { usage } from "../usage/contract.ts"
import { type Bundle, type Installed, installed, pluginPagePolicy } from "./contract.ts"
import { type PluginAsking, pluginAsking } from "./models.ts"
import { verifyEntry } from "./signing.ts"

const MAX_INSTALLED = 30

/** An event on its way to one plugin beside the workspace, until it is delivered or given up on. */
type Delivery = {
  id: string
  pluginId: string
  event: string
  payload: JsonObject
  attempts: number
  nextAt: number
}
const OutboxDoc = doc<{ items: Delivery[] }>("installed.outbox", () => ({ items: [] }))
/** When an event a plugin failed on is tried again, after each failure; then it is given up. */
export const EVENT_RETRY_MS = [30_000, 120_000, 600_000] as const
/** An event being delivered that has not been heard of for this long died with its actor. */
const EVENT_LEASE_MS = 45_000
/** How long a thread a plugin started out of sight is kept once nothing happens in it. */
export const HIDDEN_IDLE_MS = 24 * 60 * 60_000
/** When the workspace's hidden threads are next looked at, to clear away the idle ones. */
const SweepDoc = doc<{ nextAt: number | null }>("installed.sweep", () => ({ nextAt: 0 }))
const MAX_OUTBOX = 100
/** How many of a thread's newest transcript entries a turn is looked for in. */
const TURN_ENTRIES = 120
const TURN_TEXT = 8 * 1024
const TURN_TOOLS = 40

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .flatMap((block) =>
            (block as { type?: unknown })?.type === "text" ? [String((block as { text?: unknown }).text ?? "")] : [],
          )
          .join("\n")
      : ""
const capped = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}… [${text.length - limit} more characters]`

/** One turn as `threads.turn` tells it. */
export type Turn = {
  firstEntryId: string
  lastEntryId: string
  /** What started the turn: the message a person (or a schedule, or a plugin) sent. */
  asked: string
  askedEntryId: string | null
  /** The agent's last words in the turn. */
  answer: string
  answerEntryId: string | null
  tools: { name: string; args: string; isError: boolean }[]
}

/**
 * The newest turn of a transcript page (oldest first): from the last message sent to the
 * agent through what it did and said after it. Null when the page has nothing of the agent's.
 */
export function turnOf(entries: readonly TranscriptEntry[]): Turn | null {
  const role = (entry: TranscriptEntry) => (entry.messages[0] as { role?: unknown } | undefined)?.role
  let start = -1
  for (let index = entries.length - 1; index >= 0; index--) {
    if (role(entries[index]!) === "user") {
      start = index
      break
    }
  }
  const turn = start === -1 ? entries : entries.slice(start)
  if (!turn.some((entry) => role(entry) === "assistant")) return null
  const asked = start === -1 ? undefined : entries[start]
  let answer: TranscriptEntry | undefined
  const calls: { id: string | null; name: string; args: string }[] = []
  const failed = new Set<string>()
  for (const entry of turn) {
    for (const message of entry.messages) {
      const said = message as { role?: unknown; content?: unknown; toolCallId?: unknown; isError?: unknown }
      if (said.role === "toolResult" && said.isError === true && typeof said.toolCallId === "string") {
        failed.add(said.toolCallId)
      }
      if (said.role !== "assistant") continue
      if (textOf(said.content).trim() !== "") answer = entry
      for (const block of Array.isArray(said.content) ? said.content : []) {
        const call = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown }
        if (call.type !== "toolCall" || calls.length >= TURN_TOOLS) continue
        calls.push({
          id: typeof call.id === "string" ? call.id : null,
          name: String(call.name ?? ""),
          args: capped(JSON.stringify(call.arguments ?? {}), 300),
        })
      }
    }
  }
  const tools = calls.map(({ id, name, args }) => ({
    name,
    args,
    isError: id !== null && failed.has(id),
  }))
  return {
    firstEntryId: turn[0]!.id,
    lastEntryId: turn.at(-1)!.id,
    asked: capped(
      asked === undefined
        ? ""
        : // The line Do Code adds for the model (who sent it, and when) is not what was asked.
          textOf((asked.messages[0] as { content?: unknown }).content).replace(
            /\n?<meta [^>]*\/>\s*$/,
            "",
          ),
      TURN_TEXT,
    ),
    askedEntryId: asked?.id ?? null,
    answer:
      answer === undefined
        ? ""
        : capped(
            answer.messages.map((message) => textOf((message as { content?: unknown }).content)).join("\n"),
            TURN_TEXT,
          ),
    answerEntryId: answer?.id ?? null,
    tools,
  }
}
/** How long a thread takes what it knows of the workspace's plugins as still so. */
const KEEP_MS = 5_000

/** The manifests of what a workspace installed. A manifest is JSON as it was handed in. */
const IndexDoc = doc<{ plugins: Record<string, JsonObject> }>("installed.index", () => ({
  plugins: {},
}))
/** One plugin's code, in a document of its own so that listing plugins does not read code. */
const codeDoc = (id: string) => doc<{ code: string }>(`installed.code.${id}`, () => ({ code: "" }))
/** The secrets a workspace gave one plugin, by the name its manifest states. */
const secretsDoc = (id: string) =>
  doc<{ values: Record<string, string> }>(`installed.secrets.${id}`, () => ({ values: {} }))
/** One plugin's pages, by file name. */
const framesDoc = (id: string) =>
  doc<{ files: Record<string, string> }>(`installed.frames.${id}`, () => ({ files: {} }))

/** What a catalog says of one plugin. Everything but the id, the bundle and its hash is for show. */
type Listed = {
  id: string
  bundle: string
  hash: string
  name?: unknown
  description?: unknown
  version?: unknown
  publisher?: unknown
  reviewed?: unknown
  /** The catalog keeper's signature over the id and the hash, and whether it held. */
  signature?: unknown
  signed?: boolean
}

const CATALOG_TIMEOUT_MS = 10_000
const MAX_BUNDLE = 3 * 1024 * 1024
let network: Fetch = (input, init) => fetch(input, init)

/** For tests: what stands in for the network when the catalog is read. */
export function setCatalogNetwork(inner?: Fetch): void {
  network = inner ?? ((input, init) => fetch(input, init))
}

/**
 * How many requests from outside one plugin of one workspace takes in a minute. Counted in the
 * actor's memory and not in a document: a write per request from anyone on the internet would
 * cost more than the request, and an actor that is evicted only starts its minute again, which
 * lets a little more through and never less.
 */
const INBOUND_PER_MINUTE = 120
const MAX_FRAMES = 8
const MAX_SKILLS = 20
/** A host as a page's content policy can name it: no scheme, no path, no wildcard but a leading one. */
const MEDIA_HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/

/** The operations a sandboxed plugin's grant may cover, by name. */
export const OPERATIONS: Record<string, Op> = Object.fromEntries(
  [
    machines.exec,
    machines.readFile,
    machines.writeFile,
    machines.current,
    threads.get,
    threads.state,
    threads.history,
    threads.transcript,
    threads.send,
    threads.create,
    resources.list,
    resources.track,
    resources.untrack,
    // Not for a plugin to call, and the sandbox has no grant that covers them: the host asks
    // these itself, to refuse a plugin's question to a model when the workspace is over its
    // budget and to count what an answer cost.
    usage.left,
    usage.record,
  ].map((op) => [op.name, op as Op]),
)

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

export type InstalledPluginOptions = {
  /**
   * What answers a plugin granted `models`, for tests to put their own in. Absent: the model it
   * named or the deployment's default, on its workspace's sign-ins or the deployment's key
   * (`models.ts`).
   */
  readonly complete?: Complete
  readonly decide?: Decide
  /** The model a hidden thread runs on, for tests to name their own. */
  readonly agentModel?: PluginAsking["agentModel"]
  /** The models a plugin may ask, for tests to name their own. */
  readonly listModels?: PluginAsking["listModels"]
  /** The model providers a plugin's request may be made with. Default: model-access's. */
  readonly providers?: () => readonly Provider[]
  /** When an event a plugin failed on is tried again (`EVENT_RETRY_MS`), for tests to shorten. */
  readonly eventRetryMs?: readonly number[]
  /** How long a hidden thread is kept once idle (`HIDDEN_IDLE_MS`), for tests to shorten. */
  readonly hiddenIdleMs?: number
}

/**
 * Plugins a workspace installs for itself: a manifest and a server part, uploaded by an admin.
 * A person's own workspace is theirs to install into, and what they install there comes along
 * into every thread they start, wherever it is. They run sandboxed, in every thread of the workspace: the host builds what they contribute
 * from the manifest alone, and their code reaches nothing but the capabilities its manifest
 * was granted. Installing one is the consent; its identity from then on is the hash of its
 * manifest and code together, and what runs is exactly that.
 */
export function createInstalledPlugin(options: InstalledPluginOptions = {}) {
  return definePlugin({
    manifest: {
      id: "installed",
      name: "Installed plugins",
      description: "Runs the plugins a workspace installed, sandboxed.",
      core: true,
    },
    contracts: [installed],
    server(bb: TrustedServerApi) {
      /** How the plugins of a workspace ask a model: theirs, or what a test put in. */
      const asking = (home: string) => {
        const made = pluginAsking(bb, home, options.providers)
        return {
          complete: options.complete ?? made.complete,
          decide: options.decide ?? made.decide,
          agentModel: options.agentModel ?? made.agentModel,
          listModels: options.listModels ?? made.listModels,
        }
      }
      const retryMs = options.eventRetryMs ?? EVENT_RETRY_MS
      const hiddenIdleMs = options.hiddenIdleMs ?? HIDDEN_IDLE_MS
      if (bb.realm === "app") {
        bb.implement(installed.forward, ({ userId, events, threadId }) =>
          // As the plugin itself, so the call goes to the workspace it names.
          new Promise((resolve, reject) =>
            bb.background(() =>
              bb
                .call(installed.relay, {
                  workspaceId: personalWorkspaceId(userId),
                  events,
                  threadId,
                })
                .then(resolve, reject),
            ),
          ),
        )
        return
      }
      if (bb.realm === "workspace" && bb.workspace !== null) {
        const workspace = bb.workspace
        const index = workspace.doc(IndexDoc)
        const all = async (): Promise<Installed[]> =>
          Object.values((await index.get()).plugins).map((entry) => entry as unknown as Installed)

        bb.implement(installed.list, async () => ({ plugins: await all() }))

        /**
         * The workspace's plugins loaded beside the workspace itself, where they answer what no
         * thread is concerned with: their own operations, routes from outside, events, settings.
         * Kept in memory only as a cache of the index: every call brings it in step first, so an
         * actor that was evicted, or a plugin replaced meanwhile, is noticed before anything runs.
         */
        const running = new Map<
          string,
          { hash: string; manifest: Manifest; plugin: SandboxedPlugin }
        >()
        let stepping: Promise<void> = Promise.resolve()
        const step = async () => {
          const wanted = new Map((await all()).map((plugin) => [plugin.id, plugin]))
          for (const [id, { hash }] of [...running]) {
            if (wanted.get(id)?.hash === hash) continue
            await bb.plugins.unload(id).catch(() => undefined)
            running.delete(id)
          }
          const isolate = bb.pick(installed.isolate)
          for (const plugin of wanted.values()) {
            if (running.has(plugin.id) || plugin.hasCode === false || isolate === null) continue
            const { code } = await workspace.doc(codeDoc(plugin.id)).get()
            if (code === "") continue
            try {
              const sandboxed = sandboxedPlugin({
                manifest: plugin.manifest,
                // Named for the workspace too: two workspaces must never share an isolate.
                isolate: isolate({
                  id: `${plugin.id}@${plugin.hash.slice(0, 16)}:${workspace.id}`,
                  code,
                }),
                operation: (name) => OPERATIONS[name] ?? null,
                ...asking(workspace.id),
                allowPrivateHosts: bb.env.DOCODE_ALLOW_PRIVATE_HOSTS === "1",
                secret: async (name) =>
                  (await workspace.doc(secretsDoc(plugin.id)).get()).values[name],
                owner,
                startedHidden: () => {
                  const due = bb.now() + hiddenIdleMs
                  void workspace
                    .doc(SweepDoc)
                    .update((sweep) => {
                      if (sweep.nextAt === null || sweep.nextAt > due) sweep.nextAt = due
                    })
                    .catch(() => undefined)
                },
                publish: (topic, data) =>
                  bb.emit(installed.published, {
                    workspaceId: workspace.id,
                    pluginId: plugin.id,
                    topic,
                    data,
                  }),
              })
              await bb.plugins.load(sandboxed)
              running.set(plugin.id, {
                hash: plugin.hash,
                manifest: plugin.manifest,
                plugin: sandboxed,
              })
            } catch (error) {
              bb.log.warn("An installed plugin could not be loaded beside its workspace", {
                plugin: plugin.id,
                reason: error instanceof Error ? error.message : String(error),
              })
            }
          }
        }
        /** One at a time, each after the one before: two at once would load a plugin twice. */
        const inStep = (): Promise<void> => {
          stepping = stepping.then(step, step)
          return stepping
        }
        const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

        const operate =
          (read: boolean) =>
          async (
            input: { threadId?: string; pluginId: string; name: string; input?: unknown },
            { caller }: { caller: Parameters<SandboxedPlugin["ask"]>[3] },
          ) => {
            await inStep()
            const { pluginId, name } = input
            const manifest = (await all()).find((one) => one.id === pluginId)?.manifest
            if (manifest === undefined)
              return fail("not_found", "There is no such plugin installed")
            // The manifest is the whole of what it may be: a name it does not state does not exist.
            const stated = statedOperations(manifest).find((one) => one.name === name)
            if (stated === undefined) {
              return fail("not_found", `${pluginId} states no operation "${name}" in its manifest`)
            }
            if (read && stated.kind !== "read") {
              return fail("invalid", `"${name}" is a write: call it through installed.call`)
            }
            if (stated.scope === "thread") {
              const threadId = input.threadId
              if (threadId === undefined) return fail("invalid", `"${name}" needs a threadId`)
              // The caller's own right to the thread is checked by the kernel on the way there;
              // this is only that the thread is of the workspace that was named.
              const found = await bb.call(threads.get, { threadId })
              if ((found as { workspaceId?: string }).workspaceId !== workspace.id) {
                return fail("not_found", "There is no such thread in this workspace")
              }
              return bb.call(installed.operate, {
                threadId,
                pluginId,
                name,
                read,
                ...(input.input === undefined ? {} : { input: input.input }),
              })
            }
            const entry = running.get(pluginId)
            if (entry === undefined) return fail("unavailable", "That plugin has no code running")
            try {
              return {
                result: await entry.plugin.operate(
                  { workspaceId: workspace.id },
                  name,
                  (input.input ?? null) as never,
                  caller,
                ),
              }
            } catch (error) {
              return fail("invalid", said(error))
            }
          }
        bb.implement(installed.call, operate(false))
        bb.implement(installed.query, operate(true))

        // A plugin's code beside a thread it started out of sight calls one of its own
        // operations beside the workspace, as that thread. Only from such a thread, and only
        // of this workspace: anything else is told the same.
        bb.implement(installed.own, async ({ pluginId, threadId, name, input }, { caller }) => {
          await inStep()
          // Asked as the host: the thread's agent, which is calling, is nobody who may read it.
          const found = (await new Promise((resolve) =>
            bb.background(() =>
              bb.call(threads.get, { threadId }).then(resolve, () => resolve(null)),
            ),
          )) as { workspaceId?: string; hiddenBy?: string } | null
          if (found?.hiddenBy !== pluginId || found.workspaceId !== workspace.id) {
            return fail("not_found", "There is no such thread of this plugin's")
          }
          const entry = running.get(pluginId)
          if (entry === undefined) return fail("unavailable", "That plugin has no code running")
          try {
            return {
              result: await entry.plugin.operate(
                { workspaceId: workspace.id },
                name,
                (input ?? null) as never,
                { ...caller, thread: threadId },
              ),
            }
          } catch (error) {
            return fail("invalid", said(error))
          }
        })

        bb.implement(installed.ask, async ({ pluginId, name, payload }, { caller }) => {
          await inStep()
          const entry = running.get(pluginId)
          if (entry === undefined) return fail("not_found", "That plugin is not running here")
          try {
            return {
              result: await entry.plugin.ask(
                workspace.id,
                name,
                (payload ?? null) as never,
                caller,
              ),
            }
          } catch (error) {
            return fail("invalid", said(error))
          }
        })

        const windows = new Map<string, { from: number; count: number }>()
        bb.implement(installed.inbound, async ({ pluginId, name, request }) => {
          const answer = (status: number) => ({ status, headers: {}, body: "" })
          await inStep()
          const entry = running.get(pluginId)
          const route = entry?.manifest.contributes?.routes?.find((one) => one.name === name)
          // One answer for a plugin that is not here and a route it does not state.
          if (entry === undefined || route === undefined) return answer(404)
          if (!(route.methods ?? ["POST"]).some((method) => method === request.method)) {
            return answer(405)
          }
          const now = bb.now()
          let window = windows.get(pluginId)
          if (window === undefined || now - window.from >= 60_000) {
            window = { from: now, count: 0 }
            windows.set(pluginId, window)
          }
          if (++window.count > INBOUND_PER_MINUTE) return answer(429)
          try {
            const made = await entry.plugin.route(workspace.id, name, request)
            const status = made.status ?? 200
            return {
              status: Number.isInteger(status) && status >= 200 && status <= 599 ? status : 200,
              headers: made.headers ?? {},
              body: made.body ?? "",
            }
          } catch (error) {
            // Why it failed is for the workspace's log, never for whoever called from outside.
            bb.log.warn("An installed plugin's route failed", {
              plugin: pluginId,
              route: name,
              reason: said(error),
            })
            return answer(error instanceof BudgetExceeded ? 504 : 502)
          }
        })

        /** The person whose own workspace this is, or null for a team's. */
        const owner = isPersonalWorkspace(workspace.id)
          ? workspace.id.slice("personal:".length)
          : null
        /** Whether a plugin hears an event about a thread: one of this workspace, or one of its person's. */
        const hears = (
          manifest: Manifest,
          event: string,
          thread: { workspaceId: string; createdBy: string | null },
        ) =>
          statedEvents(manifest).some((one) =>
            one.name !== event
              ? false
              : one.of === "mine"
                ? owner !== null && thread.createdBy === owner
                : thread.workspaceId === workspace.id,
          )

        const outbox = workspace.doc(OutboxDoc)
        /**
         * Hand every delivery that is due to its plugin. Each is first taken in the document, so
         * that two flushes at once do not both deliver it, and one whose actor was unloaded in the
         * middle is found again once its lease has run out. One that fails is tried again later,
         * a few times, and then given up on.
         */
        const flush = async (): Promise<void> => {
          const now = bb.now()
          let taken: Delivery[] = []
          await outbox.update((state) => {
            taken = []
            for (const item of state.items) {
              if (item.nextAt > now) continue
              item.nextAt = now + EVENT_LEASE_MS
              item.attempts += 1
              // A plain copy: what the document hands out is only good inside the change.
              taken.push(JSON.parse(JSON.stringify(item)) as Delivery)
            }
          })
          if (taken.length === 0) return
          await inStep()
          const results = await Promise.all(
            taken.map(async (item) => {
              const entry = running.get(item.pluginId)
              // A plugin that is gone, or no longer hears this, has nothing to be told.
              if (entry === undefined) return { id: item.id, error: null }
              try {
                await entry.plugin.event(workspace.id, item.event, item.payload as never)
                return { id: item.id, error: null }
              } catch (error) {
                bb.log.warn("An installed plugin's event handler failed", {
                  plugin: item.pluginId,
                  event: item.event,
                  attempt: item.attempts,
                  reason: said(error),
                })
                return { id: item.id, error: said(error) }
              }
            }),
          )
          const after = bb.now()
          await outbox.update((state) => {
            for (const { id, error } of results) {
              const item = state.items.find((one) => one.id === id)
              if (item === undefined) continue
              const delay = error === null ? undefined : retryMs[item.attempts - 1]
              // Taken out in place: assigning a filtered list stores all of it again.
              if (delay === undefined) state.items.splice(state.items.indexOf(item), 1)
              else item.nextAt = after + delay
            }
          })
        }
        // The threads its plugins set going out of sight, cleared away once idle long enough.
        const sweep = async () => {
          const { nextAt } = await workspace.doc(SweepDoc).get()
          if (nextAt === null || nextAt > bb.now()) return
          const swept = (await new Promise((resolve, reject) =>
            bb.background(() =>
              bb
                .call(threads.sweepHidden, { workspaceId: workspace.id, idleMs: hiddenIdleMs })
                .then(resolve, reject),
            ),
          )) as { deleted: number; nextAt: number | null }
          await workspace.doc(SweepDoc).update((state) => void (state.nextAt = swept.nextAt))
        }
        bb.wake({
          tick: () =>
            sweep().catch((error) => bb.log.warn("installed: sweep", { reason: said(error) })),
          // Due now where it never swept (0): a time, not the epoch, for the alarm it sets.
          next: async () => {
            const { nextAt } = await workspace.doc(SweepDoc).get()
            return nextAt === null ? null : Math.max(nextAt, bb.now())
          },
        })
        bb.wake({
          tick: () =>
            flush().catch((error) => bb.log.warn("installed: events", { reason: said(error) })),
          next: async () => {
            let next: number | null = null
            for (const item of (await outbox.get()).items) {
              if (next === null || item.nextAt < next) next = item.nextAt
            }
            return next
          },
        })

        /** What a thread is, as an event tells it. */
        type Told = {
          id: string
          title: string
          workspaceId: string
          createdBy: string | null
          kind: string
          private: boolean
          status: string
        }
        const resourcesOf = async (threadId: string) =>
          ((await bb.call(resources.list, { threadId }).catch(() => ({ resources: [] }))) as {
            resources: unknown[]
          }).resources
        const statusOf = (thread: Told) =>
          thread.status === "idle" ? "done" : thread.status === "error" ? "failed" : "waiting"
        /** What an event says, or null when it says nothing (a run that is going again). */
        const dataOf = async (
          event: string,
          thread: Told,
        ): Promise<{ id: string; data: JsonObject } | null> => {
          const about = {
            id: thread.id,
            title: thread.title,
            workspaceId: thread.workspaceId,
            createdBy: thread.createdBy,
            kind: thread.kind,
          }
          if (event === "threads.created") {
            return {
              id: `threads.created:${thread.id}`,
              data: { id: thread.id, title: thread.title, kind: thread.kind, createdBy: thread.createdBy },
            }
          }
          if (event === "threads.idle") {
            return {
              id: `threads.idle:${thread.id}:${crypto.randomUUID()}`,
              data: { id: thread.id, title: thread.title, status: statusOf(thread) },
            }
          }
          if (event === "resources.changed") {
            return {
              id: `resources.changed:${thread.id}:${crypto.randomUUID()}`,
              data: { thread: about, resources: (await resourcesOf(thread.id)) as JsonObject[] },
            }
          }
          if (event === "threads.turn") {
            const page = (await bb.call(threads.transcript, {
              threadId: thread.id,
              limit: TURN_ENTRIES,
            })) as TranscriptPage
            const turn = turnOf(page.entries)
            if (turn === null) return null
            return {
              id: `threads.turn:${thread.id}:${turn.lastEntryId}`,
              data: {
                thread: about,
                status: statusOf(thread),
                turn: turn as unknown as JsonObject,
                resources: (await resourcesOf(thread.id)) as JsonObject[],
              },
            }
          }
          return null
        }

        /**
         * Tell the plugins that asked of something that happened to a thread. In the background:
         * a plugin that fails or is slow is logged, tried again later, and never holds up what
         * happened. Private threads are told to nobody, and a thread no person started is not
         * announced as created, so that a plugin which starts threads cannot wake itself for
         * ever. A thread someone started here is also told to their own workspace, for the
         * plugins they installed for themselves (`relayed` is that telling).
         */
        const tell = (events: readonly string[], threadId: string, relayed = false) =>
          bb.background(async () => {
            try {
              await inStep()
              const thread = (await bb.call(threads.get, { threadId })) as unknown as Told
              if (thread.private) return
              if (events.includes("threads.created") && thread.createdBy === null) return
              if (events.includes("threads.idle") && thread.status === "working") return
              if (
                !relayed &&
                thread.createdBy !== null &&
                personalWorkspaceId(thread.createdBy) !== workspace.id
              ) {
                const userId = thread.createdBy
                bb.background(() =>
                  bb
                    .call(installed.forward, { userId, events: [...events], threadId })
                    .then(() => undefined)
                    .catch((error: unknown) =>
                      bb.log.warn("An event could not be told to its starter's workspace", {
                        reason: said(error),
                      }),
                    ),
                )
              }
              const at = bb.now()
              const queued: Delivery[] = []
              for (const event of events) {
                const wanting = [...running.entries()].filter(([, entry]) =>
                  hears(entry.manifest, event, thread),
                )
                if (wanting.length === 0) continue
                const told = await dataOf(event, thread)
                if (told === null) continue
                const payload = {
                  id: told.id,
                  event,
                  workspaceId: thread.workspaceId,
                  at,
                  data: told.data,
                } as JsonObject
                for (const [pluginId] of wanting) {
                  queued.push({
                    id: `${pluginId}:${told.id}`,
                    pluginId,
                    event,
                    payload,
                    attempts: 0,
                    nextAt: at,
                  })
                }
              }
              if (queued.length === 0) return
              await outbox.update((state) => {
                for (const item of queued) {
                  // The same turn told twice (the thread came to rest twice) is one delivery.
                  if (state.items.some((one) => one.id === item.id)) continue
                  state.items.push(item)
                }
                // A plugin that never answers cannot make this grow without end: the oldest go,
                // taken out in place, since a new list would store the whole outbox again.
                if (state.items.length > MAX_OUTBOX) {
                  state.items.splice(0, state.items.length - MAX_OUTBOX)
                }
              })
              await flush()
            } catch (error) {
              bb.log.warn("An event could not be told to installed plugins", {
                reason: said(error),
              })
            }
          })
        bb.on(threads.created, ({ threadId }) => tell(["threads.created"], threadId))
        bb.on(threads.idle, ({ threadId }) => tell(["threads.idle", "threads.turn"], threadId))
        bb.on(resources.changed, ({ threadId }) => tell(["resources.changed"], threadId))
        bb.implement(installed.relay, async ({ events, threadId }) => {
          // Only a person's own workspace hears of their threads elsewhere.
          if (owner !== null) tell(events, threadId, true)
          return { ok: true as const }
        })
        bb.onStart(() => inStep())

        /** Take a plugin in: check it against its own manifest, and keep it. */
        const take = async (input: Bundle, by: string, bundle?: string) => {
          let manifest: Manifest
          try {
            manifest = parseManifest(input.manifest)
          } catch (error) {
            return fail("invalid", error instanceof Error ? error.message : String(error))
          }
          if (manifest.runtime === "node") {
            fail(
              "invalid",
              "This plugin needs Node, so it cannot run sandboxed. It can be loaded on a deployment you run yourself.",
            )
          }
          if (manifest.core === true) fail("invalid", "An installed plugin cannot be a core one")
          const before = (await all()).find((one) => one.id === manifest.id)
          if (before === undefined && (await all()).length >= MAX_INSTALLED) {
            fail("conflict", `A workspace can install at most ${MAX_INSTALLED} plugins`)
          }
          const code = input.code ?? ""
          const frames = input.frames ?? {}
          const brought = input.skills ?? {}
          // The manifest is the whole of what it may be: a page it does not name is not kept,
          // and one it names must have come with it.
          const named = new Set(
            (manifest.contributes?.ui ?? []).flatMap((entry) =>
              entry.frame === undefined ? [] : [entry.frame.replace(/^\.\//, "")],
            ),
          )
          if (named.size > MAX_FRAMES) fail("invalid", `A plugin has at most ${MAX_FRAMES} pages`)
          for (const file of named) {
            if (frames[file] === undefined)
              fail("invalid", `The page "${file}" did not come with it`)
          }
          for (const file of Object.keys(frames)) {
            if (!named.has(file)) fail("invalid", `The manifest names no page "${file}"`)
          }
          if (Object.keys(brought).length > MAX_SKILLS) {
            fail("invalid", `A plugin brings at most ${MAX_SKILLS} skills`)
          }
          const acts =
            manifest.contributes?.tools === "dynamic" ||
            (manifest.contributes?.tools ?? []).length > 0 ||
            (manifest.contributes?.hooks ?? []).length > 0 ||
            (manifest.contributes?.sections ?? []).some((section) => section.text === undefined)
          if (code === "" && acts) {
            fail("invalid", "Its manifest states tools, hooks or sections that need a server part")
          }
          const hash = await sha256(
            [JSON.stringify(manifest), code, JSON.stringify(frames), JSON.stringify(brought)].join(
              "\n",
            ),
          )
          // Its skills are the workspace's from here on, like any written there. Ones the
          // version before brought and this one does not are taken away again.
          for (const [name, files] of Object.entries(brought)) {
            await bb.call(skills.save, { name, files })
          }
          for (const name of before?.skills ?? []) {
            if (brought[name] !== undefined) continue
            await bb.call(skills.remove, { name }).catch(() => undefined)
          }
          const plugin: Installed = {
            id: manifest.id,
            manifest,
            hash,
            installedBy: by,
            installedAt: bb.now(),
            hasCode: code !== "",
            frames: [...named],
            skills: Object.keys(brought),
            ...(bundle === undefined ? {} : { bundle }),
          }
          // The code first: a manifest must never be listed without the code it was hashed with.
          await workspace.doc(codeDoc(manifest.id)).update((state) => {
            state.code = code
          })
          await workspace.doc(framesDoc(manifest.id)).update((state) => {
            state.files = { ...frames }
          })
          await index.update((state) => {
            state.plugins[manifest.id] = plugin as unknown as JsonObject
          })
          bb.emit(installed.changed, { workspaceId: workspace.id })
          bb.changed(installed.list)
          await inStep()
          return {
            plugin,
            widened:
              before === undefined
                ? []
                : widened(before.manifest.permissions, manifest.permissions),
          }
        }

        bb.implement(installed.install, (input, { caller }) => take(input, caller.user ?? ""))
        bb.implement(installed.installAs, ({ by, bundle }) => take(bundle, by))

        /** The catalog as its keeper wrote it, or null where the deployment names none. */
        const listing = async (): Promise<{ at: URL; name: string; plugins: Listed[] } | null> => {
          const address = bb.env.DOCODE_PLUGIN_CATALOG
          if (address === undefined || address === "") return null
          const at = new URL(address)
          const text = await fetched(at)
          let read: { name?: unknown; plugins?: unknown }
          try {
            read = JSON.parse(text) as typeof read
          } catch {
            return fail("unavailable", "The plugin catalog could not be read")
          }
          const plugins = (Array.isArray(read.plugins) ? read.plugins : []).flatMap((one) => {
            const entry = one as Partial<Listed> | null
            return entry !== null &&
              typeof entry === "object" &&
              typeof entry.id === "string" &&
              typeof entry.bundle === "string" &&
              typeof entry.hash === "string" &&
              /^[0-9a-f]{64}$/.test(entry.hash)
              ? [entry as Listed]
              : []
          })
          // A deployment that was given the catalog's key offers only what the key signed.
          const key = bb.env.DOCODE_PLUGIN_CATALOG_KEY
          const vouched: Listed[] = []
          for (const entry of plugins) {
            const signed =
              key !== undefined &&
              key !== "" &&
              (await verifyEntry(key, entry.id, entry.hash, entry.signature))
            if (key !== undefined && key !== "" && !signed) continue
            vouched.push({ ...entry, signed })
          }
          return {
            at,
            name: typeof read.name === "string" ? read.name : at.hostname,
            plugins: vouched,
          }
        }
        /** Fetch something the catalog names, through the guard on where this server connects. */
        const fetched = async (url: URL): Promise<string> => {
          const guarded = guardedFetch(network, bb.env.DOCODE_ALLOW_PRIVATE_HOSTS === "1")
          let answer: { ok: boolean; status: number; text: string }
          try {
            // The limit is on the whole answer, its body too, and is cleared once that is read.
            answer = await withTimeout(CATALOG_TIMEOUT_MS, async (signal) => {
              const response = await guarded(url, { signal })
              const { ok, status } = response
              if (ok) return { ok, status, text: await response.text() }
              await response.body?.cancel().catch(() => undefined)
              return { ok, status, text: "" }
            })
          } catch (error) {
            return fail(
              "unavailable",
              `The plugin catalog could not be reached: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
          if (!answer.ok) {
            return fail("unavailable", `The plugin catalog answered ${answer.status}`)
          }
          const { text } = answer
          if (text.length > MAX_BUNDLE) fail("invalid", "That is too large to be a plugin")
          return text
        }

        bb.implement(installed.catalog, async () => {
          const listed = await listing()
          if (listed === null) return { name: null, plugins: [] }
          const have = new Map((await all()).map((plugin) => [plugin.id, plugin]))
          return {
            name: listed.name,
            plugins: listed.plugins.map((entry) => ({
              id: entry.id,
              name: typeof entry.name === "string" ? entry.name : entry.id,
              description: typeof entry.description === "string" ? entry.description : null,
              version: typeof entry.version === "string" ? entry.version : null,
              publisher: typeof entry.publisher === "string" ? entry.publisher : null,
              reviewed: entry.reviewed === true,
              signed: entry.signed === true,
              hash: entry.hash,
              installed: have.has(entry.id),
              current: have.get(entry.id)?.bundle === entry.hash,
            })),
          }
        })

        bb.implement(installed.installListed, async ({ pluginId }, { caller }) => {
          const listed = await listing()
          const entry = listed?.plugins.find((one) => one.id === pluginId)
          if (listed === null || listed === undefined || entry === undefined) {
            return fail("not_found", "The catalog lists no such plugin")
          }
          const text = await fetched(new URL(entry.bundle, listed.at))
          // What was listed is what gets installed: a bundle that changed since is not it.
          if ((await sha256(text)) !== entry.hash) {
            return fail("conflict", "What the catalog serves for this plugin is not what it lists")
          }
          let bundle: Bundle
          try {
            bundle = JSON.parse(text) as Bundle
          } catch {
            return fail("invalid", "The plugin's bundle could not be read")
          }
          if (bundle.manifest?.id !== pluginId) {
            return fail("invalid", "The bundle is of another plugin than the one listed")
          }
          return take(bundle, caller.user ?? "", entry.hash)
        })

        bb.implement(installed.uninstall, async ({ pluginId }) => {
          const before = (await all()).find((one) => one.id === pluginId)
          const removed = await index.update((state) => {
            if (state.plugins[pluginId] === undefined) return false
            delete state.plugins[pluginId]
            return true
          })
          if (!removed) fail("not_found", "There is no such plugin installed here")
          await workspace.doc(codeDoc(pluginId)).update((state) => {
            state.code = ""
          })
          await workspace.doc(framesDoc(pluginId)).update((state) => {
            state.files = {}
          })
          await workspace.doc(secretsDoc(pluginId)).update((state) => {
            state.values = {}
          })
          for (const name of before?.skills ?? []) {
            await bb.call(skills.remove, { name }).catch(() => undefined)
          }
          bb.emit(installed.changed, { workspaceId: workspace.id })
          bb.changed(installed.list)
          await inStep()
          return { ok: true as const }
        })

        bb.implement(installed.setSecret, async ({ pluginId, name, value }) => {
          const plugin = (await all()).find((one) => one.id === pluginId)
          if (plugin === undefined)
            return fail("not_found", "There is no such plugin installed here")
          if (plugin.manifest.permissions?.secrets?.[name] === undefined) {
            return fail("invalid", `${pluginId} states no secret called ${name}`)
          }
          await workspace.doc(secretsDoc(pluginId)).update((state) => {
            if (value === "") delete state.values[name]
            else state.values[name] = value
          })
          bb.changed(installed.secrets)
          return { ok: true as const }
        })
        bb.implement(installed.secrets, async ({ pluginId }) => {
          const plugin = (await all()).find((one) => one.id === pluginId)
          if (plugin === undefined)
            return fail("not_found", "There is no such plugin installed here")
          const { values } = await workspace.doc(secretsDoc(pluginId)).get()
          return {
            secrets: Object.entries(plugin.manifest.permissions?.secrets ?? {}).map(
              ([name, use]) => ({ name, host: use.host, given: values[name] !== undefined }),
            ),
          }
        })
        bb.implement(installed.secretValue, async ({ pluginId, name }) => ({
          value: (await workspace.doc(secretsDoc(pluginId)).get()).values[name] ?? null,
        }))

        bb.implement(installed.frame, async ({ pluginId, file }) => {
          const plugin = (await all()).find((one) => one.id === pluginId)
          const html = (await workspace.doc(framesDoc(pluginId)).get()).files[file]
          if (plugin === undefined || html === undefined) {
            return fail("not_found", "There is no such page")
          }
          const media = (plugin.manifest.permissions?.egress ?? []).filter(
            (host): host is string => typeof host === "string" && MEDIA_HOST.test(host),
          )
          return { html, media, contentSecurityPolicy: pluginPagePolicy(media) }
        })

        bb.implement(installed.code, async ({ pluginId }) => {
          if ((await index.get()).plugins[pluginId] === undefined) return { code: null }
          const { code } = await workspace.doc(codeDoc(pluginId)).get()
          return { code: code === "" ? null : code }
        })
        return
      }

      const thread = bb.thread
      if (bb.realm !== "thread" || thread === null) return
      /** What is loaded into this thread, by plugin id, with the hash it was loaded at. */
      const running = new Map<string, { hash: string; plugin: SandboxedPlugin }>()
      let lookedAt = 0
      let looking: Promise<void> | undefined

      /** Bring what runs in this thread in step with what its workspace has installed. */
      const sync = (fresh = false): Promise<void> => {
        if (looking !== undefined) return looking
        if (!fresh && bb.now() - lookedAt < KEEP_MS) return Promise.resolve()
        const look = async () => {
          try {
            // A thread that has not been set up yet is in no workspace.
            if (thread.workspaceId === "") return
            const isolate = bb.pick(installed.isolate)
            // The workspace's own, and then the ones whoever started the thread installed for
            // themselves: those come along into the threads that person starts, and no others.
            // Where both have one of an id, the workspace's stands.
            const { createdBy } = await thread.info()
            const own = createdBy === null ? null : personalWorkspaceId(createdBy)
            const homes = [
              thread.workspaceId,
              ...(own === null || own === thread.workspaceId ? [] : [own]),
            ]
            const plugins: (Installed & { home: string })[] = []
            for (const home of homes) {
              const listed = await bb.call(installed.list, { workspaceId: home })
              for (const plugin of listed.plugins) {
                if (plugins.some((one) => one.id === plugin.id)) continue
                plugins.push({ ...plugin, home })
              }
            }
            lookedAt = bb.now()
            const wanted = new Map(plugins.map((plugin) => [plugin.id, plugin]))
            for (const [id, { hash }] of [...running]) {
              if (wanted.get(id)?.hash === hash) continue
              await bb.plugins.unload(id)
              running.delete(id)
            }
            for (const plugin of plugins) {
              if (running.has(plugin.id)) continue
              // One that is only what its manifest says runs no code, and needs nowhere to run it.
              let code: string | null = null
              if (plugin.hasCode !== false) {
                if (isolate === null) {
                  bb.log.warn("This deployment has nowhere to run an installed plugin", {
                    plugin: plugin.id,
                  })
                  continue
                }
                code = (
                  await bb.call(installed.code, { workspaceId: plugin.home, pluginId: plugin.id })
                ).code
                if (code === null) continue
              }
              try {
                const sandboxed = sandboxedPlugin({
                  manifest: plugin.manifest,
                  ...(code === null || isolate === null
                    ? {}
                    : {
                        // Named for the workspace too: two workspaces must never share an isolate.
                        isolate: isolate({
                          id: `${plugin.id}@${plugin.hash.slice(0, 16)}:${plugin.home}`,
                          code,
                        }),
                      }),
                  operation: (name) => OPERATIONS[name] ?? null,
                  ...asking(plugin.home),
                  // From one of its own hidden threads, which are in its workspace: its own
                  // operations there.
                  own: async (name, input, threadId) =>
                    (
                      await bb.call(installed.own, {
                        workspaceId: plugin.home,
                        pluginId: plugin.id,
                        threadId,
                        name,
                        input,
                      })
                    ).result as never,
                  allowPrivateHosts: bb.env.DOCODE_ALLOW_PRIVATE_HOSTS === "1",
                  // Kept with the workspace the plugin is installed in, and asked for there
                  // each time: a thread holds no secret of its own.
                  secret: async (name) =>
                    (
                      await bb.call(installed.secretValue, {
                        workspaceId: plugin.home,
                        pluginId: plugin.id,
                        name,
                      })
                    ).value ?? undefined,
                })
                await bb.plugins.load(sandboxed)
                running.set(plugin.id, { hash: plugin.hash, plugin: sandboxed })
              } catch (error) {
                bb.log.warn("An installed plugin could not be loaded", {
                  plugin: plugin.id,
                  reason: error instanceof Error ? error.message : String(error),
                })
              }
            }
          } catch (error) {
            bb.log.warn("The workspace's installed plugins could not be read", {
              reason: error instanceof Error ? error.message : String(error),
            })
          }
        }
        // Cleared in a step of its own: a look that returns at once would otherwise clear it
        // before it was set, and nothing would ever look again.
        looking = look().finally(() => {
          looking = undefined
        })
        return looking
      }

      bb.implement(installed.request, async ({ pluginId, name, payload }, { caller }) => {
        await sync()
        const entry = running.get(pluginId)
        if (entry === undefined)
          return fail("not_found", "That plugin is not running in this thread")
        try {
          return {
            result: await entry.plugin.request(thread.id, name, (payload ?? null) as never, caller),
          }
        } catch (error) {
          return fail("invalid", error instanceof Error ? error.message : String(error))
        }
      })

      bb.implement(installed.operate, async ({ pluginId, name, read, input }, { caller }) => {
        await sync()
        const entry = running.get(pluginId)
        if (entry === undefined)
          return fail("not_found", "That plugin is not running in this thread")
        // Looked at again here, against the manifest this thread really runs: a personal plugin
        // of whoever started the thread may share an id with one the workspace has.
        const stated = statedOperations(entry.plugin.manifest).find((one) => one.name === name)
        if (stated === undefined || (read && stated.kind !== "read")) {
          return fail("not_found", `${pluginId} states no such operation in its manifest`)
        }
        try {
          return {
            result: await entry.plugin.operate(
              { threadId: thread.id },
              name,
              (input ?? null) as never,
              caller,
            ),
          }
        } catch (error) {
          return fail("invalid", error instanceof Error ? error.message : String(error))
        }
      })

      bb.implement(installed.measure, async ({ calls = 200, fresh = 10, concurrent = 50 }) => {
        const make = bb.pick(installed.isolate)
        if (make === null) return fail("unavailable", "This deployment has nowhere to run a plugin")
        // A plugin that does nothing: a hook that lets everything through, and a tool that asks
        // the host for one document and answers.
        const code = `export default function server(bb) {
  bb.agent.extend({
    tools: [{ name: "ask", execute: async () => { await bb.thread.doc({ kind: "m", initial: () => ({}) }).get(); return { content: [] } } }],
    hooks: [{ handlers: { beforeTool: () => undefined } }],
  })
}`
        const capabilities = {
          call: async () => null,
          docGet: async () => ({ value: null, rev: 0 }),
          docSet: async () => true,
          commit: async () => true,
          report: async () => undefined,
          tools: async () => [],
          fetch: async () => ({ status: 204, headers: {}, body: "", encoding: "text" as const }),
          next: async () => null,
          complete: async () => ({ text: "", usage: { inputTokens: 0, outputTokens: 0, cost: 0 } }),
          publish: async () => undefined,
          decide: async () => ({
            answers: {},
            usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
          }),
          listModels: async () => ({ models: [], defaults: { decide: null, chat: null } }),
          log: async () => undefined,
        }
        const caller = {
          user: null,
          door: "http",
          thread: thread.id,
          workspace: thread.workspaceId,
        }
        const hook = {
          kind: "hook" as const,
          on: "beforeTool",
          payload: [{ name: "bash" }],
          caller,
        }
        const tool = { kind: "tool" as const, name: "ask", args: {}, caller }
        // The clock of a Worker moves only when it waits on something, and every call here does.
        const timed = async (work: () => Promise<unknown>) => {
          const from = Date.now()
          await work()
          return Date.now() - from
        }
        const stamp = `${bb.now()}-${Math.random().toString(36).slice(2)}`
        const cold: number[] = []
        for (let index = 0; index < fresh; index++) {
          const isolate = make({ id: `measure-${stamp}-${index}:${thread.workspaceId}`, code })
          cold.push(await timed(() => isolate.invoke(hook, capabilities)))
        }
        const isolate = make({ id: `measure-${stamp}-0:${thread.workspaceId}`, code })
        const run = async (invocation: typeof hook | typeof tool) => {
          const totalMs = await timed(async () => {
            for (let index = 0; index < calls; index++)
              await isolate.invoke(invocation, capabilities)
          })
          return { calls, totalMs, meanMs: Number((totalMs / calls).toFixed(3)) }
        }
        const warm = await run(hook)
        const warmWithCall = await run(tool)
        const atOnce = {
          calls: concurrent,
          totalMs: await timed(() =>
            Promise.all(
              Array.from({ length: concurrent }, () => isolate.invoke(hook, capabilities)),
            ),
          ),
        }
        return { cold, warm, warmWithCall, atOnce }
      })

      // Waited for: a thread that was unloaded and is loaded again has what was installed back
      // before it answers anything, so a tool of a plugin is never missing for a moment.
      bb.onStart(() => sync())
      // Looked at again before each message goes in, so that what was just installed or removed
      // is in place for the request the message starts.
      bb.on(threads.send, async (_input, next) => {
        await sync(true)
        return next()
      })
    },
  })
}

export const installedPlugin = createInstalledPlugin()
