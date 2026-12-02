import {
  definePlugin,
  deny,
  doc,
  fail,
  type Manifest,
  OpError,
  parseManifest,
  threadHost,
  timeline,
  widened,
} from "@do-code/plugin"
import { defineTool, section, Type } from "@do-code/plugin/agent"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { sandboxedPlugin } from "@do-code/isolate"
import { isPersonalWorkspace, type PendingRequest, personalWorkspaceId } from "@do-code/protocol"
import type { JsonObject } from "@earendil-works/pi-durable"
import { type Bundle, installed, runsIsolated } from "../installed/contract.ts"
import { pluginAsking } from "../installed/models.ts"
import { OPERATIONS } from "../installed/server.ts"
import { machines } from "../machines/contract.ts"
import {
  type Described,
  extensions,
  type InstalledRow,
  type ProposalData,
  type Trying,
} from "./contract.ts"
import { NOT_ISOLATED, whyAPersonIsAsked } from "./sensitive.ts"
import { type ScaffoldKind, scaffoldFiles } from "./templates.ts"

const TOOL = "extension"
const ID = /^[a-z][a-z0-9-]{0,39}$/
const KINDS: readonly ScaffoldKind[] = ["skill", "panel", "tools"]
const MAX_CODE = 1024 * 1024
const MAX_FRAME = 512 * 1024
const MAX_SKILL_FILES = 40
/** A person facing a wall of cards answers none of them. */
const MAX_OPEN = 5
/** Plugins one thread tries at a time. */
const MAX_TRYING = 5

/** A plugin as it was read from a machine, with the hash that is its identity. */
type Built = { bundle: Bundle; hash: string }
type Asked = ProposalData & { at: number }
type Tried = Trying & { owner: string }

/** What a thread has asked a person about, and what it is trying. */
const StateDoc = doc<{
  requests: Record<string, JsonObject>
  trying: Record<string, JsonObject>
  /** What this thread installed, by workspace and plugin id, with the hash it installed. */
  installed: Record<string, string>
}>("extensions.state", () => ({ requests: {}, trying: {}, installed: {} }))
/** One bundle, kept by its hash in a document of its own: a click installs exactly what was shown. */
const bundleDoc = (hash: string) =>
  doc<{ bundle: JsonObject | null }>(`extensions.bundle.${hash.slice(0, 32)}`, () => ({
    bundle: null,
  }))

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] })
const refuse = (text: string) => ({ ...reply(text), isError: true })
const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** A refusal in words, on its way out of a step to the tool's answer. */
class Refused extends Error {}
const refused = (text: string): never => {
  throw new Refused(text)
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** The hash `installed` gives the same bundle, so one that is installed already is known. */
const hashOf = ({ manifest, code, frames, skills }: Bundle) =>
  sha256(
    [
      JSON.stringify(manifest),
      code ?? "",
      JSON.stringify(frames ?? {}),
      JSON.stringify(skills ?? {}),
    ].join("\n"),
  )

const SLOTS: Record<string, string> = {
  "sidePanel.tab": "a tab beside the thread",
  "nav.item": "an entry in the sidebar",
  "thread.action": "an action in the thread's menu",
  "composer.menu": "an entry in the composer's menu",
  command: "a command in the palette",
  "message.action": "an action on a message",
  banner: "a banner",
  home: "a home page",
}

/** What a plugin would bring and what it asks for, in words. Nothing of it is run to say so. */
export function describe(bundle: Bundle): Described {
  const contributes = (bundle.manifest.contributes ?? {}) as {
    tools?: "dynamic" | { name: string }[]
    sections?: unknown[]
    hooks?: { on: string }[]
    wraps?: { tool: string }[]
    ui?: { slot: string; label?: string }[]
    themes?: { id: string; label?: string }[]
  }
  const asked = bundle.manifest.permissions ?? {}
  const adds: string[] = []
  if (contributes.tools === "dynamic") adds.push("tools it names as it runs")
  else for (const tool of contributes.tools ?? []) adds.push(`the tool ${tool.name}`)
  if ((contributes.sections ?? []).length > 0) adds.push("words in the agent's instructions")
  for (const hook of contributes.hooks ?? []) adds.push(`a hook on ${hook.on}`)
  for (const wrap of contributes.wraps ?? []) adds.push(`a wrap around the tool ${wrap.tool}`)
  for (const entry of contributes.ui ?? []) {
    const place = SLOTS[entry.slot] ?? entry.slot
    adds.push(entry.label === undefined ? place : `${place}: "${entry.label}"`)
  }
  for (const theme of contributes.themes ?? []) adds.push(`the theme "${theme.label ?? theme.id}"`)
  for (const name of Object.keys(bundle.skills ?? {})) adds.push(`the skill ${name}`)
  const may: string[] = []
  if (asked.computer === "fs") may.push("read and write files on the machines a thread may use")
  if (asked.computer === "exec") {
    may.push("read and write files and run commands on the machines a thread may use")
  }
  if (asked.threads === "titles") may.push("see the titles of threads")
  if (asked.threads === "read") may.push("read threads")
  if (asked.threads === "write") may.push("read threads, write in them and start new ones")
  if (asked.context === "read") may.push("read the messages sent to the model")
  if (asked.context === "rewrite") may.push("rewrite the messages sent to the model")
  if (asked.models === true) may.push("ask a model, on the workspace's budget")
  else if (Array.isArray(asked.models) && asked.models.length > 0) {
    may.push(`ask a model (${asked.models.join(", ")}), on the workspace's budget`)
  }
  if (asked.storage !== undefined) may.push(`store up to ${asked.storage}`)
  return {
    adds,
    may,
    hosts: (asked.egress ?? []).map((host) =>
      typeof host === "string" ? host : `the host typed into the setting "${host.fromSetting}"`,
    ),
    secrets: Object.entries(asked.secrets ?? {}).map(
      ([name, use]) => `${name} (sent to ${use.host})`,
    ),
  }
}

/** The same in sentences, for the agent and for a card's detail. */
const inWords = (described: Described): string[] => [
  described.adds.length === 0 ? "It adds nothing." : `It adds: ${described.adds.join("; ")}.`,
  described.hosts.length === 0
    ? "It has no network."
    : `It reaches: ${described.hosts.join(", ")}.`,
  ...(described.secrets.length === 0
    ? []
    : [`It asks for secrets: ${described.secrets.join(", ")}.`]),
  described.may.length === 0
    ? "It may call nothing of the host's."
    : `It may: ${described.may.join("; ")}.`,
]

/**
 * A plugin the agent writes: an ordinary plugin folder on its machine, which it can check, try
 * in its own thread, and propose.
 *
 * How far it may go by itself is the owner's rule. What it wrote is installed for the thread's
 * owner without asking as long as it really runs sandboxed on this deployment, or has no code
 * to run at all, and asks for nothing sensitive (`whyAPersonIsAsked`, where the rule is
 * stated); the thread then says what was installed. Anything wider, and
 * anything for a workspace, is a card a person answers: the thread's owner for themselves, an
 * admin for a workspace. The agent can never answer its own card.
 */
export const extensionsPlugin = definePlugin({
  manifest: {
    id: "extensions",
    name: "Extensions",
    description: "The agent writes a plugin, tries it in its thread, and proposes it.",
    requires: ["machines", "installed"],
    permissions: { agent: ["tools", "sections"], computer: "exec" },
  },
  contracts: [extensions],
  server(bb: TrustedServerApi) {
    bb.add(timeline.row, {
      kind: "extensions.installed",
      render(data) {
        const row = data as InstalledRow
        return {
          title:
            row.scope === "workspace"
              ? `${row.by} installed the plugin "${row.name}" for the workspace`
              : row.asked
                ? `${row.by} installed the plugin "${row.name}" for themselves`
                : `The plugin "${row.name}" was installed for ${row.by}`,
          detail: inWords(row).join(" "),
          status: "done" as const,
          fields: [
            { label: "Adds", value: row.adds.join("; ") || "Nothing" },
            { label: "Network", value: row.hosts.join(", ") || "None" },
            { label: "Remove", value: `${row.remove.method} ${row.remove.path}` },
          ],
        }
      },
    })
    bb.add(timeline.row, {
      kind: "extensions.trying",
      render(data) {
        const row = data as Trying
        return {
          title: `Trying the plugin "${row.name}" in this thread only`,
          detail: `Approved by ${row.by}. It is not installed anywhere.`,
          status: "done" as const,
        }
      },
    })
    bb.add(timeline.row, {
      kind: "extensions.declined",
      render(data) {
        const row = data as { name: string; by: string }
        return {
          title: `${row.by} did not install the plugin "${row.name}"`,
          status: "done" as const,
        }
      },
    })

    if (bb.realm === "app") {
      bb.implement(extensions.keepPage, async ({ name, title, html }, { caller }) => {
        // It is the click of whoever keeps the page, and theirs alone to make.
        if (
          caller.door === "agent" ||
          caller.user === null ||
          !caller.person ||
          caller.token !== undefined
        ) {
          deny("Only a person can keep a page for themselves.")
        }
        const slug = name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 34)
        if (slug === "") return fail("invalid", "Give the page a name of letters or digits")
        const label = title.trim() === "" ? name : title.trim()
        const manifest = parseManifest({
          id: `page-${slug}`,
          name: label,
          description: "A page kept from a thread.",
          runtime: "portable",
          contributes: { ui: [{ slot: "sidePanel.tab", id: "page", label, frame: "./page.html" }] },
        })
        const by = caller.user!
        // Installed as this plugin and not as the caller: a call made as the caller goes to the
        // workspace their click came from, and this is for their own, wherever they clicked.
        const { plugin } = await new Promise<{ plugin: { id: string; hash: string } }>(
          (resolve, reject) =>
            bb.background(() =>
              bb
                .call(installed.installAs, {
                  workspaceId: personalWorkspaceId(by),
                  by,
                  bundle: { manifest, frames: { "page.html": html } },
                })
                .then(resolve, reject),
            ),
        )
        return { pluginId: plugin.id, hash: plugin.hash }
      })
    }

    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return
    const threadId = thread.id
    const state = thread.doc(StateDoc)
    /** What this plugin loaded into the thread, by plugin id, with the hash it was loaded at. */
    const loaded = new Map<string, string>()

    const nameOf = async (userId: string | null) =>
      userId === null ? "Someone" : ((await bb.person(userId))?.name ?? "Someone")

    const keep = async ({ bundle, hash }: Built) =>
      thread.doc(bundleDoc(hash)).update((kept) => {
        kept.bundle = bundle as unknown as JsonObject
      })
    const kept = async (hash: string): Promise<Bundle | null> =>
      (await thread.doc(bundleDoc(hash)).get()).bundle as unknown as Bundle | null

    /** Where a path the agent gave is on the thread's machine. */
    const where = async (given: string): Promise<string> => {
      let current = await bb.call(machines.current, { threadId })
      if (current.machine === null) {
        // A thread gets its machine at its first command: this is that command.
        await bb
          .call(machines.exec, { threadId, command: "true", timeoutMs: 60_000 })
          .catch(() => undefined)
        current = await bb.call(machines.current, { threadId })
      }
      if (current.machine === null) refused("This thread has no machine to work on.")
      const home = current.home ?? ""
      const path = given.trim().replace(/\/+$/, "")
      if (path === "~" || path.startsWith("~/")) return `${home}${path.slice(1)}`
      if (path.startsWith("/")) return path
      return `${current.cwd ?? home}/${path}`
    }
    const read = async (path: string) =>
      (await bb.call(machines.readFile, { threadId, path }).catch(() => ({ text: null }))).text
    /** A path inside the plugin's folder, as its manifest names it, or a refusal. */
    const inside = (file: string) => {
      const clean = file.replace(/^\.\//, "")
      if (clean === "" || clean.startsWith("/") || clean.split("/").includes("..")) {
        refused(`"${file}" is not a file of the plugin's own folder.`)
      }
      return clean
    }
    /** Every file under a skill's folder, by path from it. */
    const filesUnder = async (
      root: string,
      prefix = "",
      depth = 0,
    ): Promise<Record<string, string>> => {
      const files: Record<string, string> = {}
      const listed = await bb.call(machines.listDir, { threadId, path: `${root}/${prefix}` })
      for (const entry of listed.entries) {
        if (entry.kind === "directory" && depth < 3) {
          Object.assign(files, await filesUnder(root, `${prefix}${entry.name}/`, depth + 1))
        } else if (entry.kind === "file") {
          const text = await read(`${root}/${prefix}${entry.name}`)
          if (text !== null) files[`${prefix}${entry.name}`] = text
        }
        if (Object.keys(files).length > MAX_SKILL_FILES) {
          refused(`A skill has at most ${MAX_SKILL_FILES} files.`)
        }
      }
      return files
    }

    /**
     * Read a plugin's folder from the thread's machine and make of it what is installed: the
     * manifest, the server part as one module, the pages the manifest names and the skills.
     * Nothing of the plugin's is run to do this.
     */
    const build = async (given: string): Promise<Built> => {
      const root = await where(given)
      const stated = await read(`${root}/bb.manifest.json`)
      const packaged = stated === null ? await read(`${root}/package.json`) : null
      if (stated === null && packaged === null) {
        refused(
          `There is no bb.manifest.json in ${root}. \`${TOOL}\` with action "scaffold" writes a plugin to start from.`,
        )
      }
      let manifest: Manifest
      try {
        const parsed = JSON.parse((stated ?? packaged)!) as { bb?: unknown }
        manifest = parseManifest(stated === null ? parsed.bb : parsed)
      } catch (error) {
        return refused(`The manifest cannot be used: ${said(error)}`)
      }
      if (manifest.runtime === "node") {
        refused(
          'This plugin\'s manifest says it needs Node, so it cannot run sandboxed. Set `runtime` to "portable".',
        )
      }
      if (manifest.core === true) refused("A plugin that is installed cannot be a core one.")

      let code: string | undefined
      const candidates =
        manifest.parts?.server === undefined
          ? ["server.ts", "server.js", "server.mjs"]
          : [inside(manifest.parts.server)]
      for (const file of candidates) {
        const text = await read(`${root}/${file}`)
        if (text === null) continue
        const bundler = bb.pick(extensions.bundler)
        if (bundler === null && !/\.(js|mjs)$/.test(file)) {
          refused(
            `This deployment cannot build ${file}: it has no bundler. Write the server part as one plain JavaScript module, server.js, that imports nothing; a plugin of only a manifest, pages and skills needs no building at all.`,
          )
        }
        try {
          code = bundler === null ? text : await bundler({ file, text })
        } catch (error) {
          refused(said(error))
        }
        break
      }
      if (code === undefined && manifest.parts?.server !== undefined) {
        refused(`There is no server part at ${manifest.parts.server}.`)
      }
      if (code !== undefined) {
        // Nothing here follows an import: what is installed is one module, complete in itself.
        const imported =
          /^\s*(?:import\s*(?:[\w{*]|["'])|export\s[^;\n]*\sfrom\s*["'])[^\n]*/m.exec(code)
        if (imported !== null) {
          refused(
            `The server part has to be one module that imports nothing, and it has: ${imported[0].trim()}. Put what it needs in the one file. Types can be imported with \`import type\`.`,
          )
        }
        if (code.length > MAX_CODE) refused("The server part is too large: at most 1 MB.")
      }
      const contributes = manifest.contributes ?? {}
      const acts =
        contributes.tools === "dynamic" ||
        (contributes.tools ?? []).length > 0 ||
        (contributes.hooks ?? []).length > 0 ||
        (contributes.sections ?? []).some((one) => one.text === undefined)
      if (code === undefined && acts) {
        refused(
          "Its manifest states tools, hooks or sections that need a server part, and it has none.",
        )
      }

      const frames: Record<string, string> = {}
      for (const entry of contributes.ui ?? []) {
        if (entry.frame === undefined) continue
        const file = inside(entry.frame)
        const html = await read(`${root}/${file}`)
        if (html === null)
          refused(`The manifest names the page ${entry.frame}, and there is no such file.`)
        if (html!.length > MAX_FRAME)
          refused(`The page ${entry.frame} is too large: at most 512 KB.`)
        frames[file] = html!
      }
      const skills: Record<string, Record<string, string>> = {}
      for (const folder of manifest.skills ?? []) {
        const directory = `${root}/${inside(folder)}`
        const listed = await bb
          .call(machines.listDir, { threadId, path: directory })
          .catch(() => ({ entries: [] }))
        for (const entry of listed.entries) {
          if (entry.kind !== "directory") continue
          const files = await filesUnder(`${directory}/${entry.name}`)
          if (files["SKILL.md"] !== undefined) skills[entry.name] = files
        }
      }
      const bundle: Bundle = {
        manifest,
        ...(code === undefined ? {} : { code }),
        ...(Object.keys(frames).length === 0 ? {} : { frames }),
        ...(Object.keys(skills).length === 0 ? {} : { skills }),
      }
      return { bundle, hash: await hashOf(bundle) }
    }

    /** Load a bundle into this thread alone, sandboxed, in place of one it was trying before. */
    const load = async ({ bundle, hash }: Built) => {
      const id = bundle.manifest.id
      if (bb.plugins.loaded().includes(id) && !loaded.has(id)) {
        refused(
          `A plugin called ${id} is already running in this thread, so this one cannot be tried beside it. Give it another id, or have the installed one removed first.`,
        )
      }
      const isolate = bb.pick(installed.isolate)
      if (bundle.code !== undefined && isolate === null) {
        refused("This deployment has nowhere to run a plugin's code.")
      }
      // Asked as a plugin of the thread's workspace would ask: it is tried there.
      const asking = pluginAsking(bb, thread.workspaceId)
      const sandboxed = sandboxedPlugin({
        manifest: bundle.manifest,
        ...(bundle.code === undefined || isolate === null
          ? {}
          : {
              isolate: isolate({
                id: `${id}@${hash.slice(0, 16)}:try:${threadId}`,
                code: bundle.code,
              }),
            }),
        operation: (name) => OPERATIONS[name] ?? null,
        ...asking,
        allowPrivateHosts: bb.env.DOCODE_ALLOW_PRIVATE_HOSTS === "1",
        // One that is only tried is given no secret: those are kept where a plugin is installed.
        secret: async () => undefined,
      })
      if (loaded.has(id)) await bb.plugins.unload(id)
      loaded.delete(id)
      try {
        await bb.plugins.load(sandboxed)
      } catch (error) {
        // The version before is gone by now, so nothing of this id is being tried any more.
        await state.update((doc) => {
          delete doc.trying[id]
        })
        refused(`It could not be loaded: ${said(error)}`)
      }
      loaded.set(id, hash)
    }
    const stopTrying = async (id: string) => {
      if (loaded.has(id)) await bb.plugins.unload(id).catch(() => undefined)
      loaded.delete(id)
      await state.update((doc) => {
        delete doc.trying[id]
      })
    }
    /** Load, write down and say that a plugin is being tried, with whoever approved it. */
    const startTrying = async (built: Built, by: string) => {
      await load(built)
      await keep(built)
      const id = built.bundle.manifest.id
      const tried: Tried = {
        pluginId: id,
        name: built.bundle.manifest.name ?? id,
        hash: built.hash,
        by: await nameOf(by),
        owner: by,
        at: bb.now(),
      }
      await state.update((doc) => {
        doc.trying[id] = tried as unknown as JsonObject
      })
      const { owner: _owner, ...row } = tried
      await thread.report({
        kind: "extensions.trying",
        data: row,
        key: `trying:${built.hash}:${tried.at}`,
      })
    }
    // Before the thread answers anything: what it was trying when it was last loaded.
    bb.onStart(async () => {
      for (const stored of Object.values((await state.get()).trying)) {
        const tried = stored as unknown as Tried
        try {
          const bundle = await kept(tried.hash)
          if (bundle !== null) await load({ bundle, hash: tried.hash })
        } catch (error) {
          bb.log.warn("A plugin a thread was trying could not be brought back", {
            plugin: tried.pluginId,
            reason: said(error),
          })
        }
      }
    })

    /** Install a bundle in a workspace in someone's name, and say so in the thread. */
    const install = async (
      built: Built,
      scope: "me" | "workspace",
      workspaceId: string,
      by: string,
      asked: boolean,
    ) => {
      const id = built.bundle.manifest.id
      // The installed copy takes its place: two of one id cannot run in a thread.
      await stopTrying(id)
      const { plugin } = await bb.call(installed.installAs, {
        workspaceId,
        by,
        bundle: built.bundle,
      })
      await state.update((doc) => {
        doc.installed = { ...doc.installed, [`${workspaceId} ${id}`]: plugin.hash }
      })
      const row: InstalledRow = {
        ...describe(built.bundle),
        pluginId: id,
        name: built.bundle.manifest.name ?? id,
        hash: plugin.hash,
        scope,
        workspaceId,
        by: await nameOf(by),
        asked,
        remove: {
          op: installed.uninstall.name,
          method: "DELETE",
          path: `/api/v1/installed/${id}?workspaceId=${encodeURIComponent(workspaceId)}`,
        },
      }
      await thread.report({
        kind: "extensions.installed",
        data: row,
        key: `installed:${plugin.hash}:${workspaceId}:${bb.now()}`,
        ...(asked
          ? {
              note: `${row.by} installed the plugin "${row.name}" ${scope === "workspace" ? "for the workspace" : "for themselves"}. It runs in the threads started from now on, and in this one from the next message.`,
            }
          : {}),
      })
      return row
    }

    const requestOf = (stored: JsonObject | undefined) => stored as unknown as Asked | undefined
    const card = async (id: string, asked: Asked): Promise<PendingRequest> => {
      const owner = await nameOf(asked.owner)
      const { at, ...data } = asked
      return {
        id,
        plugin: "extensions",
        kind: asked.scope === "try" ? "extension-try" : "extension-install",
        title:
          asked.scope === "try"
            ? `Try the plugin "${asked.name}" in this thread?`
            : asked.scope === "workspace"
              ? `Install the plugin "${asked.name}" for everyone in this workspace?`
              : `Install the plugin "${asked.name}" for ${owner}?`,
        detail: [
          "The agent wrote this plugin in this thread.",
          ...inWords(asked),
          ...(asked.widened.length === 0
            ? []
            : [`New since the installed version: ${asked.widened.join(", ")}.`]),
          asked.scope === "try"
            ? "It would run sandboxed in this thread only, and be installed nowhere."
            : asked.scope === "workspace"
              ? "It would run sandboxed in every thread of this workspace."
              : `It would run sandboxed in every thread ${owner} starts.`,
          asked.needs === "admin"
            ? "Only an admin of this workspace can answer."
            : `Only ${owner} can answer.`,
        ].join("\n\n"),
        data: data as unknown as NonNullable<PendingRequest["data"]>,
        actions: [
          asked.scope === "try"
            ? { id: "try", label: "Try it", tone: "primary" }
            : { id: "install", label: "Install", tone: "primary" },
          { id: "dismiss", label: "Not now" },
        ],
        answer: extensions.answer.name,
        createdAt: at,
      }
    }
    bb.add(threadHost.requests, {
      id: "extensions",
      list: async () => {
        const cards: PendingRequest[] = []
        for (const [id, stored] of Object.entries((await state.get()).requests)) {
          cards.push(await card(id, requestOf(stored)!))
        }
        return cards.sort((a, b) => a.createdAt - b.createdAt)
      },
      watch: async (listener) => (await state.watch?.(listener)) ?? (() => {}),
    })

    /** Put a card in front of people. The same bundle for the same place is asked about once. */
    const ask = async (
      built: Built,
      asked: Omit<Asked, keyof Described | "pluginId" | "name" | "hash" | "at">,
    ) => {
      await keep(built)
      const id = `ext_${built.hash.slice(0, 16)}_${asked.scope}`
      const request: Asked = {
        ...describe(built.bundle),
        ...asked,
        pluginId: built.bundle.manifest.id,
        name: built.bundle.manifest.name ?? built.bundle.manifest.id,
        hash: built.hash,
        at: bb.now(),
      }
      return state.update((doc) => {
        if (doc.requests[id] !== undefined) return "asked" as const
        // An older version of the same plugin for the same place is no longer the question.
        for (const [other, stored] of Object.entries(doc.requests)) {
          const before = requestOf(stored)!
          if (before.pluginId === request.pluginId && before.scope === request.scope) {
            delete doc.requests[other]
          }
        }
        if (Object.keys(doc.requests).length >= MAX_OPEN) return "full" as const
        doc.requests[id] = request as unknown as JsonObject
        return "fresh" as const
      })
    }
    const WAIT =
      "Say in a sentence what you proposed, then carry on or stop: do not propose it again. You cannot answer the card yourself; the answer reaches you as a message."
    const asking = (outcome: "asked" | "full" | "fresh", fresh: string) =>
      outcome === "full"
        ? refuse(
            `There are already ${MAX_OPEN} plugins waiting for an answer in this thread. Wait for those.`,
          )
        : reply(
            outcome === "asked"
              ? `This exact version is already waiting for an answer. ${WAIT}`
              : `${fresh} ${WAIT}`,
          )

    bb.implement(extensions.list, async () => {
      const kept = await state.get()
      return {
        trying: Object.values(kept.trying).map((stored) => {
          const { owner: _owner, ...tried } = stored as unknown as Tried
          return tried
        }),
        proposals: Object.values(kept.requests).map((stored) => {
          const { at: _at, ...asked } = requestOf(stored)!
          return asked
        }),
      }
    })

    bb.implement(extensions.answer, async ({ requestId, action }, { caller }) => {
      // Approval is a person's, through the gateway, signed in: never the agent's, whether as a
      // tool call or through a plugin it wrote, and never a token's or a schedule's.
      if (
        caller.door === "agent" ||
        caller.user === null ||
        !caller.person ||
        caller.token !== undefined
      ) {
        deny("Only a signed-in person can answer a request to install a plugin.")
      }
      const by = caller.user!
      const open = (await state.get()).requests
      const asked = Object.hasOwn(open, requestId) ? requestOf(open[requestId]) : undefined
      if (asked === undefined) return fail("not_found", "That request is no longer open")
      if (asked.needs === "admin") {
        if (caller.role === "member") {
          throw new OpError("forbidden", "Only an admin can install a plugin for the workspace")
        }
      } else if (by !== asked.owner) {
        throw new OpError("forbidden", "Only the thread's owner can answer this")
      }
      const wanted = asked.scope === "try" ? "try" : "install"
      if (action !== "dismiss" && action !== wanted) {
        return fail("invalid", `This request takes "${wanted}" or "dismiss"`)
      }
      if (action === "dismiss") {
        await state.update((doc) => {
          delete doc.requests[requestId]
        })
        const name = await nameOf(by)
        await thread.report({
          kind: "extensions.declined",
          data: { name: asked.name, by: name },
          note: `${name} chose not to ${wanted} the plugin "${asked.name}". Do not propose it again unless they ask.`,
          key: `declined:${requestId}:${bb.now()}`,
        })
        return { ok: true as const }
      }
      const bundle = await kept(asked.hash)
      if (bundle === null) return fail("not_found", "What was proposed is no longer kept")
      const built = { bundle, hash: asked.hash }
      try {
        if (asked.scope === "try") await startTrying(built, by)
        else await install(built, asked.scope, asked.workspaceId!, by, true)
      } catch (error) {
        if (error instanceof Refused) return fail("invalid", error.message)
        throw error
      }
      await state.update((doc) => {
        delete doc.requests[requestId]
      })
      return { ok: true as const }
    })

    bb.implement(extensions.stop, async ({ pluginId }, { caller }) => {
      if (caller.door === "agent" || caller.user === null) deny("Only a person can do that.")
      if ((await state.get()).trying[pluginId] === undefined) {
        return fail("not_found", "This thread is not trying such a plugin")
      }
      await stopTrying(pluginId)
      return { ok: true as const }
    })

    const scaffold = async (args: { name?: string; kind?: string }) => {
      const name = args.name ?? ""
      if (!ID.test(name)) {
        refused(
          "`name` is the plugin's id: lowercase letters, digits and hyphens, starting with a letter, at most 40.",
        )
      }
      const kind = KINDS.find((one) => one === args.kind)
      if (kind === undefined) refused('`kind` is one of "skill", "panel" or "tools".')
      const root = await where(`~/.do-code/extensions/${name}`)
      if ((await read(`${root}/bb.manifest.json`)) !== null) {
        refused(`There is already a plugin at ${root}. Edit it, or pick another name.`)
      }
      const files = scaffoldFiles(name, kind!)
      // Writing a file does not make the folders above it.
      const folders = [
        ...new Set(Object.keys(files).map((file) => file.split("/").slice(0, -1).join("/"))),
      ]
      const made = await bb.call(machines.exec, {
        threadId,
        command:
          'for folder in $FOLDERS; do mkdir -p -- "$ROOT/$folder" || exit 1; done; mkdir -p -- "$ROOT"',
        env: { ROOT: root, FOLDERS: folders.join(" ") },
        timeoutMs: 15_000,
      })
      if (made.exitCode !== 0) refused(`${root} could not be made: ${made.output.trim()}`)
      for (const [file, text] of Object.entries(files)) {
        await bb.call(machines.writeFile, { threadId, path: `${root}/${file}`, text })
      }
      return reply(
        [
          `Wrote a ${kind} plugin to ${root}:`,
          ...Object.keys(files).map((file) => `  ${file}`),
          `Edit it, then \`${TOOL}\` with action "check" and path "${root}" says what it adds and asks for, "try" loads it into this thread, and "propose" installs it.`,
        ].join("\n"),
      )
    }

    /**
     * Why this deployment would not install a bundle for the thread's owner without asking.
     * Whether its code is held apart is the isolate provider's to say, and nobody else's.
     */
    const isolated = () => runsIsolated(bb.pick(installed.isolate))
    const whyNotUnasked = (built: Built) => whyAPersonIsAsked(built.bundle, isolated())

    const propose = async (built: Built, scope: "me" | "workspace") => {
      const info = await thread.info()
      const owner = info.createdBy
      const id = built.bundle.manifest.id
      const name = built.bundle.manifest.name ?? id
      // In a person's own workspace, for the workspace and for them are the same thing.
      const mine = scope === "me" || isPersonalWorkspace(thread.workspaceId)
      if (mine && owner === null) {
        refused(
          'Nobody started this thread, so there is nobody to install it for. Propose it with scope "workspace", which an admin answers.',
        )
      }
      const workspaceId = mine ? personalWorkspaceId(owner!) : thread.workspaceId
      const { plugins } = await bb.call(installed.list, { workspaceId })
      const before = plugins.find((one) => one.id === id)
      if (before?.hash === built.hash) {
        return reply(`This exact version of "${name}" is already installed. Nothing was changed.`)
      }
      const reasons = whyNotUnasked(built)
      const more =
        before === undefined
          ? []
          : widened(before.manifest.permissions, built.bundle.manifest.permissions)
      // The owner stands behind what the agent does while it is them it is answering, and
      // nobody else can have something put among the owner's plugins by asking the agent.
      if (mine && info.answering !== owner) {
        reasons.push("the thread is answering someone other than its owner")
      }
      // What a person installed themselves, or another thread did, is not this thread's to
      // put something else in the place of without their say.
      const ours = ((await state.get()).installed ?? {})[`${workspaceId} ${id}`]
      if (before !== undefined && before.hash !== ours) {
        reasons.push(`it takes the place of a plugin called ${id} that this thread did not install`)
      }
      if (mine && reasons.length === 0 && more.length === 0) {
        const row = await install(built, "me", workspaceId, owner!, false)
        return reply(
          [
            `Installed "${name}" for ${row.by}${before === undefined ? "" : ", in place of the version before"}: ${built.bundle.code === undefined ? "it has no code to run" : "it runs sandboxed"} and asks for nothing that needs their say. The thread says so, and they can remove it there.`,
            ...inWords(row),
            "It runs in the threads they start from now on, and in this one from the next message. Tell them in a sentence what you installed and what it adds.",
          ].join("\n"),
        )
      }
      const outcome = await ask(built, {
        scope: mine ? "me" : "workspace",
        workspaceId,
        needs: mine ? "owner" : "admin",
        owner: mine ? owner : null,
        reasons,
        widened: more,
      })
      return asking(
        outcome,
        mine
          ? `"${name}" was not installed: ${[...reasons, ...(more.length === 0 ? [] : [`it asks for more than the installed version (${more.join(", ")})`])].join("; ")}. A card now asks ${await nameOf(owner)} to install it.`
          : `Installing for a workspace is an admin's to do. A card now asks an admin to install "${name}".`,
      )
    }

    const tryOut = async (built: Built) => {
      const info = await thread.info()
      const name = built.bundle.manifest.name ?? built.bundle.manifest.id
      if (info.createdBy === null) {
        refused("Nobody started this thread, so there is nobody to approve trying a plugin in it.")
      }
      if ((await state.get()).trying[built.bundle.manifest.id] === undefined) {
        if (Object.keys((await state.get()).trying).length >= MAX_TRYING) {
          refused(`This thread is already trying ${MAX_TRYING} plugins.`)
        }
      }
      // The thread's owner stands behind what the agent does while it is them it is answering,
      // on the same condition as an unasked install (`whyAPersonIsAsked`): the code really is
      // sandboxed here, or there is none. Where a plugin's code runs in the server's own
      // process, trying it is running it there, so the owner is asked first.
      const unsandboxed = built.bundle.code !== undefined && !isolated()
      if (info.answering === info.createdBy && !unsandboxed) {
        await startTrying(built, info.createdBy!)
        return reply(
          [
            `"${name}" is loaded into this thread only, ${built.bundle.code === undefined ? "with no code to run" : "sandboxed"}, and installed nowhere. What it brings is there from your next turn.`,
            ...inWords(describe(built.bundle)),
            "Its pages and other places in the app are not shown while it is only tried, and it is given no secrets.",
          ].join("\n"),
        )
      }
      const outcome = await ask(built, {
        scope: "try",
        workspaceId: null,
        needs: "owner",
        owner: info.createdBy,
        reasons: [
          ...(info.answering === info.createdBy ? [] : ["the thread is answering someone other than its owner"]),
          ...(unsandboxed ? [NOT_ISOLATED] : []),
        ],
        widened: [],
      })
      return asking(
        outcome,
        `"${name}" was not loaded: ${info.answering === info.createdBy ? NOT_ISOLATED : "this thread is answering someone other than its owner"}. A card now asks ${await nameOf(info.createdBy)} whether to try it.`,
      )
    }

    bb.agent.extend({
      tools: [
        defineTool({
          name: TOOL,
          // Described to the model only once it loads it (`load_tools`).
          deferred: true,
          description:
            "Write a plugin of your own (a skill, a page beside the thread, or tools). A plugin is an ordinary folder on your machine with a bb.manifest.json. " +
            '`action: "scaffold"` with `name` (a lowercase id) and `kind` ("skill", "panel" or "tools") writes one to ~/.do-code/extensions/<name>/ to start from. ' +
            '`action: "check"` with `path` reads the folder and says what it adds and what it asks for. ' +
            '`action: "try"` with `path` loads it into this thread only. ' +
            '`action: "propose"` with `path` and `scope` ("me", the default, or "workspace") installs it: at once for the thread\'s owner when it asks for no network, secrets, commands, model context or model budget, and either has no server part or this server runs plugin code in a sandbox ("check" says which); otherwise a person is asked, and for a workspace an admin. You cannot answer that yourself.',
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("scaffold"),
              Type.Literal("check"),
              Type.Literal("try"),
              Type.Literal("propose"),
            ]),
            name: Type.Optional(Type.String({ description: "For scaffold: the plugin's id" })),
            kind: Type.Optional(
              Type.Union([Type.Literal("skill"), Type.Literal("panel"), Type.Literal("tools")], {
                description: "For scaffold: what to start from",
              }),
            ),
            path: Type.Optional(
              Type.String({ description: "For check, try and propose: the plugin's folder" }),
            ),
            scope: Type.Optional(
              Type.Union([Type.Literal("me"), Type.Literal("workspace")], {
                description: "For propose: the thread's owner (default) or the whole workspace",
              }),
            ),
          }),
          execute: async (args) => {
            try {
              if (args.action === "scaffold") return await scaffold(args)
              if (args.action !== "check" && args.action !== "try" && args.action !== "propose") {
                return refuse('`action` is one of "scaffold", "check", "try" or "propose".')
              }
              if (args.path === undefined || args.path.trim() === "") {
                return refuse("Give the plugin's folder in `path`.")
              }
              const built = await build(args.path)
              if (args.action === "try") return await tryOut(built)
              if (args.action === "propose") {
                if (args.scope !== undefined && args.scope !== "me" && args.scope !== "workspace") {
                  return refuse('`scope` is "me" or "workspace".')
                }
                return await propose(built, args.scope ?? "me")
              }
              const reasons = whyNotUnasked(built)
              const { manifest } = built.bundle
              return reply(
                [
                  `"${manifest.name ?? manifest.id}" (${manifest.id}) can be installed. Its hash is ${built.hash.slice(0, 16)}.`,
                  ...inWords(describe(built.bundle)),
                  built.bundle.code === undefined
                    ? "It has no server part: it is only what its manifest says."
                    : isolated()
                      ? "Its server part is one module, and runs sandboxed."
                      : "Its server part is one module. This server runs a plugin's code in its own process, not in a sandbox.",
                  reasons.length === 0
                    ? "Proposed for the thread's owner, it would be installed without asking."
                    : `Proposed, it would ask a person first, because ${reasons.join("; ")}.`,
                ].join("\n"),
              )
            } catch (error) {
              if (error instanceof Refused) return refuse(error.message)
              return refuse(`That did not work: ${said(error)}`)
            }
          },
        }),
      ],
      sections: [
        section(
          "extensions",
          () =>
            `When something would be better as a tool, a page beside the thread or a skill than as work done again each time, you can write a plugin for it with the \`${TOOL}\` tool: scaffold it, edit the files, check it, try it in this thread, then propose it. Ask for as little as the plugin needs: one with no network, no secrets and no shell is installed for the thread's owner at once${isolated() ? "" : ", as long as it has no server part (this server does not run plugin code in a sandbox, so one with code waits for the owner too)"}, and anything wider waits for a person to press Install.`,
        ),
      ],
    })
  },
})
