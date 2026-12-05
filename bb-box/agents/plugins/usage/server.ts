import {
  type Audience,
  definePlugin,
  deny,
  doc,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import { GenerationTask, hook } from "@bb-box/agents-plugin/agent";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { modelAccess } from "../model-access/contract.ts";
import {
  type Budget,
  type Left,
  type Limits,
  type ModelDelta,
  MONTHS_KEPT,
  type Summary,
  type Tally,
  THREADS_KEPT,
  usage,
} from "./contract.ts";

/** How long a thread trusts "there is budget left", so that a message is not always a question. */
const FRESH_MS = 5_000;
/** How often a run that is still going says what it has spent so far. */
const REPORT_EVERY_MS = 30_000;
/** How long a thread that owes a report and could not make it waits before it tries again. */
const RETRY_MS = 5_000;
/** How many reports the server remembers the names of, to count one that is sent twice once. */
const SEEN_KEPT = 500;
/** How many models a month keeps by name: far more than are used, and still a bound. */
const MODELS_KEPT = 200;
/** The key of everything that was folded away, and of work nobody asked for. */
const OTHER = "other";
const NOBODY = "";

type Month = {
  /** What ran on sign-ins, by whose. Absent in a month written before there were any. */
  own?: { personal: Tally; workspace: Tally };
  total: Tally;
  /** By person. Work nobody asked for is under the empty key. */
  members: Record<string, Tally>;
  models: Record<string, Tally>;
  /** The most expensive threads. Emptied into `other` when the month is over. */
  threads: Record<string, Tally>;
  other: Tally;
};

/** In the server's store: its limit, and what each month came to. */
export type Book = {
  budget: number | null;
  /**
   * What one round and one thread may cost. Absent in a book that was written before there were
   * such limits, which reads as none set.
   */
  round?: number | null;
  thread?: number | null;
  months: Record<string, Month>;
  seen: string[];
};
const BookDoc = doc<Book>("usage.book", () => ({
  budget: null,
  months: {},
  seen: [],
}));

type Report = { id: string; userId: string | null; models: ModelDelta[] };
/**
 * One per thread: the totals it has told the server about, and the report that is on its way.
 * The report is written down before it is sent and crossed out after, so a thread that is
 * unloaded in between sends the same one again, and the server knows it by its name.
 */
type Ledger = {
  reported: Record<string, Tally>;
  pending: Report | null;
  /**
   * A run began and the server has not been told all of it yet: what a thread that was
   * unloaded before it could report finds on waking.
   */
  owed: boolean;
};
const LedgerDoc = doc<Ledger>("usage.ledger", () => ({
  reported: {},
  pending: null,
  owed: false,
}));

const zero = (): Tally => ({ input: 0, output: 0, cost: 0 });
const add = (into: Tally, more: Tally) => {
  into.input += more.input;
  into.output += more.output;
  into.cost += more.cost;
};
const own = <T>(map: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;
// Read back after it is put in: inside a change, what was assigned is not the part of the
// document that an edit has to be made to.
const slotOf = (map: Record<string, Tally>, key: string): Tally => {
  if (!Object.hasOwn(map, key)) map[key] = zero();
  return map[key]!;
};

/** Sums of many small fractions of a dollar: said to a millionth, not to sixteen digits. */
const dollars = (value: number) => Math.round(value * 1e6) / 1e6;
const shown = (tally: Tally): Tally => ({
  ...tally,
  cost: dollars(tally.cost),
});
const money = (value: number) =>
  Number.isInteger(value)
    ? String(value)
    : value >= 0.01
      ? value.toFixed(2)
      : String(value);

export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

/** What a setting says as an amount of dollars, or null when it says nothing usable. */
function amount(text: string | undefined): number | null {
  if (text === undefined || text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const mostFirst = (a: Tally, b: Tally) =>
  b.cost - a.cost || b.input + b.output - (a.input + a.output);

/** Keep the `kept` most expensive of a map and add the rest to `other`. */
function fold(map: Record<string, Tally>, kept: number, other: Tally) {
  const keys = Object.keys(map);
  if (keys.length <= kept) return;
  keys.sort((a, b) => mostFirst(map[a]!, map[b]!) || a.localeCompare(b));
  for (const key of keys.slice(kept)) {
    add(other, map[key]!);
    delete map[key];
  }
}

/** Count one report. It edits the book and nothing else: it may be run more than once. */
export function count(
  book: Book,
  month: string,
  report: {
    threadId: string | null;
    userId: string | null;
    reportId: string;
    models: ModelDelta[];
  },
) {
  if (book.seen.includes(report.reportId)) return;
  book.seen.push(report.reportId);
  if (book.seen.length > SEEN_KEPT)
    book.seen.splice(0, book.seen.length - SEEN_KEPT);

  if (!Object.hasOwn(book.months, month)) {
    book.months[month] = {
      total: zero(),
      members: {},
      models: {},
      threads: {},
      other: zero(),
    };
  }
  const into = book.months[month]!;
  for (const { model, input, output, cost, paidBy } of report.models) {
    const spent = { input, output, cost };
    if (paidBy === "personal" || paidBy === "workspace") {
      // Not the deployment's money: kept apart, and in no total a limit is held against.
      if (into.own === undefined)
        into.own = { personal: zero(), workspace: zero() };
      add(into.own[paidBy], spent);
      continue;
    }
    add(into.total, spent);
    add(slotOf(into.members, report.userId ?? NOBODY), spent);
    add(slotOf(into.models, model), spent);
    // Spent in no thread: in the totals, and by no thread.
    if (report.threadId !== null)
      add(slotOf(into.threads, report.threadId), spent);
  }
  fold(into.threads, THREADS_KEPT, into.other);
  if (Object.keys(into.models).length > MODELS_KEPT) {
    const rest = zero();
    fold(into.models, MODELS_KEPT - 1, rest);
    add(slotOf(into.models, OTHER), rest);
  }

  // Threads are kept by name for the current month only, and months not for ever.
  const months = Object.keys(book.months).sort();
  for (const key of months) {
    if (key !== month)
      fold(book.months[key]!.threads, 0, book.months[key]!.other);
  }
  for (const key of months.slice(0, Math.max(0, months.length - MONTHS_KEPT))) {
    if (key !== month) delete book.months[key];
  }
}

/**
 * One per thread: what the thread had spent in all when its round began, which is what a round's
 * own spend is counted from. Written down, since a thread is unloaded and woken within a round.
 */
type Round = {
  /** Counts the rounds, so that each can say once that it was stopped. */
  n: number;
  /** Null when no round has been seen to begin: the next look at it begins one. */
  base: number | null;
  /**
   * A round that was stopped for its limit and has not been said to be yet. It is written before
   * the run is stopped and crossed out once the thread says so, so that a thread that is unloaded
   * in between still says it.
   */
  owes: (Stopped & { n: number }) | null;
};
const RoundDoc = doc<Round>("usage.round", () => ({
  n: 0,
  base: null,
  owes: null,
}));
/** How long a run that is being stopped is held where it is, for the stop to reach it. */
const STOP_WAIT_MS = 10_000;

type Stopped = { limit: "round" | "thread"; usd: number };
const stoppedSentence = ({ limit, usd }: Stopped) =>
  limit === "round"
    ? `Stopped: this round reached its limit of $${money(usd)}. Send another message to carry on.`
    : `Stopped: this thread reached its limit of $${money(usd)}. The owner can raise it under Settings.`;
const threadSentence = (usd: number) =>
  `This thread has reached its spend limit of $${money(usd)}. Start a new thread, or the owner can raise the limit under Settings.`;

const sentence = (monthlyUsd: number) =>
  `This workspace has reached its spend limit of $${money(monthlyUsd)} for the month. The owner can raise it under Settings.`;

export const usagePlugin = definePlugin({
  manifest: {
    id: "usage",
    name: "Usage and budgets",
    description:
      "What is spent, by member, model and thread, a monthly limit that stops new work, and limits on what one round and one thread may cost.",
    core: true,
  },
  contracts: [usage],
  // A guard: a message that may not be paid for is refused before anything else is done with it.
  tier: "policy",
  server(bb: TrustedServerApi) {
    bb.add(timeline.row, {
      kind: "usage.limit",
      render(data) {
        const { monthlyUsd } = data as { monthlyUsd: number };
        return {
          title: "Spend limit reached",
          detail: sentence(monthlyUsd),
          status: "error" as const,
        };
      },
    });

    bb.add(timeline.row, {
      kind: "usage.stopped",
      render(data) {
        const stopped = data as Stopped;
        return {
          title:
            stopped.limit === "round"
              ? "Round limit reached"
              : "Thread limit reached",
          detail: stoppedSentence(stopped),
          status: "error" as const,
        };
      },
    });

    // Kept in the server's store alone.
    const store = bb.store;
    if (bb.realm === "store" && store !== null && store.person === null) {
      const book = store.doc(BookDoc);
      // The deployment's limit, where the owner set none.
      const fallback = amount(bb.env?.AGENTS_DEFAULT_BUDGET_USD);

      const budgetOf = (state: Readonly<Book>, month: string): Budget => {
        const monthlyUsd = state.budget ?? fallback;
        const spentUsd = dollars(own(state.months, month)?.total.cost ?? 0);
        return {
          monthlyUsd,
          source:
            state.budget !== null
              ? "workspace"
              : fallback !== null
                ? "default"
                : "none",
          spentUsd,
          remainingUsd:
            monthlyUsd === null
              ? null
              : dollars(Math.max(0, monthlyUsd - spentUsd)),
          reached: monthlyUsd !== null && spentUsd >= monthlyUsd,
        };
      };
      // The deployment's limits for a round and a thread, where the owner set none.
      const roundFallback = amount(bb.env?.AGENTS_DEFAULT_ROUND_USD);
      const threadFallback = amount(bb.env?.AGENTS_DEFAULT_THREAD_USD);
      const from = (set: number | null, otherwise: number | null) =>
        set !== null
          ? ("workspace" as const)
          : otherwise !== null
            ? ("default" as const)
            : "none";
      const limitsOf = (state: Readonly<Book>): Limits => {
        const round = state.round ?? null;
        const thread = state.thread ?? null;
        return {
          perRoundUsd: round ?? roundFallback,
          perRoundSource: from(round, roundFallback),
          perThreadUsd: thread ?? threadFallback,
          perThreadSource: from(thread, threadFallback),
        };
      };
      const left = (state: Readonly<Book>): Left => {
        const month = monthOf(bb.now());
        return {
          month,
          budget: budgetOf(state, month),
          limits: limitsOf(state),
        };
      };
      /**
       * Tell that what was spent, or what may be, changed: everyone, for the server's budget and
       * limits; for a thread's use, the person whose use it is and the owner (nobody else hears
       * when another member's thread is at work).
       */
      const tell = (audience: Audience = {}) => {
        bb.emit(usage.changed, {}, audience);
        bb.changed(usage.summary, audience);
      };

      bb.implement(usage.left, async () => left(await book.get()));

      bb.implement(
        usage.record,
        async ({ threadId, userId, reportId, models }) => {
          const month = monthOf(bb.now());
          await book.update((state) =>
            count(state, month, { threadId, userId, reportId, models }),
          );
          // Use that is nobody's (no thread, or one nobody created) is told of to those who may
          // read its thread, or to everyone.
          tell({
            ...(userId !== null
              ? { userId }
              : threadId !== null
                ? { threadId }
                : {}),
            owners: true,
          });
          return left(await book.get());
        },
      );

      bb.implement(usage.setBudget, async ({ monthlyUsd }, { caller }) => {
        // The operation asks for the owner already. This says why to a member who gets here.
        if (caller.role === "member")
          deny("Only the owner can set the spend limit.");
        await book.update((state) => {
          state.budget = monthlyUsd;
        });
        tell();
        return left(await book.get());
      });

      bb.implement(
        usage.setLimits,
        async ({ perRoundUsd, perThreadUsd }, { caller }) => {
          if (caller.role === "member")
            deny("Only the owner can set the spend limits.");
          await book.update((state) => {
            if (perRoundUsd !== undefined) state.round = perRoundUsd;
            if (perThreadUsd !== undefined) state.thread = perThreadUsd;
          });
          tell();
          return left(await book.get());
        },
      );

      /**
       * What was spent in a month. The owner sees all of it. A member sees what their own
       * threads spent, with the budget and the limits: not another member's, nor by model or by
       * sign-in, which are counted for the server as a whole.
       */
      bb.implement(
        usage.summary,
        async ({ month: asked }, { caller }): Promise<Summary> => {
          const state = await book.get();
          const month = asked ?? monthOf(bb.now());
          const kept = own(state.months, month);
          const everything = caller.role !== "member";
          const me = caller.user;
          const rows = (map: Record<string, Tally> | undefined) =>
            Object.entries(map ?? {})
              .sort(([a, x], [b, y]) => mostFirst(x, y) || a.localeCompare(b))
              .map(([key, tally]) => ({ key, ...shown(tally) }));
          const members = await Promise.all(
            rows(kept?.members)
              .filter(({ key }) => everything || key === me)
              .map(async ({ key, ...tally }) => {
                const userId = key === NOBODY ? null : key;
                // A name is for showing: a person who cannot be looked up is still counted.
                const person =
                  userId === null
                    ? null
                    : await bb.person(userId).catch(() => null);
                return { userId, name: person?.name ?? null, ...tally };
              }),
          );
          // A thread is named, by its id and its title, only where the caller may read it; to a
          // member, only their own. One the owner may not read, or one that is gone, is still
          // counted for them: with the rest, together.
          const titles = new Map<string, string>();
          if (Object.keys(kept?.threads ?? {}).length > 0) {
            for (const archived of [false, true]) {
              const listed = await bb
                .call(threads.list, { scope: "all", archived })
                .catch(() => ({ threads: [] }));
              for (const thread of listed.threads) {
                if (everything || thread.ownerId === me)
                  titles.set(thread.id, thread.title);
              }
            }
          }
          const others = { ...(kept?.other ?? zero()) };
          for (const [threadId, tally] of Object.entries(kept?.threads ?? {})) {
            if (!titles.has(threadId)) add(others, tally);
          }
          const mine = me === null ? undefined : own(kept?.members ?? {}, me);
          return {
            month,
            total: shown((everything ? kept?.total : mine) ?? zero()),
            members,
            models: everything
              ? rows(kept?.models).map(({ key, ...tally }) => ({
                  model: key,
                  ...tally,
                }))
              : [],
            threads: rows(kept?.threads)
              .filter(({ key }) => titles.has(key))
              .map(({ key, ...tally }) => ({
                threadId: key,
                title: titles.get(key) ?? null,
                ...tally,
              })),
            otherThreads: everything ? shown(others) : shown(zero()),
            signIns: {
              personal: shown(
                everything ? (kept?.own?.personal ?? zero()) : zero(),
              ),
              workspace: shown(
                everything ? (kept?.own?.workspace ?? zero()) : zero(),
              ),
            },
            budget: budgetOf(state, month),
            limits: limitsOf(state),
          };
        },
      );
      return;
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const ledger = thread.doc(LedgerDoc);
    // For tests, where the echo model costs nothing: dollars a million tokens, for a model whose
    // own cost is zero.
    const price = amount(bb.env?.AGENTS_TEST_PRICE_PER_MTOK) ?? 0;

    // What the server's store said last. Only "there is budget left" is believed for a while: a
    // refusal is asked about again, so that a raised limit is felt by the next message.
    let known: { at: number; left: Left } | undefined;
    const keep = (left: Left) => {
      known = { at: bb.now(), left };
      return left;
    };
    const ask = async (): Promise<Left> => {
      if (
        known !== undefined &&
        !known.left.budget.reached &&
        bb.now() - known.at < FRESH_MS
      ) {
        return known.left;
      }
      return keep(await bb.call(usage.left, {}));
    };

    /** Who pays for each model `spent` last counted. Worked out again each time it is asked. */
    const paidBy = new Map<string, "personal" | "workspace" | "deployment">();

    /** Everything this thread's session has spent, by model. */
    const spent = async (): Promise<Record<string, Tally> | null> => {
      const harness = await bb.harness();
      if (harness === null) return null;
      const state = await harness.usage(BACKGROUND_CONTEXT);
      const totals: Record<string, Tally> = {};
      const payer = bb.pick(modelAccess.payer);
      paidBy.clear();
      const take = async (key: string, used: (typeof state.models)[string]) => {
        // Whose sign-in the model is asked with now. What a tool spent is the deployment's.
        const by =
          payer === null || key.startsWith("tool/")
            ? { paidBy: "deployment" as const, subscription: false }
            : await payer(key);
        paidBy.set(key, by.paidBy);
        // Cached tokens are tokens in: they are paid for, at their own price.
        const input =
          used.input + (used.cacheRead ?? 0) + (used.cacheWrite ?? 0);
        const output = used.output;
        const cost = used.cost?.total ?? 0;
        add(slotOf(totals, key), {
          input,
          output,
          // A subscription has no price by the token: its tokens are counted, at no cost.
          cost: by.subscription
            ? 0
            : cost > 0
              ? cost
              : ((input + output) * price) / 1_000_000,
        });
      };
      for (const [model, used] of Object.entries(state.models))
        await take(model, used);
      // What a tool spent has no model named: it is still money.
      for (const [tool, used] of Object.entries(state.tools))
        await take(`tool/${tool}`, used);
      return totals;
    };

    /** What the thread has cost in all, in dollars. */
    const costOf = (totals: Record<string, Tally> | null) =>
      Object.entries(totals ?? {}).reduce(
        // The limits are on the deployment's key: what a sign-in paid for is not held to them.
        (sum, [model, tally]) =>
          (paidBy.get(model) ?? "deployment") === "deployment"
            ? sum + tally.cost
            : sum,
        0,
      );

    /** Whether the thread's model is paid for by a sign-in, its owner's or the server's. */
    const paidBySignIn = async () => {
      const payer = bb.pick(modelAccess.payer);
      const { model } = await thread.info();
      if (payer === null || model === undefined) return false;
      return (await payer(model)).paidBy !== "deployment";
    };

    const round = thread.doc(RoundDoc);
    /**
     * Stop the run that is going if its round or its thread has reached its limit. Asked between
     * one request to the model and the next, which is where a run can be left without losing
     * what a tool did.
     */
    const hold = async (signal: AbortSignal | undefined) => {
      const { limits } = await ask();
      if (limits.perRoundUsd === null && limits.perThreadUsd === null) return;
      const total = costOf(await spent());
      const { base, owes } = await round.update((state) => {
        // A round nobody saw begin, as when the limit was set while it ran: it is counted from
        // here, and not charged with everything the thread spent before.
        state.base ??= total;
        return { base: state.base, owes: state.owes !== null };
      });
      // Being stopped already: tools that were still running when the stop came end here too.
      if (owes) return;
      const stopped: Stopped | null =
        limits.perThreadUsd !== null && total >= limits.perThreadUsd
          ? { limit: "thread", usd: limits.perThreadUsd }
          : limits.perRoundUsd !== null && total - base >= limits.perRoundUsd
            ? { limit: "round", usd: limits.perRoundUsd }
            : null;
      if (stopped === null) return;
      await round.update((state) => {
        state.owes = { ...stopped, n: state.n };
      });
      // What the stop button does, so that everything that knows a stopped run knows this one:
      // nothing sets it going again. It is done on the side, since a stop is over when the run
      // is and the run is waiting for this very hook. Then the row: an entry that is written
      // while a run goes waits behind it, and a stop would leave it waiting.
      bb.background(async () => {
        await bb.call(threads.stop, { threadId: thread.id });
        await say();
      });
      // Held here until the stop has reached this run, so that the model is not asked once more
      // in the meantime. Not for ever: a stop that fails must not hang the run.
      if (signal !== undefined && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, STOP_WAIT_MS);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
    };
    /**
     * Say that a round was stopped, to the person and not to the model: a note would give the
     * agent the turn that was taken from it.
     */
    const say = async () => {
      const { owes } = await round.get();
      if (owes === null) return;
      const { n, ...stopped } = owes;
      await thread.report({
        kind: "usage.stopped",
        data: stopped,
        key: `usage.stopped.${n}`,
      });
      await round.update((state) => {
        if (state.owes?.n === n) state.owes = null;
      });
    };

    const deliver = async (report: Report) => {
      keep(
        await bb.call(usage.record, {
          threadId: thread.id,
          userId: report.userId,
          reportId: report.id,
          models: report.models,
        }),
      );
      await ledger.update((state) => {
        if (state.pending?.id === report.id) state.pending = null;
      });
    };

    /** Tell the server's store what was spent since it was last told. */
    const report = async () => {
      // A report that was written down and not crossed out: it may or may not have arrived.
      const waiting = (await ledger.get()).pending;
      if (waiting !== null)
        await deliver({ ...waiting, models: [...waiting.models] });

      const harness = await bb.harness();
      if (harness === null) return;
      // Asked before the totals are read: a run that is over by now has spent all it will.
      const work = await harness.inspect(BACKGROUND_CONTEXT);
      const resting = work.tasks.length === 0 && work.submissions.length === 0;
      const totals = await spent();
      if (totals === null) return;
      const info = await thread.info();
      const next = { id: crypto.randomUUID(), userId: info.createdBy };
      const by = new Map(paidBy);
      const written = await ledger.update((state): Report | null => {
        if (state.pending !== null) return null;
        const models: ModelDelta[] = [];
        for (const [model, total] of Object.entries(totals)) {
          const had = own(state.reported, model) ?? zero();
          const delta = {
            model,
            input: Math.max(0, total.input - had.input),
            output: Math.max(0, total.output - had.output),
            cost: Math.max(0, total.cost - had.cost),
            ...(by.get(model) === undefined || by.get(model) === "deployment"
              ? {}
              : { paidBy: by.get(model) }),
          };
          if (delta.input === 0 && delta.output === 0 && delta.cost === 0)
            continue;
          models.push(delta);
          state.reported[model] = { ...total };
        }
        if (models.length === 0) return null;
        state.pending = { ...next, models };
        // A copy: the draft cannot be read once the change has settled.
        return { ...next, models: models.map((model) => ({ ...model })) };
      });
      if (written !== null) await deliver(written);
      if (resting) {
        await ledger.update((state) => {
          if (state.pending === null) state.owed = false;
        });
      }
    };

    // One at a time: two reports at once would both find the same difference.
    let last: Promise<void> = Promise.resolve();
    let reportedAt = 0;
    const reportSoon = () => {
      reportedAt = bb.now();
      last = last.then(report).catch((error: unknown) => {
        // Not lost: the totals told so far are in the ledger, and the next report makes it up.
        bb.log.warn("Usage could not be reported", { reason: String(error) });
      });
      return last;
    };

    bb.on(threads.active, () =>
      ledger
        .update((state) => {
          state.owed = true;
        })
        .catch((error: unknown) => {
          bb.log.warn("Usage could not be marked as owed", {
            reason: String(error),
          });
        }),
    );
    bb.on(threads.idle, () => reportSoon());
    // A round is over when the thread comes to rest, and what was spent until then is where the
    // next one is counted from, whatever begins it: a message goes through the hook below, and
    // word of a command's end that gives the agent a turn does not.
    bb.on(threads.idle, async () => {
      try {
        const total = costOf(await spent());
        await round.update((state) => {
          state.n += 1;
          state.base = total;
        });
      } catch (error) {
        bb.log.warn("The end of a round could not be written down", {
          reason: String(error),
        });
      }
    });
    // A thread that was unloaded between coming to rest and reporting finds that it owes a
    // report when it is next woken or asked anything, and makes it then. One that works for a
    // long time with no tools to call is woken to report as it goes.
    bb.wake({
      tick: async () => {
        if ((await ledger.get()).owed) await reportSoon();
      },
      next: async () => {
        if (!(await ledger.get()).owed) return null;
        const harness = await bb.harness();
        const work = await harness?.inspect(BACKGROUND_CONTEXT);
        const going =
          work !== undefined && work.tasks.length + work.submissions.length > 0;
        return Math.max(
          bb.now(),
          reportedAt + (going ? REPORT_EVERY_MS : RETRY_MS),
        );
      },
    });

    bb.agent.extend({
      hooks: [
        hook(GenerationTask, {
          // A long run says what it has spent while it goes, so a runaway one is seen in time.
          async afterTools(_assistant, _results, _api, context) {
            if (bb.now() - reportedAt >= REPORT_EVERY_MS) await reportSoon();
            // A limit that cannot be looked at stops nothing: the run is not lost to that.
            await hold(context.abortSignal).catch((error: unknown) =>
              bb.log.warn("The spend limits could not be checked", {
                reason: String(error),
              }),
            );
          },
        }),
      ],
    });

    // New work is refused once the month's limit is reached. A run that is already going is
    // left to end by itself, and what it spends past the limit is counted.
    bb.on(threads.send, async (input, next) => {
      // A stop for a limit that the thread was unloaded before it could say: said now, ahead of
      // the message that follows it.
      if ((await round.get()).owes !== null) {
        await say().catch((error: unknown) =>
          bb.log.warn("A stopped round could not be said", {
            reason: String(error),
          }),
        );
      }
      // A thread that has run since the store was last told has spent since: its own run,
      // and a plugin of its that asked a model and said so to the store itself. "There is
      // budget left" was said before that, so it is not believed. The report is made first,
      // which brings the answer with it, and one that had nothing to say leaves the question to
      // be asked. Without this a message sent as a run ends was taken or refused by whether the
      // report or the message got there first.
      if ((await ledger.get()).owed) {
        const before = known;
        await reportSoon();
        if (known === before) known = undefined;
      }
      const { month, budget, limits } = await ask();
      // The limits are on the deployment's key: a thread its owner's or the server's
      // sign-in pays for is held to none of them.
      if (await paidBySignIn()) return next(input);
      if (budget.reached && budget.monthlyUsd !== null) {
        if (next.origin.door === "system") {
          // Nobody is there to read a refusal, so it is said in the thread: once a month, and
          // not for every report or sub-thread that tries.
          await thread
            .report({
              kind: "usage.limit",
              data: { month, monthlyUsd: budget.monthlyUsd },
              key: `usage.limit.${month}`,
            })
            .catch((error: unknown) =>
              bb.log.warn("The spend limit could not be said", {
                reason: String(error),
              }),
            );
        }
        deny(sentence(budget.monthlyUsd));
      }
      if (limits.perRoundUsd !== null || limits.perThreadUsd !== null) {
        const harness = await bb.harness();
        const work = await harness?.inspect(BACKGROUND_CONTEXT);
        const total = costOf(await spent());
        if (limits.perThreadUsd !== null && total >= limits.perThreadUsd) {
          if (next.origin.door === "system") {
            await thread
              .report({
                kind: "usage.stopped",
                data: { limit: "thread", usd: limits.perThreadUsd },
                key: `usage.stopped.thread.${limits.perThreadUsd}`,
              })
              .catch((error: unknown) =>
                bb.log.warn("The thread's limit could not be said", {
                  reason: String(error),
                }),
              );
          }
          deny(threadSentence(limits.perThreadUsd));
        }
        // A message to a thread at rest begins a round, counted from what was spent until now.
        // One that arrives while a round is going joins it, or a round that sends itself
        // messages (a command's report, a sub-thread's) would never reach its limit.
        if (
          work === undefined ||
          work.tasks.length + work.submissions.length === 0
        ) {
          await round.update((state) => {
            state.n += 1;
            state.base = total;
          });
        }
      }
      return next(input);
    }).failClosed();
  },
});
