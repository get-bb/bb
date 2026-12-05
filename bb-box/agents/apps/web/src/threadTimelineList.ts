// agents: the list a thread's timeline draws, made from its own state (DESIGN.md, "Translating a
// thread"): its rows (threadTimeline.ts) in order, without the ones it does not show, and for a
// long thread its latest rows only, with what came before them paged in as the reader scrolls up:
// first the rows of what the state holds (`windowStart`), then the pages of its past
// (`Threads.loadPast`), each page's rows made as a thread of only those messages, numbered below
// the thread's own (`pastPageItems`).
import { threadRunsOf, type ThreadRuns } from "@bb-box/agents-client/runs";
import { hasPast, type ThreadPast } from "@bb-box/agents-client/thread";
import type {
  ChatMessage,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import type { AnsweredRequest } from "@bb-box/agents-client/page/aliases";
import { ORDINAL_STEP, PAST_ORDINALS } from "./threadTimeline";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@bb-box/agents-shared/types";

import { createMessageItems, type OwnItems } from "./threadTimeline";

type Row = OrchestrationV2ProjectedTurnItem;
type Item = OrchestrationV2TurnItem;

/** How many shown rows a long thread opens with, and each page before them holds, at least… */
export const WINDOW_ITEMS = 50;
/** …unless they weigh this much (as JSON) first. */
export const WINDOW_BYTES = 200_000;
/** How many more rows a window takes to begin with a message of the person's, a turn whole. */
const WINDOW_TO_TURN = 25;

/** The thread's own rows and the runs whose queued message never reached it (`cancelledRuns`). */
export type OwnRows = {
  readonly own: OwnItems;
  readonly cancelled: ReadonlySet<string>;
};

const cancelledOf = new WeakMap<ThreadRuns, ReadonlySet<string>>();
/** The runs of messages that left the queue undelivered: their messages are no rows of the chat. */
export function cancelledRuns(runs: ThreadRuns): ReadonlySet<string> {
  let cancelled = cancelledOf.get(runs);
  if (cancelled === undefined) {
    cancelled = new Set(
      runs.runs
        .filter((run) => run.status === "cancelled")
        .map((run) => run.id),
    );
    cancelledOf.set(runs, cancelled);
  }
  return cancelled;
}

/**
 * Whether the timeline shows a row: all of them but a queued message whose run was cancelled (it
 * never reached the thread).
 */
const shown = (item: Item, cancelled: ReadonlySet<string>): boolean =>
  !(
    item.type === "user_message" &&
    item.inputIntent === "queued_turn" &&
    item.runId !== null &&
    cancelled.has(item.runId)
  );

/** The shown rows of a place, in order. */
function shownAt(
  { own, cancelled }: OwnRows,
  place: number,
): ReadonlyArray<Item> {
  const items = own.at(place);
  if (cancelled.size === 0 || items.every((item) => shown(item, cancelled)))
    return items;
  return items.filter((item) => shown(item, cancelled));
}

/**
 * What a row weighs, as its JSON: without the answers a question this person answered says
 * (those are added after).
 */
function weightOf(item: Item): number {
  if (item.type !== "user_input_request" || item.questionAnswer === undefined)
    return JSON.stringify(item).length;
  const { questionAnswer: _answers, ...rest } = item;
  return JSON.stringify(rest).length;
}

/**
 * The ordinal a window of the thread's shown rows begins at, the latest of them below `below`:
 * `WINDOW_ITEMS` of them or `WINDOW_BYTES`, reaching back to the person's message that began
 * their turn where that is a few rows further. Undefined where every one below fits: there is
 * nothing before the window. Only the rows it looks at are made.
 */
export function windowStart(
  rows: OwnRows,
  below = Number.POSITIVE_INFINITY,
): number | undefined {
  // The shown rows from the latest back, made a place at a time as they are asked for.
  const back: Item[] = [];
  let place = rows.own.places;
  const row = (index: number): Item | undefined => {
    while (back.length <= index && place > 0) {
      place -= 1;
      const items = shownAt(rows, place);
      for (let at = items.length - 1; at >= 0; at -= 1) back.push(items[at]!);
    }
    return back[index];
  };
  let index = 0;
  while (row(index) !== undefined && row(index)!.ordinal >= below) index += 1;
  let taken = 0;
  let bytes = 0;
  for (; ; index += 1) {
    const item = row(index);
    if (item === undefined) return undefined;
    taken += 1;
    bytes += weightOf(item);
    if (taken >= WINDOW_ITEMS || bytes >= WINDOW_BYTES) break;
  }
  if (row(index + 1) === undefined) return undefined;
  // A few more to the start of the turn, so that the window does not begin within an answer.
  for (
    let turn = index;
    turn <= index + WINDOW_TO_TURN && row(turn) !== undefined;
    turn += 1
  ) {
    if (row(turn)!.type !== "user_message") continue;
    return row(turn + 1) === undefined ? undefined : row(turn)!.ordinal;
  }
  return row(index)!.ordinal;
}

const NO_ANSWERS: ReadonlyMap<string, AnsweredRequest> = new Map();
const sameId = (id: string) => id;

/**
 * Each page of a thread's past as the rows it shows, oldest first: a page's messages made as a
 * thread of only them, at rest and asking nothing, each message a step below the ones given
 * before, so that the last of the latest page is just under the thread's own first
 * (`PAST_ORDINALS`). A page's rows are made once, with the thread as it was then.
 */
export function createPastItems() {
  const made = new WeakMap<readonly ChatMessage[], ReadonlyArray<Item>>();
  let previous: {
    pages: readonly (readonly ChatMessage[])[];
    items: ReadonlyArray<Item>;
  } = {
    pages: [],
    items: [],
  };
  return (
    chat: { threadId: string; createdAt: number; state: ThreadState },
    pages: readonly (readonly ChatMessage[])[],
  ): ReadonlyArray<Item> => {
    if (pages === previous.pages) return previous.items;
    const items: ReadonlyArray<Item>[] = [];
    let served = 0;
    let changed = pages.length !== previous.pages.length;
    for (let index = pages.length - 1; index >= 0; index -= 1) {
      const page = pages[index]!;
      let rows = made.get(page);
      if (rows === undefined) {
        rows = pageItems(chat, page, served);
        made.set(page, rows);
      }
      if (page !== previous.pages[index]) changed = true;
      items.unshift(rows);
      served += page.length;
    }
    previous = { pages, items: changed ? items.flat() : previous.items };
    return previous.items;
  };
}

function pageItems(
  chat: { threadId: string; createdAt: number; state: ThreadState },
  messages: readonly ChatMessage[],
  served: number,
): ReadonlyArray<Item> {
  if (messages.length === 0) return [];
  // A message's rows are numbered from (its place + 1) steps: the oldest here goes this far
  // below the thread's own first.
  const ordinalBase = Math.max(
    0,
    PAST_ORDINALS - (served + messages.length + 1) * ORDINAL_STEP,
  );
  const state: ThreadState = {
    ...chat.state,
    messages: [...messages],
    busy: false,
    queued: [],
    requests: [],
  };
  const runs = threadRunsOf(state, { createdAt: chat.createdAt, idOf: sameId });
  const rows: OwnRows = {
    own: createMessageItems()({
      threadId: chat.threadId,
      createdAt: chat.createdAt,
      state,
      runs,
      idOf: sameId,
      answered: NO_ANSWERS,
      ordinalBase,
    }),
    cancelled: cancelledRuns(runs),
  };
  const items: Item[] = [];
  for (let place = 0; place < rows.own.places; place += 1)
    items.push(...shownAt(rows, place));
  return items;
}

/**
 * The timeline's list: the pages of the past read so far, then the thread's own shown rows from
 * `start` on (all of them where it is undefined). A row whose item and place did not change is
 * kept as it was, and so is the whole list when none did.
 */
export function createTimelineList() {
  const rowOf = new WeakMap<Item, Row>();
  let previous: ReadonlyArray<Row> = [];
  return (
    rows: OwnRows,
    start: number | undefined,
    past: ReadonlyArray<Item>,
  ): ReadonlyArray<Row> => {
    const { own } = rows;
    const items: Item[] = [...past];
    const first =
      start === undefined
        ? 0
        : Math.max(0, Math.floor((start - own.ordinalBase) / ORDINAL_STEP));
    for (let place = first; place < own.places; place += 1) {
      for (const item of shownAt(rows, place))
        if (start === undefined || item.ordinal >= start) items.push(item);
    }
    let same = items.length === previous.length;
    const list = items.map((item, position) => {
      let row = rowOf.get(item);
      if (row?.position !== position) {
        row = {
          position,
          visibility: "local",
          sourceThreadId: item.threadId,
          sourceItemId: item.id,
          item,
        };
        rowOf.set(item, row);
      }
      if (row !== previous[position]) same = false;
      return row;
    });
    if (!same) previous = list;
    return previous;
  };
}

/** What the timeline says of what came before the rows it shows. */
export type ThreadTimelineHistory = {
  /** There is more to page in: rows of the thread's own before its window, or its past. */
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
};
export const NO_TIMELINE_HISTORY: ThreadTimelineHistory = {
  hasMoreHistory: false,
  loading: false,
  error: null,
};

export type ThreadTimeline = {
  readonly rows: ReadonlyArray<Row>;
  readonly history: ThreadTimelineHistory;
  /** It shows the thread's latest rows only: there are rows of its own before them. */
  readonly windowed: boolean;
};
const NO_ROWS: ReadonlyArray<Row> = [];
const NO_TIMELINE: ThreadTimeline = {
  rows: NO_ROWS,
  history: NO_TIMELINE_HISTORY,
  windowed: false,
};

/**
 * Where a long thread's shown rows begin (`windowStart`), for the state it was set for (`key`),
 * and how many of the reader's pagings in it has taken.
 */
export type TimelineWindow = {
  key: string | undefined;
  start: number | undefined;
  pagedIn: number;
};
export const newTimelineWindow = (): TimelineWindow => ({
  key: undefined,
  start: undefined,
  pagedIn: 0,
});

/** What names a state's window: a thread that gains a past, or loses one, is windowed anew. */
const windowKeyOf = (state: ThreadState): string =>
  `${hasPast(state) ? "past" : ""}:${state.messages[0]?.id ?? ""}`;

/** What a thread's timeline is made from (the web app's `ThreadChat`). */
export type TimelineSource = {
  readonly state: ThreadState | undefined;
  readonly summary: Pick<ThreadSummary, "id" | "createdAt"> | undefined;
  readonly runs: ThreadRuns | undefined;
  readonly idOf: (messageId: string) => string;
  readonly answered: ReadonlyMap<string, AnsweredRequest>;
  readonly past: ThreadPast;
};

/**
 * A thread's timeline: its rows in order (`createTimelineList`), a long thread's latest ones
 * until the reader pages in what came before (each paging, `pagedIn`, moves `window` back a
 * window's worth), then the pages of its past; and whether there is more to page in. The same
 * timeline where nothing it says changed.
 */
export function createThreadTimeline() {
  const ownItems = createMessageItems();
  const pastItems = createPastItems();
  const list = createTimelineList();
  let previous = NO_TIMELINE;
  return (
    source: TimelineSource,
    window: TimelineWindow,
    pagedIn: number,
  ): ThreadTimeline => {
    const { state, summary, runs, idOf, answered, past } = source;
    if (state === undefined || summary === undefined || runs === undefined) {
      previous = NO_TIMELINE;
      return previous;
    }
    const chat = { threadId: summary.id, createdAt: summary.createdAt, state };
    const rows: OwnRows = {
      own: ownItems({ ...chat, runs, idOf, answered }),
      cancelled: cancelledRuns(runs),
    };
    // A long thread shows its latest rows until the reader pages in what came before them.
    const key = windowKeyOf(state);
    if (window.key !== key) {
      window.key = key;
      window.start = windowStart(rows);
      window.pagedIn = pagedIn;
    }
    for (; window.pagedIn < pagedIn; window.pagedIn += 1)
      if (window.start !== undefined)
        window.start = windowStart(rows, window.start);
    const shown = list(rows, window.start, pastItems(chat, past.pages));
    const hasMoreHistory = window.start !== undefined || past.more;
    const history =
      previous.history.hasMoreHistory === hasMoreHistory &&
      previous.history.loading === past.loading &&
      previous.history.error === past.error
        ? previous.history
        : { hasMoreHistory, loading: past.loading, error: past.error };
    const windowed = window.start !== undefined;
    if (
      shown !== previous.rows ||
      history !== previous.history ||
      windowed !== previous.windowed
    )
      previous = { rows: shown, history, windowed };
    return previous;
  };
}
