import { contract, op, Type } from "@bb-box/agents-plugin";
import type { JobStatus, JobSummary } from "@bb-box/agents-protocol";

const JobShape = Type.Unsafe<JobSummary>(Type.Any());

/** What a `commands.ended` row is given to show: how a command left running came to its end. */
export type CommandEnded = {
  /** What the agent calls it, such as `b3`. */
  id: string;
  /** The name of the machine it ran on. */
  machine: string;
  command: string;
  status: JobStatus;
  exitCode?: number;
  /** How long it ran. */
  ms: number;
  /** The last of what it printed. */
  output: string;
};

/**
 * Background commands: the commands a thread's agent left running with `bash`, for people and
 * the app. The agent's own way to them is the `background` tool.
 */
export const commands = contract("commands", {
  list: op({
    scope: "thread",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ jobs: Type.Array(JobShape) }),
    description:
      "The commands a thread left running in the background, oldest first: the running ones and those lately over",
    doors: { http: { method: "GET", path: "/commands/:threadId" } },
  }),
  /**
   * What a command has printed from `from` bytes on, for a person reading along. Without
   * `from`, the end of it. What the agent has seen of it is left as it was.
   */
  output: op({
    scope: "thread",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      jobId: Type.String(),
      from: Type.Optional(Type.Number({ minimum: 0 })),
    }),
    output: Type.Object({
      output: Type.String(),
      /** Where to read from next time. */
      next: Type.Number(),
      status: Type.Unsafe<JobStatus>(Type.String()),
    }),
    description:
      "What a background command has printed, from an offset or the end of it",
    doors: {
      http: { method: "GET", path: "/commands/:threadId/:jobId/output" },
    },
  }),
  /**
   * Start a command in the background for another plugin, as `bash` does with
   * `run_in_background`: it is on the thread's list, and when it ends the thread is sent word
   * and the agent is given a turn. For work a tool sets going and should not be waited for,
   * such as a worktree's setup. `outcome` says which of three things happened: it is `running`,
   * with the `job` it is; it `ended` while it was watched for failing at once, and no word will
   * follow, so `exitCode` and `output` are all there is of it; or the machine is one that
   * cannot keep a command going (`unsupported`), and nothing was run.
   */
  start: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      /** The machine's name. */
      machine: Type.String(),
      cwd: Type.String(),
      command: Type.String({ minLength: 1 }),
      /** What the command is, to finish "This was …" when the agent is told it ended. */
      about: Type.Optional(Type.String()),
      /** How long it may run. Default: as long as one `bash` starts in the background. */
      lifeMs: Type.Optional(Type.Number({ minimum: 1 })),
    }),
    output: Type.Object({
      outcome: Type.Union([
        Type.Literal("running"),
        Type.Literal("ended"),
        Type.Literal("unsupported"),
      ]),
      job: Type.Optional(JobShape),
      exitCode: Type.Optional(Type.Number()),
      output: Type.Optional(Type.String()),
    }),
    description: "Start a command in the background of a thread, for a plugin",
  }),
  /**
   * Commands of the thread that ended, by their folders on the machine: what a machine's link
   * says when its daemon saw them end. The thread looks at them now, and sends word as it would
   * have at its next look. Only the deployment calls it.
   */
  ended: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      jobs: Type.Array(Type.String(), { maxItems: 1000 }),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Look now at commands a machine says have ended",
  }),
  /** Stop a running command. The thread is sent word of it and the agent is not given a turn. */
  stop: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({ threadId: Type.String(), jobId: Type.String() }),
    output: JobShape,
    description: "Stop a background command and everything it started",
    doors: {
      http: { method: "POST", path: "/commands/:threadId/:jobId/stop" },
    },
  }),
});
