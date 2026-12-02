import { contract, op, Type } from "@do-code/plugin"

/** A command that is run first, with no model, to see whether a run has anything to do. */
export type ScheduleCheck = {
  command: string
  /** The machine it runs on, by name. Null: the one the thread that asked is working on. */
  computer: string | null
  /** What starts the agent: the check printing anything, or printing something new. */
  wake: "output" | "change"
}

export type ScheduleOutcome = "delivered" | "silent" | "failed" | "skipped" | "check-failed"

/**
 * The place a schedule reports into: the one its thread is a session on. Its reports arrive in
 * that thread, or with `topLevel` each is a new message of the agent's in the place, with the
 * run's session on it.
 */
export type SchedulePlace = {
  channelId: string
  kind: "channel" | "direct"
  name: string
  private: boolean
  /** The message of the place whose thread the schedule was made in. */
  messageId: string
  topLevel: boolean
}

/** Where reports go: the thread that asked, or a place's top level. */
export type ReportTo = "thread" | "channel"

export type ScheduleSummary = {
  id: string
  title: string
  prompt: string
  schedule: string
  timezone: string | null
  enabled: boolean
  nextRunAt: number | null
  createdAt: number
  /** The thread that asked, which runs report to and checks run in. */
  threadId: string
  /** The person it was asked for, whose sign-in its runs are on. */
  createdBy: string | null
  /** The place it reports into, where it was made in a session on one. */
  place: SchedulePlace | null
  running: boolean
  lastRun: {
    at: number
    /** The thread the run happened in. Null where its check started none. */
    threadId: string | null
    outcome: ScheduleOutcome
    /** What it reported, kept here as well for when the thread that asked is gone. */
    text?: string
    /** Why it failed or could not be checked. */
    reason?: string
  } | null
  runCount: number
  check: ScheduleCheck | null
  /** How many times its check found nothing to do. */
  skipCount: number
}

const Summary = Type.Unsafe<ScheduleSummary>(Type.Object({}, { additionalProperties: true }))
/** Which workspace's schedules, for a call from outside a thread. Absent: the caller's own. */
const workspaceId = Type.Optional(Type.String())
const Id = Type.Object({ id: Type.String(), workspaceId })
const WakeOn = Type.Union([Type.Literal("output"), Type.Literal("change")])

/** What can be said about a schedule's check. An empty `check` takes it away. */
const CheckFields = {
  check: Type.Optional(Type.String()),
  wakeOn: Type.Optional(WakeOn),
  computer: Type.Optional(Type.String()),
}

export const schedules = contract("schedules", {
  list: op({
    scope: "workspace",
    input: Type.Object({ workspaceId }),
    output: Type.Object({ schedules: Type.Array(Summary) }),
    description: "The workspace's schedules, oldest first",
    doors: {
      http: { method: "GET", path: "/schedules" },
      cli: { path: "schedule list", summary: "List schedules" },
    },
  }),
  /** Made by the agent's `schedule` tool, which says which thread is asking. */
  create: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      schedule: Type.String(),
      prompt: Type.String(),
      title: Type.Optional(Type.String()),
      timezone: Type.Optional(Type.String()),
      /** For a session on a place: "channel" posts each report at the place's top level. */
      reportTo: Type.Optional(Type.Union([Type.Literal("thread"), Type.Literal("channel")])),
      ...CheckFields,
    }),
    output: Summary,
    description: "Schedule a task for a thread",
  }),
  update: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({
      id: Type.String(),
      workspaceId,
      title: Type.Optional(Type.String()),
      prompt: Type.Optional(Type.String()),
      schedule: Type.Optional(Type.String()),
      timezone: Type.Optional(Type.String()),
      enabled: Type.Optional(Type.Boolean()),
      ...CheckFields,
    }),
    output: Summary,
    description: "Change a schedule, pause it or resume it",
    doors: { http: { method: "PATCH", path: "/schedules/:id" } },
  }),
  remove: op({
    scope: "workspace",
    kind: "write",
    input: Id,
    output: Type.Object({ ok: Type.Boolean() }),
    description: "Remove a schedule",
    doors: { http: { method: "DELETE", path: "/schedules/:id" } },
  }),
  run: op({
    scope: "workspace",
    kind: "write",
    input: Id,
    output: Summary,
    description: "Run a schedule now, without changing when it next runs on its own",
    doors: { http: { method: "POST", path: "/schedules/:id/run" } },
  }),
  tryCheck: op({
    scope: "workspace",
    kind: "write",
    input: Id,
    output: Type.Object({ text: Type.String() }),
    description: "Run a schedule's check now and say what a run would have done with it",
    doors: { http: { method: "POST", path: "/schedules/:id/check" } },
  }),
  /** A run's answer, written into the thread that asked. Made by the scheduler only. */
  report: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      scheduleId: Type.String(),
      title: Type.String(),
      text: Type.String(),
      runThreadId: Type.String(),
      firedAt: Type.Number(),
      /** How the place is named, where the thread that asked is a session on one. */
      place: Type.Optional(Type.String()),
    }),
    output: Type.Object({ ok: Type.Boolean() }),
  }),
})
