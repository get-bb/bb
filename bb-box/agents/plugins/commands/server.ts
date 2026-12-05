import {
  definePlugin,
  doc,
  fail,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import {
  defineTool,
  section,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
  Type,
} from "@bb-box/agents-plugin/agent";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import {
  JOB_LOG_CAP_BYTES,
  jobOutcome,
  type JobStatus,
  type JobSummary,
  spanOf,
} from "@bb-box/agents-protocol";
import {
  JobConnectionLost,
  type JobFollowed,
  type JobState,
  JobsUnsupported,
  type SandboxJobs,
  shellJobs,
} from "@bb-box/agents-sandbox";
import type { Context } from "@earendil-works/chord/context";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { machines } from "../machines/contract.ts";
import { savedAgain } from "../machines/saved.ts";
import { MachineEnv, type MachineTarget } from "../machines/env.ts";
import {
  capText,
  cutToFile,
  cutUnkept,
  OUTPUT_CAP_CHARS,
  OutputCap,
  TAIL_CHARS,
} from "../machines/output-cap.ts";
import { CallStopped, stopIfAborted } from "../machines/stopping.ts";
import { resources } from "../resources/contract.ts";
import { type CommandEnded, commands } from "./contract.ts";

/** How long a command is waited for before it is left to run in the background. */
export const FOREGROUND_MS = 60_000;
/** How long a command that was asked to run in the background is watched for failing at once. */
const STARTING_MS = 1_000;
/** How long a background command may run when the agent does not say, and the most it may ask. */
export const DEFAULT_JOB_LIFE_MS = 60 * 60_000;
export const MAX_JOB_LIFE_MS = 24 * 60 * 60_000;
/** The longest a command is waited for when the agent says how long, as it was before jobs. */
const MAX_WAIT_MS = 600_000;
/**
 * What a `bash` call cut by a restart of the server says where its command did not run as a job
 * its machine kept: it ran as the call, and may have partly run. pi-durable's own words for it.
 */
const INTERRUPTED =
  "Tool bash was interrupted by a restart and may have partially run";
/** How many background commands of one thread can be running at once. */
export const MAX_RUNNING_JOBS = 8;
/** The most the agent may ask `output` to wait for a command to end. */
const MAX_OUTPUT_WAIT_SECONDS = 60;
/**
 * A command waited for that printed no more than this leaves no log behind: the agent was sent
 * all of it. Past the cap it is sent the start and the end, and the log is where the rest is.
 */
const REMOVE_UNDER = {
  bytes: OUTPUT_CAP_CHARS,
  lines: Number.MAX_SAFE_INTEGER,
};
/**
 * What the harness keeps of a call's streamed output: only ever more than is sent, so that the
 * cap (`output-cap.ts`) is the one place output is cut, and by characters alone.
 */
const STREAM_LIMITS = { retain: "tail", maxLines: 1_000_000 } as const;
/** How much of the end of its output the agent is sent when a command ends. */
const REPORT_BYTES = 16 * 1024;

/** The end of what a command printed, as much as the agent is sent of an output's end. */
const lastOf = (text: string): string => {
  if (text.length <= TAIL_CHARS) return text;
  const end = text.slice(-TAIL_CHARS);
  const line = end.indexOf("\n");
  return line !== -1 && line < TAIL_CHARS / 4 ? end.slice(line + 1) : end;
};
/**
 * How long a command waited for is followed in one call to its machine, before the wait goes on
 * without a call open: where the machine says when it ends, the wait is for that word alone, so
 * that neither the thread nor the machine's link holds a request open while the command runs.
 */
export const FOLLOW_FIRST_MS = 5_000;
/**
 * How often a command waited for whose end the machine will say is looked at all the same,
 * in case the word was lost on the way.
 */
const WAITED_CHECK_MS = 30_000;
/**
 * How often a command left running whose end the machine will say is looked at all the same.
 * Its end is pushed, so this is only for word that was lost (a link that could not reach the
 * thread, a daemon whose outbox overflowed); the thread is not woken for it any sooner.
 */
export const PUSHED_LOOK_MS = 10 * 60_000;
/** A command is looked at on every wake-up at first, and this often once it has run a while. */
const SETTLED_AFTER_MS = 10 * 60_000;
const SETTLED_EVERY_MS = 60_000;
/**
 * And this often once it has run an hour: a server left running, say. The thread's actor is
 * woken for each look and may be unloaded between two, which takes a while with nothing asked
 * of it; looked at every minute it never was.
 */
const LONG_AFTER_MS = 60 * 60_000;
const LONG_EVERY_MS = 5 * 60_000;
/**
 * How soon a running command is looked at again, by how long it has run: a short one should
 * not seem to take longer than it did. It is when the thread asks to be woken.
 */
export const lookAgainMs = (age: number) =>
  age < 2 * 60_000
    ? 5_000
    : age < SETTLED_AFTER_MS
      ? 15_000
      : age < LONG_AFTER_MS
        ? SETTLED_EVERY_MS
        : LONG_EVERY_MS;
/** A command that is over is forgotten after this long. Its folder goes at the same age. */
const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000;
/** One follow of a job may wait this long; a longer wait is made of several. */
const FOLLOW_STEP_MS = 570_000;
/** When a stopped call's command is told to end: at once, and again if it has not by then. */
const STOP_AGAIN_AFTER_MS = [0, 250, 1_000];
/** Past its time limit by this much with no word of how it ended, a command is given up on. */
const OVERDUE_MS = 10 * 60_000;

/** Entry kind of word that a background command ended, in the thread that started it. */
export const ENDED = "commands.ended";

/**
 * What the agent is told to set it going when a command ends, after how it ended. Not shown in
 * the thread. The host wraps it in `<meta>`.
 */
const NUDGE =
  "A command you left running in the background has ended, above. The user has not seen that: carry on with what it was for, or tell them what matters about it in your own words. You do not need to wait for commands that are still running.";

export type JobRecord = {
  /** The machine it runs on, which it is found by (`machines.target`). */
  machineId: string;
  /** What that machine is called, for showing: as it was when last reached. */
  machine: string;
  command: string;
  /** What its folder on the machine is named. */
  folder: string;
  log: string;
  status: JobStatus;
  startedAt: number;
  /** How long it may run. */
  lifeMs: number;
  endedAt?: number;
  exitCode?: number;
  /** How many bytes of its log the agent has been shown. */
  seen: number;
  /** Why it ended, where the status alone does not say. */
  reason?: "output" | "machine";
  /** Its entry in the thread's list of resources, once it has one. */
  resourceId?: string;
  /** What it is, when a plugin started it and not the agent: said when the agent is told it ended. */
  about?: string;
  /** What the agent said it does, in a few words: what people are shown of it while it runs. */
  description?: string;
  /** Its machine says when it ends, so it is looked at seldom (`PUSHED_LOOK_MS`). */
  pushed?: boolean;
};

type JobsState = { jobs: Record<string, JobRecord>; next: number };

/** The commands the agent left running in the background, by the id it calls each. */
export const JobsDoc = doc<JobsState>("commands.jobs", () => ({
  jobs: {},
  next: 1,
}));

/** A problem the caller should be told about, as opposed to a bug. */
class JobError extends Error {
  readonly code: "not_found" | "conflict" | "unavailable";
  constructor(code: JobError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const failed = (text: string) => ({
  isError: true,
  output: [{ type: "text" as const, text }],
});

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const statusOf = (state: JobState): JobStatus =>
  state.state === "running"
    ? "running"
    : state.state === "lost"
      ? "lost"
      : state.timedOut
        ? "timed_out"
        : state.exitCode === 0
          ? "done"
          : "failed";

/**
 * When a command ended. It is looked at now and then, so the time it was found over is later
 * than the time it was: where its machine says how long it ran, that is what counts.
 */
const endOf = (job: JobRecord, state: JobState, now: number): number =>
  state.state === "exited" && state.ranMs !== undefined
    ? Math.min(now, job.startedAt + state.ranMs)
    : now;

/** How a command ended, as the agent is told it. */
function ending(job: JobRecord, now: number): string {
  const span = spanOf((job.endedAt ?? now) - job.startedAt);
  switch (job.status) {
    case "running":
      return `is still running, ${span} so far`;
    case "done":
      return `finished with exit code 0 after ${span}`;
    case "failed":
      return job.reason === "output"
        ? `was stopped after ${span} because it had printed more than ${JOB_LOG_CAP_BYTES / (1024 * 1024)} MB`
        : `ended with exit code ${job.exitCode ?? "unknown"} after ${span}`;
    case "timed_out":
      return `was stopped after ${span}, at its time limit of ${spanOf(job.lifeMs)}`;
    case "stopped":
      return `was stopped after ${span}`;
    case "lost":
      return job.reason === "machine"
        ? `was lost after ${span}: the machine is no longer one you can use`
        : `was lost after ${span}: the machine stopped or restarted before it ended`;
  }
}

/** What the list of resources says of a command. */
const resourceState = (job: JobRecord) => ({
  status: job.status,
  startedAt: job.startedAt,
  ...(job.endedAt === undefined ? {} : { endedAt: job.endedAt }),
  ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }),
});

const summaryOf = (
  threadId: string,
  id: string,
  job: JobRecord,
): JobSummary => ({
  id,
  // A thread is one conversation: the chat a command was started in is the thread.
  chatId: threadId,
  computer: job.machine,
  command: job.command,
  status: job.status,
  startedAt: job.startedAt,
  ...(job.endedAt === undefined ? {} : { endedAt: job.endedAt }),
  ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }),
  log: job.log,
});

const millis = (value: string | undefined, otherwise: number): number => {
  const given =
    value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(given) && given > 0 ? given : otherwise;
};

/**
 * Write what a command printed to a file on the machine it ran on, for one that left none of its
 * own: one run without a log, that printed more than the cap and less than pi-durable's own
 * `bash` spills. Undefined where it cannot be written, or the output is no longer all there.
 */
async function spill(
  api: ToolExecutionApi,
  context: Context,
): Promise<{ file: string } | undefined> {
  const env = api.env;
  const retained = api.retainedOutput();
  if (env === undefined || retained.truncated) return undefined;
  try {
    const made = await env.createTempFile(
      { prefix: "output-", suffix: ".log" },
      context,
    );
    if (!made.ok) return undefined;
    const written = await env.writeFile(made.value, retained.text, context);
    return written.ok ? { file: made.value } : undefined;
  } catch {
    return undefined;
  }
}

/** What a thread's copy of the plugin can do with the thread's commands. */
type Jobs = {
  stop(id: string, by: "user" | "agent"): Promise<JobRecord>;
  find(id: string): Promise<JobRecord | undefined>;
};

/**
 * Commands that run in the background: the `bash` tool that starts them, the tool the agent
 * looks in on them with, and telling the agent when one ends.
 *
 * On a machine that can keep a command going by itself, every command is a job (see
 * `SandboxJobs`), and a call to `bash` is a wait for one. A command still running when the wait
 * ends is not stopped: it is written down in the thread and the call returns. From then on the
 * thread's wake-ups look at it, which also keeps its machine from being stopped for idleness,
 * and when it ends the thread is sent word and the agent is given a turn. Each step is keyed or
 * repeatable, so a crash can delay that word but not lose it or send it twice.
 */
export const commandsPlugin = definePlugin({
  manifest: {
    id: "commands",
    name: "Background commands",
    description:
      "Commands the agent leaves running in the background, and word in the thread when one ends.",
    core: true,
    requires: ["machines", "resources"],
  },
  contracts: [commands],
  server(bb: TrustedServerApi) {
    /** Set in a thread. The slots below are filled everywhere and work where there is one. */
    let jobs: Jobs | null = null;

    bb.add(timeline.row, {
      kind: ENDED,
      render: (data) => {
        const ended = data as CommandEnded;
        return {
          title: ended.command.split("\n")[0]!.slice(0, 120),
          detail: `${jobOutcome(ended)} on ${ended.machine}`,
          status:
            ended.status === "done" || ended.status === "stopped"
              ? "done"
              : "error",
          fields: [
            { label: "Command", value: ended.command },
            { label: "Machine", value: ended.machine },
            ...(ended.exitCode === undefined
              ? []
              : [{ label: "Exit code", value: String(ended.exitCode) }]),
            ...(ended.output === ""
              ? []
              : [{ label: "Output", value: ended.output }]),
          ],
        };
      },
    });

    const jobIdOf = (resource: { data: unknown }): string | undefined => {
      const id = (resource.data as { jobId?: unknown } | null)?.jobId;
      return typeof id === "string" ? id : undefined;
    };
    bb.add(resources.kind, {
      kind: "command",
      label: "Background command",
      actions: [{ id: "stop", label: "Stop" }],
      act: async (resource, action) => {
        const id = jobIdOf(resource);
        if (action !== "stop" || id === undefined || jobs === null) return;
        try {
          await jobs.stop(id, "user");
        } catch (error) {
          if (error instanceof JobError) return error.message;
          throw error;
        }
        return `Stopped ${id}.`;
      },
      derive: async (resource) => {
        const id = jobIdOf(resource);
        const job = id === undefined ? undefined : await jobs?.find(id);
        return job === undefined ? undefined : resourceState(job);
      },
      // A thread that is archived leaves nothing running behind it.
      cleanup: async (resource) => {
        const id = jobIdOf(resource);
        if (id === undefined || jobs === null) return;
        if ((await jobs.find(id))?.status === "running")
          await jobs.stop(id, "agent");
      },
    });

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    const store = thread.doc(JobsDoc);
    const foregroundMs = millis(bb.env?.AGENTS_FOREGROUND_MS, FOREGROUND_MS);
    /** For tests: how long a command waited for is followed in one call. */
    const followFirstMs = millis(
      bb.env?.AGENTS_FOLLOW_FIRST_MS,
      FOLLOW_FIRST_MS,
    );
    /** For tests: look at running commands this often, whatever their age. */
    const lookMs = millis(bb.env?.AGENTS_COMMANDS_LOOK_MS, 0);
    const plain = createBashTool();
    const onError = (error: unknown) =>
      bb.log.error("Looking in on background commands failed", {
        error: String(error),
      });

    let ticking: Promise<void> = Promise.resolve();
    /** When each running job was last looked at. */
    const looked = new Map<string, number>();
    /** The next look that is not a wake-up's, while there is one to come. */
    let again: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    // Stop looking. What is running runs on, and is found again by whoever opens the thread.
    bb.onDispose(() => {
      closed = true;
      clearTimeout(again);
      again = undefined;
    });

    /**
     * Look again soon, without waiting for a wake-up. The wake-ups are what a restart leaves; a
     * timer is gone with the process, and this only makes word of an ending come sooner.
     */
    const soon = (_age: number): void => {
      if (again !== undefined || closed) return;
      // Only where a test asks to look more often than the wake-ups do. Otherwise the wake-up
      // (`next` below) looks at the same pace, and a timer would only keep the thread's actor
      // loaded for as long as a server is left running in the background, doing nothing.
      if (lookMs <= 0) return;
      const timer = setTimeout(() => {
        again = undefined;
        if (!closed) void tick();
      }, lookMs);
      // Nothing should be kept alive only to look at a command.
      (timer as { unref?: () => void }).unref?.();
      again = timer;
    };

    /**
     * What keeps commands going on a machine, or undefined where nothing can. A computer
     * somebody connected keeps them itself; a machine with real programs is given the means.
     */
    const runnerOf = (target: MachineTarget): SandboxJobs | undefined => {
      const kept = target.sandbox.jobs?.(threadId);
      if (kept !== undefined) return kept;
      return target.machine.realPrograms
        ? shellJobs(target.sandbox, threadId)
        : undefined;
    };

    /**
     * End the command of a call that was stopped. A machine told to stop a command it is still
     * starting may take no notice (a daemon from before it waited for the start does not), and
     * the command would then run on with nobody waiting for it: so the machine is told again
     * until it says the command has ended, a few times in the second or two that follow.
     */
    const endStopped = async (runner: SandboxJobs, folder: string) => {
      for (const pause of STOP_AGAIN_AFTER_MS) {
        if (pause > 0)
          await new Promise((resolve) => setTimeout(resolve, pause));
        await runner.stop(folder).catch(() => {});
        const stands = await runner.check([folder]).then(
          (found) => found[folder]?.state,
          () => undefined,
        );
        if (stands === "exited") return;
      }
    };

    /**
     * A job's machine, ready to work on, or why it cannot be worked on: found by its id, as
     * everything saved about a computer is, and its name saved again where it changed.
     */
    const machineOf = async (
      job: JobRecord,
    ): Promise<MachineTarget | string> => {
      const resolve = bb.pick(machines.target);
      if (resolve === null)
        return `"${job.machine}" cannot be reached from here.`;
      const saved = { id: job.machineId, name: job.machine };
      const target = await resolve(saved);
      if (typeof target === "string") return target;
      if (savedAgain(saved, target.machine)) {
        await store.update((stored) => {
          for (const one of Object.values(stored.jobs)) {
            if (one.machineId === target.machine.id)
              one.machine = target.machine.name;
          }
        });
      }
      return target;
    };

    const all = async (): Promise<Record<string, JobRecord>> =>
      (await store.get()).jobs;
    const running = async () =>
      Object.values(await all()).filter((job) => job.status === "running");

    const find = async (id: string): Promise<JobRecord> => {
      const job = own(await all(), id.trim());
      if (job === undefined) {
        throw new JobError(
          "not_found",
          `There is no background command "${id}". "list" shows the ones there are.`,
        );
      }
      return job;
    };

    /** Where a job runs, or a job error saying why it cannot be reached. */
    const reach = async (job: JobRecord): Promise<SandboxJobs> => {
      const target = await machineOf(job);
      if (typeof target === "string") throw new JobError("unavailable", target);
      const runner = runnerOf(target);
      if (runner === undefined) {
        throw new JobError(
          "unavailable",
          `"${job.machine}" cannot run commands in the background.`,
        );
      }
      return runner;
    };

    /** Say on the thread's list of resources how a command stands. It is only a display. */
    const show = async (job: JobRecord | undefined): Promise<void> => {
      if (job?.resourceId === undefined) return;
      await bb
        .call(resources.update, {
          threadId,
          resourceId: job.resourceId,
          state: resourceState(job),
        })
        .catch(onError);
    };

    /** Write down how a job stands and how much of it the agent has seen. No word is sent. */
    const settle = async (
      id: string,
      state: JobState,
      seen: number | undefined,
      reason?: JobRecord["reason"],
    ): Promise<JobRecord | undefined> => {
      const now = bb.now();
      let ended = false;
      const after = await store.update((stored) => {
        const job = own(stored.jobs, id);
        if (job === undefined) return undefined;
        if (seen !== undefined) job.seen = Math.max(job.seen, seen);
        ended = job.status === "running" && state.state !== "running";
        if (ended) {
          job.status = statusOf(state);
          job.endedAt = endOf(job, state, now);
          if (state.state === "exited") job.exitCode = state.exitCode;
          if (reason !== undefined) job.reason = reason;
        }
        return { ...job };
      });
      if (ended) await show(after);
      return after;
    };

    /**
     * Write word of a command's end into the thread, and give the agent a turn if `turn` says
     * so. It is keyed by the job, so repeating it does nothing new.
     */
    const deliver = async (
      id: string,
      job: JobRecord,
      output: string,
      turn: boolean,
    ): Promise<void> => {
      const now = bb.now();
      const said = output.trim();
      const told = `[Your background command ${id} on "${job.machine}" ${ending(job, now)}.\nCommand: ${job.command}\n${
        job.about === undefined ? "" : `This was ${job.about}.\n`
      }${
        job.status === "lost"
          ? `Whatever it printed before that is in ${job.log}, if the machine still has it.]`
          : said === ""
            ? "It printed nothing.]"
            : `The last of what it printed is below. All of it: ${job.log}]\n\n${lastOf(said)}`
      }`;
      const data: CommandEnded = {
        id,
        machine: job.machine,
        command: job.command,
        status: job.status,
        ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }),
        ms: (job.endedAt ?? now) - job.startedAt,
        output: said,
      };
      await thread.report({
        kind: ENDED,
        data,
        // The row is for people. The note is all the agent sees of it, so it says how the
        // command ended before it says what to do about that.
        ...(turn ? { note: `${told}\n\n${NUDGE}` } : {}),
        // Keyed by when it started as well: ids start over if the thread's record of jobs is lost.
        key: `commands:${id}:${job.startedAt}`,
      });
    };

    /**
     * What a command has printed since the agent last looked, waiting up to `waitMs` for it to
     * end. Looking at one that has ended is how the agent learns of it, so no word is sent after.
     */
    const output = async (
      id: string,
      waitMs: number,
      signal: AbortSignal | undefined,
      onOutput?: (text: string) => void,
    ): Promise<{ job: JobRecord; output: string }> => {
      const job = await find(id);
      const runner = await reach(job);
      // A wait for it to end is for its machine's word where it says when, with no call open.
      const awaited =
        job.status === "running" &&
        (await awaitEnd(runner, job.folder, waitMs, signal));
      const followed = await runner.follow(job.folder, {
        from: job.seen,
        waitMs: job.status === "running" && !awaited ? waitMs : 0,
        ...(signal === undefined ? {} : { signal }),
        ...(onOutput === undefined ? {} : { onOutput }),
      });
      const after = await settle(id.trim(), followed, followed.next);
      return { job: after ?? job, output: followed.output };
    };

    /**
     * What a command has printed from `from` bytes on, for a person reading along. Without
     * `from`, the end of it. What the agent has seen of it is left as it was.
     */
    const read = async (
      id: string,
      from: number | undefined,
    ): Promise<{ output: string; next: number; status: JobStatus }> => {
      const job = await find(id);
      const runner = await reach(job);
      let start = from;
      if (start === undefined) {
        const size = (await runner.check([job.folder]))[job.folder]?.size ?? 0;
        start = Math.max(0, size - REPORT_BYTES);
      }
      const followed = await runner.follow(job.folder, {
        from: start,
        waitMs: 0,
      });
      return {
        output: followed.output,
        next: followed.next,
        status: job.status,
      };
    };

    /**
     * Stop a running command. Stopped by the agent, which then knows, nothing more is said;
     * stopped by a person, the thread is sent word of it and the agent is not given a turn.
     */
    const stop = async (
      given: string,
      by: "user" | "agent",
    ): Promise<JobRecord> => {
      const id = given.trim();
      const job = await find(id);
      if (job.status !== "running")
        throw new JobError("conflict", `${id} is not running.`);
      const runner = await reach(job);
      const now = bb.now();
      const stopped: JobRecord = { ...job, status: "stopped", endedAt: now };
      // Written down before it is told to end: a look at its machine meanwhile (its word that
      // the command ended, a wake-up) would find it exited, killed (143), and send word that it
      // failed (`ended`).
      const claimed = await store.update((stored) => {
        const kept = own(stored.jobs, id);
        if (kept === undefined || kept.status !== "running") return false;
        kept.status = "stopped";
        kept.endedAt = now;
        return true;
      });
      if (!claimed) throw new JobError("conflict", `${id} is not running.`);
      try {
        await runner.stop(job.folder);
      } catch (error) {
        // Not stopped after all: it runs on, and is looked at as before.
        await store.update((stored) => {
          const kept = own(stored.jobs, id);
          if (kept?.status !== "stopped" || kept.endedAt !== now) return;
          kept.status = "running";
          delete kept.endedAt;
        });
        throw error;
      }
      if (by === "user") await deliver(id, stopped, "", false);
      looked.delete(id);
      await show(stopped);
      return stopped;
    };

    jobs = { stop, find: async (id) => own(await all(), id.trim()) };

    // A thread is stopped for good when its creator is no longer a member here (the host does so
    // at their removal): what it left running on a machine is stopped too, where it can reach it.
    bb.on(threads.stop, async (input, next) => {
      const result = await next(input);
      const { createdBy } = await thread.info();
      if (
        createdBy !== null &&
        (await bb.person(createdBy))?.member === false
      ) {
        for (const [id, job] of Object.entries(await all())) {
          if (job.status !== "running") continue;
          await stop(id, "agent").catch(onError);
        }
      }
      return result;
    });

    /** A command has ended: read the last of what it printed, send word, and write it down. */
    const ended = async (
      id: string,
      job: JobRecord,
      state: JobState & { size?: number },
      runner: SandboxJobs | undefined,
      reason: JobRecord["reason"],
    ): Promise<void> => {
      const now = bb.now();
      const size = state.size ?? job.seen;
      let printed = "";
      let earlier = false;
      if (runner !== undefined && size > 0) {
        const from = Math.max(0, size - REPORT_BYTES);
        earlier = from > 0;
        printed = await runner
          .follow(job.folder, { from, waitMs: 0 })
          .then((followed) => followed.output)
          .catch(() => "");
      }
      // Stopped while it was looked at: the stop says how it ended (`stop`).
      if (own(await all(), id)?.status !== "running") {
        looked.delete(id);
        return;
      }
      const why = reason ?? (size >= JOB_LOG_CAP_BYTES ? "output" : undefined);
      const over: JobRecord = {
        ...job,
        status: statusOf(state),
        endedAt: endOf(job, state, now),
        ...(state.state === "exited" ? { exitCode: state.exitCode } : {}),
        ...(why === undefined ? {} : { reason: why }),
      };
      await deliver(
        id,
        over,
        earlier ? printed.replace(/^[^\n]*\n/, "") : printed,
        true,
      );
      await settle(id, state, size, why);
      looked.delete(id);
    };

    /** @param asked Folders of commands to look at now, however lately they were looked at. */
    const look = async (asked?: ReadonlySet<string>): Promise<void> => {
      const now = bb.now();
      const known = await all();
      const stale = Object.entries(known).filter(
        ([, job]) =>
          job.status !== "running" &&
          now - (job.endedAt ?? now) > FORGET_AFTER_MS,
      );
      if (stale.length > 0) {
        await store.update((stored) => {
          for (const [id] of stale) delete stored.jobs[id];
        });
      }
      const due = new Map<string, [string, JobRecord][]>();
      for (const [id, job] of Object.entries(known)) {
        if (job.status !== "running") continue;
        const age = now - job.startedAt;
        const every =
          age > LONG_AFTER_MS
            ? LONG_EVERY_MS
            : age > SETTLED_AFTER_MS
              ? SETTLED_EVERY_MS
              : 0;
        if (
          now - (looked.get(id) ?? 0) < every &&
          asked?.has(job.folder) !== true
        )
          continue;
        due.set(job.machineId, [...(due.get(job.machineId) ?? []), [id, job]]);
      }
      for (const mine of due.values()) {
        let runner: SandboxJobs | undefined;
        let stands: Awaited<ReturnType<SandboxJobs["check"]>> = {};
        let gone = false;
        try {
          const target = await machineOf(mine[0]![1]);
          // It was taken away, or removed: there is nobody to ask how its commands ended.
          if (typeof target === "string") gone = true;
          else {
            runner = runnerOf(target);
            stands =
              (await runner?.check(mine.map(([, job]) => job.folder))) ?? {};
          }
        } catch {
          // A machine that cannot be reached right now is asked again at the next look. A laptop
          // that is asleep is not worth a report each time.
        }
        for (const [id, job] of mine) {
          looked.set(id, now);
          const found = own(stands, job.folder);
          const overdue = now - job.startedAt > job.lifeMs + OVERDUE_MS;
          const state: (JobState & { size?: number }) | undefined = gone
            ? { state: "lost" }
            : (found ?? (overdue ? { state: "lost" } : undefined));
          if (state === undefined || state.state === "running") continue;
          await ended(id, job, state, runner, gone ? "machine" : undefined);
        }
        // Still running, on a machine that may since have learned to say when they end (its
        // daemon updated itself): asked to, so that they need not be looked at this often.
        const unwatched = mine.filter(
          ([, job]) =>
            job.pushed !== true && own(stands, job.folder)?.state === "running",
        );
        if (runner?.watch !== undefined && unwatched.length > 0) {
          await watchJobs(
            runner,
            unwatched.map(([id]) => id),
            unwatched.map(([, job]) => job.folder),
          );
        }
      }
    };

    /** Ask the machine to say when commands end, and write down that it will. */
    const watchJobs = async (
      runner: SandboxJobs,
      ids: readonly string[],
      folders: readonly string[],
    ): Promise<void> => {
      const watching = await (
        runner.watch?.(folders) ?? Promise.resolve(false)
      ).catch(() => false);
      if (!watching) return;
      await store.update((stored) => {
        for (const id of ids) {
          const job = own(stored.jobs, id);
          if (job !== undefined) job.pushed = true;
        }
      });
    };

    /**
     * Commands waited for in this actor whose machine says when they end: what to call when it
     * does, by folder.
     */
    const waiting = new Map<string, Set<() => void>>();

    /**
     * Wait for a command to end, up to `waitMs`, with no call to its machine open meanwhile: its
     * machine says when it ends (`commands.ended`), and it is looked at every
     * `WAITED_CHECK_MS` in case that word is lost. Resolves with whether the machine will say;
     * false at once where it cannot, and the caller follows the command as before.
     */
    const awaitEnd = async (
      runner: SandboxJobs,
      folder: string,
      waitMs: number,
      signal: AbortSignal | undefined,
    ): Promise<boolean> => {
      if (runner.watch === undefined || waitMs <= 0) return false;
      const watching = await runner.watch([folder]).catch(() => false);
      if (!watching) return false;
      await new Promise<void>((resolve) => {
        let settled = false;
        const timers: ReturnType<typeof setTimeout>[] = [];
        const done = () => {
          if (settled) return;
          settled = true;
          for (const timer of timers) clearTimeout(timer);
          clearInterval(checking);
          signal?.removeEventListener("abort", done);
          const set = waiting.get(folder);
          set?.delete(done);
          if (set?.size === 0) waiting.delete(folder);
          resolve();
        };
        const set = waiting.get(folder) ?? new Set();
        set.add(done);
        waiting.set(folder, set);
        timers.push(setTimeout(done, waitMs));
        const checking = setInterval(
          () => {
            void runner.check([folder]).then(
              (found) => {
                if (found[folder]?.state !== "running") done();
              },
              () => {
                // Looked at again at the next check, or the wait ends.
              },
            );
          },
          Math.min(WAITED_CHECK_MS, Math.max(1, waitMs)),
        );
        if (signal?.aborted) done();
        else signal?.addEventListener("abort", done, { once: true });
      });
      return true;
    };

    /**
     * How soon the commands left running want looking at: as their age says (`lookAgainMs`),
     * except those whose machine says when they end, which only want a look now and then.
     */
    const nextLookMs = (still: readonly JobRecord[], now: number): number =>
      Math.min(
        ...still.map((job) =>
          job.pushed === true && lookMs <= 0
            ? PUSHED_LOOK_MS
            : lookAgainMs(now - job.startedAt),
        ),
      );

    /** Look at each running command, and send word of those that have ended. */
    function tick(due?: ReadonlySet<string>): Promise<void> {
      const run = async () => {
        if (closed) return;
        try {
          await look(due);
          const now = bb.now();
          const still = await running();
          if (still.length > 0)
            soon(Math.min(...still.map((job) => now - job.startedAt)));
        } catch (error) {
          onError(error);
        }
      };
      ticking = ticking.then(run, run);
      return ticking;
    }

    bb.wake({
      tick,
      // A running command wants looking in on: the thread is not at rest, and is woken at
      // `next` for the look. The command runs on its machine whether the thread is loaded or not.
      working: async () => (await running()).length > 0,
      next: async () => {
        const still = await running();
        if (still.length === 0) return null;
        const now = bb.now();
        return now + nextLookMs(still, now);
      },
    });

    /**
     * Write a command down as running in the background, and say what it is called. Its machine
     * is asked to say when it ends, where `runner` is given and it can.
     */
    const keep = async (
      input: Omit<JobRecord, "status">,
      runner?: SandboxJobs,
    ): Promise<string> => {
      // Kept already by a call that was cut by a restart before it answered, and run again.
      const kept = Object.entries(await all()).find(
        ([, job]) => job.folder === input.folder,
      );
      if (kept !== undefined) return kept[0];
      const id = await store.update((state) => {
        let id = `b${state.next}`;
        while (Object.hasOwn(state.jobs, id)) id = `b${++state.next}`;
        state.next += 1;
        state.jobs[id] = { ...input, status: "running" };
        return id;
      });
      // On the thread's list, so that people see what is running and can stop it.
      await bb
        .call(resources.track, {
          threadId,
          kind: "command",
          title: input.command.split("\n")[0]!.slice(0, 120) || id,
          detail: input.machine,
          ownership: "owned",
          key: id,
          data: {
            jobId: id,
            machine: input.machine,
            ...(input.description === undefined
              ? {}
              : { description: input.description }),
          },
          state: { status: "running", startedAt: input.startedAt },
        })
        .then((resource) =>
          store.update((state) => {
            const job = own(state.jobs, id);
            if (job !== undefined) job.resourceId = resource.id;
          }),
        )
        .catch(onError);
      if (runner !== undefined) await watchJobs(runner, [id], [input.folder]);
      soon(0);
      return id;
    };

    const bash = defineTool({
      name: "bash",
      description:
        `Execute a bash command in the current working directory. Returns combined stdout and stderr. Output over ${OUTPUT_CAP_CHARS / 1000}k characters is cut to its start and end, and you are told the file that holds all of it. ` +
        `A command still running after ${Math.round(foregroundMs / 1000)} seconds is moved to the background, where it carries on: the call returns what it has printed so far, and you get a message when it ends. ` +
        "Pass `run_in_background` to start it there straight away, for a server or anything likely to take more than a minute. " +
        `Pass \`timeout\` in seconds to wait for it instead, ${MAX_WAIT_MS / 1000} at most, and have it stopped at the end of that; with \`run_in_background\`, \`timeout\` is how long it may run, ${spanOf(DEFAULT_JOB_LIFE_MS)} unless you say and ${spanOf(MAX_JOB_LIFE_MS)} at most.`,
      parameters: Type.Object({
        command: Type.String({ description: "Bash command to execute" }),
        timeout: Type.Optional(
          Type.Number({
            description:
              "Seconds to wait for the command before it is stopped; with run_in_background, seconds it may run",
          }),
        ),
        run_in_background: Type.Optional(
          Type.Boolean({
            description:
              "Start the command and return at once. A message reaches you when it ends.",
          }),
        ),
        description: Type.Optional(
          Type.String({
            description:
              'What the command does, in a few words, such as "Watch the pull request\'s checks". It is what people see of a command while it runs in the background.',
          }),
        ),
      }),
      outputLimits: STREAM_LIMITS,
      // Run again after a restart: it follows the job it began (`runBash`), and runs nothing twice.
      replay: "safe",
      execute: async (args, outer, context) => {
        // What it prints is sent whole up to the cap, and past it only its start and end, with
        // where all of it is: the command's log on its machine, or the file pi-durable's own
        // `bash` spilled it to.
        const cap = new OutputCap();
        const decoder = new TextDecoder();
        let full: { file: string; machine?: string } | undefined;
        let machineName: string | undefined;
        const api: typeof outer = {
          ...outer,
          output: (chunk, skipped) => {
            if (skipped !== undefined)
              cap.skip(skipped.bytes, skipped.newlines);
            cap.push(
              typeof chunk === "string"
                ? chunk
                : decoder.decode(chunk, { stream: true }),
            );
            outer.output(chunk, skipped);
          },
          diagnostic: (diagnostic) => {
            if (diagnostic.code === "full_output") {
              full ??= {
                file: diagnostic.message.replace(/^Full output: /, ""),
              };
              return;
            }
            outer.diagnostic(diagnostic);
          },
        };
        const capped = async (
          result: ToolExecutionResult | ToolPark,
        ): Promise<ToolExecutionResult | ToolPark> => {
          if (
            result.kind !== undefined ||
            !cap.over ||
            result.output !== undefined
          )
            return result;
          full ??= await spill(outer, context);
          const marker =
            full === undefined
              ? cutUnkept
              : cutToFile(full.file, full.machine ?? machineName);
          return {
            ...result,
            output: [{ type: "text" as const, text: cap.capped(marker)! }],
          };
        };
        try {
          return await capped(
            await runBash(args, api, context, {
              found: (where) => {
                full = where;
              },
              machine: (name) => {
                machineName = name;
              },
            }),
          );
        } catch (error) {
          // A command that failed after printing a lot is sent the same start and end.
          if (
            !cap.over ||
            context.abortSignal?.aborted ||
            error instanceof CallStopped
          )
            throw error;
          return capped({
            isError: true,
            diagnostics: [
              {
                severity: "error" as const,
                code: "tool_error",
                message: error instanceof Error ? error.message : String(error),
              },
            ],
          });
        }
      },
    });

    /** The command of one `bash` call, run and waited for. */
    const runBash = async (
      args: {
        command: string;
        timeout?: number;
        run_in_background?: boolean;
        description?: string;
      },
      api: ToolExecutionApi,
      context: Context,
      tell: {
        found: (where: { file: string; machine: string }) => void;
        machine: (name: string) => void;
      },
    ): Promise<ToolExecutionResult | ToolPark> => {
      const { command, timeout, run_in_background: background } = args;
      // One line and not a long one: it is a name for the command, shown beside a button.
      const described =
        args.description?.replace(/\s+/g, " ").trim().slice(0, 120) ||
        undefined;
      if (
        timeout !== undefined &&
        (!Number.isFinite(timeout) || timeout <= 0)
      ) {
        throw new Error("Invalid timeout: must be a finite number of seconds");
      }
      const target = api.env instanceof MachineEnv ? api.env.target : undefined;
      if (target !== undefined) tell.machine(target.machine.name);
      const runner = target === undefined ? undefined : runnerOf(target);
      // The command's job is named, and its start dated, once for the call and stored with it
      // before anything runs. A call cut by a restart of the server is run again (the tool's
      // `replay`), finds that it was begun, and follows the job it began, which its machine kept,
      // instead of running the command a second time.
      const begun = {
        job: crypto.randomUUID().replaceAll("-", "").slice(0, 12),
        at: bb.now(),
      };
      const stored = await api.memo("bash.job", begun, context);
      const resumed = stored.job !== begun.job;
      // As it was before there were jobs: the call is the command. pi-durable's own `bash`
      // also answers with `structuredOutput`, for programs that call it. This tool declares
      // no schema for one, since a command on a machine with jobs has none to give (it may
      // be left running), so that part is dropped: the harness reports a tool that returns
      // it undeclared, and a program is given the output itself, the same on every machine.
      const plainly = async () => {
        const done = await plain.execute(
          { command, ...(timeout === undefined ? {} : { timeout }) },
          api as never,
          context,
        );
        if (done.kind !== undefined) return done;
        const { structuredOutput: _undeclared, ...result } = done;
        return result;
      };
      if (target === undefined || runner === undefined) {
        // A machine that keeps no jobs ran the command as the call, which died with it.
        if (resumed) throw new Error(INTERRUPTED);
        if (background === true) {
          return failed(
            "This machine cannot run commands in the background: it is a lightweight shell that runs one command at a time. Run it without run_in_background.",
          );
        }
        return plainly();
      }
      if (background === true && (await running()).length >= MAX_RUNNING_JOBS) {
        return failed(
          `There are already ${MAX_RUNNING_JOBS} commands running in the background. Stop one with the background tool, or wait for one to end.`,
        );
      }
      // A command the agent waits for with a timeout is stopped at the end of it, as before.
      const waited = background !== true && timeout !== undefined;
      const lifeMs =
        background === true
          ? Math.min(
              (timeout ?? DEFAULT_JOB_LIFE_MS / 1000) * 1000,
              MAX_JOB_LIFE_MS,
            )
          : waited
            ? Math.min(timeout * 1000, MAX_WAIT_MS)
            : DEFAULT_JOB_LIFE_MS;
      // Long enough past its time limit for the command to be stopped and say so.
      const waitMs =
        background === true
          ? STARTING_MS
          : waited
            ? lifeMs + 8_000
            : foregroundMs;
      const folder = stored.job;
      const startedAt = stored.at;
      // Stopping the call stops the command while the call is what waits for it. A call that
      // was stopped already, while its machine was being made ready, starts none: nothing
      // would be told of a stop that has happened, and the command would run on unseen.
      const signal = context.abortSignal;
      stopIfAborted(signal);
      // Not where the thread is being unloaded, or its server stopped (`closed`): the call is run
      // again where it is loaded next, and follows the command, which runs on meanwhile.
      const abort = () => {
        if (!closed) void endStopped(runner, folder);
      };
      signal?.addEventListener("abort", abort, { once: true });
      let followed: JobFollowed;
      /** How much of what it printed the agent has been given, for a wait made of several. */
      let seen = 0;
      try {
        const options = {
          ...(signal === undefined ? {} : { signal }),
          onOutput: (text: string) => api.output(text),
          removeUnder: REMOVE_UNDER,
        };
        // Followed in one call for a few seconds: most commands end within them.
        const first = Math.min(waitMs, followFirstMs, FOLLOW_STEP_MS);
        // Begun before a restart: followed from its start, as its call reports from scratch.
        followed = resumed
          ? await runner
              .follow(folder, { ...options, from: 0, waitMs: first })
              .catch((error) => {
                if (
                  error instanceof CallStopped ||
                  error instanceof JobsUnsupported
                )
                  throw error;
                if (signal?.aborted) throw error;
                // Its machine is not back. The job is not stopped, nor run again: it is kept as a
                // background command, whose end is found once the machine is back (below).
                throw new JobConnectionLost(
                  error instanceof Error ? error.message : String(error),
                );
              })
          : await runner.start(
              { id: folder, command, cwd: target.cwd, lifeMs },
              { ...options, waitMs: first },
            );
        // Everything it prints is in its log, which is kept when there is more than is sent.
        tell.found({ file: runner.log(folder), machine: target.machine.name });
        let left = waitMs - (bb.now() - startedAt);
        if (followed.state === "running" && left > 0) {
          seen = followed.next;
          // Then, where its machine says when it ends, waited for with no call open: the
          // machine's link is free meanwhile, and so is the thread but for this wait.
          if (await awaitEnd(runner, folder, left, signal)) {
            if (!signal?.aborted) {
              try {
                followed = await runner.follow(folder, {
                  ...options,
                  from: followed.next,
                  waitMs: 0,
                });
              } catch (error) {
                if (error instanceof CallStopped || signal?.aborted)
                  throw error;
                // The machine cannot be reached now. It keeps its commands, so this one may
                // be running there still: kept and looked for again, never stopped (below).
                throw new JobConnectionLost(
                  error instanceof Error ? error.message : String(error),
                );
              }
            }
            left = 0;
          }
        }
        // Elsewhere followed as before: a wait longer than one call to the machine may last is
        // made of several.
        for (
          ;
          followed.state === "running" && left > 0;
          left -= FOLLOW_STEP_MS
        ) {
          seen = followed.next;
          followed = await runner.follow(folder, {
            ...options,
            from: followed.next,
            waitMs: Math.min(left, FOLLOW_STEP_MS),
          });
        }
      } catch (error) {
        if (error instanceof JobsUnsupported) {
          if (resumed) throw new Error(INTERRUPTED);
          if (background !== true) return plainly();
          return failed(
            `"${target.machine.name}" cannot run commands in the background yet. ${error.message} Until then, run it without run_in_background, with a timeout long enough for it.`,
          );
        }
        // Stopped before the machine had heard of the command: there is none to end.
        if (error instanceof CallStopped) throw error;
        // Cut by the thread being unloaded: the command runs on, and the call is run again.
        if (closed) throw error;
        if (error instanceof JobConnectionLost && !signal?.aborted) {
          // The machine went away while the command ran and did not come back in time. It
          // keeps its commands, so this one may well still be running there, or have ended
          // unseen: it is neither stopped nor run again, but kept as a background command,
          // whose end is found and sent once the machine is back.
          const log = runner.log(folder);
          const id = await keep(
            {
              machineId: target.machine.id,
              machine: target.machine.name,
              command,
              folder,
              log,
              startedAt,
              lifeMs,
              seen,
              ...(described === undefined ? {} : { description: described }),
            },
            runner,
          );
          const name = `"${target.machine.name}"`;
          throw new Error(
            `The connection to ${name} was lost while the command ran, and it has not come back yet. The command may still be running there, so do not run it again: it is kept as background command ${id}, and you will get a message when it ends once ${name} is back. To look at it, use the background tool (output ${id}), or read ${log} on ${name}.`,
          );
        }
        // Whoever made the call is told it failed, so the command is not left running unseen.
        await runner.stop(folder).catch(() => {});
        throw error;
      } finally {
        signal?.removeEventListener("abort", abort);
      }
      if (signal?.aborted) {
        if (!closed) await runner.stop(folder).catch(() => {});
        throw new Error("Command aborted");
      }
      if (followed.state === "running") {
        if (waited) {
          // Its time limit should have stopped it by now. It is not left to run unseen.
          await runner.stop(folder).catch(() => {});
          throw new Error(`Command timed out after ${timeout} seconds`);
        }
        const log = runner.log(folder);
        const id = await keep(
          {
            machineId: target.machine.id,
            machine: target.machine.name,
            command,
            folder,
            log,
            startedAt,
            lifeMs,
            seen: followed.next,
            ...(described === undefined ? {} : { description: described }),
          },
          runner,
        );
        const where = `on "${target.machine.name}"`;
        const rest = `You will get a message when it ends, so do not wait for it or run it again. Everything it prints is written to ${log}.`;
        if (background === true) {
          return {
            output: [
              {
                type: "text" as const,
                text: [
                  `Started in the background as ${id} ${where}. ${rest}`,
                  followed.output.trim() === ""
                    ? ""
                    : `So far it has printed:\n${capText(followed.output, cutToFile(log, target.machine.name))}`,
                ]
                  .filter(Boolean)
                  .join("\n\n"),
              },
            ],
            details: { job: id },
          };
        }
        api.output(
          `\n[Still running after ${spanOf(waitMs)}, so it was moved to the background as ${id} ${where}. What it has printed so far is above. ${rest}]\n`,
        );
        return { details: { job: id } };
      }
      if (followed.state === "lost") {
        throw new Error(
          "The command could not be followed to its end: it did not start, or the machine stopped while it ran",
        );
      }
      if (followed.timedOut) {
        throw new Error(
          waited
            ? `Command timed out after ${timeout} seconds`
            : `Command was stopped at its time limit of ${spanOf(lifeMs)}`,
        );
      }
      if (followed.exitCode !== 0) {
        // As pi-durable's own `bash` answers it: an error result, not a throw, so the call
        // ends as one that ran and the exit code is told apart from a tool that broke.
        return {
          isError: true,
          diagnostics: [
            {
              severity: "error" as const,
              code: "exit_code",
              message: `Command exited with code ${followed.exitCode}`,
            },
          ],
        };
      }
      return {};
    };

    const background = defineTool({
      name: "background",
      description:
        "Look in on the commands you left running in the background with bash. " +
        'action "list" shows them: the ones running, and the ones that ended lately. ' +
        `"output" needs \`id\` and shows what that command has printed since you last looked; with \`wait_seconds\` (${MAX_OUTPUT_WAIT_SECONDS} at most) it first waits that long for the command to end. ` +
        '"stop" needs `id` and stops that command and everything it started. ' +
        "You are sent a message when a command ends, so there is no need to check on one in order to wait for it.",
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal("list"),
          Type.Literal("output"),
          Type.Literal("stop"),
        ]),
        id: Type.Optional(
          Type.String({ description: "A background command's id, such as b3" }),
        ),
        wait_seconds: Type.Optional(
          Type.Number({
            description: "For output: how long to wait for the command to end",
          }),
        ),
      }),
      outputLimits: STREAM_LIMITS,
      execute: async (args, api, context) => {
        const reply = (text: string) => ({
          output: [{ type: "text" as const, text }],
        });
        const now = bb.now();
        try {
          switch (args.action) {
            case "list": {
              const list = Object.entries(await all()).sort(
                ([, a], [, b]) => a.startedAt - b.startedAt,
              );
              return reply(
                list.length === 0
                  ? "No commands are running in the background, and none ended lately."
                  : list
                      .map(
                        ([id, job]) =>
                          `${id} on "${job.machine}": ${ending(job, now)}\n  ${job.command.split("\n")[0]}\n  output: ${job.log}`,
                      )
                      .join("\n"),
              );
            }
            case "output": {
              if (!args.id) return failed('"output" needs id.');
              const wait = Math.max(
                0,
                Math.min(args.wait_seconds ?? 0, MAX_OUTPUT_WAIT_SECONDS),
              );
              // Sent whole up to the cap, and past it its start and end, with where its log is.
              const cap = new OutputCap();
              const { job, output: printed } = await output(
                args.id,
                Number.isFinite(wait) ? wait * 1000 : 0,
                context.abortSignal,
                (text) => {
                  cap.push(text);
                  api.output(text);
                },
              );
              const status = `${printed === "" ? "[Nothing new was printed.]" : ""}\n[${args.id.trim()} ${ending(job, bb.now())}.]\n`;
              const capped = cap.capped(cutToFile(job.log, job.machine));
              if (capped !== undefined) return reply(`${capped}${status}`);
              api.output(status);
              return {};
            }
            case "stop": {
              if (!args.id) return failed('"stop" needs id.');
              const stopped = await stop(args.id, "agent");
              return reply(
                `Stopped ${args.id.trim()}. What it printed is in ${stopped.log}.`,
              );
            }
          }
        } catch (error) {
          if (error instanceof JobError) return failed(error.message);
          throw error;
        }
      },
    });

    bb.agent.extend({
      tools: [
        bash as unknown as ToolRegistration,
        background as unknown as ToolRegistration,
      ],
      sections: [
        section(
          "background",
          () =>
            `A command that takes long does not have to hold you up. Pass \`run_in_background\` to \`bash\` for a server, a watcher, or a build, install or test run likely to take more than a minute: the call returns at once, and when the command ends you get a message and a turn. A command you did not start that way and that is still running after ${Math.round(foregroundMs / 1000)} seconds is moved to the background by itself. Either way, do not sleep, poll or run it again while you wait: carry on with other work, or say what you started and end your turn. The \`background\` tool lists these commands, shows what one has printed and stops one; stop what is no longer needed. A lightweight shell has no background to run things in, and \`bash\` says so there.`,
        ),
      ],
    });

    /** For people: a problem with what was asked is an answer, and anything else is a bug. */
    const asked = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        if (error instanceof JobError) fail(error.code, error.message);
        throw error;
      }
    };

    bb.implement(commands.list, async () => ({
      jobs: Object.entries(await all())
        .sort(([, a], [, b]) => a.startedAt - b.startedAt)
        .map(([id, job]) => summaryOf(threadId, id, job)),
    }));
    bb.implement(commands.output, ({ jobId, from }) =>
      asked(() => read(jobId, from)),
    );
    bb.implement(commands.start, ({ machine, cwd, command, about, lifeMs }) =>
      asked(async () => {
        const resolve = bb.pick(machines.target);
        const target =
          resolve === null
            ? `"${machine}" cannot be reached from here.`
            : await resolve(machine);
        if (typeof target === "string")
          throw new JobError("unavailable", target);
        const runner = runnerOf(target);
        if (runner === undefined) return { outcome: "unsupported" as const };
        if ((await running()).length >= MAX_RUNNING_JOBS) {
          throw new JobError(
            "conflict",
            `There are already ${MAX_RUNNING_JOBS} commands running in the background.`,
          );
        }
        const life = Math.min(lifeMs ?? DEFAULT_JOB_LIFE_MS, MAX_JOB_LIFE_MS);
        const folder = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
        const startedAt = bb.now();
        let followed: JobFollowed;
        try {
          // Watched as long as one `bash` starts there, so a command that fails at once (a
          // program that is not there) is an answer to the caller and not a message later.
          followed = await runner.start(
            { id: folder, command, cwd, lifeMs: life },
            { waitMs: STARTING_MS },
          );
        } catch (error) {
          if (error instanceof JobsUnsupported)
            return { outcome: "unsupported" as const };
          // Stopped before the machine had heard of the command: there is none to end.
          if (error instanceof CallStopped) throw error;
          // Whoever made the call is told it failed, so the command is not left running unseen.
          await runner.stop(folder).catch(() => {});
          throw error;
        }
        if (followed.state === "lost") {
          throw new JobError(
            "unavailable",
            `The command could not be started on "${machine}".`,
          );
        }
        if (followed.state === "exited") {
          return {
            outcome: "ended" as const,
            // A time limit is not an exit code, and must not read as success.
            exitCode:
              followed.timedOut && followed.exitCode === 0
                ? 124
                : followed.exitCode,
            output: followed.output,
          };
        }
        const id = await keep(
          {
            machineId: target.machine.id,
            machine: target.machine.name,
            command,
            folder,
            log: runner.log(folder),
            startedAt,
            lifeMs: life,
            seen: followed.next,
            ...(about === undefined ? {} : { about }),
          },
          runner,
        );
        return {
          outcome: "running" as const,
          job: summaryOf(threadId, id, await find(id)),
        };
      }),
    );
    bb.implement(commands.ended, async ({ jobs: folders }) => {
      const now = new Set<string>();
      for (const folder of folders) {
        const waiters = waiting.get(folder);
        // A call waiting for it reads how it ended itself; a look would send word of it twice.
        if (waiters !== undefined) for (const done of [...waiters]) done();
        else now.add(folder);
      }
      if (now.size > 0) await tick(now);
      return { ok: true as const };
    });
    bb.implement(commands.stop, ({ jobId }) =>
      asked(async () =>
        summaryOf(threadId, jobId.trim(), await stop(jobId, "user")),
      ),
    );
  },
});
