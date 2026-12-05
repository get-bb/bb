import {
  type Caller,
  definePlugin,
  deny,
  doc,
  fail,
  type ServerApi,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import { machines } from "../machines/contract.ts";
import { savedAgain } from "../machines/saved.ts";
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
} from "./check.ts";
import {
  type ScheduleCheck,
  type ScheduleOutcome,
  type ScheduleSummary,
  schedules,
} from "./contract.ts";
import {
  formatTime,
  isValidTimezone,
  nextRunAt,
  parseSchedule,
} from "./time.ts";

export const SILENT_MARKER = "[SILENT]";
/** How many active schedules one person may have. Their own: nobody else's fill it. */
export const MAX_ENABLED_SCHEDULES = 20;
const TOO_MANY = `You already have ${MAX_ENABLED_SCHEDULES} active tasks. Pause or remove one first.`;
/** A check that could not be run this many times in a row pauses its schedule. */
export const MAX_CHECK_FAILURES = 5;
const MAX_TITLE_CHARS = 80;
const MAX_PROMPT_CHARS = 8_000;
const MAX_CHECK_CHARS = 2_000;
/** How much of a run's answer is kept on the schedule itself. */
const MAX_KEPT_CHARS = 4_000;
const CHECK_TIMEOUT_MS = 60_000;
/**
 * A run is settled when its thread says it has come to rest. One that has said nothing for this
 * long is looked at anyway, so a lost word cannot leave a schedule running for good.
 */
const STALE_RUN_MS = 10 * 60_000;
/** How long a run without a thread is left to whoever is moving it on: twice a check's time. */
const CLAIM_MS = 2 * CHECK_TIMEOUT_MS;
/** How many threads are remembered as having been runs. */
const MAX_RUNS_KEPT = 500;

/** Entry kind of a scheduled task's report in the thread that asked for it. */
export const REPORTED = "schedules.reported";

type Pending = {
  /** The thread the run happens in. Null until there is one. */
  threadId: string | null;
  firedAt: number;
  /** Its check has been passed, or it has none: the thread is to be made. */
  ready?: boolean;
  /** What its check found, which the run is started with. */
  context?: string;
  /** When someone began moving it on, so that nobody else does so at the same time. */
  claimedAt?: number;
};

type ScheduleRecord = {
  title: string;
  prompt: string;
  schedule: string;
  timezone: string | null;
  enabled: boolean;
  nextRunAt: number | null;
  createdAt: number;
  threadId: string;
  createdBy: string | null;
  pending: Pending | null;
  lastRun: ScheduleSummary["lastRun"];
  runCount: number;
  check?: ScheduleCheck;
  seen?: Seen;
  checkFailures?: number;
  skipCount?: number;
};

/**
 * The schedules, and which threads are runs of one (by thread id, the schedule's
 * id): how a thread that has come to rest is matched to the run it was.
 */
export const SchedulesDoc = doc<{
  schedules: Record<string, ScheduleRecord>;
  runs: Record<string, string>;
}>("schedules.list", () => ({ schedules: {}, runs: {} }));

export function preamble(
  title: string,
  now: number,
  timezone: string | null,
): string {
  return (
    `[You are running the scheduled task "${title}". It is ${formatTime(now, timezone)}. Nobody is present, so you cannot ask questions. ` +
    "Your final reply is delivered to the user automatically; do not try to send it yourself. " +
    `If there is genuinely nothing new to report, reply with exactly "${SILENT_MARKER}" and nothing else to skip the message.]`
  );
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
    running: record.pending !== null,
    lastRun: record.lastRun && { ...record.lastRun },
    runCount: record.runCount,
    check: record.check === undefined ? null : { ...record.check },
    skipCount: record.skipCount ?? 0,
  };
}

const titleOf = (prompt: string) => {
  const line = prompt.trim().split("\n")[0]!.trim();
  return line.length > MAX_TITLE_CHARS
    ? `${line.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`
    : line;
};

const own = <T>(
  record: Record<string, T> | undefined,
  key: string,
): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type CheckInput = { check?: string; computer?: string; wakeOn?: string };

/**
 * The check a schedule is to have, from what was asked for and what it has: undefined where
 * nothing about it was said, null where it was taken away.
 */
export function checkOf(
  input: CheckInput,
  existing: ScheduleCheck | undefined,
): ScheduleCheck | null | undefined {
  if (
    input.check === undefined &&
    input.computer === undefined &&
    input.wakeOn === undefined
  ) {
    return undefined;
  }
  const command =
    input.check === undefined ? existing?.command : input.check.trim();
  if (input.check !== undefined && command === "") return null;
  if (command === undefined) {
    fail(
      "invalid",
      "`computer` and `wake_on` are about a check, and this task has none. Give its command in `check`.",
    );
  }
  if (command.length > MAX_CHECK_CHARS) {
    fail(
      "invalid",
      `A check can be at most ${MAX_CHECK_CHARS} characters. Put a longer one in a script file and run that.`,
    );
  }
  const wake = input.wakeOn ?? existing?.wake ?? "output";
  if (wake !== "output" && wake !== "change")
    fail("invalid", '`wake_on` is "output" or "change".');
  const computer =
    input.computer === undefined
      ? (existing?.computer ?? null)
      : input.computer.trim() || null;
  // Another computer named is found by its name when the check is saved.
  const computerId =
    input.computer === undefined ? existing?.computerId : undefined;
  return {
    command,
    computer,
    ...(computerId === undefined ? {} : { computerId }),
    wake,
  };
}

/** When a schedule that has just fired runs next: null for one that is spent. */
export function afterFiring(
  record: { schedule: string; timezone: string | null },
  now: number,
) {
  try {
    const spec = parseSchedule(
      record.schedule,
      now,
      record.timezone ?? undefined,
    );
    // A one-off is spent by running. Asking when it runs next would read "1m" as a minute
    // from now, and a reminder would come back every minute for ever.
    return spec.kind === "once" ? null : nextRunAt(spec, now);
  } catch {
    // A one-shot whose time has passed no longer parses; it is spent.
    return null;
  }
}

/**
 * The schedules, kept in the server's store, and the firing of due ones.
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
  const list = bb.store!.doc(SchedulesDoc);

  /**
   * Do something as the plugin itself, whoever asked for it, and wait for it: a run's thread is
   * made by the host, not by the person who pressed "run now", and a check finds the same
   * whoever has it run. The actor stays loaded until the work is done.
   */
  const asPlugin = <T>(work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) =>
      bb.background(() => work().then(resolve, reject)),
    );

  const all = async () => (await list.get()).schedules;
  const find = async (id: string) => {
    const record = own(await all(), id);
    if (record === undefined)
      fail("not_found", `There is no schedule "${id}".`);
    return record;
  };
  /**
   * Whether a caller is shown a schedule. Its prompt and what its runs reported are as private as
   * the thread it was made in: a person sees one whose thread they may read, or one they made
   * themselves whose thread is gone. An agent writes what it lists into its thread, so there it
   * is shown its own thread's and those of threads every member reads. The host sees them all.
   */
  const shownTo = async (
    record: ScheduleRecord,
    caller: Caller,
  ): Promise<boolean> => {
    if (caller.role === "system" || caller.thread === record.threadId)
      return true;
    const thread = await bb
      .call(threads.get, { threadId: record.threadId })
      .catch(() => null);
    if (caller.door === "agent" && caller.thread !== null) {
      return thread !== null && !thread.private;
    }
    return (
      thread !== null ||
      (caller.user !== null && record.createdBy === caller.user)
    );
  };
  /** A schedule the caller may see, or a refusal that does not say whether there is one. */
  const reach = async (id: string, caller: Caller) => {
    const record = await find(id);
    if (!(await shownTo(record, caller)))
      fail("not_found", `There is no schedule "${id}".`);
    return record;
  };
  /**
   * A schedule the caller may change, pause, run or remove: one of a thread they created, as
   * the thread's tasks are its creator's like everything in it, or one they made whose thread
   * is gone. The host, and the thread's own agent, may too.
   */
  const control = async (id: string, caller: Caller) => {
    const record = await reach(id, caller);
    if (caller.role === "system" || caller.thread === record.threadId)
      return record;
    const thread = await bb
      .call(threads.get, { threadId: record.threadId })
      .catch(() => null);
    const creator = thread === null ? record.createdBy : thread.ownerId;
    if (caller.user !== null && caller.user === creator) return record;
    const name = (creator === null ? null : await bb.person(creator))?.name;
    return deny(
      name === undefined
        ? "Nobody can change this task."
        : `Only ${name}, who created this thread, can change its tasks.`,
    );
  };
  /**
   * Why a schedule may not run now, or null when it may: it runs in its thread, as that
   * thread's creator, so the thread must be there and its creator still a member here.
   */
  const unable = async (record: ScheduleRecord): Promise<string | null> => {
    const thread = await bb
      .call(threads.get, { threadId: record.threadId })
      .catch(() => null);
    if (thread === null) {
      return "The thread that asked for this task is gone, and a task runs as part of its thread. Make the task again from a thread that is staying.";
    }
    const creator =
      thread.ownerId === null ? null : await bb.person(thread.ownerId);
    if (creator === null || creator.member === false) {
      return `${creator?.name ?? "The person who created its thread"} created the thread that asked for this task and is no longer a member here, so it does not run.`;
    }
    return null;
  };
  /** Pause a schedule that cannot run, with why, in place of the run it was to have. */
  const pauseFor = (id: string, firedAt: number, reason: string) =>
    change(id, (stored) => {
      if (stored.pending?.firedAt !== firedAt) return;
      stored.pending = null;
      stored.enabled = false;
      stored.lastRun = {
        at: firedAt,
        threadId: null,
        outcome: "failed",
        reason: `${reason}\nPaused.`,
      };
    });
  /** Change one schedule, if it is still there. */
  const change = (id: string, edit: (record: ScheduleRecord) => void) =>
    list.update((state) => {
      const record = own(state.schedules, id);
      if (record !== undefined) edit(record);
    });

  /** Mark a run pending and, for a schedule firing on its own, move it to its next time. */
  async function fire(id: string, advance: boolean): Promise<void> {
    const now = bb.now();
    await change(id, (record) => {
      if (advance) {
        record.nextRunAt = afterFiring(record, now);
        if (record.nextRunAt === null) record.enabled = false;
      }
      // A schedule whose previous run is still going skips this occurrence.
      if (record.pending !== null) return;
      record.pending =
        record.check === undefined
          ? { threadId: null, firedAt: now, ready: true }
          : { threadId: null, firedAt: now };
      record.runCount += 1;
    });
  }

  async function fireDue(): Promise<void> {
    const now = bb.now();
    for (const [id, record] of Object.entries(await all())) {
      if (
        record.enabled &&
        record.nextRunAt !== null &&
        record.nextRunAt <= now
      ) {
        await fire(id, true);
      }
    }
  }

  /**
   * A check with its computer saved as everything saved about a computer is: by its id, with
   * the name it has for the thread's creator. Unchanged where it names none or already has one.
   */
  async function saveComputer(
    threadId: string,
    check: ScheduleCheck | null | undefined,
  ) {
    if (
      check == null ||
      check.computer === null ||
      check.computerId !== undefined
    )
      return check;
    const found = await bb.call(machines.find, {
      threadId,
      computer: check.computer,
    });
    return { ...check, computer: found.name, computerId: found.id };
  }

  /** Run a check in the thread that asked, and say what it came to instead of throwing. */
  async function runCheck(
    id: string,
    record: ScheduleRecord,
    check: ScheduleCheck,
  ): Promise<CheckResult> {
    // It runs on the thread's computer, as the thread's creator: only while they may.
    const reason = await unable(record);
    if (reason !== null) return { ok: false, error: reason };
    try {
      let machine: string | undefined;
      if (check.computer !== null) {
        // Found by its id, as the creator may use it now; saved again where that changed.
        const saved = { id: check.computerId, name: check.computer };
        const found = await bb.call(machines.find, {
          threadId: record.threadId,
          computer: saved,
        });
        if (savedAgain(saved, found)) {
          await change(id, (stored) => {
            if (stored.check?.computer !== check.computer) return;
            stored.check.computer = found.name;
            stored.check.computerId = found.id;
          });
        }
        machine = found.name;
      }
      const result = await bb.call(machines.exec, {
        threadId: record.threadId,
        command: check.command,
        timeoutMs: CHECK_TIMEOUT_MS,
        ...(machine === undefined ? {} : { machine }),
      });
      if (result.timedOut) {
        return {
          ok: false,
          error: `It ran for more than ${CHECK_TIMEOUT_MS / 1000} seconds.`,
        };
      }
      if (result.exitCode !== 0) {
        return {
          ok: false,
          error: `It ended with exit code ${result.exitCode}.\n${result.output}`,
        };
      }
      return { ok: true, output: result.output };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  /**
   * Run the check a fired run is waiting on, and then either let the run start with what the
   * check found or let this time go by.
   */
  async function decide(id: string, firedAt: number): Promise<void> {
    const record = own(await all(), id);
    const waiting = (stored: ScheduleRecord) =>
      stored.pending?.firedAt === firedAt &&
      stored.pending.threadId === null &&
      stored.pending.ready !== true;
    if (record === undefined || !waiting(record)) return;
    // Nothing runs, not even its check, as a creator who is gone or for a thread that is.
    const reason = await unable(record);
    if (reason !== null) {
      await pauseFor(id, firedAt, reason);
      return;
    }
    const check = record.check;
    // Its check was taken away while it waited: it runs as a schedule without one does.
    const verdict: Verdict =
      check === undefined
        ? { failed: false, context: "" }
        : await weigh(check, await runCheck(id, record, check), record);
    await change(id, (stored) => {
      if (!waiting(stored)) return;
      // What an old check found says nothing about the one that has taken its place.
      if (check !== undefined && stored.check?.command === check.command) {
        if (verdict.failed)
          stored.checkFailures = (stored.checkFailures ?? 0) + 1;
        else delete stored.checkFailures;
        if (verdict.seen !== undefined) stored.seen = verdict.seen;
      }
      const broken = (stored.checkFailures ?? 0) >= MAX_CHECK_FAILURES;
      // Looking again and again with a check that cannot be run finds nothing, so it stops.
      if (broken) stored.enabled = false;
      if (verdict.context !== null) {
        stored.pending = {
          threadId: null,
          firedAt,
          ready: true,
          ...(stored.pending?.claimedAt === undefined
            ? {}
            : { claimedAt: stored.pending.claimedAt }),
          ...(verdict.context === "" ? {} : { context: verdict.context }),
        };
        return;
      }
      stored.pending = null;
      stored.lastRun = {
        at: firedAt,
        threadId: null,
        outcome: verdict.failed ? "check-failed" : "skipped",
        ...(verdict.failed
          ? {
              reason: `${verdict.reason ?? "The check could not be run."}${broken ? `\nPaused: the check could not be run ${MAX_CHECK_FAILURES} times in a row.` : ""}`,
            }
          : {}),
      };
      stored.skipCount = (stored.skipCount ?? 0) + 1;
    });
  }

  /** Make the thread a run happens in, give it the task and write down which thread it is. */
  async function start(id: string, pending: Pending): Promise<void> {
    const record = own(await all(), id);
    if (record === undefined) return;
    const text = [
      preamble(record.title, pending.firedAt, record.timezone),
      ...(pending.context === undefined ? [] : [pending.context]),
      record.prompt,
    ].join("\n\n");
    const ours = (stored: ScheduleRecord) =>
      stored.pending?.firedAt === pending.firedAt &&
      stored.pending.threadId === null;
    const reason = await unable(record);
    if (reason !== null) {
      await pauseFor(id, pending.firedAt, reason);
      return;
    }
    let runThreadId: string;
    try {
      // Made by the plugin itself, it is a thread of kind `schedule`: nobody writes in it, and
      // the host sends its first message. It is under the thread that asked, whose creator's
      // it is and as whom it runs, and is as private as that thread.
      runThreadId = (
        await bb.call(threads.create, {
          text,
          kind: "schedule",
          parentId: record.threadId,
        })
      ).id;
    } catch (error) {
      const reason = `The run could not be started: ${messageOf(error)}`;
      await change(id, (stored) => {
        if (!ours(stored)) return;
        stored.pending = null;
        stored.lastRun = {
          at: pending.firedAt,
          threadId: null,
          outcome: "failed",
          reason,
        };
      });
      return;
    }
    await list.update((state) => {
      state.runs[runThreadId] = id;
      const known = Object.keys(state.runs);
      for (const old of known.slice(
        0,
        Math.max(0, known.length - MAX_RUNS_KEPT),
      )) {
        delete state.runs[old];
      }
      const stored = own(state.schedules, id);
      if (stored !== undefined && ours(stored)) {
        stored.pending = { threadId: runThreadId, firedAt: pending.firedAt };
      }
    });
    // The thread may have come to rest before it was written down as a run, when its word found
    // nobody to tell. Looked at once now, it is either done or will say so later.
    const now = own(await all(), id);
    if (now?.pending?.threadId === runThreadId) await finish(id, now, false);
  }

  /** Report a run whose thread has come to rest. `stale` is one nothing has been heard of. */
  async function finish(
    id: string,
    record: ScheduleRecord,
    stale: boolean,
  ): Promise<void> {
    const pending = record.pending!;
    const runThreadId = pending.threadId!;
    let outcome: ScheduleOutcome = "failed";
    let text = "";
    let reason: string | undefined;
    try {
      const state = await bb.call(threads.state, { threadId: runThreadId });
      if (state.busy || state.status === "working") return;
      const last = state.messages.findLast(
        (message) => message.role !== "notice",
      );
      if (last?.role !== "assistant" || last.status === "streaming") {
        // At rest before it has answered: it has not begun, unless that was long ago.
        if (!stale) return;
        reason = "The run ended without an answer.";
      } else if (last.status !== "done") {
        reason = last.error ?? "The run was stopped before it answered.";
      } else {
        text = last.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("")
          .trim();
        outcome =
          text === SILENT_MARKER || text === "" ? "silent" : "delivered";
      }
    } catch (error) {
      reason = `The run's thread could not be read: ${messageOf(error)}`;
    }
    if (outcome === "delivered") {
      try {
        await bb.call(schedules.report, {
          threadId: record.threadId,
          scheduleId: id,
          title: record.title,
          text,
          runThreadId,
          firedAt: pending.firedAt,
        });
      } catch (error) {
        // The thread that asked is gone. What was reported stays on the schedule.
        reason = `It could not be reported to the thread that asked: ${messageOf(error)}`;
      }
    }
    await change(id, (stored) => {
      if (stored.pending?.firedAt !== pending.firedAt) return;
      stored.pending = null;
      stored.lastRun = {
        at: pending.firedAt,
        threadId: runThreadId,
        outcome,
        ...(outcome === "delivered"
          ? { text: clip(text, MAX_KEPT_CHARS) }
          : {}),
        ...(reason === undefined ? {} : { reason }),
      };
    });
  }

  /**
   * Move a run that has no thread yet on: run its check, then make its thread. Whoever does so
   * claims it first, so a wake-up that comes while a check is running does not start it twice.
   */
  async function advance(id: string): Promise<void> {
    const now = bb.now();
    let firedAt: number | undefined;
    await change(id, (record) => {
      firedAt = undefined;
      const pending = record.pending;
      if (pending === null || pending.threadId !== null) return;
      if (pending.claimedAt !== undefined && now - pending.claimedAt < CLAIM_MS)
        return;
      pending.claimedAt = now;
      firedAt = pending.firedAt;
    });
    if (firedAt === undefined) return;
    // If this throws, the claim is left to run out before a wake-up tries again: a run that
    // cannot be moved on is then tried every couple of minutes, not as fast as the alarm goes.
    await decide(id, firedAt);
    const pending = own(await all(), id)?.pending;
    if (
      pending?.firedAt === firedAt &&
      pending.threadId === null &&
      pending.ready === true
    ) {
      await start(id, pending);
    }
  }

  /** Move every pending run on. Done at a wake-up, which is what finds a run nobody spoke for. */
  async function settle(): Promise<void> {
    for (const [id, record] of Object.entries(await all())) {
      const pending = record.pending;
      if (pending === null) continue;
      try {
        if (pending.threadId === null) await advance(id);
        else
          await finish(id, record, bb.now() - pending.firedAt > STALE_RUN_MS);
      } catch (error) {
        // Left as it is, to be tried again at the next wake-up.
        bb.log.error("schedules: a run could not be moved on", {
          id,
          error: messageOf(error),
        });
      }
    }
  }

  /** How many active schedules a person made. */
  const enabledCount = (
    state: { schedules: Record<string, ScheduleRecord> },
    person: string | null,
  ) =>
    Object.values(state.schedules).filter(
      (schedule) => schedule.enabled && schedule.createdBy === person,
    ).length;

  /**
   * Tell whom a change to these schedules is about: those who may read the thread each was
   * made in (nobody else hears that a private thread's tasks changed, or that it has any).
   */
  const tellAbout = (threadIds: Iterable<string>) => {
    for (const threadId of new Set(threadIds))
      bb.changed(schedules.list, { threadId });
  };
  /** Do some work on the schedules, and tell about those it changed. */
  const telling = async (work: () => Promise<void>) => {
    const before = new Map(
      Object.entries(await all()).map(([id, record]) => [
        id,
        { threadId: record.threadId, seen: JSON.stringify(record) },
      ]),
    );
    await work();
    const after = await all();
    const touched: string[] = [];
    for (const [id, record] of Object.entries(after)) {
      if (before.get(id)?.seen !== JSON.stringify(record))
        touched.push(record.threadId);
    }
    for (const [id, { threadId }] of before)
      if (own(after, id) === undefined) touched.push(threadId);
    tellAbout(touched);
  };

  bb.implement(schedules.list, async (_input, { caller }) => {
    const shown: ScheduleSummary[] = [];
    for (const [id, record] of Object.entries(await all())) {
      if (await shownTo(record, caller)) shown.push(summarize(id, record));
    }
    return { schedules: shown.sort((a, b) => a.createdAt - b.createdAt) };
  });

  bb.implement(schedules.create, async (input, { caller }) => {
    const now = bb.now();
    // The tool refuses these itself. Here it holds for anything else that asks for a thread.
    // A run is told by its thread's kind; the list of runs speaks for a thread that cannot be read.
    const asker = await bb
      .call(threads.get, { threadId: input.threadId })
      .catch(() => null);
    if (
      asker?.kind === "schedule" ||
      own((await list.get()).runs, input.threadId) !== undefined
    ) {
      fail("conflict", "A scheduled run cannot change schedules.");
    }
    const prompt = input.prompt.trim();
    if (prompt === "")
      fail("invalid", "A prompt is required: what should happen on each run?");
    if (prompt.length > MAX_PROMPT_CHARS) {
      fail(
        "invalid",
        `A prompt can be at most ${MAX_PROMPT_CHARS} characters.`,
      );
    }
    const timezone = input.timezone?.trim() || undefined;
    let next: number | null;
    try {
      next = nextRunAt(parseSchedule(input.schedule, now, timezone), now);
    } catch (error) {
      fail("invalid", messageOf(error));
    }
    const check = await saveComputer(input.threadId, checkOf(input, undefined));
    const id = crypto.randomUUID().slice(0, 8);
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
    };
    await list.update((state) => {
      if (enabledCount(state, record.createdBy) >= MAX_ENABLED_SCHEDULES) {
        fail("conflict", TOO_MANY);
      }
      state.schedules[id] = record;
    });
    tellAbout([record.threadId]);
    return summarize(id, record);
  });

  bb.implement(schedules.update, async ({ id, ...input }, { caller }) => {
    const now = bb.now();
    const reached = await control(id, caller);
    const check = await saveComputer(
      reached.threadId,
      checkOf(input, reached.check),
    );
    await list.update((state) => {
      const record = own(state.schedules, id);
      if (record === undefined)
        fail("not_found", `There is no schedule "${id}".`);
      if (check !== undefined) {
        if (check === null) delete record.check;
        else record.check = check;
        // Another check has nothing to be held against, and has not failed yet.
        delete record.seen;
        delete record.checkFailures;
      }
      if (input.title !== undefined && input.title.trim() !== "") {
        record.title = input.title.trim().slice(0, MAX_TITLE_CHARS);
      }
      if (input.prompt !== undefined && input.prompt.trim() !== "") {
        if (input.prompt.length > MAX_PROMPT_CHARS) {
          fail(
            "invalid",
            `A prompt can be at most ${MAX_PROMPT_CHARS} characters.`,
          );
        }
        record.prompt = input.prompt.trim();
      }
      const zone = input.timezone?.trim() ?? "";
      const moved = zone !== "";
      if (moved) {
        if (!isValidTimezone(zone))
          fail("invalid", `"${zone}" is not an IANA timezone.`);
        record.timezone = zone;
      }
      const retimed =
        input.schedule !== undefined && input.schedule.trim() !== "";
      if (retimed) record.schedule = input.schedule!.trim();
      // Read in another timezone, the same words mean another time.
      const rescheduled = retimed || (moved && record.enabled);
      if (input.enabled !== undefined) {
        if (
          input.enabled &&
          !record.enabled &&
          enabledCount(state, record.createdBy) >= MAX_ENABLED_SCHEDULES
        ) {
          fail("conflict", TOO_MANY);
        }
        record.enabled = input.enabled;
        // Resumed by someone, its check gets another go.
        if (input.enabled) delete record.checkFailures;
      }
      // Resuming or rescheduling starts the clock again from now.
      if (rescheduled || input.enabled === true) {
        try {
          const spec = parseSchedule(
            record.schedule,
            now,
            record.timezone ?? undefined,
          );
          record.nextRunAt = nextRunAt(spec, now);
        } catch (error) {
          fail("invalid", messageOf(error));
        }
        if (record.nextRunAt === null) record.enabled = false;
      }
    });
    tellAbout([reached.threadId]);
    return summarize(id, await find(id));
  });

  bb.implement(schedules.remove, async ({ id }, { caller }) => {
    const removed = await control(id, caller);
    await list.update((state) => void delete state.schedules[id]);
    tellAbout([removed.threadId]);
    return { ok: true };
  });

  bb.implement(schedules.run, async ({ id }, { caller }) => {
    const reached = await control(id, caller);
    if (reached.pending !== null)
      fail("conflict", "That schedule is already running.");
    await fire(id, false);
    // Its check is waited for, so that whoever asked hears at once of a time that was skipped.
    // The run itself is not: it happens in its own thread, which is made by the plugin.
    await asPlugin(() => advance(id));
    tellAbout([reached.threadId]);
    return summarize(id, await find(id));
  });

  bb.implement(schedules.tryCheck, async ({ id }, { caller }) => {
    const record = await control(id, caller);
    const check = record.check;
    if (check === undefined) {
      fail(
        "invalid",
        "That task has no check: you are started every time it runs.",
      );
    }
    // Run as the plugin, as a scheduled run's check is: whoever asks, it finds the same.
    const result = await asPlugin(() => runCheck(id, record, check));
    if (!result.ok) {
      return {
        text: `The check could not be run, which a scheduled run counts as a failure:\n\n${fenced(clip(result.error, MAX_CHECK_OUTPUT_CHARS))}\n\nA check has to end with exit code 0 whether or not it found anything. Fix it with action "update".`,
      };
    }
    const output = result.output.trim();
    const printed =
      output === ""
        ? "The check ran and printed nothing."
        : `The check ran and printed:\n\n${fenced(clip(output, MAX_CHECK_OUTPUT_CHARS))}`;
    if (check.wake === "output") {
      return {
        text: `${printed}\n\n${
          output === ""
            ? "A run now would be skipped, and you would not be started."
            : "A run now would start you, with this in front of the prompt."
        }`,
      };
    }
    const same =
      record.seen !== undefined && record.seen.hash === (await digest(output));
    return {
      text: `${printed}\n\n${
        record.seen === undefined
          ? "No scheduled run has looked yet. The first one only takes note of what it prints; you are started when a later one prints something else."
          : same
            ? "That is what it printed at the last scheduled run, so a run now would be skipped."
            : "That is not what it printed at the last scheduled run, so a run now would start you, with what changed in front of the prompt."
      }`,
    };
  });

  // Any thread coming to rest may be a run's. Whoever brings the word waits for this, so the
  // report is written before the store can be unloaded.
  bb.on(threads.idle, async ({ threadId }) => {
    const id = own((await list.get()).runs, threadId);
    if (id === undefined) return;
    await asPlugin(async () => {
      const record = own(await all(), id);
      if (record?.pending?.threadId !== threadId) return;
      await finish(id, record, false);
      tellAbout([record.threadId]);
    }).catch((error) =>
      bb.log.error("schedules: settling failed", { error: messageOf(error) }),
    );
  });

  // A thread's tasks go with it: the delete waits for this (each thread under it is told of
  // too). Its creator alone is told, as nobody may read the thread any more.
  bb.on(threads.deleted, async ({ threadId }) => {
    const gone: ScheduleRecord[] = [];
    await list.update((state) => {
      for (const [id, record] of Object.entries(state.schedules)) {
        if (record.threadId !== threadId) continue;
        gone.push(record);
        delete state.schedules[id];
      }
    });
    for (const person of new Set(gone.map((record) => record.createdBy))) {
      if (person !== null) bb.changed(schedules.list, { userId: person });
    }
  });

  bb.wake({
    tick: () =>
      asPlugin(() =>
        telling(async () => {
          await fireDue();
          await settle();
        }),
      ),
    // A run waiting on its check or its thread is in flight; one in its thread is that thread's.
    working: async () =>
      Object.values(await all()).some(
        (record) => record.pending?.threadId === null,
      ),
    next: async () => {
      let next: number | null = null;
      for (const record of Object.values(await all())) {
        const pending = record.pending;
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
                : pending.claimedAt + CLAIM_MS;
        if (at !== null && (next === null || at < next)) next = at;
      }
      return next;
    },
  });
}

/** The `schedule` tool, and the writing of a run's report into the thread that asked. */
function threadPart(bb: ServerApi) {
  const thread = bb.thread!;

  bb.implement(
    schedules.report,
    async ({ scheduleId, title, text, runThreadId, firedAt }) => {
      await thread.report({
        kind: REPORTED,
        data: { scheduleId, title, text, runThreadId },
        note: `[Your scheduled task "${title}" ran and reported the following to the user.]\n\n${text}`,
        // A report sent again after a crash lands once.
        key: `schedules:${scheduleId}:${firedAt}`,
      });
      return { ok: true };
    },
  );

  const describe = (schedule: ScheduleSummary) =>
    `${schedule.id}: "${schedule.title}" — ${schedule.schedule}` +
    (schedule.enabled && schedule.nextRunAt !== null
      ? `, next run ${formatTime(schedule.nextRunAt, schedule.timezone)}`
      : ", paused") +
    (schedule.running ? " (running now)" : "") +
    (schedule.check === null
      ? ""
      : `. Checked first on ${placeOf(schedule.check)}, and you are started ${
          schedule.check.wake === "change"
            ? "when what it prints changes"
            : "if it prints anything"
        }: \`${schedule.check.command}\``);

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
      title: Type.Optional(
        Type.String({ description: "A short name for the task" }),
      ),
      timezone: Type.Optional(
        Type.String({
          description:
            "IANA timezone for a cron expression: the user's own. UTC if not given",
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
    }),
    execute: async (args) => {
      const reply = (text: string, isError = false) => ({
        isError,
        output: [{ type: "text" as const, text }],
      });
      try {
        if (args.action !== "list") {
          // A run and a sub-thread both have a parent; which this is is in the thread's kind.
          if ((await thread.info()).parentId !== null) {
            const run = await bb
              .call(threads.get, { threadId: thread.id })
              .then(
                (summary) => summary.kind === "schedule",
                () => false,
              );
            return reply(
              `A ${run ? "scheduled run" : "sub-thread"} cannot change schedules.`,
              true,
            );
          }
        }
        const check = {
          check: args.check,
          wakeOn: args.wake_on,
          computer: args.computer,
        };
        switch (args.action) {
          case "list": {
            const all = (await bb.call(schedules.list, {})).schedules;
            return reply(
              all.length === 0 ? "No schedules." : all.map(describe).join("\n"),
            );
          }
          case "create": {
            if (!args.schedule || !args.prompt) {
              return reply('"create" needs both schedule and prompt.', true);
            }
            const created = await bb.call(schedules.create, {
              threadId: thread.id,
              schedule: args.schedule,
              prompt: args.prompt,
              title: args.title,
              timezone: args.timezone,
              ...check,
            });
            return reply(`Scheduled. ${describe(created)}`);
          }
          case "check":
            if (!args.id) return reply('"check" needs id.', true);
            return reply(
              (await bb.call(schedules.tryCheck, { id: args.id })).text,
            );
          case "remove":
            if (!args.id) return reply('"remove" needs id.', true);
            await bb.call(schedules.remove, { id: args.id });
            return reply(`Removed schedule ${args.id}.`);
          case "run":
            if (!args.id) return reply('"run" needs id.', true);
            await bb.call(schedules.run, { id: args.id });
            return reply(
              `Started a run of schedule ${args.id}. It runs on its own, and what it reports is delivered where the schedule's reports go: do not wait for it.`,
            );
          default: {
            if (!args.id) return reply(`"${args.action}" needs id.`, true);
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
            );
            return reply(`Updated. ${describe(updated)}`);
          }
        }
      } catch (error) {
        // A refusal is something to tell the agent, which can then ask for something else.
        return reply(messageOf(error), true);
      }
    },
  });
  bb.agent.extend({ tools: [tool] });
}

export const schedulesPlugin = definePlugin({
  manifest: {
    id: "schedules",
    name: "Schedules",
    description:
      "Tasks the agent runs later or regularly, each in a thread of its own that reports back to the thread that asked.",
    requires: ["machines"],
  },
  contracts: [schedules],
  server(bb: ServerApi) {
    bb.add(timeline.row, {
      kind: REPORTED,
      render: (data) => {
        const report = data as {
          title: string;
          text: string;
          runThreadId: string;
        };
        return {
          title: report.title,
          detail: "Scheduled task",
          status: "done",
          fields: [
            { label: "Report", value: report.text },
            { label: "Run", value: report.runThreadId },
          ],
        };
      },
    });
    if (bb.realm === "store" && bb.store?.person === null) scheduler(bb);
    if (bb.realm === "thread" && bb.thread !== null) threadPart(bb);
  },
});
