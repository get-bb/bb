// agents: the list a thread's timeline draws (threadTimelineList.ts) is the one Agents' client
// was given: the projection's shown rows, for a long thread the latest of them until the reader
// pages in more, then the pages of its past below them. The snapshots hold the windows and the
// lists as the page's front made them from the projection (its `windowStart`, `windowFrom` and
// `historyPageItems` over `projectThread`), taken while that was still made; it was deleted with
// step 2.3.
import {
  createIdAliases,
  threadRunsOfAliases,
  type IdAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  MessagePart,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { createMessageItems, PAST_ORDINALS } from "./threadTimeline";
import {
  cancelledRuns,
  createPastItems,
  createThreadTimeline,
  createTimelineList,
  newTimelineWindow,
  WINDOW_ITEMS,
  windowStart,
  type OwnRows,
} from "./threadTimelineList";
const T0 = Date.UTC(2026, 10, 10);
const THREAD = "thr_list";
const summary = {
  id: THREAD,
  createdAt: T0,
  updatedAt: T0,
  model: "echo/echo-1",
  thinking: "medium",
  title: "t",
  parentId: null,
} as never;

const text = (words: string): MessagePart => ({ type: "text", text: words });
const user = (n: number, at = n * 10): ChatMessage => ({
  id: `u${n}`,
  role: "user",
  parts: [text(`question ${n}`)],
  status: "done",
  createdAt: T0 + at * 1000,
});
const answer = (
  n: number,
  parts: MessagePart[] = [text(`answer ${n}`)],
  at = n * 10 + 1,
): ChatMessage => ({
  id: `a${n}`,
  role: "assistant",
  parts,
  status: "done",
  createdAt: T0 + at * 1000,
  endedAt: T0 + (at + 1) * 1000,
});
const tool = (id: string, output = "ok"): MessagePart =>
  ({
    type: "tool",
    toolCallId: id,
    name: "bash",
    args: { command: `echo ${id}` },
    status: "done",
    output,
    startedAt: T0,
    endedAt: T0 + 1000,
  }) as MessagePart;
const stateOf = (messages: ChatMessage[], extra: Partial<ThreadState> = {}) =>
  ({
    messages,
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
    ...extra,
  }) as unknown as ThreadState;

// --- The web's list.
function ownRows(
  state: ThreadState,
  aliases: IdAliases = createIdAliases(),
): OwnRows {
  const runs = threadRunsOfAliases(state, summary, aliases);
  return {
    own: createMessageItems()({
      threadId: THREAD,
      createdAt: T0,
      state,
      runs,
      idOf: (id) => aliases.messages.get(id) ?? id,
      answered: new Map(aliases.answered),
    }),
    cancelled: cancelledRuns(runs),
  };
}

/** What a list of rows is, row by row, for a snapshot of it: each row's place and its item's id. */
const keysOf = (
  rows: ReadonlyArray<{
    position: number;
    visibility: string;
    sourceItemId: string;
    item: { id: string; ordinal: number };
  }>,
) =>
  rows.map(
    (row) =>
      `${row.position} ${row.visibility} ${row.sourceItemId} ${row.item.id} ${row.item.ordinal}`,
  );

/** Page through a thread the way the timeline does, and hold every step to the front's. */
function pageThrough(state: ThreadState) {
  const aliases = createIdAliases();
  const rows = ownRows(state, aliases);
  const list = createTimelineList();
  let start = windowStart(rows);
  const steps: number[] = [];
  const walked: unknown[] = [];
  for (let step = 0; step < 100; step += 1) {
    const shown = list(rows, start, []);
    walked.push({ start, rows: keysOf(shown) });
    steps.push(shown.length);
    if (start === undefined) break;
    start = windowStart(rows, start);
  }
  expect(walked).toMatchSnapshot();
  return steps;
}

describe("a long thread's window", () => {
  const LONG = stateOf(
    Array.from({ length: 120 }, (_, n) => [user(n + 1), answer(n + 1)]).flat(),
  );

  it("is its latest rows, beginning with a message of the person's, as the front's was", () => {
    const rows = ownRows(LONG);
    const shown = createTimelineList()(rows, windowStart(rows), []);
    expect(shown.length).toBeGreaterThanOrEqual(WINDOW_ITEMS);
    expect(shown.length).toBeLessThan(WINDOW_ITEMS + 5);
    expect(shown[0]!.item.type).toBe("user_message");
    expect(shown.at(-1)!.item).toMatchObject({
      type: "assistant_message",
      text: "answer 120",
    });
    expect(shown.map((row) => row.position)).toEqual(
      shown.map((_, index) => index),
    );
  });

  it("pages in what came before back to the first message, each step as the front's", () => {
    const steps = pageThrough(LONG);
    expect(steps.length).toBeGreaterThan(3);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
  });

  it("is none for a thread that fits", () => {
    const rows = ownRows(stateOf([user(1), answer(1)]));
    expect(windowStart(rows)).toBeUndefined();
    pageThrough(stateOf([user(1), answer(1)]));
    // Just as many rows as a window holds, and a few more than that: still the whole thread.
    for (const turns of [25, 26, 37, 38])
      pageThrough(
        stateOf(
          Array.from({ length: turns }, (_, n) => [
            user(n + 1),
            answer(n + 1),
          ]).flat(),
        ),
      );
    const turns = (count: number) =>
      Array.from({ length: count }, (_, n) => [
        user(n + 2),
        answer(n + 2),
      ]).flat();
    // Fifty rows, the first no message of the person's; fifty-one, the first one of theirs.
    const fifty = stateOf([answer(1), ...turns(24), answer(30)]);
    expect(windowStart(ownRows(fifty))).toBeUndefined();
    pageThrough(fifty);
    const fiftyOne = stateOf([user(1), answer(1), ...turns(24), answer(30)]);
    expect(windowStart(ownRows(fiftyOne))).toBeUndefined();
    pageThrough(fiftyOne);
  });

  it("stops at its weight first, where rows are heavy", () => {
    const heavy = stateOf(
      Array.from({ length: 40 }, (_, n) => [
        user(n + 1),
        answer(n + 1, [
          tool(`c${n}`, "x".repeat(30_000)),
          text(`answer ${n + 1}`),
        ]),
      ]).flat(),
    );
    const rows = ownRows(heavy);
    const shown = createTimelineList()(rows, windowStart(rows), []);
    expect(shown.length).toBeLessThan(WINDOW_ITEMS);
    pageThrough(heavy);
  });

  it("begins within a turn where the person's message is too far back", () => {
    const sizes = [1, 3, 40, 2, 60, 5, 1, 30, 70, 2, 4, 26, 27, 1, 80, 3];
    const messages = sizes.flatMap((size, n) => [
      user(n + 1),
      answer(
        n + 1,
        Array.from({ length: size }, (_, part) => tool(`c${n}_${part}`)).concat(
          text("done"),
        ),
      ),
    ]);
    const steps = pageThrough(stateOf(messages));
    expect(steps.length).toBeGreaterThan(4);
    const rows = ownRows(stateOf(messages));
    const start = windowStart(rows);
    const first = createTimelineList()(rows, start, [])[0]!;
    expect(first.item.type).not.toBe("user_message");
    // A turn that reaches back just as far as the window looks for its beginning, and further.
    for (const size of [72, 73, 74, 75])
      pageThrough(
        stateOf([
          user(1),
          answer(1),
          user(2),
          answer(
            2,
            Array.from({ length: size }, (_, part) => tool(`d${part}`)).concat(
              text("done"),
            ),
          ),
        ]),
      );
  });

  it("weighs a question this person answered as its row was sent, without the answers", () => {
    const request = {
      id: "r1",
      plugin: "ask",
      kind: "question",
      title: "Which colour?",
      actions: [
        { id: "red", label: "Red" },
        { id: "blue", label: "Blue" },
      ],
      createdAt: T0 + 1_201_500,
    };
    const aliases = createIdAliases();
    aliases.answered.set("r1", {
      request,
      at: T0 + 1_202_000,
      decision: "accept",
      answers: { answer: "Red" },
    } as never);
    const state = stateOf(
      Array.from({ length: 120 }, (_, n) => [
        user(n + 1),
        answer(n + 1, [text(`answer ${n + 1} ${"y".repeat(3_000)}`)]),
      ]).flat(),
    );
    const rows = ownRows(state, aliases);
    expect(windowStart(rows)).toMatchSnapshot();
    // Where the window's weight runs out right at the question.
    const starts: unknown[] = [];
    for (let size = 8_000; size < 8_400; size += 9) {
      const heavy = stateOf(
        Array.from({ length: 120 }, (_, n) => [
          user(n + 1),
          answer(n + 1, [text(`answer ${n + 1} ${"y".repeat(size)}`)]),
        ]).flat(),
      );
      starts.push(windowStart(ownRows(heavy, aliases)));
    }
    expect(starts).toMatchSnapshot();
    const shown = createTimelineList()(rows, windowStart(rows), []);
    expect(
      shown.find((row) => row.item.id === "request:r1")?.item,
    ).toMatchObject({
      questionAnswer: { answers: { answer: "Red" } },
    });
  });
});

describe("a thread with a past", () => {
  const notice: ChatMessage = {
    id: "c1",
    role: "notice",
    parts: [
      {
        type: "notice",
        kind: "compaction",
        text: "Earlier messages were summarized.",
      } as MessagePart,
    ],
    status: "done",
    createdAt: T0 + 68_000,
  };
  const STATE = stateOf([notice, user(6), answer(6), user(7), answer(7)]);
  // The pages read so far, oldest first, as `Threads.loadPast` holds them.
  const PAGES = [
    [user(1), answer(1), user(2)],
    [answer(2), user(3), answer(3), user(4)],
    [answer(4), user(5), answer(5)],
  ];

  it("draws its past's pages below its own rows, as the front's did", () => {
    const rows = ownRows(STATE);
    const past = createPastItems()(
      { threadId: THREAD, createdAt: T0, state: STATE },
      PAGES,
    );
    const shown = createTimelineList()(rows, windowStart(rows), past);
    expect(shown).toMatchSnapshot();
    expect(
      shown.map((row) => (row.item as { text?: string }).text ?? row.item.type),
    ).toEqual([
      "question 1",
      "answer 1",
      "question 2",
      "answer 2",
      "question 3",
      "answer 3",
      "question 4",
      "answer 4",
      "question 5",
      "answer 5",
      "compaction",
      "question 6",
      "answer 6",
      "question 7",
      "answer 7",
    ]);
    const ordinals = shown.map((row) => row.item.ordinal);
    expect(ordinals).toEqual(ordinals.toSorted((a, b) => a - b));
    expect(new Set(ordinals).size).toBe(ordinals.length);
    expect(
      shown.slice(0, 10).every((row) => row.item.ordinal < PAST_ORDINALS),
    ).toBe(true);
    expect(
      shown.slice(10).every((row) => row.item.ordinal > PAST_ORDINALS),
    ).toBe(true);
    expect(shown.map((row) => row.position)).toEqual(
      shown.map((_, index) => index),
    );
  });

  it("numbers the latest page just under the thread's own", () => {
    const past = createPastItems()(
      { threadId: THREAD, createdAt: T0, state: STATE },
      [[user(5), answer(5)]],
    );
    expect(past.map((item) => item.ordinal)).toEqual([
      PAST_ORDINALS - 20_000,
      PAST_ORDINALS - 10_000,
    ]);
    expect(past.every((item) => item.status === "completed")).toBe(true);
  });

  it("makes each page once, and keeps them as the thread goes on", () => {
    const pastOf = createPastItems();
    const chat = { threadId: THREAD, createdAt: T0, state: STATE };
    const first = pastOf(chat, PAGES.slice(1));
    expect(pastOf(chat, PAGES.slice(1))).toBe(first);
    const more = pastOf(chat, PAGES);
    expect(more.slice(3)).toEqual(first);
    expect(more[3]).toBe(first[0]);
    const later = stateOf([...STATE.messages, user(8)], { busy: true });
    expect(pastOf({ ...chat, state: later }, PAGES)).toBe(more);
    const other = [PAGES[0]!, [answer(4), user(5)], PAGES[2]!];
    expect(pastOf(chat, other)).not.toEqual(more);
  });

  it("draws a page as a thread at rest, though the thread is at work", () => {
    const busy = stateOf(
      [...STATE.messages, user(8), { ...answer(8), status: "streaming" }],
      {
        busy: true,
      },
    );
    const rows = ownRows(busy);
    const past = createPastItems()(
      { threadId: THREAD, createdAt: T0, state: busy },
      [...PAGES, [{ ...answer(9), status: "streaming" }]],
    );
    expect(createTimelineList()(rows, undefined, past)).toMatchSnapshot();
  });

  it("pages in what its state holds first where that is long, then its past", () => {
    const later = Array.from({ length: 40 }, (_, n) => [
      user(n + 8),
      answer(n + 8),
    ]).flat();
    const state = stateOf([...STATE.messages, ...later]);
    const rows = ownRows(state);
    const start = windowStart(rows);
    expect(start).toBeDefined();
    const list = createTimelineList();
    const past = createPastItems()(
      { threadId: THREAD, createdAt: T0, state },
      PAGES,
    );
    expect(list(rows, start, [])[0]!.item.type).not.toBe("compaction");
    expect(keysOf(list(rows, start, []))).toMatchSnapshot();
    expect(keysOf(list(rows, undefined, past))).toMatchSnapshot();
  });
});

describe("a thread's timeline", () => {
  const LONG = stateOf(
    Array.from({ length: 120 }, (_, n) => [user(n + 1), answer(n + 1)]).flat(),
  );
  const NO_PAST = { pages: [], more: false, loading: false, error: null };
  const sourceOf = (
    state: ThreadState,
    past:
      | typeof NO_PAST
      | {
          pages: ChatMessage[][];
          more: boolean;
          loading: boolean;
          error: string | null;
        } = NO_PAST,
  ) => ({
    state,
    summary: { id: THREAD, createdAt: T0 },
    runs: threadRunsOfAliases(state, summary, undefined),
    idOf: (id: string) => id,
    answered: new Map(),
    past,
  });

  it("opens a long thread at its window, pages back on each paging in, and says when there is no more", () => {
    const timelineOf = createThreadTimeline();
    const window = newTimelineWindow();
    const source = sourceOf(LONG);
    const first = timelineOf(source, window, 0);
    expect(first.windowed).toBe(true);
    expect(first.history).toEqual({
      hasMoreHistory: true,
      loading: false,
      error: null,
    });
    expect(timelineOf(source, window, 0)).toBe(first);
    expect(timelineOf(sourceOf(LONG), window, 0).rows).toBe(first.rows);
    let paged = 0;
    let shown = first;
    while (shown.windowed) {
      paged += 1;
      const next = timelineOf(source, window, paged);
      expect(next.rows.length).toBeGreaterThan(shown.rows.length);
      shown = next;
    }
    expect(shown.history.hasMoreHistory).toBe(false);
    expect(keysOf(shown.rows)).toMatchSnapshot();
    // A paging in past the first row changes nothing.
    expect(timelineOf(source, window, paged + 1)).toBe(shown);
  });

  it("keeps what was paged in as the thread goes on, and sets the window anew for a thread compacted", () => {
    const timelineOf = createThreadTimeline();
    const window = newTimelineWindow();
    const opened = timelineOf(sourceOf(LONG), window, 0);
    const paged = timelineOf(sourceOf(LONG), window, 1);
    const grown = stateOf([...LONG.messages, user(121)], { busy: true });
    expect(timelineOf(sourceOf(grown), window, 1).rows.length).toBe(
      paged.rows.length + 1,
    );
    const compacted = stateOf([
      {
        id: "c1",
        role: "notice",
        parts: [
          {
            type: "notice",
            kind: "compaction",
            text: "Summarized.",
          } as MessagePart,
        ],
        status: "done",
        createdAt: T0,
      },
      ...LONG.messages,
    ]);
    const anew = timelineOf(sourceOf(compacted), window, 1);
    expect(anew.rows.length).toBe(opened.rows.length);
    expect(anew.history.hasMoreHistory).toBe(true);
  });

  it("says its past's paging, and draws the pages read below its own rows", () => {
    const timelineOf = createThreadTimeline();
    const window = newTimelineWindow();
    const state = stateOf([user(6), answer(6)]);
    const loading = timelineOf(
      sourceOf(state, { pages: [], more: true, loading: true, error: null }),
      window,
      0,
    );
    expect(loading.history).toEqual({
      hasMoreHistory: true,
      loading: true,
      error: null,
    });
    expect(loading.windowed).toBe(false);
    const failed = timelineOf(
      sourceOf(state, {
        pages: [],
        more: true,
        loading: false,
        error: "offline",
      }),
      window,
      0,
    );
    expect(failed.history).toEqual({
      hasMoreHistory: true,
      loading: false,
      error: "offline",
    });
    expect(failed.rows).toBe(loading.rows);
    const read = timelineOf(
      sourceOf(state, {
        pages: [[user(5), answer(5)]],
        more: false,
        loading: false,
        error: null,
      }),
      window,
      0,
    );
    expect(read.history.hasMoreHistory).toBe(false);
    expect(read.rows.map((row) => String(row.item.id))).toEqual([
      "u5",
      "a5:0",
      "u6",
      "a6:0",
    ]);
  });

  it("is empty until the thread's state is held", () => {
    const timelineOf = createThreadTimeline();
    const empty = timelineOf(
      { ...sourceOf(LONG), state: undefined },
      newTimelineWindow(),
      0,
    );
    expect(empty).toEqual({
      rows: [],
      history: { hasMoreHistory: false, loading: false, error: null },
      windowed: false,
    });
  });
});
