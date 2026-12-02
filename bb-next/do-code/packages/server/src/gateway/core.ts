import { endStreams, threadAndBelow } from "./streams.ts"
import {
  type CallContext,
  type Caller,
  channels,
  type CurrentUser,
  type ModelPayer,
  type NewThreadHome,
  fail,
  type In,
  models,
  OpError,
  push,
  SYSTEM_CALLER,
  threads,
  users,
  workspaces,
} from "@do-code/plugin"
import {
  type AppSettings,
  DEFAULT_INTERACTION_MODE,
  DEFAULT_THINKING,
  isThinkingLevel,
  leftReason,
  type ModelOption,
  pauseReason,
  personalWorkspaceId,
  type ThinkingLevel,
  type ThreadSummary,
} from "@do-code/protocol"
import { sendEmail } from "../app/email.ts"
import { attendFor, forgetDevice, registerDevice, sendTestPush } from "../app/push.ts"
import { readSubscription, vapidKeys } from "../app/web-push.ts"
import { findGithubUser } from "../app/github.ts"
import {
  choosePicture,
  linkedGithubPicture,
  looksLike,
  MAX_PICTURE_BYTES,
  setOwnPicture,
} from "../app/pictures.ts"
import {
  acceptInvitation,
  agentAudience,
  audienceOf,
  audienceRefusal,
  createWorkspace,
  declineInvitation,
  deleteWorkspace,
  type InviteDeps,
  invitationsFor,
  invite,
  listInvitations,
  listWorkspaces,
  mayManageThread,
  mayRemoveThread,
  previewInvitation,
  Refusal,
  MAX_PARENTS,
  peopleOfPlace,
  removeMember,
  renewInvitation,
  roleIn,
  setRole,
  readersOfThread,
  type ThreadAccess,
  threadAccess,
  updateWorkspace,
  type Who,
  withdrawInvitation,
  workspaceIdsOf,
} from "../app/teams.ts"
import type { Platform } from "../platform.ts"
import type { RealmHost } from "../realm.ts"
import { tell } from "../rpc.ts"
import { DEFAULT_THREAD_TITLE } from "../thread/docs.ts"
import {
  announceReaders,
  announceThread,
  announceViewer,
  settleTime,
  sharedSummary,
  subthreadsAtWork,
  THREAD_COLUMNS,
  type ThreadRow,
  threadRow,
  VIEWER_COLUMNS,
  type ViewerRow,
  viewerOf,
  workspaceSettings,
} from "./directory.ts"

/** The place a session started by a mention is on: see `channels.startSession`. */
type SessionPlace = {
  channelId: string
  kind: "channel" | "direct"
  name: string
  private: boolean
  messageId: string
}

/** How many threads a list returns. Older ones are reached by searching. */
const LIST_LIMIT = 500

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

/** How long a thread due to settle, held by sub-threads at work, waits to be looked at again. */
const SETTLE_HELD_MS = 10 * 60_000

const OK = { ok: true as const }

/** The most the web app's settings for one person may come to, encoded. */
const MAX_APP_SETTINGS_CHARS = 256 * 1024

/** What teams refuse, as the kernel says it. */
async function refusing<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    if (error.status === 404) fail("not_found", error.message)
    if (error.status === 409) fail("conflict", error.message)
    if (error.status === 403) throw new OpError("forbidden", error.message)
    return fail("invalid", error.message)
  }
}

function randomId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  let text = ""
  for (const byte of bytes) text += (byte % 36).toString(36)
  return `${prefix}_${text}`
}

type ThreadUserRow = ThreadRow & ViewerRow & { owner_name?: string | null }

/** A thread as one person's list shows it: what everyone sees of it, and their own row. */
const summary = (row: ThreadUserRow): ThreadSummary => {
  const viewer = viewerOf(row)
  return {
    ...sharedSummary(row),
    ownerName: row.owner_name ?? null,
    viewer,
    // What was here before the row said more, read from it.
    unread: row.updated_at > (viewer.visitedAt ?? 0),
    lastReadAt: viewer.visitedAt,
    pinnedAt: viewer.pinnedAt,
  }
}

/** A thread as the host is answered, which is nobody's list. */
const hostSummary = (row: ThreadRow): ThreadSummary => ({
  ...sharedSummary(row),
  unread: false,
  pinnedAt: null,
})

const MINE = `SELECT ${THREAD_COLUMNS}, ${VIEWER_COLUMNS}, o.name AS owner_name FROM docode_threads t
  LEFT JOIN docode_thread_users u ON u.thread_id = t.id AND u.user_id = ?
  LEFT JOIN user o ON o.id = t.owner_id`

/**
 * For each thread a list may show (`scope`, over `docode_threads t`), what the threads above it
 * make of it for one person, as `threadAccess` decides it for one thread: `hidden` when it or a
 * thread above it is private, or the chain goes on further than it is followed (or turns back
 * on itself); `writes` when they own it or were invited to it, or to a thread above it, however
 * far up. `chain` has the thread itself at level 0 and a row for each thread above. Each thread
 * is gone through once. Takes the scope's values, then the person's id three times.
 */
const reachOf = (scope: string) => `chain (id, anc, level) AS (
    SELECT t.id, t.id, 0 FROM docode_threads t WHERE ${scope}
    UNION ALL
    SELECT chain.id, a.parent_id, chain.level + 1 FROM chain
      JOIN docode_threads a ON a.id = chain.anc
     WHERE a.parent_id IS NOT NULL AND chain.level <= ${MAX_PARENTS}
  ),
  reach (id, hidden, writes, placed, in_place) AS (
    SELECT c.id,
           MAX(CASE WHEN a.private = 1 OR c.level > ${MAX_PARENTS} THEN 1 ELSE 0 END),
           MAX(CASE WHEN c.level <= ${MAX_PARENTS}
                     AND (a.owner_id = ? OR au.role IN ('owner', 'collaborator')) THEN 1 ELSE 0 END),
           MAX(CASE WHEN a.channel_id IS NOT NULL THEN 1 ELSE 0 END),
           MAX(CASE WHEN a.channel_id IS NOT NULL AND (a.private = 0 OR ap.user_id IS NOT NULL)
                    THEN 1 ELSE 0 END)
      FROM chain c
      LEFT JOIN docode_threads a ON a.id = c.anc
      LEFT JOIN docode_thread_users au ON au.thread_id = a.id AND au.user_id = ?
      LEFT JOIN docode_channel_people ap ON ap.channel_id = a.channel_id AND ap.user_id = ?
     GROUP BY c.id
  )`

/** After MINE: what `reachOf` found of each thread. */
const REACH = "JOIN reach r ON r.id = t.id"

/**
 * Whether the person reads the thread, over MINE and REACH: it is in their own workspace, or
 * they write in it, or nothing makes it private. A session on a place (or what it started) is
 * read by the place's people instead: everyone's in a public channel, a private place's members.
 * Takes the id of their personal workspace.
 */
const READABLE = `(t.workspace_id = ? OR CASE WHEN r.placed = 1 THEN r.in_place = 1
  ELSE (r.writes = 1 OR r.hidden = 0) END)`

/**
 * What core implements in the gateway, beside the app database: workspaces and their people, and
 * the directory of threads. Written with the verbs any plugin has.
 */
export function implementCore(realm: RealmHost, platform: Platform, origin: () => string): void {
  const { db } = platform
  const core = realm.core
  const now = () => Date.now()

  const who = async (caller: Caller): Promise<Who> => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first")
    const row = await db.get<{
      id: string
      name: string
      email: string
      image: string | null
      emailVerified: number | boolean | null
    }>("SELECT id, name, email, image, emailVerified FROM user WHERE id = ?", caller.user)
    if (row === undefined) throw new OpError("forbidden", "Sign in first")
    return { ...row, emailVerified: row.emailVerified === true || row.emailVerified === 1 }
  }

  const inviteDeps = (): InviteDeps => ({
    origin: origin(),
    github: (login) => findGithubUser(platform.config, login),
    email: (message) => sendEmail(platform.config, message),
  })

  /** Tell a workspace's open tabs that its people or its name changed. */
  const changed = (workspaceId: string) => {
    core.emit(workspaces.changed, { workspaceId })
    return tell(
      platform.workspaces.get(workspaceId),
      "/changed",
      { name: workspaces.list.name },
      platform.onReport,
    )
  }

  core.implement(workspaces.list, async (_input, { caller }) => {
    const person = await who(caller)
    // An API token is for one workspace: it is shown that one, and no invitations.
    const token = caller.token
    if (token !== undefined) {
      const all = await listWorkspaces(db, person)
      return {
        workspaces: all.filter((workspace) => workspace.id === token.workspaceId),
        invitations: [],
      }
    }
    return {
      workspaces: await listWorkspaces(db, person),
      invitations: await invitationsFor(db, person),
    }
  })
  core.implement(workspaces.create, async (input, { caller }) => {
    const person = await who(caller)
    const id = await refusing(createWorkspace(db, person, input))
    return (await listWorkspaces(db, person)).find((workspace) => workspace.id === id)!
  })
  core.implement(workspaces.update, async ({ workspaceId, ...input }, { caller }) => {
    const person = await who(caller)
    await refusing(updateWorkspace(db, person, workspaceId, input))
    await changed(workspaceId)
    return (await listWorkspaces(db, person)).find((workspace) => workspace.id === workspaceId)!
  })
  core.implement(workspaces.delete, async ({ workspaceId }, { caller }) => {
    await refusing(deleteWorkspace(db, await who(caller), workspaceId))
    await changed(workspaceId)
    return OK
  })
  core.implement(workspaces.setRole, async ({ workspaceId, userId, role }, { caller }) => {
    await refusing(setRole(db, await who(caller), workspaceId, userId, role))
    await changed(workspaceId)
    return OK
  })
  core.implement(workspaces.removeMember, async ({ workspaceId, userId }, { caller }) => {
    await refusing(removeMember(db, await who(caller), workspaceId, userId))
    // Their open tabs are let go at once: who is in a workspace is not left to a page to notice.
    await tell(platform.workspaces.get(workspaceId), "/remove", { userId }, platform.onReport)
    // And so is what they had open of its threads: a stream of one, a terminal of one.
    await endStreams(platform, { workspaceId, userId })
    await changed(workspaceId)
    return OK
  })
  core.implement(workspaces.invitations, async ({ workspaceId }, { caller }) => ({
    invitations: await refusing(listInvitations(db, await who(caller), workspaceId)),
  }))
  core.implement(workspaces.invite, async ({ workspaceId, ...input }, { caller }) =>
    refusing(invite(db, await who(caller), workspaceId, input, inviteDeps())),
  )
  core.implement(workspaces.renewInvitation, async ({ workspaceId, invitationId }, { caller }) =>
    refusing(renewInvitation(db, await who(caller), workspaceId, invitationId, inviteDeps())),
  )
  core.implement(
    workspaces.withdrawInvitation,
    async ({ workspaceId, invitationId }, { caller }) => {
      await refusing(withdrawInvitation(db, await who(caller), workspaceId, invitationId))
      return OK
    },
  )
  core.implement(workspaces.invitation, async ({ key }, { caller }) => {
    const preview = await previewInvitation(db, key, await who(caller))
    if (preview === undefined) fail("not_found", "That invitation is no longer good.")
    return preview!
  })
  core.implement(workspaces.acceptInvitation, async ({ key }, { caller }) => {
    const joined = await refusing(acceptInvitation(db, await who(caller), key))
    await changed(joined.workspaceId)
    return joined
  })
  core.implement(workspaces.declineInvitation, async ({ key }, { caller }) => {
    await refusing(declineInvitation(db, await who(caller), key))
    return OK
  })

  // The deployment's own. A plugin that keeps sign-ins adds theirs ahead of these. Asked for
  // what a thread's owner can run, only by someone who may write in it.
  core.implement(models.list, async (input, { caller }) => {
    if (input.threadId !== undefined) await write(caller, input.threadId)
    return { models: [...platform.models.options], default: platform.models.defaultModel }
  })
  // Who pays a thread's requests to a provider, as far as the deployment knows: its own key, or
  // nobody. A plugin that keeps sign-ins says when a person's or a workspace's pays instead.
  core.implement(models.payer, async (input): Promise<ModelPayer> => {
    const ownerId =
      input.threadId !== undefined
        ? ((await threadRow(platform, input.threadId))?.owner_id ?? null)
        : (input.ownerId ?? null)
    const ownerName =
      ownerId === null
        ? null
        : ((await db.get<{ name: string }>("SELECT name FROM user WHERE id = ?", ownerId))?.name ??
          null)
    const slash = input.model.indexOf("/")
    const id = slash === -1 ? input.model : input.model.slice(0, slash)
    const own = platform.models.models.getProvider(id)
    return {
      source: own === undefined ? null : "deployment",
      providerName: own?.name ?? id,
      ownerId,
      ownerName,
    }
  })
  /**
   * Whether a model a person is offered pays for a session on a place: every one does but the
   * echo model a deployment with no key of its own offers, which answers nothing and is nobody
   * paying, unless the deployment says it pays (`DOCODE_ECHO_PAYS`).
   */
  const pays = (option: ModelOption) =>
    platform.config.echoPays || platform.models.faux === undefined || option.source !== "deployment"
  /** What a caller may run a thread on: the deployment's models and those of their sign-ins. */
  const offeredTo = async (caller: Caller, workspaceId?: string) => {
    if (caller.user === null) {
      return { models: [...platform.models.options], default: platform.models.defaultModel }
    }
    return realm.call(caller, models.list, workspaceId === undefined ? {} : { workspaceId })
  }

  type DefaultsRow = { default_model: string | null; default_thinking: string | null }
  const defaultsRowOf = (userId: string) =>
    db.get<DefaultsRow>(
      "SELECT default_model, default_thinking FROM docode_user_settings WHERE user_id = ?",
      userId,
    )
  const defaultsOf = async (userId: string, offered?: readonly { id: string }[]) =>
    defaultsFrom(await defaultsRowOf(userId), offered)
  const defaultsFrom = (row: DefaultsRow | undefined, offered?: readonly { id: string }[]) => {
    // A model this deployment no longer offers is not anyone's default.
    const model =
      row?.default_model != null &&
      (offered ?? platform.models.options).some((option) => option.id === row.default_model)
        ? row.default_model
        : null
    return { model, thinking: row?.default_thinking ?? null }
  }
  const current = async (caller: Caller): Promise<CurrentUser> => {
    const person = await who(caller)
    return {
      id: person.id,
      name: person.name,
      email: person.email,
      image: person.image ?? null,
      githubImage: await linkedGithubPicture(db, person.id),
      defaults: await defaultsOf(person.id, (await offeredTo(caller)).models),
      othersSteer: await othersSteer(person.id),
    }
  }
  /** Whether people in a place may steer the sessions this person pays for. */
  const othersSteer = async (userId: string) =>
    (
      await db.get<{ others_steer: number | null }>(
        "SELECT others_steer FROM docode_user_settings WHERE user_id = ?",
        userId,
      )
    )?.others_steer !== 0
  core.implement(users.current, (_input, { caller }) => current(caller))
  core.implement(users.setOthersSteer, async (input, { caller }) => {
    const person = await who(caller)
    await db.run(
      `INSERT INTO docode_user_settings (user_id, others_steer) VALUES (?, ?)
       ON CONFLICT (user_id) DO UPDATE SET others_steer = excluded.others_steer`,
      person.id,
      input.othersSteer ? 1 : 0,
    )
    return current(caller)
  })
  core.implement(users.setPicture, async (input, { caller }) => {
    const person = await who(caller)
    if (input.picture === "own") {
      if (input.mimeType === undefined || input.data === undefined) {
        fail("invalid", "A picture of your own needs its image")
      }
      let bytes: Uint8Array
      try {
        bytes = Uint8Array.from(atob(input.data), (char) => char.charCodeAt(0))
      } catch {
        fail("invalid", "That picture could not be read")
      }
      if (bytes.length > MAX_PICTURE_BYTES) fail("invalid", "That picture is too large")
      if (!looksLike(input.mimeType, bytes))
        fail("invalid", "That picture is not the image it says")
      await setOwnPicture(db, person.id, { type: input.mimeType, bytes })
    } else {
      await choosePicture(db, person.id, input.picture)
    }
    // Their teams' open tabs read their people again, picture and all.
    for (const workspaceId of await workspaceIdsOf(db, person.id)) {
      if (workspaceId !== personalWorkspaceId(person.id)) await changed(workspaceId)
    }
    return current(caller)
  })
  core.implement(users.updateDefaults, async (input, { caller }) => {
    const person = await who(caller)
    const offered = (await offeredTo(caller)).models
    if (input.model != null && !offered.some((o) => o.id === input.model)) {
      fail("invalid", `Unknown model "${input.model}"`)
    }
    const before = await defaultsOf(person.id, offered)
    const model = input.model === undefined ? before.model : input.model
    const thinking = input.thinking === undefined ? before.thinking : input.thinking
    await db.run(
      `INSERT INTO docode_user_settings (user_id, default_model, default_thinking) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET default_model = excluded.default_model,
         default_thinking = excluded.default_thinking`,
      person.id,
      model,
      thinking,
    )
    return current(caller)
  })

  // The web app's settings for a person (`AppSettings`): kept as it gave them, read by nothing
  // here. The app reads them with `readAppSettings`, which leaves out what does not read.
  core.implement(users.appSettings, async (_input, { caller }) => {
    const person = await who(caller)
    const row = await db.get<{ app_settings: string | null }>(
      "SELECT app_settings FROM docode_user_settings WHERE user_id = ?",
      person.id,
    )
    if (row?.app_settings == null) return { settings: null }
    try {
      return { settings: JSON.parse(row.app_settings) as AppSettings }
    } catch {
      return { settings: null }
    }
  })
  core.implement(users.saveAppSettings, async ({ settings }, { caller }) => {
    const person = await who(caller)
    const encoded = JSON.stringify(settings ?? null)
    if (encoded.length > MAX_APP_SETTINGS_CHARS)
      fail("invalid", "Those settings are too large to keep.")
    await db.run(
      `INSERT INTO docode_user_settings (user_id, app_settings) VALUES (?, ?)
       ON CONFLICT (user_id) DO UPDATE SET app_settings = excluded.app_settings`,
      person.id,
      encoded,
    )
    return { ok: true as const }
  })

  // Where a person's next thread is started: the workspace and the privacy they last chose,
  // and what a tab said for one start before the thread exists (`threads.setDestination`). A
  // workspace they are no longer in is not anyone's home: they start in their own.
  const homeOf = async (
    workspaceId: string | null | undefined,
    hidden: unknown,
    userId: string,
  ): Promise<NewThreadHome> => {
    if (
      typeof workspaceId !== "string" ||
      workspaceId === "" ||
      workspaceId === personalWorkspaceId(userId)
    ) {
      return { workspaceId: null, private: false }
    }
    if ((await roleIn(db, userId, workspaceId)) === undefined)
      return { workspaceId: null, private: false }
    return { workspaceId, private: hidden === true || hidden === 1 }
  }
  core.implement(users.home, async (_input, { caller }) => {
    const person = await who(caller)
    const row = await db.get<{ home_workspace_id: string | null; home_private: number | null }>(
      "SELECT home_workspace_id, home_private FROM docode_user_settings WHERE user_id = ?",
      person.id,
    )
    return { home: await homeOf(row?.home_workspace_id, row?.home_private, person.id) }
  })
  // What a person wrote, counted by the hour: a year at most, so one answer stays small.
  core.implement(users.activity, async (input, { caller }) => {
    const person = await who(caller)
    const at = now()
    const since = Math.max(input.since ?? at - 35 * DAY_MS, at - 400 * DAY_MS)
    const rows = await db.all<{ hour: number; messages: number }>(
      "SELECT hour, messages FROM docode_user_activity WHERE user_id = ? AND hour >= ? ORDER BY hour",
      person.id,
      Math.floor(since / HOUR_MS) * HOUR_MS,
    )
    return { since, hours: rows.map((row) => [row.hour, row.messages] as [number, number]) }
  })
  core.implement(users.setHome, async (input, { caller }) => {
    const person = await who(caller)
    const home = await homeOf(input.workspaceId, input.private, person.id)
    await db.run(
      `INSERT INTO docode_user_settings (user_id, home_workspace_id, home_private) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET home_workspace_id = excluded.home_workspace_id,
         home_private = excluded.home_private`,
      person.id,
      home.workspaceId,
      home.private ? 1 : 0,
    )
    return { home }
  })
  /** One statement per start: the first message's id, or `c` for a thread made by a command. */
  const startOf = (input: { messageId?: string | undefined; command?: boolean | undefined }) =>
    input.messageId !== undefined && input.messageId !== ""
      ? `m:${input.messageId}`
      : input.command === true
        ? "c"
        : undefined
  core.implement(threads.setDestination, async (input, { caller }) => {
    const person = await who(caller)
    const start = startOf(input)
    // A statement for a draft rather than for one start could be another tab's.
    if (start === undefined)
      fail("invalid", "Say which message starts the thread, or that a command does")
    const home = await homeOf(input.workspaceId, input.private, person.id)
    // Their own workspace is what a start with no statement gets: nothing to keep.
    if (home.workspaceId === null) {
      await db.run(
        "DELETE FROM docode_thread_destinations WHERE user_id = ? AND thread_id = ? AND start = ?",
        person.id,
        input.id,
        start!,
      )
    } else {
      await db.run(
        `INSERT INTO docode_thread_destinations (user_id, thread_id, start, workspace_id, private, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, thread_id, start) DO UPDATE SET workspace_id = excluded.workspace_id,
           private = excluded.private, created_at = excluded.created_at`,
        person.id,
        input.id,
        start!,
        home.workspaceId,
        home.private ? 1 : 0,
        now(),
      )
    }
    return { home }
  })
  core.implement(threads.destination, async (input, { caller }) => {
    const person = await who(caller)
    const start = startOf(input)
    if (start === undefined) return { home: { workspaceId: null, private: false } }
    const row = await db.get<{ workspace_id: string; private: number }>(
      "SELECT workspace_id, private FROM docode_thread_destinations WHERE user_id = ? AND thread_id = ? AND start = ?",
      person.id,
      input.id,
      start,
    )
    return { home: await homeOf(row?.workspace_id, row?.private, person.id) }
  })

  // Notifications on a person's own devices. The key pair is made the first time it is asked
  // for and never changes: every browser's subscription is tied to it.
  core.implement(push.key, async () => ({ publicKey: (await vapidKeys(db)).publicKey }))
  core.implement(push.register, async ({ subscription }, { caller }) => {
    const person = await who(caller)
    const read = readSubscription(subscription, platform.config.allowPrivateHosts)
    if (read === undefined) fail("invalid", "That is not a browser's push subscription.")
    await registerDevice(db, person.id, read, now())
    return { ok: true }
  })
  core.implement(push.forget, async ({ endpoint }, { caller }) => {
    await forgetDevice(db, (await who(caller)).id, endpoint)
    return { ok: true }
  })
  core.implement(push.attention, async ({ looking, holder }, { caller }) => ({
    devices: await attendFor(db, (await who(caller)).id, holder, looking, now()),
  }))
  core.implement(push.test, async ({ endpoint }, { caller }) => ({
    sent: await sendTestPush(platform, (await who(caller)).id, endpoint),
  }))

  /**
   * Have a thread's actor loaded ahead of the call that needs it. Never fails: what went wrong
   * is found by that call, which loads it again.
   */
  const warmThread = (threadId: string): Promise<void> =>
    platform.threads
      .get(threadId)
      .fetch(new Request("http://actor/warm", { method: "POST" }))
      .then((response) => response.body?.cancel())
      .catch(() => undefined)

  const mine = async (threadId: string, userId: string): Promise<ThreadSummary> => {
    const row = await db.get<ThreadUserRow>(`${MINE} WHERE t.id = ?`, userId, threadId)
    if (row === undefined) fail("not_found", "There is no such thread")
    return summary(row!)
  }

  /** The thread, if the caller may reach it. Decided from the app database, as everywhere. */
  const reach = async (caller: Caller, threadId: string): Promise<ThreadAccess> => {
    if (caller.role === "system") {
      const row = await threadRow(platform, threadId)
      if (row === undefined) fail("not_found", "There is no such thread")
      return {
        id: threadId,
        workspaceId: row!.workspace_id,
        createdBy: row!.created_by,
        ownerId: row!.owner_id,
        private: row!.private === 1,
        role: "owner",
        part: "owner",
        writes: true,
      }
    }
    const access = caller.user === null ? undefined : await threadAccess(db, caller.user, threadId)
    if (access === undefined) fail("not_found", "There is no such thread")
    // The agent of a session on a place reads only what everyone in the place can read,
    // whoever it is answering, and is told why not.
    const audience = await agentAudience(db, caller)
    if (audience !== null) {
      const refused = await audienceRefusal(db, audience, threadId)
      if (refused !== null) throw new OpError("forbidden", refused)
    }
    return access!
  }

  /**
   * What of a list the caller is shown: all of it, except to the agent of a session on a place,
   * which is shown only the threads everyone in the place can read. A thread nothing makes
   * private is every member's; the rest are asked about one by one.
   */
  const shownTo = async <Row extends ThreadRow>(caller: Caller, rows: Row[]): Promise<Row[]> => {
    const audience = await agentAudience(db, caller)
    if (audience === null) return rows
    const shown: Row[] = []
    for (const row of rows) {
      const open =
        row.workspace_id === audience.workspaceId && row.private === 0 && row.parent_id === null
      if (open || (await audienceRefusal(db, audience, row.id)) === null) shown.push(row)
    }
    return shown
  }

  // Whom a thread's agent reads for: asked by the thread itself (its plugins, as its agent) or
  // by the host, and by the workspace's actor for what a place may show an agent.
  core.implement(channels.audience, async ({ threadId }, { caller }) => {
    if (caller.role !== "system" && caller.thread !== threadId) {
      throw new OpError("forbidden", "Only a thread asks whom it reads for")
    }
    return (await audienceOf(db, threadId)) ?? null
  })

  /** The thread, if the caller may write in it. The gateway asked already; this is for calls made within. */
  const write = async (caller: Caller, threadId: string) => {
    const access = await reach(caller, threadId)
    if (!access.writes) {
      throw new OpError(
        "forbidden",
        "Only a thread's owner and the people they invited can do that",
      )
    }
    return access
  }

  /** The thread and the person, for what is their own row: anyone who may read it. */
  const own = async (caller: Caller, threadId: string) => {
    const access = await reach(caller, threadId)
    if (caller.user === null) throw new OpError("forbidden", "Sign in first")
    return { access, userId: caller.user }
  }

  /**
   * Change one person's row for a thread, making it if they have none, and tell their tabs.
   * `sets` are values; `exprs` are SQL over the row as it was and `excluded`.
   */
  const setRow = async (
    threadId: string,
    userId: string,
    sets: Record<string, string | number | null>,
    exprs: Record<string, string> = {},
    tell = true,
  ) => {
    const at = now()
    const columns = Object.keys(sets)
    const changes = [
      ...columns.filter((column) => !(column in exprs)).map((c) => `${c} = excluded.${c}`),
      ...Object.entries(exprs).map(([column, sql]) => `${column} = ${sql}`),
      "updated_at = excluded.updated_at",
    ]
    await db.run(
      `INSERT INTO docode_thread_users (thread_id, user_id, ${columns.join(", ")}, created_at, updated_at)
       VALUES (?, ?, ${columns.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT (thread_id, user_id) DO UPDATE SET ${changes.join(", ")}`,
      threadId,
      userId,
      ...columns.map((column) => sets[column]!),
      at,
      at,
    )
    if (tell) await announceViewer(platform, threadId, userId)
  }

  /** Settle the thread itself or bring it back, tell everyone, and tell the plugins. */
  const settleThread = async (
    threadId: string,
    workspaceId: string,
    change: { settled: true; by: "owner" | "auto" } | { settled: false; by: "owner" | "message" },
  ): Promise<boolean> => {
    const before = await threadRow(platform, threadId)
    if (before === undefined || (before.settled_at !== null) === change.settled) return false
    const at = now()
    if (change.settled) {
      await db.run(
        `UPDATE docode_threads SET settled_at = ?, settled_by = ?, unsettled_at = NULL
          WHERE id = ? AND settled_at IS NULL`,
        at,
        change.by,
        threadId,
      )
    } else {
      await db.run(
        // The owner bringing it back holds until someone writes; a message is that writing.
        "UPDATE docode_threads SET settled_at = NULL, settled_by = NULL, unsettled_at = ? WHERE id = ?",
        change.by === "owner" ? at : null,
        threadId,
      )
    }
    const row = await threadRow(platform, threadId)
    if (row !== undefined) await announceThread(platform, row)
    if (change.settled) core.emit(threads.settled, { threadId, workspaceId, by: change.by })
    else core.emit(threads.unsettled, { threadId, workspaceId, by: change.by })
    // A thread that asked for this itself is answered with what it needs, and not called back.
    if (change.by === "owner") await resync(threadId, workspaceId)
    return true
  }

  /** The thread works out again when it would settle by itself: what that hangs on changed here. */
  const resync = (threadId: string, workspaceId: string) =>
    realm
      .call({ ...SYSTEM_CALLER, workspace: workspaceId, thread: threadId }, threads.sync, {
        threadId,
      })
      .then(() => undefined)
      .catch((error: unknown) => platform.onReport?.(error))

  core.implement(workspaces.settings, async ({ workspaceId }, { caller }) => {
    if (caller.role !== "system") {
      if (caller.user === null || (await roleIn(db, caller.user, workspaceId)) === undefined) {
        fail("not_found", "There is no such workspace")
      }
    }
    return workspaceSettings(platform, workspaceId)
  })
  core.implement(workspaces.setSettings, async ({ workspaceId, ...input }, { caller }) => {
    if (caller.role !== "system") {
      const role = caller.user === null ? undefined : await roleIn(db, caller.user, workspaceId)
      if (role === undefined) fail("not_found", "There is no such workspace")
      if (role === "member") throw new OpError("forbidden", "Only an admin can change that")
    }
    const before = await workspaceSettings(platform, workspaceId)
    const next = {
      autoSettleAfterDays:
        input.autoSettleAfterDays === undefined
          ? before.autoSettleAfterDays
          : input.autoSettleAfterDays,
      autoSettleOnMerge: input.autoSettleOnMerge ?? before.autoSettleOnMerge,
    }
    await db.run(
      `INSERT INTO docode_workspace_settings (workspace_id, auto_settle_after_days, auto_settle_on_merge)
       VALUES (?, ?, ?)
       ON CONFLICT (workspace_id) DO UPDATE SET
         auto_settle_after_days = excluded.auto_settle_after_days,
         auto_settle_on_merge = excluded.auto_settle_on_merge`,
      workspaceId,
      next.autoSettleAfterDays,
      next.autoSettleOnMerge ? 1 : 0,
    )
    await tell(
      platform.workspaces.get(workspaceId),
      "/changed",
      { name: workspaces.settings.name },
      platform.onReport,
    )
    return next
  })

  core.implement(threads.list, async (input, { caller }) => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first")
    const archived = `t.archived_at IS ${input.archived === true ? "NOT NULL" : "NULL"}`
    if (input.hidden === true) {
      // What plugins set going out of sight, in the workspaces the caller is in, for a list
      // that asks for them alone.
      const mine = await workspaceIdsOf(db, caller.user)
      const within =
        input.workspaceId === undefined ? mine : mine.filter((id) => id === input.workspaceId)
      if (within.length === 0) return { threads: [] }
      const rows = await db.all<ThreadUserRow>(
        `WITH RECURSIVE ${reachOf(`t.workspace_id IN (${within.map(() => "?").join(", ")}) AND t.hidden_by IS NOT NULL`)}
          ${MINE}
          ${REACH}
          WHERE t.hidden_by IS NOT NULL
            AND t.workspace_id IN (${within.map(() => "?").join(", ")})
            AND ${READABLE}
            AND ${archived}
          ORDER BY t.updated_at DESC LIMIT ?`,
        ...within,
        caller.user,
        caller.user,
        caller.user,
        caller.user,
        ...within,
        personalWorkspaceId(caller.user),
        LIST_LIMIT,
      )
      return { threads: (await shownTo(caller, rows)).map(summary) }
    }
    if (input.scope === "inbox") {
      // A token is for one workspace, and so is the inbox it is shown.
      const only = input.workspaceId ?? caller.token?.workspaceId
      const mine = await workspaceIdsOf(db, caller.user)
      const within = only === undefined ? mine : mine.filter((id) => id === only)
      if (within.length === 0) fail("not_found", "There is no such workspace")
      // The threads in the person's inbox, and under each the threads it started. A thread they
      // can no longer read (made private, or its workspace left) is not in it, and neither is
      // what such a thread started.
      const rows = await db.all<ThreadUserRow>(
        `WITH RECURSIVE inbox (id) AS (
           SELECT i.thread_id FROM docode_thread_users i
            WHERE i.user_id = ? AND i.role IS NOT NULL AND i.inbox_at IS NOT NULL
           UNION
           SELECT c.id FROM docode_threads c JOIN inbox ON c.parent_id = inbox.id
         ),
         ${reachOf("t.id IN (SELECT id FROM inbox)")}
         ${MINE}
         ${REACH}
          WHERE t.id IN (SELECT id FROM inbox)
            AND t.workspace_id IN (${within.map(() => "?").join(", ")})
            AND ${READABLE}
            AND ${archived}
          ORDER BY t.updated_at DESC LIMIT ?`,
        caller.user,
        caller.user,
        caller.user,
        caller.user,
        caller.user,
        ...within,
        personalWorkspaceId(caller.user),
        LIST_LIMIT,
      )
      return { threads: (await shownTo(caller, rows)).map(summary) }
    }
    const workspaceId = input.workspaceId ?? caller.workspace ?? personalWorkspaceId(caller.user)
    if ((await roleIn(db, caller.user, workspaceId)) === undefined) {
      fail("not_found", "There is no such workspace")
    }
    const rows = await db.all<ThreadUserRow>(
      `WITH RECURSIVE ${reachOf("t.workspace_id = ?")}
        ${MINE}
        ${REACH}
        WHERE t.workspace_id = ?
          AND t.hidden_by IS NULL
          AND ${READABLE}
          AND ${archived}
        ORDER BY t.updated_at DESC LIMIT ?`,
      workspaceId,
      caller.user,
      caller.user,
      caller.user,
      caller.user,
      workspaceId,
      personalWorkspaceId(caller.user),
      LIST_LIMIT,
    )
    return { threads: (await shownTo(caller, rows)).map(summary) }
  })

  /**
   * Start a thread, as `threads.create` does. `place` is for a session a mention in a place
   * started (`channels.startSession`): it is on that place's thread, and the place says who may
   * reach it, which no input from outside can say.
   */
  const createThread = async (
    input: In<typeof threads.create>,
    context: CallContext,
    place?: SessionPlace,
  ): Promise<ThreadSummary> => {
    const { caller } = context
    // A scheduled run that will report at a place's top level is on that place from the start.
    place ??= caller.role === "system" ? input.place : undefined
    const userId = caller.user
    const workspaceId =
      input.workspaceId ?? caller.workspace ?? (userId === null ? "" : personalWorkspaceId(userId))
    // A thread another thread starts is that thread's to write in, and reports back to it.
    const parentId =
      caller.door === "agent" || caller.role === "system" ? input.parentId : undefined
    const id = input.id ?? randomId("thr")
    // Everything this asks of the database before it writes is asked at once: a person waits
    // for all of it before their first message is even sent, and on Workers each question is a
    // round trip to D1. The answers are still looked at in the order the rules go, so whatever
    // a caller may not know is never told them, and what is not looked at is let go unhandled.
    const ask = <T>(question: () => Promise<T>): Promise<T> => {
      const asked = question()
      asked.catch(() => undefined)
      return asked
    }
    const role =
      caller.role === "system" || userId === null
        ? undefined
        : ask(() => roleIn(db, userId, workspaceId))
    // Sending the same request twice starts one thread.
    const requestId = input.requestId
    const known =
      requestId === undefined || userId === null
        ? undefined
        : ask(() =>
            db.get<{ id: string }>(
              "SELECT id FROM docode_threads WHERE workspace_id = ? AND created_by = ? AND request_id = ?",
              workspaceId,
              userId,
              requestId,
            ),
          )
    const chosen = input.id
    const existing =
      chosen === undefined
        ? undefined
        : ask(() => db.get<{ id: string }>("SELECT id FROM docode_threads WHERE id = ?", chosen))
    const offering = ask(() => offeredTo(caller, workspaceId))
    const choices = userId === null ? undefined : ask(() => defaultsRowOf(userId))
    const parenting = parentId === undefined ? undefined : ask(() => threadRow(platform, parentId))
    if (caller.role !== "system") {
      if (userId === null || (await role) === undefined) {
        fail("not_found", "There is no such workspace")
      }
    }
    const knownId = (await known)?.id
    if (knownId !== undefined) return mine(knownId, userId!)
    // An id the caller chose is theirs only if no thread has it. Whose thread that is, is not said.
    const taken = () => fail("conflict", "There is already a thread with that id")
    if ((await existing) !== undefined) taken()
    // The thread's actor is loaded meanwhile (on Workers: its Durable Object started, its
    // session and its plugins opened), which is most of what setting it up waits for. Only
    // for a thread this caller may start, under an id nobody has.
    const warming = warmThread(id)
    // A person starts a thread on what they are offered in its workspace: their default if it
    // is still there, else the first. Work nobody asked for runs on what it is given, which the
    // thread checks to be a model there is.
    const offered = await offering
    const defaults =
      choices === undefined
        ? { model: null, thinking: null }
        : defaultsFrom(await choices, offered.models)
    const model = input.model ?? defaults.model ?? offered.default
    if (userId !== null && !offered.models.some((option) => option.id === model)) {
      fail("invalid", `Unknown model "${model}"`)
    }
    const wanted = input.thinking ?? defaults.thinking ?? DEFAULT_THINKING
    const thinking: ThinkingLevel = isThinkingLevel(wanted) ? wanted : DEFAULT_THINKING
    const kind =
      input.kind !== undefined && caller.role === "system"
        ? input.kind
        : parentId === undefined
          ? "chat"
          : "sub"
    // A new thread starts doing rather than planning, unless it is asked otherwise.
    const interactionMode = input.interactionMode ?? DEFAULT_INTERACTION_MODE
    const at = now()
    // A thread is its starter's. One that another thread started is that thread's owner's, and
    // so is one the host started for it.
    const parent = await parenting
    // Only the host says whose a thread is. A scheduled run is its maker's, and runs on their
    // sign-in, even under the thread that asked for it; any other thread under a parent is the
    // parent's owner's.
    const said = caller.role === "system" ? input.ownerId : undefined
    const ownerId =
      (input.kind === "schedule" ? said : undefined) ?? parent?.owner_id ?? userId ?? said ?? null
    // What a private thread starts is private too, whatever was asked for.
    // A session on a place is as private as the place.
    const hidden =
      place !== undefined ? place.private : input.private === true || parent?.private === 1
    // A plugin's thread out of sight: only the host starts one, and nobody has it in a list.
    const hiddenBy = caller.role === "system" ? (input.hiddenBy ?? null) : null
    const insert = db.batch([
      {
        sql: `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by,
                owner_id, answering, parent_id, model, thinking, request_id, created_at, updated_at,
                interaction_mode, hidden_by, channel_id, channel_kind, channel_name,
                channel_message_id)
              VALUES (?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          id,
          workspaceId,
          kind,
          DEFAULT_THREAD_TITLE,
          hidden ? 1 : 0,
          userId,
          ownerId,
          userId,
          parentId ?? null,
          model,
          thinking,
          input.requestId ?? null,
          at,
          at,
          interactionMode,
          hiddenBy,
          place?.channelId ?? null,
          place?.kind ?? null,
          place?.name ?? null,
          place?.messageId ?? null,
        ],
      },
      // Its owner has it in their inbox, and has seen it if it was they who started it. One that
      // another thread started keeps no people of its own: it is listed under its parent. One a
      // plugin keeps out of sight is in no inbox.
      ...(ownerId === null || parentId !== undefined || hiddenBy !== null
        ? []
        : [
            {
              sql: `INSERT INTO docode_thread_users
                      (thread_id, user_id, role, inbox_at, visited_at, created_at, updated_at)
                    VALUES (?, ?, 'owner', ?, ?, ?, ?)`,
              params: [id, ownerId, at, userId === null ? null : at, at, at],
            },
          ]),
    ])
    if (input.id === undefined) await insert
    else {
      // Two requests for one id at once: the row's key lets one of them through.
      await insert.catch(async (error: unknown) => {
        if ((await threadRow(platform, id)) !== undefined) taken()
        throw error
      })
    }
    try {
      await realm.call({ ...SYSTEM_CALLER, workspace: workspaceId, thread: id }, threads.init, {
        threadId: id,
        workspaceId,
        kind,
        createdBy: userId,
        parentId: parentId ?? null,
        private: hidden,
        model,
        thinking,
        interactionMode,
        ...(place === undefined
          ? {}
          : { channel: { channelId: place.channelId, messageId: place.messageId } }),
      })
    } catch (error) {
      await db.batch([
        { sql: "DELETE FROM docode_thread_users WHERE thread_id = ?", params: [id] },
        { sql: "DELETE FROM docode_threads WHERE id = ?", params: [id] },
      ])
      throw error
    }
    await warming
    // The row as it now is, who may be told of it, and what its starter said of where a thread
    // of this id would live (which is done with): asked together.
    const [row, readers] = await Promise.all([
      userId === null
        ? threadRow(platform, id)
        : db.get<ThreadUserRow>(`${MINE} WHERE t.id = ?`, userId, id),
      hiddenBy === null ? readersOfThread(db, id) : undefined,
      userId === null || input.id === undefined
        ? undefined
        : db
            .run(
              "DELETE FROM docode_thread_destinations WHERE user_id = ? AND thread_id = ?",
              userId,
              id,
            )
            .catch(() => undefined),
    ])
    await announceThread(platform, row!, readers?.only ?? null)
    core.emit(threads.created, { threadId: id, workspaceId })
    if (input.text !== undefined && input.text.trim() !== "") {
      // The first message is sent like any other, so a hook that rewrites or refuses sends sees it.
      // A thread another thread starts is written in by that thread, which the host vouches for:
      // no person can write in it, so the message goes as the host's own, for the same person.
      const sender: Caller =
        kind === "chat" ? caller : { ...caller, role: "system", door: "system", person: false }
      await realm.call(
        { ...sender, workspace: workspaceId, thread: id },
        threads.send,
        {
          threadId: id,
          text: input.text,
          requestId: `${input.requestId ?? id}:first`,
          ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
        },
        context.signal,
      )
      return userId === null ? hostSummary((await threadRow(platform, id))!) : mine(id, userId)
    }
    // Nothing was said in it: the row read above is the row as it is.
    return userId === null ? hostSummary(row!) : summary(row as ThreadUserRow)
  }
  core.implement(threads.create, (input, context) => createThread(input, context))

  /** Say who is in a private place that has sessions: the only people who may reach them. */
  const keepPlacePeople = async (channelId: string, members: readonly string[]) => {
    await db.batch([
      { sql: "DELETE FROM docode_channel_people WHERE channel_id = ?", params: [channelId] },
      ...[...new Set(members)].map((userId) => ({
        sql: "INSERT INTO docode_channel_people (channel_id, user_id) VALUES (?, ?)",
        params: [channelId, userId],
      })),
    ])
  }

  // A mention of @Agent in a place starts a session: a thread owned by whoever mentioned,
  // which the place's people reach. The workspace's actor asks, having checked the place.
  core.implement(channels.startSession, async (input, context) => {
    const { caller } = context
    if (caller.user === null) throw new OpError("forbidden", "Only a person starts a session")
    // Who is in a private place is known before the thread is, so that it is told only to them.
    if (input.private) await keepPlacePeople(input.channelId, input.members)
    const made = await createThread(
      {
        workspaceId: input.workspaceId,
        requestId: input.requestId,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
      },
      context,
      {
        channelId: input.channelId,
        kind: input.kind,
        name: input.name,
        private: input.private,
        messageId: input.messageId,
      },
    )
    // Whoever mentioned it with nothing to pay for it with (no sign-in of their own, none of the
    // workspace's, no key of the deployment's) starts it all the same: it waits, paused, for a
    // teammate to carry it on with theirs, and what it is first told waits with it.
    const offered = await offeredTo(caller, input.workspaceId)
    const option = offered.models.find((one) => one.id === made.model)
    if (option === undefined || !pays(option)) {
      const person = await who(caller)
      await realm.call(
        { ...SYSTEM_CALLER, workspace: input.workspaceId, thread: made.id },
        threads.pause,
        {
          threadId: made.id,
          pause: {
            kind: "no_sign_in",
            reason: pauseReason({
              kind: "no_sign_in",
              owner: person.name,
              provider: "",
              source: null,
            }),
          },
        },
      )
    }
    // Whoever wrote in the thread before it had a session has it in their inbox, as they would
    // had they written after.
    const at = now()
    for (const userId of new Set(input.writers)) {
      if (userId === made.ownerId) continue
      if ((await roleIn(db, userId, input.workspaceId)) === undefined) continue
      await setRow(
        made.id,
        userId,
        { role: "collaborator", inbox_at: at },
        {
          role: "COALESCE(docode_thread_users.role, excluded.role)",
          inbox_at: "COALESCE(docode_thread_users.inbox_at, excluded.inbox_at)",
        },
      )
    }
    return { threadId: made.id }
  })

  // A place that has sessions was renamed, or its people changed: its sessions say so in every
  // list, and whoever may no longer reach them loses them, and what they had open of them.
  core.implement(channels.placeChanged, async (input) => {
    const rows = await db.all<{ id: string; owner_id: string | null }>(
      "SELECT id, owner_id FROM docode_threads WHERE channel_id = ? AND workspace_id = ?",
      input.channelId,
      input.workspaceId,
    )
    if (rows.length === 0) return OK
    const before = input.private ? await peopleOfPlace(db, input.channelId) : []
    await db.run(
      "UPDATE docode_threads SET channel_name = ?, channel_kind = ? WHERE channel_id = ?",
      input.name,
      input.kind,
      input.channelId,
    )
    if (input.private) await keepPlacePeople(input.channelId, input.members)
    else await db.run("DELETE FROM docode_channel_people WHERE channel_id = ?", input.channelId)
    const after = new Set(input.members)
    const lost = before.filter((userId) => !after.has(userId))
    // A session whose payer left loses them: it runs on their sign-in, which they may no longer
    // see the use of. It is stopped and waits, paused, for someone there to carry it on.
    for (const row of rows) {
      if (row.owner_id === null || !lost.includes(row.owner_id)) continue
      const name =
        (await db.get<{ name: string }>("SELECT name FROM user WHERE id = ?", row.owner_id))
          ?.name ?? null
      await realm
        .call({ ...SYSTEM_CALLER, workspace: input.workspaceId, thread: row.id }, threads.pause, {
          threadId: row.id,
          stop: true,
          pause: {
            kind: "left",
            reason: leftReason(
              name,
              input.kind === "direct" ? "the conversation" : `#${input.name}`,
            ),
          },
        })
        .catch((error: unknown) => platform.onReport?.(error))
    }
    const all: string[] = []
    for (const row of rows) all.push(...(await threadAndBelow(platform, row.id)))
    for (const userId of lost) {
      for (const threadId of all) {
        await tell(
          platform.workspaces.get(input.workspaceId),
          "/thread-deleted",
          { threadId, only: [userId] },
          platform.onReport,
        )
      }
    }
    // Everyone who reads them now is told of them as they are.
    for (const threadId of all) {
      const row = await threadRow(platform, threadId)
      if (row !== undefined) await announceThread(platform, row)
    }
    await announceReaders(platform, input.workspaceId)
    if (lost.length > 0) await endStreams(platform, { threadIds: all })
    return OK
  })

  // Whether a person's reply reaches a session: unless its payer keeps the sessions they pay
  // for to themselves and the person is someone else.
  core.implement(channels.steers, async ({ threadId, userId }) => {
    const ownerId = (await threadRow(platform, threadId))?.owner_id ?? null
    if (ownerId === null || ownerId === userId) return { sends: true, ownerId }
    return { sends: await othersSteer(ownerId), ownerId }
  })

  // "Continue on mine": someone who may write in a session's place becomes its payer.
  /** Sessions being taken over now: one person at a time carries a session on. */
  const takingOver = new Set<string>()
  core.implement(threads.takeOver, async (input, context) => {
    await write(context.caller, input.threadId)
    // Two people who press "Continue on mine" at once: the first carries it on, and the other
    // is told so, rather than both writing its payer and its model over each other.
    if (takingOver.has(input.threadId)) {
      fail("conflict", "Someone else is carrying this session on already")
    }
    takingOver.add(input.threadId)
    try {
      return await takeOver(input, context)
    } finally {
      takingOver.delete(input.threadId)
    }
  })
  const takeOver = async (
    input: In<typeof threads.takeOver>,
    context: CallContext,
  ): Promise<ThreadSummary> => {
    const { caller } = context
    const taker = caller.user!
    const row = await threadRow(platform, input.threadId)
    if (row === undefined) return fail("not_found", "There is no such thread")
    if (row.channel_id == null || row.parent_id !== null) {
      fail("invalid", "Only a session on a place's thread is taken over")
    }
    if (row.paused == null) fail("conflict", "This session is not waiting for someone to pay")
    const workspaceId = row.workspace_id
    const offered = await offeredTo(caller, workspaceId)
    const payable = (model: string | null | undefined) =>
      model != null && offered.models.some((option) => option.id === model && pays(option))
    const defaults = defaultsFrom(await defaultsRowOf(taker), offered.models)
    const model =
      input.model ??
      (payable(row.model)
        ? row.model
        : payable(defaults.model)
          ? defaults.model!
          : payable(offered.default)
            ? offered.default
            : offered.models.find(pays)?.id)
    if (model === undefined) {
      fail("invalid", "You have no sign-in to carry this on: sign in to a model provider first")
    }
    if (!payable(model)) fail("invalid", `You cannot run "${model}" on a sign-in of yours`)
    const wanted =
      input.thinking ?? (model === row.model ? row.thinking : (defaults.thinking ?? row.thinking))
    const thinking: ThinkingLevel = isThinkingLevel(wanted) ? wanted : DEFAULT_THINKING
    const previous = row.owner_id
    const system = { ...SYSTEM_CALLER, workspace: workspaceId, thread: input.threadId }
    // It is the taker's from now on, and so is what it started: they pay for all of it.
    const all = await threadAndBelow(platform, input.threadId)
    await db.batch([
      {
        sql: "UPDATE docode_threads SET owner_id = ?, created_by = ? WHERE id = ?",
        params: [taker, taker, input.threadId],
      },
      ...all.slice(1).map((threadId) => ({
        sql: "UPDATE docode_threads SET owner_id = ? WHERE id = ?",
        params: [taker, threadId],
      })),
      // The one before stays in it as anyone in the place is: it is in their inbox still.
      ...(previous === null || previous === taker
        ? []
        : [
            {
              sql: `UPDATE docode_thread_users SET role = 'collaborator'
                    WHERE thread_id = ? AND user_id = ? AND role = 'owner'`,
              params: [input.threadId, previous],
            },
          ]),
    ])
    await setRow(
      input.threadId,
      taker,
      { role: "owner", inbox_at: now() },
      {
        role: "excluded.role",
        inbox_at: "COALESCE(docode_thread_users.inbox_at, excluded.inbox_at)",
      },
    )
    await realm.call(system, threads.payerChanged, {
      threadId: input.threadId,
      ownerId: taker,
      previous,
      model,
      thinking,
    })
    core.emit(threads.owned, { threadId: input.threadId, workspaceId, ownerId: taker, previous })
    // The place says who took it over, before the agent says anything more there.
    await realm
      .call({ ...caller, workspace: workspaceId }, channels.tookOver, {
        workspaceId,
        channelId: row.channel_id!,
        threadId: input.threadId,
        userId: taker,
      })
      .catch((error: unknown) => platform.onReport?.(error))
    await realm.call(system, threads.carryOn, { threadId: input.threadId, by: taker })
    const after = await threadRow(platform, input.threadId)
    if (after !== undefined) await announceThread(platform, after)
    if (previous !== null && previous !== taker)
      await announceViewer(platform, input.threadId, previous)
    return mine(input.threadId, taker)
  }

  core.implement(threads.access, async ({ threadId }, { caller }) => ({
    writes: (await reach(caller, threadId)).writes,
  }))
  core.implement(threads.get, async ({ threadId }, { caller }) => {
    await reach(caller, threadId)
    return caller.user === null
      ? hostSummary((await threadRow(platform, threadId))!)
      : mine(threadId, caller.user)
  })

  const update = async (threadId: string, sql: string, ...params: (string | number | null)[]) => {
    await db.run(`UPDATE docode_threads SET ${sql} WHERE id = ?`, ...params, threadId)
    const row = await threadRow(platform, threadId)
    if (row !== undefined) await announceThread(platform, row)
  }

  core.implement(threads.update, async (input, { caller }) => {
    const access = await write(caller, input.threadId)
    let started: string[] = []
    if (input.title !== undefined) {
      const title = input.title.trim().slice(0, 80)
      if (title === "") fail("invalid", "A thread needs a title")
      await update(input.threadId, "title = ?", title)
    }
    if (input.retitle === true) {
      await realm.call(
        { ...SYSTEM_CALLER, workspace: access.workspaceId, thread: input.threadId },
        threads.retitle,
        { threadId: input.threadId },
      )
    }
    if (input.place !== undefined) {
      await update(input.threadId, "place = ?", input.place === null ? null : input.place.trim())
    }
    if (input.private !== undefined) {
      if ((await threadRow(platform, input.threadId))?.channel_id != null) {
        fail("invalid", "A session in a place is seen by the place's people")
      }
      // Only a thread's owner decides who else sees it.
      if (access.part !== "owner") {
        throw new OpError("forbidden", "Only a thread's owner can change who sees it")
      }
      // What the thread started goes with it: nothing under a private thread stays open.
      started = (await threadAndBelow(platform, input.threadId)).slice(1)
      for (const threadId of [input.threadId, ...started]) {
        await update(threadId, "private = ?", input.private ? 1 : 0)
        if (!input.private) continue
        // It is gone from everyone else's list. They could read it until now, so its id is
        // nothing new to them.
        await tell(
          platform.workspaces.get(access.workspaceId),
          "/thread-deleted",
          { threadId },
          platform.onReport,
        )
        const row = await threadRow(platform, threadId)
        if (row !== undefined) await announceThread(platform, row)
      }
      await announceReaders(platform, access.workspaceId)
      // Whoever had it open and may no longer read it has their stream ended, by the thread.
      if (input.private) await endStreams(platform, { threadIds: [input.threadId, ...started] })
    }
    // The thread keeps a copy of its own title and privacy, which its open tabs follow.
    if (input.title !== undefined || input.private !== undefined) {
      const row = await threadRow(platform, input.threadId)
      const sync = (threadId: string, change: { title?: string; private?: boolean }) =>
        realm
          .call(
            { ...SYSTEM_CALLER, workspace: access.workspaceId, thread: threadId },
            threads.sync,
            {
              threadId,
              ...change,
            },
          )
          .catch((error: unknown) => platform.onReport?.(error))
      await sync(input.threadId, {
        ...(input.title === undefined || row === undefined ? {} : { title: row.title }),
        ...(input.private === undefined ? {} : { private: input.private }),
      })
      if (input.private !== undefined) {
        for (const threadId of started) await sync(threadId, { private: input.private })
      }
    }
    return caller.user === null
      ? hostSummary((await threadRow(platform, input.threadId))!)
      : mine(input.threadId, caller.user)
  })

  const manage = async (caller: Caller, threadId: string) => {
    const access = await reach(caller, threadId)
    if (!mayManageThread(access)) {
      throw new OpError(
        "forbidden",
        "Only a thread's owner, the people they invited, or an admin can do that",
      )
    }
    return access
  }
  const after = (caller: Caller, threadId: string) =>
    caller.user === null
      ? threadRow(platform, threadId).then((row) => hostSummary(row!))
      : mine(threadId, caller.user)

  core.implement(threads.archive, async ({ threadId }, { caller }) => {
    const access = await manage(caller, threadId)
    await update(threadId, "archived_at = ?", now())
    core.emit(threads.archived, { threadId })
    await resync(threadId, access.workspaceId)
    return after(caller, threadId)
  })
  core.implement(threads.unarchive, async ({ threadId }, { caller }) => {
    const access = await manage(caller, threadId)
    await update(threadId, "archived_at = NULL")
    await resync(threadId, access.workspaceId)
    return after(caller, threadId)
  })

  core.implement(threads.delete, async ({ threadId }, { caller }) => {
    const access = await reach(caller, threadId)
    if (!mayRemoveThread(access)) {
      throw new OpError("forbidden", "Only a thread's owner, or an admin, can delete it")
    }
    // What the thread started goes with it, before it: a sub-thread is no row of anybody's list,
    // so once the thread above it is gone nobody could find it, or the sandbox it was given, to
    // delete them.
    await removeThread(threadId, access.workspaceId)
    await announceReaders(platform, access.workspaceId)
    return OK
  })

  /** Delete a thread, and what it started before it, from its store and the directory. */
  const removeThread = async (threadId: string, workspaceId: string) => {
    const below = (await threadAndBelow(platform, threadId)).slice(1).reverse()
    for (const id of [...below, threadId]) {
      // Who could read it is asked while the directory still says: a private thread's end is
      // told to them alone, so that nobody else learns there was one.
      const only = (await readersOfThread(db, id))?.only ?? null
      // The thread's own store first, while the directory still says where it is.
      await realm.call({ ...SYSTEM_CALLER, workspace: workspaceId, thread: id }, threads.destroy, {
        threadId: id,
      })
      await db.batch([
        { sql: "DELETE FROM docode_thread_users WHERE thread_id = ?", params: [id] },
        { sql: "DELETE FROM docode_threads WHERE id = ?", params: [id] },
      ])
      await tell(
        platform.workspaces.get(workspaceId),
        "/thread-deleted",
        { threadId: id, ...(only === null ? {} : { only }) },
        platform.onReport,
      )
      core.emit(threads.deleted, { threadId: id, workspaceId })
    }
  }

  // Asked by the workspace's installed plugins: the threads they set going out of sight are
  // cleared away once nothing has happened in them for a while and they are not at work.
  core.implement(threads.sweepHidden, async ({ workspaceId, idleMs }) => {
    const rows = await db.all<{ id: string; status: string; updated_at: number }>(
      `SELECT id, status, updated_at FROM docode_threads
        WHERE workspace_id = ? AND hidden_by IS NOT NULL`,
      workspaceId,
    )
    const at = now()
    let deleted = 0
    let nextAt: number | null = null
    for (const row of rows) {
      const due = row.updated_at + idleMs
      const working = row.status === "working" || row.status === "waiting"
      if (!working && due <= at) {
        try {
          await removeThread(row.id, workspaceId)
          deleted++
          continue
        } catch (error) {
          platform.onReport?.(error)
        }
      }
      const next = working || due <= at ? at + idleMs : due
      if (nextAt === null || next < nextAt) nextAt = next
    }
    return { deleted, nextAt }
  })

  // What follows is the caller's own row, with the rules for each field.

  /** Seen as of a time. A look is never moved back, so two tabs do not undo each other. */
  const visit = (threadId: string, userId: string, at: number) =>
    setRow(
      threadId,
      userId,
      { visited_at: at },
      { visited_at: "MAX(COALESCE(docode_thread_users.visited_at, 0), excluded.visited_at)" },
    )
  core.implement(threads.visit, async ({ threadId, at }, { caller }) => {
    const { userId } = await own(caller, threadId)
    await visit(threadId, userId, at)
    return mine(threadId, userId)
  })
  core.implement(threads.markRead, async ({ threadId }, { caller }) => {
    const { userId } = await own(caller, threadId)
    await visit(threadId, userId, now())
    return OK
  })
  // Unread is "changed since this person last looked", so forgetting when they looked makes any
  // thread with content new to them again, and leaves the rest of their row alone.
  core.implement(threads.markUnread, async ({ threadId }, { caller }) => {
    const { userId } = await own(caller, threadId)
    await setRow(threadId, userId, { visited_at: null })
    return OK
  })

  core.implement(threads.pin, async ({ threadId, pinned, orderKey }, { caller }) => {
    const { access, userId } = await own(caller, threadId)
    if (!pinned) {
      await setRow(threadId, userId, { pinned_at: null, pin_order_key: null })
      return mine(threadId, userId)
    }
    // Pinning brings a thread back from settled and from snoozed. Its owner's pin brings the
    // thread itself back, or it would be pinned on a shelf nobody looks at.
    await setRow(threadId, userId, {
      pinned_at: now(),
      pin_order_key: orderKey ?? null,
      settled_at: null,
      snoozed_until: null,
      snoozed_at: null,
    })
    if (access.part === "owner") {
      await settleThread(threadId, access.workspaceId, { settled: false, by: "owner" })
    }
    return mine(threadId, userId)
  })
  core.implement(threads.reorder, async ({ threadId, shelf, orderKey }, { caller }) => {
    const { userId } = await own(caller, threadId)
    await setRow(
      threadId,
      userId,
      shelf === "pinned" ? { pin_order_key: orderKey } : { active_order_key: orderKey },
    )
    return mine(threadId, userId)
  })
  core.implement(threads.snooze, async ({ threadId, until }, { caller }) => {
    const { userId } = await own(caller, threadId)
    const at = now()
    await setRow(
      threadId,
      userId,
      until === null
        ? { snoozed_until: null, snoozed_at: null, last_snooze_wake_at: at }
        : { snoozed_until: until, snoozed_at: at },
    )
    return mine(threadId, userId)
  })
  core.implement(threads.settle, async ({ threadId, settled }, { caller }) => {
    const { access, userId } = await own(caller, threadId)
    const at = now()
    await setRow(
      threadId,
      userId,
      settled
        ? {
            settled_at: at,
            unsettled_at: null,
            pinned_at: null,
            pin_order_key: null,
            active_order_key: null,
          }
        : { settled_at: null, unsettled_at: at },
    )
    // The owner's settle finishes the thread for everyone. Anyone else's tidies their own inbox.
    if (access.part === "owner") {
      await settleThread(
        threadId,
        access.workspaceId,
        settled ? { settled: true, by: "owner" } : { settled: false, by: "owner" },
      )
    }
    return mine(threadId, userId)
  })
  core.implement(threads.watch, async ({ threadId, watching }, { caller }) => {
    const { access, userId } = await own(caller, threadId)
    if (watching) {
      // Whoever writes in it stays what they are, and has it in their inbox from now.
      await setRow(
        threadId,
        userId,
        { role: "watcher", inbox_at: now() },
        {
          role: "COALESCE(docode_thread_users.role, excluded.role)",
          inbox_at: "COALESCE(docode_thread_users.inbox_at, excluded.inbox_at)",
        },
      )
      return mine(threadId, userId)
    }
    if (access.writes) {
      fail("conflict", "A thread you write in stays in your inbox. Settle it instead.")
    }
    // A watcher's row is the watching: it goes, with what they kept about the thread.
    await db.run(
      "DELETE FROM docode_thread_users WHERE thread_id = ? AND user_id = ? AND role = 'watcher'",
      threadId,
      userId,
    )
    await announceViewer(platform, threadId, userId)
    return mine(threadId, userId)
  })

  core.implement(threads.setAutoSettle, async ({ threadId, enabled }, { caller }) => {
    const access = await write(caller, threadId)
    await update(threadId, "auto_settle_disabled_at = ?", enabled ? null : now())
    await resync(threadId, access.workspaceId)
    return after(caller, threadId)
  })

  core.implement(threads.collaborators, async ({ threadId }, { caller }) => {
    await reach(caller, threadId)
    const rows = await db.all<{
      user_id: string
      role: "owner" | "collaborator"
      name: string | null
    }>(
      `SELECT c.user_id, c.role, p.name FROM docode_thread_users c
         LEFT JOIN user p ON p.id = c.user_id
        WHERE c.thread_id = ? AND c.role IN ('owner', 'collaborator')
        ORDER BY c.role = 'owner' DESC, c.created_at, c.rowid`,
      threadId,
    )
    return {
      people: rows.map((row) => ({
        userId: row.user_id,
        name: row.name ?? "Someone",
        role: row.role,
      })),
    }
  })
  const owning = async (caller: Caller, threadId: string) => {
    const access = await reach(caller, threadId)
    if (access.part !== "owner") {
      throw new OpError("forbidden", "Only a thread's owner decides who else writes in it")
    }
    return access
  }
  core.implement(threads.addCollaborator, async ({ threadId, userId }, { caller }) => {
    const access = await owning(caller, threadId)
    if ((await threadRow(platform, threadId))?.channel_id != null) {
      fail("invalid", "Everyone who may write in the place writes in a session there")
    }
    if ((await roleIn(db, userId, access.workspaceId)) === undefined) {
      fail("invalid", "Only a member of the thread's workspace can be invited to it")
    }
    if (userId === access.ownerId) fail("conflict", "The thread is theirs already")
    // Someone watching keeps it in their inbox. Someone new gets it there once they write.
    await setRow(threadId, userId, { role: "collaborator" })
    // A private thread has just become readable to them.
    if (access.private) {
      // With what it started, however deep: a thread under a private one has its people.
      for (const id of await threadAndBelow(platform, threadId)) {
        const row = await threadRow(platform, id)
        if (row !== undefined) await announceThread(platform, row)
      }
      await announceReaders(platform, access.workspaceId)
    }
    return OK
  })
  core.implement(threads.removeCollaborator, async ({ threadId, userId }, { caller }) => {
    const access = await owning(caller, threadId)
    const theirs = await db.get<{ role: string | null }>(
      "SELECT role FROM docode_thread_users WHERE thread_id = ? AND user_id = ?",
      threadId,
      userId,
    )
    if (theirs?.role !== "collaborator") {
      fail("not_found", "They are not a collaborator on this thread")
    }
    await db.run(
      // They are a reader again, and it is out of their inbox until they watch it.
      `UPDATE docode_thread_users SET role = NULL, inbox_at = NULL, updated_at = ?
        WHERE thread_id = ? AND user_id = ? AND role = 'collaborator'`,
      now(),
      threadId,
      userId,
    )
    await announceViewer(platform, threadId, userId)
    if (access.private) {
      // It is gone from their lists with what it started, unless one of those is theirs to read
      // some other way; and what they had open of any of them ends.
      const ids = await threadAndBelow(platform, threadId)
      for (const id of ids) {
        if ((await threadAccess(db, userId, id)) !== undefined) continue
        await tell(
          platform.workspaces.get(access.workspaceId),
          "/thread-deleted",
          { threadId: id, only: [userId] },
          platform.onReport,
        )
      }
      await announceReaders(platform, access.workspaceId)
      await endStreams(platform, { threadIds: ids })
    }
    return OK
  })

  // A person wrote in the thread themselves. Their row comes back from settled and snoozed, the
  // thread comes back for everyone, and settling by itself counts from here.
  core.implement(threads.wrote, async ({ threadId, userId, at }) => {
    const row = await threadRow(platform, threadId)
    if (row === undefined) return { settleAt: null }
    // The person's row and the thread's are written together: a message waits for this.
    await Promise.all([
      setRow(
        threadId,
        userId,
        {
          role: row.owner_id === null || row.owner_id === userId ? "owner" : "collaborator",
          inbox_at: at,
          visited_at: at,
          settled_at: null,
          snoozed_until: null,
          snoozed_at: null,
          last_snooze_wake_at: at,
        },
        {
          role: "COALESCE(docode_thread_users.role, excluded.role)",
          inbox_at: "COALESCE(docode_thread_users.inbox_at, excluded.inbox_at)",
          visited_at: "MAX(COALESCE(docode_thread_users.visited_at, 0), excluded.visited_at)",
          // Only a row that was snoozed was woken.
          last_snooze_wake_at: `CASE WHEN docode_thread_users.snoozed_until IS NULL
          THEN docode_thread_users.last_snooze_wake_at ELSE excluded.last_snooze_wake_at END`,
        },
      ),
      db.run(
        "UPDATE docode_threads SET last_person_message_at = ?, unsettled_at = NULL WHERE id = ?",
        at,
        threadId,
      ),
      // One more message of theirs in this hour, for what the new thread page counts.
      db.run(
        `INSERT INTO docode_user_activity (user_id, hour, messages) VALUES (?, ?, 1)
         ON CONFLICT (user_id, hour) DO UPDATE SET messages = docode_user_activity.messages + 1`,
        userId,
        Math.floor(at / HOUR_MS) * HOUR_MS,
      ),
    ])
    await settleThread(threadId, row.workspace_id, { settled: false, by: "message" })
    const fresh = await threadRow(platform, threadId)
    return { settleAt: fresh === undefined ? null : await settleTime(platform, fresh) }
  })

  // Asked by a thread that says it is at rest. The directory's half of the rule is checked here,
  // against the row as it is now, and the settling is one conditional write.
  core.implement(threads.settleDue, async ({ threadId, settle }) => {
    const row = await threadRow(platform, threadId)
    if (row === undefined) return { settled: false, settleAt: null, threadSettled: false }
    const settleAt = await settleTime(platform, row)
    const threadSettled = row.settled_at !== null
    if (!settle || settleAt === null || settleAt > now()) {
      return { settled: false, settleAt, threadSettled }
    }
    // Due, but its sub-threads are still at work: not settled under them. The report of one
    // that ends wakes the thread, which asks again; one stopped without a report is caught when
    // the thread looks again in a while.
    if (await subthreadsAtWork(platform, threadId)) {
      const retry = platform.config.autoSettleMs ?? SETTLE_HELD_MS
      return { settled: false, settleAt: now() + retry, threadSettled }
    }
    const settled = await settleThread(threadId, row.workspace_id, { settled: true, by: "auto" })
    return { settled, settleAt: null, threadSettled: true }
  })
}
