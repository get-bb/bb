import { contract, event, op, type Static, Type } from "@bb-box/agents-plugin";

/** How many threads a month keeps by name. The rest are folded into "other", cheapest first. */
export const THREADS_KEPT = 50;
/** How many months the server keeps. Older ones are dropped, oldest first. */
export const MONTHS_KEPT = 36;

/**
 * What was spent: tokens in (cached ones included, since they are paid for too), tokens out, and
 * US dollars.
 */
const tally = {
  input: Type.Number(),
  output: Type.Number(),
  cost: Type.Number(),
};
export const TallyShape = Type.Object(tally);
export type Tally = Static<typeof TallyShape>;

/** One model's share of a report: what a thread spent on it since it last reported. */
export const ModelDeltaShape = Type.Object({
  /** `provider/model`, or `tool/<name>` for what a tool spent with no model named. */
  model: Type.String({ minLength: 1, maxLength: 300 }),
  input: Type.Number({ minimum: 0 }),
  output: Type.Number({ minimum: 0 }),
  cost: Type.Number({ minimum: 0 }),
  /**
   * Whose sign-in paid: a person's own, the server's, or the deployment's key. Absent is
   * the deployment. Only what the deployment paid counts against a spend limit.
   */
  paidBy: Type.Optional(
    Type.Union([
      Type.Literal("personal"),
      Type.Literal("workspace"),
      Type.Literal("deployment"),
    ]),
  ),
});
export type ModelDelta = Static<typeof ModelDeltaShape>;

/** The limit that holds on the server, where it comes from, and how the month stands against it. */
export const BudgetShape = Type.Object({
  /** US dollars a calendar month (UTC). Null is no limit. */
  monthlyUsd: Type.Union([Type.Number(), Type.Null()]),
  /** `workspace`: set for this server. `default`: the deployment's. `none`: no limit. */
  source: Type.Union([
    Type.Literal("workspace"),
    Type.Literal("default"),
    Type.Literal("none"),
  ]),
  spentUsd: Type.Number(),
  /** Never below zero. Null when there is no limit. */
  remainingUsd: Type.Union([Type.Number(), Type.Null()]),
  /** The month's spend has reached the limit: new work is refused. */
  reached: Type.Boolean(),
});
export type Budget = Static<typeof BudgetShape>;

const dollarsOrNone = Type.Union([Type.Number(), Type.Null()]);
const source = Type.Union([
  Type.Literal("workspace"),
  Type.Literal("default"),
  Type.Literal("none"),
]);

/**
 * What one piece of work may cost, where the month's budget says what all of it may. A round is
 * the work one message sets off, until the thread comes to rest. Null is no limit.
 */
export const LimitsShape = Type.Object({
  /** US dollars one round may cost. Reaching it stops the round. */
  perRoundUsd: dollarsOrNone,
  perRoundSource: source,
  /** US dollars a thread may cost in all. Reaching it stops the round and refuses new messages. */
  perThreadUsd: dollarsOrNone,
  perThreadSource: source,
});
export type Limits = Static<typeof LimitsShape>;

const Left = Type.Object({
  /** The month it is about, `YYYY-MM` (UTC). */
  month: Type.String(),
  budget: BudgetShape,
  limits: LimitsShape,
});
export type Left = Static<typeof Left>;

export const SummaryShape = Type.Object({
  month: Type.String(),
  total: TallyShape,
  /** Most spent first. `userId` is null for work nobody asked for: a schedule's, for example. */
  members: Type.Array(
    Type.Object({
      userId: Type.Union([Type.String(), Type.Null()]),
      name: Type.Union([Type.String(), Type.Null()]),
      ...tally,
    }),
  ),
  models: Type.Array(Type.Object({ model: Type.String(), ...tally })),
  /**
   * The month's most expensive threads that the caller may read. Kept for the current month
   * only. One they may not read, or one that is gone, is counted in `otherThreads`.
   */
  threads: Type.Array(
    Type.Object({
      threadId: Type.String(),
      /** Its title. */
      title: Type.Union([Type.String(), Type.Null()]),
      ...tally,
    }),
  ),
  /** Every thread that is not in `threads`, together: the cheaper ones, and those not the caller's to read. */
  otherThreads: TallyShape,
  /**
   * What ran on sign-ins and not on the deployment's key: people's own, and the server's.
   * It is in none of the totals above and counts against no limit. A subscription has no price
   * by the token, so its use is counted in tokens and its cost is 0; a key's cost is what the
   * provider's prices come to, paid by whoever's key it is.
   */
  signIns: Type.Object({ personal: TallyShape, workspace: TallyShape }),
  budget: BudgetShape,
  limits: LimitsShape,
});
export type Summary = Static<typeof SummaryShape>;

export const usage = contract("usage", {
  summary: op({
    scope: "store",
    audit: false,
    input: Type.Object({
      /** `YYYY-MM` (UTC). Absent, the current month. */
      month: Type.Optional(
        Type.String({ pattern: "^\\d{4}-(0[1-9]|1[0-2])$" }),
      ),
    }),
    output: SummaryShape,
    description:
      "What was spent in a month: in all, by member, by model and by thread, and the budget",
    doors: { http: { method: "GET", path: "/usage" } },
  }),
  /** The cheap question a thread asks before it takes a message. */
  left: op({
    scope: "store",
    audit: false,
    input: Type.Object({}),
    output: Left,
    description: "Whether there is budget left this month",
  }),
  setBudget: op({
    scope: "store",
    kind: "write",
    allow: "owner",
    input: Type.Object({
      monthlyUsd: Type.Union([
        Type.Number({ minimum: 0, maximum: 1_000_000_000 }),
        Type.Null(),
      ]),
    }),
    output: Left,
    description:
      "Set the spend limit for a calendar month, in US dollars. Null is no limit",
    doors: { http: { method: "PUT", path: "/usage/budget" } },
  }),
  setLimits: op({
    scope: "store",
    kind: "write",
    allow: "owner",
    input: Type.Object({
      // One that is left out stays as it is, so that either can be set by itself.
      perRoundUsd: Type.Optional(
        Type.Union([
          Type.Number({ minimum: 0, maximum: 1_000_000_000 }),
          Type.Null(),
        ]),
      ),
      perThreadUsd: Type.Optional(
        Type.Union([
          Type.Number({ minimum: 0, maximum: 1_000_000_000 }),
          Type.Null(),
        ]),
      ),
    }),
    output: Left,
    description:
      "Set what one round and one thread may cost, in US dollars. Null is no limit of its own; one left out is not changed",
    doors: { http: { method: "PUT", path: "/usage/limits" } },
  }),
  /** A thread's word of what it spent since it last said. Answers with how the budget now stands. */
  record: op({
    scope: "store",
    kind: "write",
    internal: true,
    // One for every run of every thread: the spend itself is the record.
    audit: false,
    input: Type.Object({
      /** Null: spent in no thread, as a plugin does for itself. */
      threadId: Type.Union([Type.String(), Type.Null()]),
      /** Who it is spent for: the person the thread answers, else whoever started it. */
      userId: Type.Union([Type.String(), Type.Null()]),
      /** Names this report, so that one sent twice is counted once. */
      reportId: Type.String({ minLength: 1, maxLength: 100 }),
      models: Type.Array(ModelDeltaShape, { maxItems: 200 }),
    }),
    output: Left,
    description: "Count what a thread spent",
  }),
  /** The totals or the budget changed, so whatever shows them can read them again. */
  changed: event(Type.Object({})),
});
