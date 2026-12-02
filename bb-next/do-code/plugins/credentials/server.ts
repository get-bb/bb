import {
  audit,
  definePlugin,
  deny,
  doc,
  fail,
  threadHost,
  threads,
  timeline,
} from "@do-code/plugin"
import { hook, section, type ToolExecutionResult, ToolTask } from "@do-code/plugin/agent"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { isPersonalWorkspace, type PendingRequest, personalWorkspaceId } from "@do-code/protocol"
import type { ConnectorTraits, MachineOwner } from "../machines/connector.ts"
import { machines } from "../machines/contract.ts"
import { CallStopped } from "../machines/stopping.ts"
import { secrets } from "../secrets/contract.ts"
import {
  type CredentialItem,
  type CredentialsRequestData,
  credentials,
  ENV_NAME,
  type Given,
  homePath,
  MAX_ENV_CHARS,
  MAX_FILE_BYTES,
  MAX_ITEMS,
  type Scope,
  type StoredCredentials,
  type StoredItem,
} from "./contract.ts"
import { newSalt, open, type StoreKey, seal, storeKey } from "./crypto.ts"
import { auditMasker, fileSecrets, type Masker, masker, type Secret } from "./mask.ts"

const DEFAULT_MODE = 0o600
/** How long what was read from the stores is gone by before it is read again. */
const DEFAULT_FRESH_MS = 2_000
const MAX_CLOSED = 50
const ANSWERED = "credentials.answered"
/** The tools that work on a machine without being asked to by name. */
const MACHINE_TOOLS = new Set(["bash", "read", "write", "edit"])

const StoreDoc = doc<StoredCredentials>("credentials.store", () => ({ salt: "", items: [] }))

type Asked = CredentialsRequestData["items"][number]
/** What a thread remembers of its credentials: names and answers, never a value. */
const ThreadDoc = doc<{
  /** What the owner said for this thread, by `<scope>:<item id>`. */
  answers: Record<string, "allow" | "decline">
  /** The one open request: the items nobody has answered for yet. */
  request: { id: string; machine: string; items: Asked[]; createdAt: number } | null
  closed: string[]
  /** What was last written down as given to each machine, by machine id. */
  used: Record<string, string>
}>("credentials.thread", () => ({ answers: {}, request: null, closed: [], used: {} }))

/** What the row of an answer is drawn from. Names only. */
type Answered = { by: string; allowed: string[]; declined: string[] }

/** An item with its value, in a thread that is about to use it or to mask it. */
type Opened = { scope: Scope; item: CredentialItem; value: string }

const titleOf = (item: CredentialItem): string => (item.kind === "env" ? item.name! : item.path!)
/** What a sealed value is bound to: moved to another item, it no longer opens. */
const boundTo = (item: Pick<CredentialItem, "id" | "kind" | "name" | "path">): string =>
  `${item.id}\n${item.kind}\n${item.name ?? item.path ?? ""}`
const listed = ({ nonce: _nonce, ciphertext: _ciphertext, ...item }: StoredItem): CredentialItem =>
  item
const keyOf = (scope: Scope, id: string) => `${scope}:${id}`
const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((one) => b.includes(one))

/** Every string of a tool's result, masked. The same object when nothing in it changed. */
function maskDeep<T>(value: T, mask: Masker): T {
  if (typeof value === "string") return mask(value) as T
  if (Array.isArray(value)) {
    const next = value.map((one) => maskDeep(one, mask))
    return next.some((one, at) => one !== value[at]) ? (next as T) : value
  }
  if (value !== null && typeof value === "object") {
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [key, one] of Object.entries(value)) {
      next[key] = maskDeep(one, mask)
      if (next[key] !== one) changed = true
    }
    return changed ? (next as T) : value
  }
  return value
}

/**
 * The credential store: what a person signs in to and what their work needs, so that a fresh
 * sandbox is ready to work. A person has a store of their own, kept with their personal
 * workspace, and a workspace has one its admins keep.
 *
 * A value is sealed where it is stored and opened only in the thread that is about to run a
 * command with it. No operation gives one back, no row or message carries one, and what a
 * command prints of one is replaced by its name before anyone reads it.
 */
export const credentialsPlugin = definePlugin({
  manifest: {
    id: "credentials",
    name: "Credentials",
    description:
      "Environment variables and files a person or a workspace stores once, put onto each sandbox their threads use and kept out of the conversation.",
    core: true,
    permissions: { agent: ["sections"], computer: "exec" },
  },
  contracts: [credentials],
  server(bb: TrustedServerApi) {
    bb.add(timeline.row, {
      kind: ANSWERED,
      render(data) {
        const { by, allowed, declined } = data as Answered
        return allowed.length > 0
          ? {
              title: `${by} allowed: ${allowed.join(", ")}`,
              ...(declined.length > 0 ? { detail: `Not used: ${declined.join(", ")}` } : {}),
              status: "done" as const,
            }
          : { title: `${by} did not allow: ${declined.join(", ")}`, status: "error" as const }
      },
    })

    const secret = bb.env.DOCODE_AUTH_SECRET ?? ""
    const keys = new Map<string, Promise<StoreKey>>()
    const keyFor = (salt: string): Promise<StoreKey> => {
      if (secret === "") {
        fail("unavailable", "This deployment has no secret to keep credentials under.")
      }
      let key = keys.get(salt)
      if (key === undefined) keys.set(salt, (key = storeKey(secret, salt)))
      return key
    }

    const workspace = bb.workspace
    if (bb.realm === "workspace" && workspace !== null) {
      const store = workspace.doc(StoreDoc)

      /** Hold a call to the store it names, and to who may read or change that store. */
      const admit = (
        scope: Scope,
        caller: { user: string | null; role: string },
        write: boolean,
      ) => {
        const personal = isPersonalWorkspace(workspace.id)
        if (scope === "personal") {
          if (!personal) {
            fail(
              "invalid",
              "A person's own credentials are not a workspace's: leave workspaceId out.",
            )
          }
          if (caller.user === null || workspace.id !== personalWorkspaceId(caller.user)) {
            deny("A person's stored credentials are theirs alone.")
          }
          return
        }
        if (personal) fail("invalid", "Say which workspace's credentials, with workspaceId.")
        if (write && caller.role !== "admin" && caller.role !== "owner") {
          deny("Only an admin of the workspace changes its stored credentials.")
        }
      }

      /** The store's salt, made the first time something is put in it. */
      const saltOf = async (): Promise<string> => {
        const fresh = newSalt()
        return store.update((state) => {
          if (state.salt === "") state.salt = fresh
          return state.salt
        })
      }

      /** Put an item in, in place of the one it names or the one of its name. */
      const put = async (
        wanted: {
          id?: string
          kind: "env" | "file"
          name?: string
          path?: string
          mode?: number
          label?: string
          inject: "always" | "ask"
        },
        value: string,
        by: string,
      ): Promise<CredentialItem> => {
        const key = await keyFor(await saltOf())
        const now = bb.now()
        const newId = `c${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
        const title = wanted.kind === "env" ? wanted.name : wanted.path
        // Which item this replaces decides its id, and its id is part of what the value is
        // sealed to: so it is found first, and sealed before the store is changed.
        const before = (await store.get()).items
        const replaced =
          wanted.id !== undefined
            ? before.find((item) => item.id === wanted.id)
            : before.find((item) => item.kind === wanted.kind && titleOf(item) === title)
        if (wanted.id !== undefined && replaced === undefined) {
          fail("not_found", "There is no such item in this store.")
        }
        const taken = before.find(
          (item) =>
            item.id !== replaced?.id && item.kind === wanted.kind && titleOf(item) === title,
        )
        if (taken !== undefined) fail("conflict", `${title} is already stored as another item.`)
        if (replaced === undefined && before.length >= MAX_ITEMS) {
          fail("conflict", `A store holds at most ${MAX_ITEMS} items.`)
        }
        const item: CredentialItem = {
          id: replaced?.id ?? newId,
          kind: wanted.kind,
          ...(wanted.kind === "env" ? { name: wanted.name! } : { path: wanted.path! }),
          ...(wanted.kind === "file" ? { mode: wanted.mode ?? DEFAULT_MODE } : {}),
          ...(wanted.label === undefined ? {} : { label: wanted.label }),
          inject: wanted.inject,
          createdAt: replaced?.createdAt ?? now,
          updatedAt: now,
          createdBy: replaced?.createdBy ?? by,
        }
        const stored: StoredItem = { ...item, ...(await seal(key, value, boundTo(item))) }
        await store.update((state) => {
          // Two writes of one name that started together leave one item: the later one.
          const twin = state.items.findIndex(
            (one) => one.id !== stored.id && one.kind === stored.kind && titleOf(one) === title,
          )
          if (twin >= 0) state.items.splice(twin, 1)
          const at = state.items.findIndex((one) => one.id === stored.id)
          if (at >= 0) state.items[at] = stored
          else state.items.push(stored)
        })
        return item
      }

      bb.implement(credentials.list, async ({ scope }, { caller }) => {
        admit(scope, caller, false)
        return { items: (await store.get()).items.map(listed) }
      })

      bb.implement(credentials.set, async (input, { caller }) => {
        admit(input.scope, caller, true)
        const label = input.label?.replace(/\s+/g, " ").trim()
        const common = {
          ...(input.id === undefined ? {} : { id: input.id }),
          ...(label === undefined || label === "" ? {} : { label }),
          inject: input.inject,
        }
        // Every refusal here names the item and never repeats what was typed.
        if (input.kind === "env") {
          const name = (input.name ?? "").trim()
          if (!ENV_NAME.test(name)) {
            fail(
              "invalid",
              "An environment variable's name is letters, digits and underscores, not starting with a digit.",
            )
          }
          const value = input.value ?? ""
          if (value === "" || value.length > MAX_ENV_CHARS || value.includes("\0")) {
            fail("invalid", `Give ${name} a value of at most ${MAX_ENV_CHARS / 1024} KiB.`)
          }
          const item = await put({ ...common, kind: "env", name }, value, caller.user!)
          bb.changed(credentials.list)
          return { item }
        }
        const path = homePath((input.path ?? "").trim())
        if (path === null) {
          fail(
            "invalid",
            "A file's path is under the home directory, written from ~/, with no \"..\" in it, and not in the daemon's own folder.",
          )
        }
        const content = input.content ?? ""
        if (content === "" || content.includes("\0")) {
          fail("invalid", "Give the file's content, as text.")
        }
        if (new TextEncoder().encode(content).length > MAX_FILE_BYTES) {
          fail("invalid", `A stored file is at most ${MAX_FILE_BYTES / 1024} KiB.`)
        }
        const mode = input.mode ?? DEFAULT_MODE
        if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
          fail("invalid", "A file's mode is a number from 0 to 0777.")
        }
        const item = await put(
          { ...common, kind: "file", path: path!, mode },
          content,
          caller.user!,
        )
        bb.changed(credentials.list)
        return { item }
      })

      bb.implement(credentials.setInject, async ({ scope, id, inject }, { caller }) => {
        admit(scope, caller, true)
        const now = bb.now()
        const item = await store.update((state) => {
          const found = state.items.find((one) => one.id === id)
          if (found === undefined) return undefined
          found.inject = inject
          found.updatedAt = now
          return listed({ ...found })
        })
        if (item === undefined) fail("not_found", "There is no such item in this store.")
        bb.changed(credentials.list)
        return { item: item! }
      })

      bb.implement(credentials.remove, async ({ scope, id }, { caller }) => {
        admit(scope, caller, true)
        const removed = await store.update((state) => {
          const at = state.items.findIndex((one) => one.id === id)
          if (at < 0) return false
          state.items.splice(at, 1)
          return true
        })
        if (!removed) fail("not_found", "There is no such item in this store.")
        bb.changed(credentials.list)
        return { ok: true as const }
      })

      bb.implement(credentials.sealed, async () => {
        const { salt, items } = await store.get()
        return { salt, items: [...items] }
      })

      // What the workspace's audit log is masked with: the values of this store, which is the
      // workspace's own, and in a personal workspace the person's. It is opened again only
      // when the store has changed. A thread's lines arrive masked with its owner's own too.
      let auditing: { of: string; mask: Promise<(text: string) => string> } | undefined
      bb.add(audit.mask, async () => {
        const { salt, items } = await store.get()
        const of = `${salt} ${items.map((item) => `${item.id}:${item.nonce}`).join(" ")}`
        if (auditing?.of === of) return auditing.mask
        const mask = (async () => {
          const found: Secret[] = []
          if (items.length === 0) return auditMasker(found)
          const key = await keyFor(salt)
          for (const { nonce, ciphertext, ...item } of items) {
            // One that cannot be opened cannot be given to a command either, so it is in no line.
            const value = await open(key, { nonce, ciphertext }, boundTo(item)).catch(() => null)
            if (value === null) continue
            if (item.kind === "env") found.push({ name: item.name!, value })
            else found.push(...fileSecrets(item.path!, value))
          }
          return auditMasker(found)
        })()
        auditing = { of, mask }
        mask.catch(() => {
          if (auditing?.mask === mask) auditing = undefined
        })
        return mask
      })

      bb.implement(credentials.keep, async ({ by, values }) => {
        // Only ever a person's own store: what they typed is kept for them and nobody else.
        if (workspace.id !== personalWorkspaceId(by)) deny("That is not this person's store.")
        const kept: string[] = []
        for (const [name, value] of Object.entries(values)) {
          if (!ENV_NAME.test(name) || value === "" || value.length > MAX_ENV_CHARS) continue
          try {
            await put({ kind: "env", name, inject: "always" }, value, by)
            kept.push(name)
          } catch {
            // A full store keeps no more. What was typed is still in the file it was asked for.
          }
        }
        if (kept.length > 0) bb.changed(credentials.list)
        return { kept }
      })
      return
    }

    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return
    const threadId = thread.id
    const state = thread.doc(ThreadDoc)
    const freshMs = Number(bb.env.DOCODE_CREDENTIALS_FRESH_MS ?? DEFAULT_FRESH_MS)

    /** Whose thread this is and where it lives. Neither changes, so they are asked once. */
    let asked: ReturnType<typeof thread.info> | undefined
    const about = async () => {
      asked ??= thread.info()
      return asked.catch((error) => {
        asked = undefined
        throw error
      })
    }

    /**
     * Everything stored that this thread could use, opened: its owner's own items and its
     * workspace's. Read again after a moment, so that an item changed in Settings is the one
     * the next command gets.
     */
    let read: { at: number; items: Promise<Opened[]> } | undefined
    const load = (): Promise<Opened[]> => {
      if (read !== undefined && bb.now() - read.at < freshMs) return read.items
      const items = (async () => {
        const info = await about()
        const own = info.createdBy === null ? null : personalWorkspaceId(info.createdBy)
        const stores: [Scope, string | undefined][] = []
        // A thread in its owner's own workspace has one store, not the same one twice.
        if (info.workspaceId !== own) stores.push(["workspace", undefined])
        if (own !== null) stores.push(["personal", own])
        const opened: Opened[] = []
        for (const [scope, workspaceId] of stores) {
          const kept = await bb.call(
            credentials.sealed,
            workspaceId === undefined ? {} : { workspaceId },
          )
          if (kept.items.length === 0) continue
          const key = await keyFor(kept.salt)
          for (const { nonce, ciphertext, ...stored } of kept.items) {
            // In a session on a place its owner's teammates steer the thread, and through it
            // what it starts, so what is the owner's own is never given by itself there: each
            // item asks the owner first, whatever it says for their other threads (and a thread
            // under the session, with nobody to ask, is not given it). A workspace's items are
            // as they say.
            const item =
              scope === "personal" && info.placed === true
                ? { ...stored, inject: "ask" as const }
                : stored
            try {
              const value = await open(key, { nonce, ciphertext }, boundTo(stored))
              opened.push({ scope, item, value })
            } catch {
              // Sealed under another secret, or altered. Its name is all that can be said.
              bb.log.warn("A stored credential could not be opened", { item: titleOf(item) })
            }
          }
        }
        return opened
      })()
      read = { at: bb.now(), items }
      items.catch(() => {
        if (read?.items === items) read = undefined
      })
      return items
    }

    /**
     * What applies on a machine with these traits: the items to give, and the ones that ask
     * first and have not been answered for in this thread. Nothing applies on a machine that
     * has someone's things on it, whatever an item says: it has its owner's own logins.
     */
    const applicable = async ({
      traits,
      owner,
    }: {
      traits: ConnectorTraits
      owner: MachineOwner
    }): Promise<{ given: Opened[]; unanswered: Opened[] }> => {
      if (traits.state !== "blank") return { given: [], unanswered: [] }
      const info = await about()
      // What a person stored for themselves goes where only their own threads work: a sandbox
      // a thread started for itself, or a machine that is theirs. A machine the workspace
      // shares has their teammates' threads on it too, and is given the workspace's items only.
      const theirsAlone = owner.startsWith("thread:") || owner === `user:${info.createdBy}`
      const all = (await load()).filter(
        (one) => one.scope === "workspace" || theirsAlone || inOwnWorkspace(info),
      )
      if (all.length === 0) return { given: [], unanswered: [] }
      const { answers } = await state.get()
      const given = new Map<string, Opened>()
      const unanswered: Opened[] = []
      // The workspace's first, so that a person's own item of the same name takes its place.
      for (const scope of ["workspace", "personal"] as const) {
        for (const one of all) {
          if (one.scope !== scope) continue
          const answer = answers[keyOf(scope, one.item.id)]
          if (one.item.inject === "always" || answer === "allow") {
            given.set(`${one.item.kind}:${titleOf(one.item)}`, one)
          } else if (answer === undefined) unanswered.push(one)
        }
      }
      return { given: [...given.values()], unanswered }
    }

    /** Whether the thread lives in its owner's own workspace, which nobody else works in. */
    const inOwnWorkspace = (info: { workspaceId: string; createdBy: string | null }) =>
      info.createdBy !== null && info.workspaceId === personalWorkspaceId(info.createdBy)

    /** Whether there is a person whose answer counts: the owner of a thread of its own. */
    const someoneToAsk = async () => {
      const info = await about()
      return info.parentId === null && info.createdBy !== null
    }

    /** Put the question to the owner: one request, for every item still unanswered. */
    const ask = async (machine: string, unanswered: readonly Opened[]) => {
      const items: Asked[] = unanswered.map(({ scope, item }) => ({
        id: item.id,
        kind: item.kind,
        name: titleOf(item),
        ...(item.label === undefined ? {} : { label: item.label }),
        scope,
      }))
      const now = bb.now()
      const newId = `k${crypto.randomUUID().slice(0, 8)}`
      const ids = items.map((item) => keyOf(item.scope, item.id))
      await state.update((doc) => {
        const open = doc.request
        if (
          open !== null &&
          sameSet(
            open.items.map((item) => keyOf(item.scope, item.id)),
            ids,
          )
        ) {
          return
        }
        // An item stored since the question was put is added to it: there is only ever one.
        doc.request = { id: open?.id ?? newId, machine, items, createdAt: open?.createdAt ?? now }
      })
    }

    /** Write down what was given, when it differs from what was last given to that machine. */
    const record = async (machine: { id: string; name: string }, given: Given) => {
      const env = Object.keys(given.env).sort()
      const files = given.files.map((file) => file.path).sort()
      const now = [...env, "", ...files].join("\n")
      const before = (await state.get()).used?.[machine.id]
      if (before === now || (before === undefined && env.length + files.length === 0)) return
      await bb.call(credentials.used, { threadId, machine: machine.name, env, files })
      await state.update((doc) => {
        doc.used = { ...(doc.used ?? {}), [machine.id]: now }
      })
    }

    bb.implement(credentials.used, () => ({ ok: true as const }))

    bb.add(credentials.forThread, async (machine) => {
      const { given, unanswered } = await applicable(machine)
      // A call that is not the agent's own tool is not held up: it runs without, and the
      // question is in front of the owner for the next one.
      if (unanswered.length > 0 && (await someoneToAsk())) await ask(machine.name, unanswered)
      const out: Given = { env: {}, files: [] }
      for (const { item, value } of given) {
        if (item.kind === "env") out.env[item.name!] = value
        else out.files.push({ path: item.path!, content: value, mode: item.mode ?? DEFAULT_MODE })
      }
      await record(machine, out).catch((error: unknown) =>
        bb.log.warn("A use of stored credentials could not be recorded", { error }),
      )
      // What other plugins hold for this thread (a person's sign-in to a service). Each says
      // for itself where it goes; what was stored under the same name stands in its place.
      for (const source of bb.read(credentials.source)) {
        try {
          const more = await source.give(machine)
          out.env = { ...more.env, ...out.env }
          const placed = new Set(out.files.map((file) => file.path))
          out.files.push(...more.files.filter((file) => !placed.has(file.path)))
        } catch (error) {
          bb.log.warn("A plugin's credentials could not be read", { source: source.id, error })
        }
      }
      return out
    })

    /** What other plugins hold that must not be read, whether or not it was given. */
    const sourced = async (): Promise<Secret[]> => {
      const found: Secret[] = []
      for (const source of bb.read(credentials.source)) {
        found.push(...(await source.secrets().catch(() => [])))
      }
      return found
    }

    /** Everything that is masked: used or not, allowed or not, a value is not to be read. */
    type Masks = { mask: Masker; audit: (text: string) => string }
    let masking: { of: Promise<Opened[]>; more: string; masks: Promise<Masks> } | undefined
    const masksNow = async (): Promise<Masks> => {
      const of = load()
      const extra = await sourced()
      const more = extra.map((one) => `${one.name}\n${one.value}`).join("\n")
      if (masking?.of === of && masking.more === more) return masking.masks
      const masks = of.then((all) => {
        const found: Secret[] = []
        // A person's own first: where the same value is stored twice, it is named as theirs.
        for (const scope of ["personal", "workspace"] as const) {
          for (const { scope: its, item, value } of all) {
            if (its !== scope) continue
            if (item.kind === "env") found.push({ name: item.name!, value })
            else found.push(...fileSecrets(item.path!, value))
          }
        }
        const secrets = [...found, ...extra]
        return { mask: masker(secrets), audit: auditMasker(secrets) }
      })
      masking = { of, more, masks }
      return masks
    }
    bb.add(credentials.mask, async () => (await masksNow()).mask)
    // The same values, for a line of the audit log this thread's calls put down.
    bb.add(audit.mask, async () => (await masksNow()).audit)

    const pending = async (): Promise<PendingRequest[]> => {
      const { request } = await state.get()
      if (request === null) return []
      const names = request.items.map((item) => item.name)
      const data: CredentialsRequestData = { machine: request.machine, items: request.items }
      return [
        {
          id: request.id,
          plugin: "credentials",
          kind: "credentials",
          title: "Use these stored credentials in this thread?",
          detail: `${names.join(", ")}: ${names.length === 1 ? "it is" : "they are"} stored to be asked about first. What is allowed is given to this thread's commands on a sandbox, and its value is masked where it is printed. Only the thread's owner can answer.`,
          data,
          actions: [
            { id: "all", label: names.length === 1 ? "Use it" : "Use all", tone: "primary" },
            { id: "none", label: names.length === 1 ? "Don't use it" : "Use none" },
          ],
          answer: credentials.answer.name,
          createdAt: request.createdAt,
        },
      ]
    }
    bb.add(threadHost.requests, {
      id: "credentials",
      list: pending,
      watch: async (listener) => (await state.watch?.(listener)) ?? (() => {}),
    })

    bb.implement(credentials.answer, async ({ requestId, action, allow }, { caller }) => {
      if (caller.door === "agent" || caller.user === null) {
        deny("Only a person can say which credentials are used.")
      }
      // Whoever else may write in the thread, the credentials are not theirs to hand out.
      if (caller.user !== (await about()).createdBy) {
        deny("Only the thread's owner decides which stored credentials are used in it.")
      }
      if (action === undefined && allow === undefined) {
        fail("invalid", "Say which to use: all, none, or the ids of the ones to allow.")
      }
      const outcome = await state.update((doc) => {
        const request = doc.request
        if (request === null || request.id !== requestId) {
          return (doc.closed ?? []).includes(requestId) ? "closed" : "missing"
        }
        const wanted = allow ?? []
        if (
          action === undefined &&
          wanted.some((id) => !request.items.some((item) => item.id === id))
        ) {
          return "unknown"
        }
        const allowed: string[] = []
        const declined: string[] = []
        for (const item of request.items) {
          const yes = action === "all" || (action === undefined && wanted.includes(item.id))
          doc.answers[keyOf(item.scope, item.id)] = yes ? "allow" : "decline"
          ;(yes ? allowed : declined).push(item.name)
        }
        doc.request = null
        doc.closed = [...(doc.closed ?? []), requestId].slice(-MAX_CLOSED)
        return { allowed, declined }
      })
      if (outcome === "closed") fail("conflict", "That request is no longer open.")
      if (outcome === "missing") fail("not_found", "There is no such request in this thread.")
      if (outcome === "unknown") fail("invalid", "One of those items was not asked about.")
      const { allowed, declined } = outcome as { allowed: string[]; declined: string[] }
      const who = (await bb.person(caller.user!))?.name ?? "The thread's owner"
      const data: Answered = { by: who, allowed, declined }
      await thread.report({
        kind: ANSWERED,
        data,
        note:
          allowed.length > 0
            ? `${who} allowed these stored credentials in this thread: ${allowed.join(", ")}.${declined.length > 0 ? ` Not allowed: ${declined.join(", ")}.` : ""} What was allowed is there for commands on a sandbox from now on. Run again what was held up.`
            : `${who} chose not to use ${declined.join(", ")} in this thread. Do not ask for ${declined.length === 1 ? "it" : "them"}: run again what was held up, which goes ahead without, or say what cannot be done without ${declined.length === 1 ? "it" : "them"}.`,
        key: requestId,
      })
      return { ok: true as const }
    })

    // A session with a new payer: the one before's own items are no longer this thread's, so
    // what was asked or answered of them goes. The new payer's are asked for afresh.
    bb.on(threads.payerChanged, async (input, next) => {
      const result = await next(input)
      asked = undefined
      read = undefined
      await state.update((doc) => {
        if (doc.request !== null) {
          doc.closed = [...(doc.closed ?? []), doc.request.id].slice(-MAX_CLOSED)
          doc.request = null
        }
        for (const key of Object.keys(doc.answers)) {
          if (key.startsWith("personal:")) delete doc.answers[key]
        }
      })
      return result
    })

    // A question nobody answered is taken back when the thread's work is stopped: the next
    // command on a sandbox puts it again.
    bb.on(threads.stop, async (input, next) => {
      const result = await next(input)
      await state
        .update((doc) => {
          if (doc.request === null) return
          doc.closed = [...(doc.closed ?? []), doc.request.id].slice(-MAX_CLOSED)
          doc.request = null
        })
        .catch((error: unknown) => bb.log.warn("A request could not be withdrawn", { error }))
      return result
    })

    // What a person typed into the agent's form, kept for them when they are the thread's owner.
    bb.add(secrets.keeper, async ({ by, values }) => {
      if (by !== (await about()).createdBy) return []
      const { kept } = await bb.call(credentials.keep, {
        workspaceId: personalWorkspaceId(by),
        by,
        values,
      })
      read = undefined
      return kept
    })

    bb.agent.extend({
      hooks: [
        hook(ToolTask, {
          /**
           * A call that would run on a sandbox waits for the owner's word on the items that
           * ask first: it is refused, the owner is asked once, and their answer gives the
           * agent a turn to run it again.
           */
          async beforeTool(call, _api, context) {
            const args = (call.arguments ?? {}) as Record<string, unknown>
            const named = typeof args.machine === "string" && args.machine.trim() !== ""
            if (!named && !MACHINE_TOOLS.has(call.name)) return undefined
            const all = await load()
            if (!all.some((one) => one.item.inject === "ask")) return undefined
            const { answers } = await state.get()
            if (
              all.every(
                (one) =>
                  one.item.inject !== "ask" || answers[keyOf(one.scope, one.item.id)] !== undefined,
              ) ||
              !(await someoneToAsk())
            ) {
              return undefined
            }
            const resolve = bb.pick(machines.target)
            if (resolve === null) return undefined
            const target = await resolve(
              named ? (args.machine as string) : undefined,
              context.abortSignal,
            ).catch((error: unknown) => {
              // The run was stopped while the machine was being made ready: nobody is asked.
              if (error instanceof CallStopped) return "stopped"
              throw error
            })
            // No machine to run on: the tool says so itself.
            if (typeof target === "string") return undefined
            const { unanswered } = await applicable(target.machine)
            if (unanswered.length === 0) return undefined
            await ask(target.machine.name, unanswered)
            const names = unanswered.map((one) => titleOf(one.item)).join(", ")
            return {
              block: `This thread's owner has stored credentials that are only used where they say so (${names}), and has now been asked whether to use them here. Stop here: do not try again and do not look for another way. Say in a sentence that you are waiting for their answer. You will be told when they have answered, and the call goes through then, with what they allowed.`,
            }
          },
          /** Whatever a tool gives back is read by the model and kept: no stored value in it. */
          async afterTool(_call, result) {
            const mask = await masksNow().then(
              (masks) => masks.mask,
              () => undefined,
            )
            if (mask === undefined || mask.count === 0) return undefined
            const masked = maskDeep(result, mask) as ToolExecutionResult
            return masked === result ? undefined : masked
          },
        }),
      ],
      sections: [
        section("credentials", async () => {
          const all = await load().catch(() => [])
          if (all.length === 0) return ""
          const { answers } = await state.get()
          const there: string[] = []
          const files: string[] = []
          const asking: string[] = []
          for (const { scope, item } of all) {
            const answer = answers[keyOf(scope, item.id)]
            if (item.inject === "ask" && answer === "decline") continue
            if (item.inject === "ask" && answer === undefined) asking.push(titleOf(item))
            else (item.kind === "env" ? there : files).push(titleOf(item))
          }
          const unique = (names: string[]) => [...new Set(names)].join(", ")
          return [
            "Stored credentials. On a sandbox (a machine that started empty) these are put in place for you; on a person's own computer none of them are, since it has its owner's own, and on a machine the whole workspace shares only the workspace's are.",
            there.length > 0 ? `In the environment of every command: ${unique(there)}.` : "",
            files.length > 0 ? `Files written to the home directory: ${unique(files)}.` : "",
            asking.length > 0
              ? `Not there until the thread's owner agrees, who is asked when you first run something on a sandbox: ${unique(asking)}.`
              : "",
            "You know their names and never their values: where one is printed you see its name in its place, as ‹NAME›. Do not print them, and do not try to read them another way. For anything not listed, ask with `request_secret`.",
          ]
            .filter(Boolean)
            .join(" ")
        }),
      ],
    })
  },
})
