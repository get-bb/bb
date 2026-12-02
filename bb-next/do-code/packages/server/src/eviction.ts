import type { ColdFacts, EvictOutcome } from "@do-code/runtime/node/cold"

/**
 * Cold thread eviction: a thread's database leaves this server's disk once the thread is
 * settled (and has been left alone a while since), or once nobody has loaded or written it for
 * a week, and lives in the replica only until it is opened again, which restores it
 * (`NodeActorNamespace.evictToReplica`, `Replication.retire`). Only threads: workspaces,
 * computers, `app.sqlite` and the alarm indexes stay.
 *
 * Read by the server, which sweeps every hour, and by `do-code evict --dry-run`, which reads
 * the same facts from beside it. Kept free of everything else so that the command can.
 */

export type EvictionSettings = {
  /** A thread nobody loaded or wrote for this long goes (`DOCODE_EVICT_IDLE_DAYS`, 7). */
  readonly idleMs: number
  /**
   * A settled thread goes once it has been settled, and unused, for this long
   * (`DOCODE_EVICT_SETTLED_GRACE_MINUTES`, 60).
   */
  readonly settledGraceMs: number
  /** A thread whose alarm is due within this stays (`DOCODE_EVICT_ALARM_MARGIN_MINUTES`, 60). */
  readonly alarmMarginMs: number
  /** How often the server sweeps (`DOCODE_EVICT_EVERY_MINUTES`, 60). */
  readonly everyMs: number
}

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/**
 * The settings, or undefined where eviction is off. **It is on only with a replica**: without
 * one the disk is the only copy. `DOCODE_EVICT=off` turns it off where there is one.
 */
export function evictionSettings(
  env: Readonly<Record<string, string | undefined>>,
  replicated: boolean,
): EvictionSettings | undefined {
  const said = (env.DOCODE_EVICT ?? "").trim().toLowerCase()
  if (!replicated || ["off", "0", "false", "no"].includes(said)) return undefined
  const positive = (name: string, fallback: number) => {
    const value = Number(env[name])
    return env[name] !== undefined && env[name] !== "" && Number.isFinite(value) && value > 0
      ? value
      : fallback
  }
  return {
    idleMs: positive("DOCODE_EVICT_IDLE_DAYS", 7) * DAY_MS,
    settledGraceMs: positive("DOCODE_EVICT_SETTLED_GRACE_MINUTES", 60) * MINUTE_MS,
    alarmMarginMs: positive("DOCODE_EVICT_ALARM_MARGIN_MINUTES", 60) * MINUTE_MS,
    everyMs: positive("DOCODE_EVICT_EVERY_MINUTES", 60) * MINUTE_MS,
  }
}

/** What the directory says of a thread, for eviction. */
export type ThreadState = {
  /** When it, or the thread at the top of its sub-threads, was settled; null if it is not. */
  readonly settledAt: number | null
  /** The directory shows it in the middle of a turn. */
  readonly working: boolean
}

/** The directory's rows that `threadStates` reads. */
export const THREAD_STATE_SQL = "SELECT id, parent_id, settled_at, status FROM docode_threads"

export type ThreadStateRow = {
  readonly id: string
  readonly parent_id: string | null
  readonly settled_at: number | null
  readonly status: string
}

/**
 * Each thread's state. **Settled** is the directory's own word (`docode_threads.settled_at`:
 * settled by its owner, or by itself, `threads.settleDue`). A sub-thread never settles by
 * itself, and is shown with its parent: it counts as settled when the thread it was started
 * from (at the top) is.
 */
export function threadStates(rows: readonly ThreadStateRow[]): Map<string, ThreadState> {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const settledAt = (row: ThreadStateRow): number | null => {
    const seen = new Set<string>()
    let at: ThreadStateRow | undefined = row
    while (at !== undefined && !seen.has(at.id)) {
      if (at.settled_at !== null) return at.settled_at
      seen.add(at.id)
      at = at.parent_id === null ? undefined : byId.get(at.parent_id)
    }
    return null
  }
  return new Map(
    rows.map((row) => [row.id, { settledAt: settledAt(row), working: row.status === "working" }]),
  )
}

export type ColdCandidate = {
  readonly name: string
  readonly why: "settled" | "idle"
  readonly bytes: number
  readonly usedAt: number
}

/**
 * Which threads are cold, and why each of the others stays. A thread goes when it is
 * **settled** and has been settled and unused for the grace period, or **idle**: not loaded
 * or written for `idleMs`. It stays when the directory has it at work, when it is loaded or a
 * socket follows it, or when its alarm is live or due within the margin. The namespace looks
 * again at each candidate before it evicts it.
 */
export function coldPlan(
  facts: readonly ColdFacts[],
  states: ReadonlyMap<string, ThreadState>,
  settings: EvictionSettings,
  now: number,
): { candidates: ColdCandidate[]; kept: Record<string, number> } {
  const candidates: ColdCandidate[] = []
  const kept: Record<string, number> = {}
  const keep = (reason: string) => (kept[reason] = (kept[reason] ?? 0) + 1)
  for (const fact of facts) {
    const state = states.get(fact.name)
    if (state?.working === true) keep("working")
    else if (fact.loaded) keep("loaded")
    else if (fact.watched) keep("watched")
    else if (fact.live || (fact.alarmAt !== null && fact.alarmAt - now < settings.alarmMarginMs))
      keep("alarm-soon")
    else {
      const unused = now - fact.usedAt
      const settled = state?.settledAt ?? null
      const candidate = (why: ColdCandidate["why"]) =>
        candidates.push({ name: fact.name, why, bytes: fact.bytes, usedAt: fact.usedAt })
      if (
        settled !== null &&
        now - settled >= settings.settledGraceMs &&
        unused >= settings.settledGraceMs
      )
        candidate("settled")
      else if (unused >= settings.idleMs) candidate("idle")
      else keep(settled === null ? "active" : "settled-recently")
    }
  }
  // The largest first: what a sweep cut short has done is most of what there was to do.
  candidates.sort((a, b) => b.bytes - a.bytes)
  return { candidates, kept }
}

/** The line a sweep logs, after `[evict] `. A dry run's counts are of what would go. */
export type EvictReport = {
  readonly evicted: number
  readonly bytes: number
  readonly skipped: number
  /** Why the threads that stayed did, by count. */
  readonly reasons: Record<string, number>
  /** The evicted, by the rule each went under. */
  readonly settled: number
  readonly idle: number
  /** Threads in the replica only, after this sweep. */
  readonly inReplica: number
  readonly ms: number
  readonly dryRun?: true
}

/** What a sweep needs of the threads' namespace (a `NodeActorNamespace`). */
export type ColdNamespace = {
  coldFacts(): ColdFacts[]
  evicted(): readonly unknown[]
  evictToReplica(name: string, options: { alarmMarginMs: number }): Promise<EvictOutcome>
}

/**
 * One sweep: evict every cold thread that can be, one after another, and say what came of it.
 * A thread whose replica could not be shown to hold it stays, and is named in the log with why.
 */
export async function sweepCold(options: {
  readonly threads: ColdNamespace
  readonly states: ReadonlyMap<string, ThreadState>
  readonly settings: EvictionSettings
  readonly now: () => number
  readonly dryRun?: boolean
  readonly log?: (line: string) => void
}): Promise<EvictReport> {
  const began = performance.now()
  const facts = options.threads.coldFacts()
  const { candidates, kept } = coldPlan(facts, options.states, options.settings, options.now())
  const reasons = { ...kept }
  let evicted = 0
  let bytes = 0
  const by = { settled: 0, idle: 0 }
  if (options.dryRun === true) {
    // What would go, by the plan: the namespace's own checks and the replica's are not run.
    for (const candidate of candidates) {
      evicted++
      bytes += candidate.bytes
      by[candidate.why]++
    }
  } else {
    for (const candidate of candidates) {
      // One thread that fails in a way nobody foresaw stays, and the sweep goes on to the next.
      const outcome = await options.threads
        .evictToReplica(candidate.name, { alarmMarginMs: options.settings.alarmMarginMs })
        .catch((error: unknown): EvictOutcome => ({
          evicted: false,
          reason: "error",
          detail: error instanceof Error ? error.message : String(error),
        }))
      if (outcome.evicted) {
        evicted++
        bytes += outcome.bytes
        by[candidate.why]++
        continue
      }
      reasons[outcome.reason] = (reasons[outcome.reason] ?? 0) + 1
      if (outcome.detail !== undefined)
        options.log?.(`[evict] kept ${candidate.name} (${outcome.reason}): ${outcome.detail}`)
    }
  }
  return {
    evicted,
    bytes,
    skipped: facts.length - evicted,
    reasons,
    ...by,
    inReplica: options.threads.evicted().length,
    ms: Math.round(performance.now() - began),
    ...(options.dryRun === true ? { dryRun: true as const } : {}),
  }
}
