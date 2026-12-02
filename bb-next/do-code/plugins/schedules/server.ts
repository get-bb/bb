import {
  type Caller,
  channels,
  definePlugin,
  doc,
  fail,
  OpError,
  type ServerApi,
  threads,
  timeline,
} from "@do-code/plugin"
import { defineTool, Type } from "@do-code/plugin/agent"
import { machines } from "../machines/contract.ts"
import {
  type CheckResult,
  clip,
  digest,
  fenced,
  MAX_CHECK_OUTPUT_CHARS,
  placeOf,
  type Seen,
  type Verdict,
  weigh,
} from "./check.ts"
import {
  type ScheduleCheck,
  type ScheduleOutcome,
  type SchedulePlace,
  type ScheduleSummary,
  schedules,
} from "./contract.ts"
import { formatTime, isValidTimezone, nextRunAt, parseSchedule } from "./time.ts"

export const SILENT_MARKER = "[SILENT]"
export const MAX_ENABLED_SCHEDULES = 20
/** A check that could not be run this many times in a row pauses its schedule. */
export const MAX_CHECK_FAILURES = 5
const MAX_TITLE_CHARS = 80
const MAX_PROMPT_CHARS = 8_000
const MAX_CHECK_CHARS = 2_000
/** How much of a run's answer is kept on the schedule itself. */
const MAX_KEPT_CHARS = 4_000
const CHECK_TIMEOUT_MS = 60_000
/**
 * A run is settled when its thread says it has come to rest. One that has said nothing for this
 * long is looked at anyway, so a lost word cannot leave a schedule running for good.
 */
const STALE_RUN_MS = 10 * 60_000
/** How long a run without a thread is left to whoever is moving it on: twice a check's time. */
const CLAIM_MS = 2 * CHECK_TIMEOUT_MS
/** How many threads are remembered as having been runs. */
const MAX_RUNS_KEPT = 500

/** Entry kind of a scheduled task's report in the thread that asked for it. */
export const REPORTED = "schedules.reported"

type Pending = {
  /** The thread the run happens in. Null until there is one. */
  threadId: string | null
  firedAt: number
  /** Its check has been passed, or it has none: the thread is to be made. */
  ready?: boolean
  /** What its check found, which the run is started with. */
  context?: string
  /** When someone began moving it on, so that nobody else does so at the same time. */
  claimedAt?: number
}

type ScheduleRecord = {
  title: string
  prompt: string
  schedule: string
  timezone: string | null
  enabled: boolean
  nextRunAt: number | null
  createdAt: number
  threadId: string
  createdBy: string | null
  pending: Pending | null
  lastRun: ScheduleSummary["lastRun"]
  runCount: number
  check?: ScheduleCheck
  seen?: Seen
  checkFailures?: number
  skipCount?: number
  /** The place it reports into, where the thread that asked is a session on one. */
  place?: SchedulePlace
}

/** How a place is named to the model. */
export const placeWords = (place: Pick<SchedulePlace, "kind" | "name">) =>
  place.kind === "direct" ? "this direct message" : `#${place.name}`

/** The id of the message a run's report is at a place's top level: one a run, whatever happens. */
export const reportMessageId = (scheduleId: string, firedAt: number) =>
  `sched_${scheduleId}_${firedAt}`

/**
 * The workspace's schedules, and which threads are runs of one (by thread id, the schedule's
 * id): how a thread that has come to rest is matched to the run it was.
 */
export const SchedulesDoc = doc<{
  schedules: Record<string, ScheduleRecord>
  runs: Record<string, string>
}>("schedules.list", () => ({ schedules: {}, runs: {} }))

export function preamble(title: string, now: number, timezone: string | null): string {
  return (
    `[You are running the scheduled task "${title}". It is ${formatTime(now, timezone)}. Nobody is present, so you cannot ask questions. ` +
    "Your final reply is delivered to the user automatically; do not try to send it yourself. " +
    `If there is genuinely nothing new to report, reply with exactly "${SILENT_MARKER}" and nothing else to skip the message.]`
  )
}

function summarize(id: string, record: ScheduleRecord): ScheduleSummary {
  return {
    id,
    title: record.title,
    prompt: record.prompt,
    schedule: record.schedule,
    timezone: record.timezone,
    enabled: record.enabled,
    nextRunAt: record.nextRunAt,
    createdAt: record.createdAt,
    threadId: record.threadId,
    createdBy: record.createdBy,
    place: record.place === undefined ? null : { ...record.place },
    running: record.pending !== null,
    lastRun: record.lastRun && { ...record.lastRun },
    runCount: record.runCount,
    check: record.check === undefined ? null : { ...record.check },
    skipCount: record.skipCount ?? 0,
  }
}

const titleOf = (prompt: string) => {
  const line = prompt.trim().split("\n")[0]!.trim()
  return line.length > MAX_TITLE_CHARS ? `${line.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : line
}

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

type CheckInput = { check?: string; computer?: string; wakeOn?: string }

/**
 * The check a schedule is to have, from what was asked for and what it has: undefined where
 * nothing about it was said, null where it was taken away.
 */
export function checkOf(
  input: CheckInput,
  existing: ScheduleCheck | undefined,
): ScheduleCheck | null | undefined {
  if (input.check === undefined && input.computer === undefined && input.wakeOn === undefined) {
    return undefined
  }
  const command = input.check === undefined ? existing?.command : input.check.trim()
  if (input.check !== undefined && command === "") return null
  if (command === undefined) {
    fail(
      "invalid",
      "`computer` and `wake_on` are about a check, and this task has none. Give its command in `check`.",
    )
  }
  if (command.length > MAX_CHECK_CHARS) {
    fail(
      "invalid",
      `A check can be at most ${MAX_CHECK_CHARS} characters. Put a longer one in a script file and run that.`,
    )
  }
  const wake = input.wakeOn ?? existing?.wake ?? "output"
  if (wake !== "output" && wake !== "change") fail("invalid", '`wake_on` is "output" or "change".')
  const computer =
    input.computer === undefined ? (existing?.computer ?? null) : input.computer.trim() || null
  return { command, computer, wake }
}

/** When a schedule that has just fired runs next: null for one that is spent. */
export function afterFiring(record: { schedule: string; timezone: string | null }, now: number) {
  try {
    const spec = parseSchedule(record.schedule, now, record.timezone ?? undefined)
    // A one-off is spent by running. Asking when it runs next would read "1m" as a minute
    // from now, and a reminder would come back every minute for ever.
    return spec.kind === "once" ? null : nextRunAt(spec, now)
  } catch {
    // A one-shot whose time has passed no longer parses; it is spent.
    return null
  }
}

/**
 * The workspace's schedules and the firing of due ones.
 *
 * A fire marks the run as pending and moves the schedule on in one write, so a crash can lose a
 * run's start but never fire it twice. The run's thread is made after that; a crash between
 * making it and writing down which it is makes a second one, and the first reports to nobody.
 *
 * A schedule with a check fires without a thread. Its command is run first, with no model in it,
 * and the thread is made only if what it printed says there is something to do. A crash can run
 * the command twice, which is why a check only looks.
 */
function scheduler(bb: ServerApi) {
  const list = bb.workspace!.doc(SchedulesDoc)
  const workspaceId = bb.workspace!.id

  /**
   * Do something as the plugin itself, whoever asked for it, and wait for it: a run's thread is
   * made by the host, not by the person who pressed "run now", and a check finds the same
   * whoever has it run. The actor stays loaded until the work is done.
   */
  const asPlugin = <T>(work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => bb.background(() => work().then(resolve, reject)))

  const all = async () => (await list.get()).schedules
  const find = async (id: string) => {
    const record = own(await all(), id)
    if (record === undefined) fail("not_found", `There is no schedule "${id}".`)
    return record
  }
  /**
   * Whether a caller is shown a schedule. Its prompt and what its runs reported are as private as
   * the thread it was made in: a person sees one whose thread they may read, or one they made
   * themselves whose thread is gone. An agent writes what it lists into its thread, so there it
   * is shown its own thread's and those of threads every member reads. The host sees them all.
   */
  const shownTo = async (record: ScheduleRecord, caller: Caller): Promise<boolean> => {
    if (caller.role === "system" || caller.thread === record.threadId) return true
    const thread = await bb.call(threads.get, { threadId: record.threadId }).catch(() => null)
    if (caller.door === "agent" && caller.thread !== null) {
      if (thread === null) return false
      // A session on a place is held by the gateway to what everyone in it may read: what it
      // may read of a thread, it may list the schedules of.
      const place = (await bb.call(channels.audience, { threadId: caller.thread }))?.place
      return (place !== null && place !== undefined) || !thread.private
    }
    return thread !== null || (caller.user !== null && record.createdBy === caller.user)
  }
  /** A schedule the caller may see, or a refusal that does not say whether there is one. */
  const reach = async (id: string, caller: Caller) => {
    const record = await find(id)
    if (!(await shownTo(record, caller))) fail("not_found", `There is no schedule "${id}".`)
    return record
  }
  /**
   * Whether a caller may say what a schedule runs, where and when: its runs are on its maker's
   * sign-in, and its check runs a command on the asking thread's computer (which may be its
   * owner's own) and says what it printed to whoever tries it. So it is its maker's to say, the
   * host's, or the asking thread's own agent's. Anyone who sees a schedule may hold it or remove
   * it; an admin may also have it run now, as its maker set it.
   */
  const mayChange = (record: ScheduleRecord, caller: Caller, run = false) => {
    const may =
      caller.role === "system" ||
      caller.thread === record.threadId ||
      (caller.user !== null && caller.user === record.createdBy) ||
      (run && (caller.role === "admin" || caller.role === "owner"))
    if (!may) {
      throw new OpError(
        "forbidden",
        "Only the person who made this schedule, whose sign-in it runs on, can change what it does or start it. Anyone who sees it can pause or remove it.",
      )
    }
  }
  /** Change one schedule, if it is still there. */
  const change = (id: string, edit: (record: ScheduleRecord) => void) =>
    list.update((state) => {
      const record = own(state.schedules, id)
      if (record !== undefined) edit(record)
    })
  const exists = (threadId: string) =>
    bb.call(threads.get, { threadId }).then(
      () => true,
      () => false,
    )

  /** Mark a run pending and, for a schedule firing on its own, move it to its next time. */
  async function fire(id: string, advance: boolean): Promise<void> {
    const now = bb.now()
    await change(id, (record) => {
      if (advance) {
        record.nextRunAt = afterFiring(record, now)
        if (record.nextRunAt === null) record.enabled = false
      }
      // A schedule whose previous run is still going skips this occurrence.
      if (record.pending !== null) return
      record.pending =
        record.check === undefined
          ? { threadId: null, firedAt: now, ready: true }
          : { threadId: null, firedAt: now }
      record.runCount += 1
    })
  }

  async function fireDue(): Promise<void> {
    const now = bb.now()
    for (const [id, record] of Object.entries(await all())) {
      if (record.enabled && record.nextRunAt !== null && record.nextRunAt <= now) {
        await fire(id, true)
      }
    }
  }

  /** Run a check in the thread that asked, and say what it came to instead of throwing. */
  async function runCheck(record: ScheduleRecord, check: ScheduleCheck): Promise<CheckResult> {
    if (!(await exists(record.threadId))) {
      return {
        ok: false,
        error:
          "The thread that asked for this task is gone, and a check runs on that thread's computer. Make the task again from a thread that is staying.",
      }
    }
    try {
      const result = await bb.call(machines.exec, {
        threadId: record.threadId,
        command: check.command,
        timeoutMs: CHECK_TIMEOUT_MS,
        ...(check.computer === null ? {} : { machine: check.computer }),
      })
      if (result.timedOut) {
        return { ok: false, error: `It ran for more than ${CHECK_TIMEOUT_MS / 1000} seconds.` }
      }
      if (result.exitCode !== 0) {
        return { ok: false, error: `It ended with exit code ${result.exitCode}.\n${result.output}` }
      }
      return { ok: true, output: result.output }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  }

  /**
   * Run the check a fired run is waiting on, and then either let the run start with what the
   * check found or let this time go by.
   */
  async function decide(id: string, firedAt: number): Promise<void> {
    const record = own(await all(), id)
    const waiting = (stored: ScheduleRecord) =>
      stored.pending?.firedAt === firedAt &&
      stored.pending.threadId === null &&
      stored.pending.ready !== true
    if (record === undefined || !waiting(record)) return
    const check = record.check
    // Its check was taken away while it waited: it runs as a schedule without one does.
    const verdict: Verdict =
      check === undefined
        ? { failed: false, context: "" }
        : await weigh(check, await runCheck(record, check), record)
    await change(id, (stored) => {
      if (!waiting(stored)) return
      // What an old check found says nothing about the one that has taken its place.
      if (check !== undefined && stored.check?.command === check.command) {
        if (verdict.failed) stored.checkFailures = (stored.checkFailures ?? 0) + 1
        else delete stored.checkFailures
        if (verdict.seen !== undefined) stored.seen = verdict.seen
      }
      const broken = (stored.checkFailures ?? 0) >= MAX_CHECK_FAILURES
      // Looking again and again with a check that cannot be run finds nothing, so it stops.
      if (broken) stored.enabled = false
      if (verdict.context !== null) {
        stored.pending = {
          threadId: null,
          firedAt,
          ready: true,
          ...(stored.pending?.claimedAt === undefined
            ? {}
            : { claimedAt: stored.pending.claimedAt }),
          ...(verdict.context === "" ? {} : { context: verdict.context }),
        }
        return
      }
      stored.pending = null
      stored.lastRun = {
        at: firedAt,
        threadId: null,
        outcome: verdict.failed ? "check-failed" : "skipped",
        ...(verdict.failed
          ? {
              reason: `${verdict.reason ?? "The check could not be run."}${broken ? `\nPaused: the check could not be run ${MAX_CHECK_FAILURES} times in a row.` : ""}`,
            }
          : {}),
      }
      stored.skipCount = (stored.skipCount ?? 0) + 1
    })
  }

  /** Make the thread a run happens in, give it the task and write down which thread it is. */
  async function start(id: string, pending: Pending): Promise<void> {
    const record = own(await all(), id)
    if (record === undefined) return
    const text = [
      preamble(record.title, pending.firedAt, record.timezone),
      ...(pending.context === undefined ? [] : [pending.context]),
      record.prompt,
    ].join("\n\n")
    const ours = (stored: ScheduleRecord) =>
      stored.pending?.firedAt === pending.firedAt && stored.pending.threadId === null
    let runThreadId: string
    try {
      // Made by the plugin itself, it is a thread of kind `schedule`: nobody writes in it, and
      // the host sends its first message. It is listed under the thread that asked, if that is
      // still there.
      const parent = (await exists(record.threadId)) ? { parentId: record.threadId } : {}
      runThreadId = (
        await bb.call(threads.create, {
          workspaceId,
          text,
          kind: "schedule",
          ...parent,
          // Its run is the person's who made the schedule, and runs on their sign-in.
          ...(record.createdBy === null ? {} : { ownerId: record.createdBy }),
          // One that reports at a place's top level is on the place from the start: its people
          // reach it, and once its report is there, what they reply under it reaches the run.
          ...(record.place?.topLevel === true
            ? {
                place: {
                  channelId: record.place.channelId,
                  kind: record.place.kind,
                  name: record.place.name,
                  private: record.place.private,
                  messageId: reportMessageId(id, pending.firedAt),
                },
              }
            : {}),
        })
      ).id
    } catch (error) {
      const reason = `The run could not be started: ${messageOf(error)}`
      await change(id, (stored) => {
        if (!ours(stored)) return
        stored.pending = null
        stored.lastRun = { at: pending.firedAt, threadId: null, outcome: "failed", reason }
      })
      return
    }
    await list.update((state) => {
      state.runs[runThreadId] = id
      const known = Object.keys(state.runs)
      for (const old of known.slice(0, Math.max(0, known.length - MAX_RUNS_KEPT))) {
        delete state.runs[old]
      }
      const stored = own(state.schedules, id)
      if (stored !== undefined && ours(stored)) {
        stored.pending = { threadId: runThreadId, firedAt: pending.firedAt }
      }
    })
    // The thread may have come to rest before it was written down as a run, when its word found
    // nobody to tell. Looked at once now, it is either done or will say so later.
    const now = own(await all(), id)
    if (now?.pending?.threadId === runThreadId) await finish(id, now, false)
  }

  /** Report a run whose thread has come to rest. `stale` is one nothing has been heard of. */
  async function finish(id: string, record: ScheduleRecord, stale: boolean): Promise<void> {
    const pending = record.pending!
    const runThreadId = pending.threadId!
    let outcome: ScheduleOutcome = "failed"
    let text = ""
    let reason: string | undefined
    try {
      const state = await bb.call(threads.state, { threadId: runThreadId })
      if (state.busy || state.status === "working") return
      const last = state.messages.findLast((message) => message.role !== "notice")
      if (last?.role !== "assistant" || last.status === "streaming") {
        // At rest before it has answered: it has not begun, unless that was long ago.
        if (!stale) return
        reason = "The run ended without an answer."
      } else if (last.status !== "done") {
        reason = last.error ?? "The run was stopped before it answered."
      } else {
        text = last.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("")
          .trim()
        outcome = text === SILENT_MARKER || text === "" ? "silent" : "delivered"
      }
    } catch (error) {
      reason = `The run's thread could not be read: ${messageOf(error)}`
    }
    if (outcome === "delivered" && record.place?.topLevel === true) {
      try {
        // The agent's own message in the place, with the run on it: replies reach the run.
        await bb.call(channels.postAsAgent, {
          workspaceId,
          channelId: record.place.channelId,
          threadId: runThreadId,
          text: clip(text, 40_000),
          id: reportMessageId(id, pending.firedAt),
        })
      } catch (error) {
        reason = `It could not be posted in ${placeWords(record.place)}: ${messageOf(error)}`
      }
    } else if (outcome === "delivered") {
      try {
        await bb.call(schedules.report, {
          threadId: record.threadId,
          scheduleId: id,
          title: record.title,
          text,
          runThreadId,
          firedAt: pending.firedAt,
          ...(record.place === undefined ? {} : { place: placeWords(record.place) }),
        })
      } catch (error) {
        // The thread that asked is gone. What was reported stays on the schedule.
        reason = `It could not be reported to the thread that asked: ${messageOf(error)}`
      }
    }
    await change(id, (stored) => {
      if (stored.pending?.firedAt !== pending.firedAt) return
      stored.pending = null
      stored.lastRun = {
        at: pending.firedAt,
        threadId: runThreadId,
        outcome,
        ...(outcome === "delivered" ? { text: clip(text, MAX_KEPT_CHARS) } : {}),
        ...(reason === undefined ? {} : { reason }),
      }
    })
  }

  /**
   * Move a run that has no thread yet on: run its check, then make its thread. Whoever does so
   * claims it first, so a wake-up that comes while a check is running does not start it twice.
   */
  async function advance(id: string): Promise<void> {
    const now = bb.now()
    let firedAt: number | undefined
    await change(id, (record) => {
      firedAt = undefined
      const pending = record.pending
      if (pending === null || pending.threadId !== null) return
      if (pending.claimedAt !== undefined && now - pending.claimedAt < CLAIM_MS) return
      pending.claimedAt = now
      firedAt = pending.firedAt
    })
    if (firedAt === undefined) return
    // If this throws, the claim is left to run out before a wake-up tries again: a run that
    // cannot be moved on is then tried every couple of minutes, not as fast as the alarm goes.
    await decide(id, firedAt)
    const pending = own(await all(), id)?.pending
    if (pending?.firedAt === firedAt && pending.threadId === null && pending.ready === true) {
      await start(id, pending)
    }
  }

  /** Move every pending run on. Done at a wake-up, which is what finds a run nobody spoke for. */
  async function settle(): Promise<void> {
    for (const [id, record] of Object.entries(await all())) {
      const pending = record.pending
      if (pending === null) continue
      try {
        if (pending.threadId === null) await advance(id)
        else await finish(id, record, bb.now() - pending.firedAt > STALE_RUN_MS)
      } catch (error) {
        // Left as it is, to be tried again at the next wake-up.
        bb.log.error("schedules: a run could not be moved on", { id, error: messageOf(error) })
      }
    }
  }

  const enabledCount = (state: { schedules: Record<string, ScheduleRecord> }) =>
    Object.values(state.schedules).filter((schedule) => schedule.enabled).length

  bb.implement(schedules.list, async (_input, { caller }) => {
    const shown: ScheduleSummary[] = []
    for (const [id, record] of Object.entries(await all())) {
      if (await shownTo(record, caller)) shown.push(summarize(id, record))
    }
    return { schedules: shown.sort((a, b) => a.createdAt - b.createdAt) }
  })

  bb.implement(schedules.create, async (input, { caller }) => {
    const now = bb.now()
    // The tool refuses these itself. Here it holds for anything else that asks for a thread.
    // A run is told by its thread's kind; the list of runs speaks for a thread that cannot be read.
    const asker = await bb.call(threads.get, { threadId: input.threadId }).catch(() => null)
    if (asker?.kind === "schedule" || own((await list.get()).runs, input.threadId) !== undefined) {
      fail("conflict", "A scheduled run cannot change schedules.")
    }
    // As it was when such a thread was a `schedule`: what no person started makes no schedules.
    if (asker?.kind === "plugin")
      fail("conflict", "A thread a plugin started cannot make schedules.")
    const prompt = input.prompt.trim()
    if (prompt === "") fail("invalid", "A prompt is required: what should happen on each run?")
    if (prompt.length > MAX_PROMPT_CHARS) {
      fail("invalid", `A prompt can be at most ${MAX_PROMPT_CHARS} characters.`)
    }
    const timezone = input.timezone?.trim() || undefined
    let next: number | null
    try {
      next = nextRunAt(parseSchedule(input.schedule, now, timezone), now)
    } catch (error) {
      fail("invalid", messageOf(error))
    }
    const check = checkOf(input, undefined)
    // Made in a session on a place, it reports into that place: in the session's thread, or as
    // the agent's own message at the place's top level.
    const on = await bb
      .call(channels.bySession, { workspaceId, threadId: input.threadId })
      .catch(() => null)
    if (input.reportTo === "channel" && on === null) {
      fail(
        "invalid",
        "Only a session on a channel can report at its top level: leave out report_to, and reports come to this thread.",
      )
    }
    const place: SchedulePlace | undefined =
      on === null
        ? undefined
        : {
            channelId: on.channel.id,
            kind: on.channel.kind === "direct" ? "direct" : "channel",
            name: on.channel.name,
            private: on.channel.private,
            messageId: on.message.id,
            topLevel: input.reportTo === "channel",
          }
    const id = crypto.randomUUID().slice(0, 8)
    const record: ScheduleRecord = {
      title: (input.title?.trim() || titleOf(prompt)).slice(0, MAX_TITLE_CHARS),
      prompt,
      schedule: input.schedule.trim(),
      timezone: timezone ?? null,
      enabled: true,
      nextRunAt: next,
      createdAt: now,
      threadId: input.threadId,
      createdBy: caller.user,
      pending: null,
      lastRun: null,
      runCount: 0,
      ...(check == null ? {} : { check }),
      ...(place === undefined ? {} : { place }),
    }
    await list.update((state) => {
      if (enabledCount(state) >= MAX_ENABLED_SCHEDULES) {
        fail(
          "conflict",
          `There are already ${MAX_ENABLED_SCHEDULES} active schedules. Pause or remove one first.`,
        )
      }
      state.schedules[id] = record
    })
    bb.changed(schedules.list)
    return summarize(id, record)
  })

  bb.implement(schedules.update, async ({ id, ...input }, { caller }) => {
    const now = bb.now()
    const found = await reach(id, caller)
    const holdsOnly = Object.entries(input).every(
      ([key, value]) =>
        value === undefined ||
        key === "workspaceId" ||
        key === "title" ||
        (key === "enabled" && value === false),
    )
    if (!holdsOnly) mayChange(found, caller)
    const check = checkOf(input, found.check)
    await list.update((state) => {
      const record = own(state.schedules, id)
      if (record === undefined) fail("not_found", `There is no schedule "${id}".`)
      if (check !== undefined) {
        if (check === null) delete record.check
        else record.check = check
        // Another check has nothing to be held against, and has not failed yet.
        delete record.seen
        delete record.checkFailures
      }
      if (input.title !== undefined && input.title.trim() !== "") {
        record.title = input.title.trim().slice(0, MAX_TITLE_CHARS)
      }
      if (input.prompt !== undefined && input.prompt.trim() !== "") {
        if (input.prompt.length > MAX_PROMPT_CHARS) {
          fail("invalid", `A prompt can be at most ${MAX_PROMPT_CHARS} characters.`)
        }
        record.prompt = input.prompt.trim()
      }
      const zone = input.timezone?.trim() ?? ""
      const moved = zone !== ""
      if (moved) {
        if (!isValidTimezone(zone)) fail("invalid", `"${zone}" is not an IANA timezone.`)
        record.timezone = zone
      }
      const retimed = input.schedule !== undefined && input.schedule.trim() !== ""
      if (retimed) record.schedule = input.schedule!.trim()
      // Read in another timezone, the same words mean another time.
      const rescheduled = retimed || (moved && record.enabled)
      if (input.enabled !== undefined) {
        if (input.enabled && !record.enabled && enabledCount(state) >= MAX_ENABLED_SCHEDULES) {
          fail("conflict", `There are already ${MAX_ENABLED_SCHEDULES} active schedules.`)
        }
        record.enabled = input.enabled
        // Resumed by someone, its check gets another go.
        if (input.enabled) delete record.checkFailures
      }
      // Resuming or rescheduling starts the clock again from now.
      if (rescheduled || input.enabled === true) {
        try {
          const spec = parseSchedule(record.schedule, now, record.timezone ?? undefined)
          record.nextRunAt = nextRunAt(spec, now)
        } catch (error) {
          fail("invalid", messageOf(error))
        }
        if (record.nextRunAt === null) record.enabled = false
      }
    })
    bb.changed(schedules.list)
    return summarize(id, await find(id))
  })

  bb.implement(schedules.remove, async ({ id }, { caller }) => {
    await reach(id, caller)
    await list.update((state) => void delete state.schedules[id])
    bb.changed(schedules.list)
    return { ok: true }
  })

  bb.implement(schedules.run, async ({ id }, { caller }) => {
    const found = await reach(id, caller)
    mayChange(found, caller, true)
    if (found.pending !== null) fail("conflict", "That schedule is already running.")
    await fire(id, false)
    // Its check is waited for, so that whoever asked hears at once of a time that was skipped.
    // The run itself is not: it happens in its own thread, which is made by the plugin.
    await asPlugin(() => advance(id))
    bb.changed(schedules.list)
    return summarize(id, await find(id))
  })

  bb.implement(schedules.tryCheck, async ({ id }, { caller }) => {
    const record = await reach(id, caller)
    const check = record.check
    if (check === undefined) {
      fail("invalid", "That task has no check: you are started every time it runs.")
    }
    // Run as the plugin, as a scheduled run's check is: whoever asks, it finds the same.
    const result = await asPlugin(() => runCheck(record, check))
    if (!result.ok) {
      return {
        text: `The check could not be run, which a scheduled run counts as a failure:\n\n${fenced(clip(result.error, MAX_CHECK_OUTPUT_CHARS))}\n\nA check has to end with exit code 0 whether or not it found anything. Fix it with action "update".`,
      }
    }
    const output = result.output.trim()
    const printed =
      output === ""
        ? "The check ran and printed nothing."
        : `The check ran and printed:\n\n${fenced(clip(output, MAX_CHECK_OUTPUT_CHARS))}`
    if (check.wake === "output") {
      return {
        text: `${printed}\n\n${
          output === ""
            ? "A run now would be skipped, and you would not be started."
            : "A run now would start you, with this in front of the prompt."
        }`,
      }
    }
    const same = record.seen !== undefined && record.seen.hash === (await digest(output))
    return {
      text: `${printed}\n\n${
        record.seen === undefined
          ? "No scheduled run has looked yet. The first one only takes note of what it prints; you are started when a later one prints something else."
          : same
            ? "That is what it printed at the last scheduled run, so a run now would be skipped."
            : "That is not what it printed at the last scheduled run, so a run now would start you, with what changed in front of the prompt."
      }`,
    }
  })

  // Any thread of the workspace coming to rest may be a run's. Whoever brings the word waits for
  // this, so the report is written before the workspace can be unloaded.
  bb.on(threads.idle, async ({ threadId }) => {
    const id = own((await list.get()).runs, threadId)
    if (id === undefined) return
    await asPlugin(async () => {
      const record = own(await all(), id)
      if (record?.pending?.threadId !== threadId) return
      await finish(id, record, false)
      bb.changed(schedules.list)
    }).catch((error) => bb.log.error("schedules: settling failed", { error: messageOf(error) }))
  })

  bb.wake({
    tick: () =>
      asPlugin(async () => {
        await fireDue()
        await settle()
        bb.changed(schedules.list)
      }),
    // A run waiting on its check or its thread is in flight; one in its thread is that thread's.
    working: async () =>
      Object.values(await all()).some((record) => record.pending?.threadId === null),
    next: async () => {
      let next: number | null = null
      for (const record of Object.values(await all())) {
        const pending = record.pending
        const at =
          pending === null
            ? record.enabled
              ? record.nextRunAt
              : null
            : pending.threadId !== null
              ? pending.firedAt + STALE_RUN_MS
              : // Someone is moving it on: looked at again only if they never finish.
                pending.claimedAt === undefined
                ? bb.now()
                : pending.claimedAt + CLAIM_MS
        if (at !== null && (next === null || at < next)) next = at
      }
      return next
    },
  })
}

/** The `schedule` tool, and the writing of a run's report into the thread that asked. */
function threadPart(bb: ServerApi) {
  const thread = bb.thread!

  bb.implement(
    schedules.report,
    async ({ scheduleId, title, text, runThreadId, firedAt, place }) => {
      await thread.report({
        kind: REPORTED,
        data: { scheduleId, title, text, runThreadId },
        // In a session on a place, what it replies is what the place reads of the report.
        note:
          place === undefined
            ? `[Your scheduled task "${title}" ran and reported the following to the user.]\n\n${text}`
            : `[Your scheduled task "${title}" ran and reported the following. Your reply is written into this thread in ${place}, for everyone there: pass the report on.]\n\n${text}`,
        // A report sent again after a crash lands once.
        key: `schedules:${scheduleId}:${firedAt}`,
      })
      return { ok: true }
    },
  )

  const describe = (schedule: ScheduleSummary) =>
    `${schedule.id}: "${schedule.title}" — ${schedule.schedule}` +
    (schedule.enabled && schedule.nextRunAt !== null
      ? `, next run ${formatTime(schedule.nextRunAt, schedule.timezone)}`
      : ", paused") +
    (schedule.running ? " (running now)" : "") +
    (schedule.place === null
      ? ""
      : schedule.place.topLevel
        ? `, reporting in ${placeWords(schedule.place)} as a message of its own`
        : `, reporting in a thread in ${placeWords(schedule.place)}`) +
    (schedule.check === null
      ? ""
      : `. Checked first on ${placeOf(schedule.check)}, and you are started ${
          schedule.check.wake === "change" ? "when what it prints changes" : "if it prints anything"
        }: \`${schedule.check.command}\``)

  const tool = defineTool({
    name: "schedule",
    // Described to the model only once it loads it (`load_tools`).
    deferred: true,
    description:
      'Manage tasks you run on your own later or repeatedly. action "create" needs `schedule` and `prompt`; "update", "pause", "resume", "remove", "run" and "check" need `id`; "list" shows them all. "run" runs one now, without changing when it next runs on its own: use it to try out a task you have just made. ' +
      '`schedule` is one of: "30m" (once, that long from now), "every 2h" (repeating), a 5-field cron expression such as "0 9 * * 1-5" (in the user\'s timezone), or an ISO 8601 timestamp. ' +
      "`prompt` is what you will be asked to do on each run, written so it makes sense with no other context. Each run starts fresh, in a thread of its own, and its final reply is delivered to this thread. " +
      'Give a task a `check` when most of its runs would find nothing to do ("tell me when…", "only if…"): a shell command that is run first each time, with no model and at no cost in tokens. If it prints nothing, that time is skipped and you are not started; if it prints something, you are started with what it printed in front of the prompt. With `wake_on` "change" you are started instead when what it prints differs from the time before. A check only looks and never changes anything, since it can be run more than once; it must end with exit code 0 whether or not it found something, because failing counts as broken; and it should print nothing but what matters. After making or changing one, try it with action "check", which runs only the command and says what a run would have done.',
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("create"),
        Type.Literal("list"),
        Type.Literal("update"),
        Type.Literal("pause"),
        Type.Literal("resume"),
        Type.Literal("remove"),
        Type.Literal("run"),
        Type.Literal("check"),
      ]),
      id: Type.Optional(Type.String()),
      schedule: Type.Optional(Type.String()),
      prompt: Type.Optional(Type.String()),
      title: Type.Optional(Type.String({ description: "A short name for the task" })),
      timezone: Type.Optional(
        Type.String({
          description: "IANA timezone for a cron expression: the user's own. UTC if not given",
        }),
      ),
      check: Type.Optional(
        Type.String({
          description:
            'A shell command that decides whether you are started. On "update", "" takes it away',
        }),
      ),
      wake_on: Type.Optional(
        Type.Union([Type.Literal("output"), Type.Literal("change")], {
          description:
            'What starts you: "output", the check printing anything (the default), or "change", it printing something other than last time',
        }),
      ),
      computer: Type.Optional(
        Type.String({
          description:
            "The computer the check runs on, if there is more than one machine. It starts in your folder there",
        }),
      ),
      report_to: Type.Optional(
        Type.Union([Type.Literal("thread"), Type.Literal("channel")], {
          description:
            'For "create" in a session on a channel: "thread" (the default) reports in this thread; "channel" posts each report as a new message of yours in the channel, which people can reply under.',
        }),
      ),
    }),
    execute: async (args) => {
      const reply = (text: string, isError = false) => ({
        isError,
        output: [{ type: "text" as const, text }],
      })
      try {
        if (args.action !== "list") {
          // A run and a sub-thread both have a parent; which this is is in the thread's kind.
          if ((await thread.info()).parentId !== null) {
            const run = await bb.call(threads.get, { threadId: thread.id }).then(
              (summary) => summary.kind === "schedule",
              () => false,
            )
            return reply(`A ${run ? "scheduled run" : "sub-thread"} cannot change schedules.`, true)
          }
        }
        const check = { check: args.check, wakeOn: args.wake_on, computer: args.computer }
        switch (args.action) {
          case "list": {
            const all = (await bb.call(schedules.list, {})).schedules
            // In a session on a place, what is scheduled there.
            const here = (await bb.call(channels.audience, { threadId: thread.id }))?.place
            if (here !== null && here !== undefined) {
              const theirs = all.filter((one) => one.place?.channelId === here.channelId)
              const words = placeWords(here)
              return reply(
                theirs.length === 0
                  ? `Nothing is scheduled in ${words}.`
                  : [
                      `Scheduled in ${words}:`,
                      ...theirs.map(describe),
                      'Stop one with action "remove" and its id, or hold it with "pause".',
                    ].join("\n"),
              )
            }
            return reply(all.length === 0 ? "No schedules." : all.map(describe).join("\n"))
          }
          case "create": {
            if (!args.schedule || !args.prompt) {
              return reply('"create" needs both schedule and prompt.', true)
            }
            const created = await bb.call(schedules.create, {
              threadId: thread.id,
              schedule: args.schedule,
              prompt: args.prompt,
              title: args.title,
              timezone: args.timezone,
              ...(args.report_to === undefined ? {} : { reportTo: args.report_to }),
              ...check,
            })
            return reply(`Scheduled. ${describe(created)}`)
          }
          case "check":
            if (!args.id) return reply('"check" needs id.', true)
            return reply((await bb.call(schedules.tryCheck, { id: args.id })).text)
          case "remove":
            if (!args.id) return reply('"remove" needs id.', true)
            await bb.call(schedules.remove, { id: args.id })
            return reply(`Removed schedule ${args.id}.`)
          case "run":
            if (!args.id) return reply('"run" needs id.', true)
            await bb.call(schedules.run, { id: args.id })
            return reply(
              `Started a run of schedule ${args.id}. It runs on its own, and what it reports is delivered where the schedule's reports go: do not wait for it.`,
            )
          default: {
            if (!args.id) return reply(`"${args.action}" needs id.`, true)
            const updated = await bb.call(
              schedules.update,
              args.action === "pause"
                ? { id: args.id, enabled: false }
                : args.action === "resume"
                  ? { id: args.id, enabled: true }
                  : {
                      id: args.id,
                      schedule: args.schedule,
                      prompt: args.prompt,
                      title: args.title,
                      timezone: args.timezone,
                      ...check,
                    },
            )
            return reply(`Updated. ${describe(updated)}`)
          }
        }
      } catch (error) {
        // A refusal is something to tell the agent, which can then ask for something else.
        return reply(messageOf(error), true)
      }
    },
  })
  bb.agent.extend({ tools: [tool] })
}

export const schedulesPlugin = definePlugin({
  manifest: {
    id: "schedules",
    name: "Schedules",
    description:
      "Tasks the agent runs later or regularly, each in a thread of its own that reports back to the thread that asked.",
    requires: ["machines"],
    permissions: { agent: ["tools"], computer: "exec" },
  },
  contracts: [schedules],
  server(bb: ServerApi) {
    bb.add(timeline.row, {
      kind: REPORTED,
      render: (data) => {
        const report = data as { title: string; text: string; runThreadId: string }
        return {
          title: report.title,
          detail: "Scheduled task",
          status: "done",
          fields: [
            { label: "Report", value: report.text },
            { label: "Run", value: report.runThreadId },
          ],
        }
      },
    })
    if (bb.realm === "workspace" && bb.workspace !== null) scheduler(bb)
    if (bb.realm === "thread" && bb.thread !== null) threadPart(bb)
  },
})
