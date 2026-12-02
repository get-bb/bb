import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  definePlugin,
  deny,
  doc,
  fail,
  type Manifest,
  OpError,
  parseManifest,
  type PluginDefinition,
  threadHost,
  widened,
} from "@do-code/plugin"
import { GenerationTask, hook } from "@do-code/plugin/agent"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import type { PendingRequest } from "@do-code/protocol"
import type { JsonObject } from "@earendil-works/pi-durable"
import type { GitData } from "../git/contract.ts"
import { machines } from "../machines/contract.ts"
import { resources } from "../resources/contract.ts"
import { type Approval, type RepositoryPlugin, repoPlugins } from "./contract.ts"
import { readTar } from "./tar.ts"

/** The most a repository's plugins may weigh, all together, as an archive. */
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024

const ApprovalsDoc = doc<{ repositories: Record<string, Record<string, Approval>> }>(
  "repoPlugins.approvals",
  () => ({ repositories: {} }),
)

type Found = RepositoryPlugin & { files: { path: string; bytes: Uint8Array }[]; server: string }

type Asked = Omit<RepositoryPlugin, "state"> & { at: number }

/**
 * What a thread asked a person about, so that the same question is not put twice. A manifest
 * is JSON as it was read from the repository, and is kept as that.
 */
const AskedDoc = doc<{ requests: Record<string, JsonObject> }>("repoPlugins.asked", () => ({
  requests: {},
}))
const askedOf = (stored: JsonObject | undefined) => stored as unknown as Asked | undefined

type Kept = { repository: string; hash: string; manifest: Manifest; server: string }

/**
 * What runs in a thread, written down, so that a thread loaded again has its repository's
 * plugins back before it answers anything, without asking the machine: a machine may be asleep,
 * and waking it only to open a thread would be wrong. What the repository says now is still
 * looked at afterwards, as before.
 */
const RunningDoc = doc<{ plugins: Record<string, JsonObject> }>("repoPlugins.running", () => ({
  plugins: {},
}))

async function sha256(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes
  const digest = await crypto.subtle.digest("SHA-256", data.slice().buffer)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * Prints where the repository is cloned from, its default branch, and the id of the tree that
 * holds its plugins on that branch (`none` where it has none). Cheap enough to ask after every
 * round of tool calls: the plugins are only read again when that tree is another one.
 *
 * What is in a thread's worktree is not read: a branch that edits a plugin changes nothing
 * until the edit reaches the default branch and is approved there.
 */
const LOOK = `origin=$(git config --get remote.origin.url || git rev-parse --show-toplevel)
ref=$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null || git symbolic-ref -q --short HEAD 2>/dev/null || echo HEAD)
echo "$origin"
echo "$ref"
git rev-parse -q --verify "$ref:.bb/plugins" 2>/dev/null || echo none`

/** Prints every plugin under the tree named in "$TREE", as a base64 tar archive. */
const READ = `git archive --format=tar --prefix=.bb/plugins/ "$TREE" | base64 -w0`

/**
 * Plugins in a repository's folder: `.bb/plugins/<id>/`, under version control and review like
 * the rest of the code. They apply to a thread while the thread tracks the repository.
 *
 * Files in a repository can be changed by anyone who can push, and by the agent in its own
 * worktree. So code runs only at a hash a person approved, read from the default branch, and
 * the agent can never approve. On a deployment whose operator and people are the same party
 * the approved copy is loaded into the thread's own process; that is this plugin, which only a
 * Node deployment has.
 */
export const repoPluginsPlugin = definePlugin({
  manifest: {
    id: "repo-plugins",
    name: "Repository plugins",
    description:
      "Loads the plugins a repository carries in .bb/plugins, at a hash a person approved.",
    runtime: "node",
    requires: ["machines", "resources"],
    permissions: { computer: "exec" },
  },
  contracts: [repoPlugins],
  server(bb: TrustedServerApi) {
    if (bb.realm === "workspace" && bb.workspace !== null) {
      const approvals = bb.workspace.doc(ApprovalsDoc)
      const workspaceId = bb.workspace.id
      bb.implement(repoPlugins.approvals, async () => ({
        approvals: (await approvals.get()).repositories,
      }))
      bb.implement(repoPlugins.approve, async ({ repository, pluginId, approval }) => {
        await approvals.update((state) => {
          // Assigned in two steps: a document's draft only sees what is written through it.
          if (state.repositories[repository] === undefined) state.repositories[repository] = {}
          state.repositories[repository]![pluginId] = approval
        })
        bb.emit(repoPlugins.changed, { workspaceId })
        return { ok: true as const }
      })
      bb.implement(repoPlugins.revoke, async ({ repository, pluginId }) => {
        await approvals.update((state) => {
          delete state.repositories[repository]?.[pluginId]
        })
        bb.emit(repoPlugins.changed, { workspaceId })
        return { ok: true as const }
      })
      return
    }

    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return
    const threadId = thread.id
    const asked = thread.doc(AskedDoc)
    const root = resolve(bb.env.DOCODE_DATA_DIR ?? ".data", "repo-plugins")
    const kept = thread.doc(RunningDoc)
    /** What is loaded into this thread, by plugin id, with the hash it was loaded at. */
    const running = new Map<string, string>()
    /** What the last look found, for the list and for answering a request. */
    let found: Found[] = []
    const listeners = new Set<() => void>()

    /** What was last read from each repository, by the tree its plugins were in. */
    const seen = new Map<string, { tree: string; plugins: Found[] }>()

    /** The plugins on the default branch of the repository at `path`. */
    const read = async (machine: string, path: string): Promise<Found[]> => {
      const key = `${machine}:${path}`
      // A look is nobody's use of the machine: a sandbox that was stopped is left stopped, and
      // what was last read from it stands until it is running again.
      const looked = await bb
        .call(machines.exec, {
          threadId,
          machine,
          cwd: path,
          command: LOOK,
          timeoutMs: 15_000,
          wake: false,
        })
        .catch(() => undefined)
      if (looked === undefined) return (seen.get(key)?.plugins ?? []).map((one) => ({ ...one }))
      if (looked.exitCode !== 0) return []
      const [origin = "", _ref = "", tree = "none"] = looked.output.trim().split("\n")
      if (origin === "" || tree === "none") {
        seen.delete(key)
        return []
      }
      const known = seen.get(key)
      if (known?.tree === tree) return known.plugins.map((plugin) => ({ ...plugin }))
      const out = await bb.call(machines.exec, {
        threadId,
        machine,
        cwd: path,
        command: READ,
        env: { TREE: tree },
        timeoutMs: 30_000,
      })
      if (out.exitCode !== 0) return []
      const encoded = out.output
      if (encoded.trim() === "") return []
      if (encoded.length > MAX_ARCHIVE_BYTES * 1.4) {
        bb.log.warn("A repository's plugins are too large to load", { repository: origin })
        return []
      }
      const archive = Uint8Array.from(atob(encoded.trim()), (char) => char.charCodeAt(0))
      const byPlugin = new Map<string, { path: string; bytes: Uint8Array }[]>()
      for (const file of readTar(archive)) {
        const match = /^\.bb\/plugins\/([a-z][a-z0-9-]*)\/(.+)$/.exec(file.path)
        if (match === null) continue
        const files = byPlugin.get(match[1]!) ?? []
        files.push({ path: match[2]!, bytes: file.bytes })
        byPlugin.set(match[1]!, files)
      }
      const plugins: Found[] = []
      for (const [id, files] of byPlugin) {
        try {
          const manifestFile =
            files.find((file) => file.path === "bb.manifest.json") ??
            files.find((file) => file.path === "package.json")
          if (manifestFile === undefined) continue
          const parsed = JSON.parse(new TextDecoder().decode(manifestFile.bytes)) as {
            bb?: unknown
          }
          const stated = manifestFile.path === "package.json" ? parsed.bb : parsed
          // The folder's name is the plugin's id, whatever the file says.
          const manifest = parseManifest({ ...(stated as object), id })
          // The identity of a plugin is the hash of its manifest and its files together.
          const listing: [string, string][] = []
          for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
            listing.push([file.path, await sha256(file.bytes)])
          }
          plugins.push({
            repository: origin,
            id,
            manifest,
            hash: await sha256(JSON.stringify(listing)),
            state: "waiting",
            widened: [],
            files,
            server: manifest.parts?.server ?? "server.ts",
          })
        } catch (error) {
          bb.log.warn("A repository's plugin could not be read", {
            repository: origin,
            plugin: id,
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      }
      seen.set(key, { tree, plugins })
      return plugins.map((plugin) => ({ ...plugin }))
    }

    /** Put a plugin's files where Node can import them, once per hash, and import its server part. */
    const load = async (
      plugin: Pick<Found, "hash" | "manifest" | "server"> & { files?: Found["files"] },
    ): Promise<PluginDefinition | undefined> => {
      const dir = join(root, plugin.hash)
      if (!existsSync(dir)) {
        // Only what was read from the repository can be put there.
        if (plugin.files === undefined) return undefined
        for (const file of plugin.files) {
          const target = resolve(dir, file.path)
          if (!target.startsWith(`${dir}/`)) continue
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, file.bytes)
        }
        // So that the plugin's imports of the plugin API find the deployment's own copy.
        const modules = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules")
        if (existsSync(modules)) symlinkSync(modules, join(dir, "node_modules"), "dir")
      }
      const entry = resolve(dir, plugin.server)
      if (!entry.startsWith(`${dir}/`) || !existsSync(entry)) return undefined
      const module = (await import(pathToFileURL(entry).href)) as {
        default?: unknown
        server?: unknown
      }
      const exported = module.default ?? module.server
      const server =
        typeof exported === "function"
          ? (exported as PluginDefinition["server"])
          : (exported as PluginDefinition | undefined)?.server
      if (server === undefined) return undefined
      return { manifest: plugin.manifest as Manifest, server }
    }

    let looking: Promise<void> | undefined
    let again = false
    /** Look at the repositories the thread tracks, and bring what runs in step with what is approved. */
    const sync = (): Promise<void> => {
      if (looking !== undefined) {
        again = true
        return looking
      }
      const look = async () => {
        try {
          const { resources: tracked } = await bb.call(resources.list, { threadId })
          const places = new Map<string, { machine: string; path: string }>()
          for (const resource of tracked) {
            if (resource.kind !== "worktree" && resource.kind !== "repository") continue
            const data = resource.data as GitData | null
            if (data === null || typeof data.machine !== "string") continue
            const path = data.repository ?? data.path
            places.set(`${data.machine}:${path}`, { machine: data.machine, path })
          }
          const next: Found[] = []
          for (const { machine, path } of places.values()) {
            next.push(...(await read(machine, path).catch(() => [])))
          }
          const { approvals } =
            next.length === 0 ? { approvals: {} } : await bb.call(repoPlugins.approvals, {})
          const wanted = new Map<string, Found>()
          for (const plugin of next) {
            const approved = approvals[plugin.repository]?.[plugin.id]
            if (approved?.hash === plugin.hash) {
              plugin.state = "approved"
              if (!wanted.has(plugin.id)) wanted.set(plugin.id, plugin)
            } else if (approved !== undefined) {
              plugin.state = "changed"
              plugin.widened = widened(approved.permissions, plugin.manifest.permissions)
            }
          }
          // What is no longer approved, or whose repository is no longer tracked, stops.
          const before = JSON.stringify([...running])
          for (const [id, hash] of [...running]) {
            if (wanted.get(id)?.hash === hash) continue
            await bb.plugins.unload(id)
            running.delete(id)
          }
          for (const [id, plugin] of wanted) {
            if (running.has(id)) continue
            try {
              const definition = await load(plugin)
              if (definition === undefined) {
                bb.log.warn("A repository's plugin has no server part to load", { plugin: id })
                continue
              }
              await bb.plugins.load(definition)
              running.set(id, plugin.hash)
            } catch (error) {
              bb.log.warn("A repository's plugin could not be loaded", {
                plugin: id,
                reason: error instanceof Error ? error.message : String(error),
              })
            }
          }
          if (JSON.stringify([...running]) !== before) {
            await kept.update((state) => {
              state.plugins = Object.fromEntries(
                [...wanted]
                  .filter(([id]) => running.has(id))
                  .map(([id, plugin]) => [
                    id,
                    {
                      repository: plugin.repository,
                      hash: plugin.hash,
                      manifest: plugin.manifest,
                      server: plugin.server,
                    } as unknown as JsonObject,
                  ]),
              )
            })
          }
          // Each copy that is not approved is asked about once, in the thread that found it.
          const waiting = next.filter((plugin) => plugin.state !== "approved")
          await asked.update((state) => {
            const still = new Set(waiting.map((plugin) => `${plugin.repository} ${plugin.hash}`))
            for (const [id, stored] of Object.entries(state.requests)) {
              const request = askedOf(stored)!
              if (!still.has(`${request.repository} ${request.hash}`)) delete state.requests[id]
            }
            for (const { files: _files, server: _server, state: _state, ...plugin } of waiting) {
              const id = `rp_${plugin.hash.slice(0, 16)}`
              state.requests[id] ??= { ...plugin, at: bb.now() } as unknown as JsonObject
            }
          })
          found = next
          for (const listener of listeners) listener()
        } catch (error) {
          bb.log.warn("A thread's repositories could not be looked at for plugins", {
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      }
      // One look after another for as long as something asked meanwhile, all as the one piece
      // of work whoever is waiting waits for: a second look that nobody waited for could be
      // cut off by the thread being unloaded.
      looking = (async () => {
        do {
          again = false
          await look()
        } while (again)
      })().finally(() => {
        looking = undefined
      })
      return looking
    }

    // Looked at as work of the plugin's own that the thread stays loaded for: a look that was
    // cut off by unloading would leave a plugin running that is no longer approved.
    const soon = () => bb.background(() => sync())
    bb.on(resources.changed, soon)
    // A commit to a default branch is a tool call like any other: look again after each round.
    bb.agent.extend({
      hooks: [
        hook(GenerationTask, {
          afterTools: () => {
            soon()
            return undefined
          },
        }),
      ],
    })
    // Before the thread answers anything: what it was running when it was last loaded, as
    // long as each is still the approved copy. Then a look at the repositories themselves.
    bb.onStart(async () => {
      try {
        const stored = Object.entries((await kept.get()).plugins)
        if (stored.length > 0) {
          const { approvals } = await bb.call(repoPlugins.approvals, {})
          for (const [id, entry] of stored) {
            const plugin = entry as unknown as Kept
            if (approvals[plugin.repository]?.[id]?.hash !== plugin.hash) continue
            const definition = await load(plugin)
            if (definition === undefined) continue
            await bb.plugins.load(definition)
            running.set(id, plugin.hash)
          }
        }
      } catch (error) {
        bb.log.warn("A thread's repository plugins could not be brought back", {
          reason: error instanceof Error ? error.message : String(error),
        })
      }
      soon()
    })

    const describe = (request: Omit<RepositoryPlugin, "state">): PendingRequest => {
      const permissions = Object.entries(request.manifest.permissions ?? {})
        .map(
          ([name, value]) =>
            `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
        )
        .join("\n")
      return {
        id: `rp_${request.hash.slice(0, 16)}`,
        plugin: "repo-plugins",
        kind: "plugin-approval",
        title: `Run the plugin "${request.manifest.name ?? request.id}" from ${request.repository}?`,
        detail: [
          request.manifest.description,
          permissions === "" ? "It asks for no permissions." : `It asks for:\n${permissions}`,
          ...(request.widened.length === 0
            ? []
            : [`New since it was last approved: ${request.widened.join(", ")}`]),
          "It will run in every thread of this workspace that works on the repository, at exactly this version.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        data: { repository: request.repository, pluginId: request.id, hash: request.hash },
        actions: [
          { id: "approve", label: "Approve", tone: "primary" },
          { id: "later", label: "Not now" },
        ],
        answer: repoPlugins.answer.name,
        createdAt: 0,
      }
    }

    bb.add(threadHost.requests, {
      id: "repo-plugins",
      list: async () =>
        Object.values((await asked.get()).requests).map((stored) => {
          const request = askedOf(stored)!
          return { ...describe(request), createdAt: request.at }
        }),
      watch: async (listener) => (await asked.watch?.(listener)) ?? (() => {}),
    })

    bb.implement(repoPlugins.list, async () => {
      await sync()
      return {
        plugins: found.map(({ files: _files, server: _server, ...plugin }) => plugin),
      }
    })

    bb.implement(repoPlugins.answer, async ({ requestId, action }, { caller }) => {
      // Approving a plugin is an ability that always asks a person, and never the agent.
      if (caller.door === "agent" || caller.user === null)
        deny("Only a person can approve a plugin")
      if (caller.role === "member") {
        throw new OpError("forbidden", "Only an admin can approve a repository's plugin")
      }
      const request = askedOf((await asked.get()).requests[requestId])
      if (request === undefined) fail("not_found", "That request is no longer open")
      if (action === "approve") {
        await bb.call(repoPlugins.approve, {
          repository: request!.repository,
          pluginId: request!.id,
          approval: {
            hash: request!.hash,
            permissions: request!.manifest.permissions ?? {},
            approvedBy: caller.user!,
            approvedAt: bb.now(),
          },
        })
      }
      await asked.update((state) => {
        delete state.requests[requestId]
      })
      if (action === "approve") await sync()
      return { ok: true as const }
    })
  },
})
