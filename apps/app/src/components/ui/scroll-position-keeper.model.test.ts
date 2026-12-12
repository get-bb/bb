// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { installFakeFlowLayout, setFakeHeight } from "@/test/fake-flow-layout";
import { ScrollPositionKeeper } from "./scroll-position-keeper";

const THRESHOLD_PX = 4;
const SEED_COUNT = Number(process.env.KEEPER_MODEL_SEEDS ?? 200);
const STEPS_PER_SEED = 40;
const SETTLE_MS = 3_600;

interface Row {
  id: string;
  height: number;
}

type StepKind = "reader" | "layout" | "navigation" | "race";

interface Step {
  kind: StepKind;
  label: string;
  heldRowId?: string;
  run: () => void;
  violation?: () => string | null;
}

function createRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    next,
    int: (min: number, max: number) =>
      min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => {
      const item = items[Math.floor(next() * items.length)];
      if (item === undefined) throw new Error("pick from empty list");
      return item;
    },
  };
}

let restoreLayout: (() => void) | null = null;

afterEach(() => {
  restoreLayout?.();
  restoreLayout = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function runSeed(seed: number): string[] {
  const random = createRandom(seed);
  const deferWrites = random.next() < 0.5;
  let nextId = 0;
  const newRow = (): Row => ({
    id: `r${nextId++}`,
    height: random.int(20, 420),
  });
  let rows: Row[] = Array.from({ length: random.int(1, 30) }, newRow);
  const initiallyAttached = random.next() < 0.7;

  const scrollElement = document.createElement("div");
  const content = document.createElement("div");
  const items = document.createElement("div");
  items.setAttribute("data-timeline-items", "");
  content.append(items);
  const floor = initiallyAttached ? document.createElement("div") : null;
  if (floor === null) {
    scrollElement.append(content);
  } else {
    const scrollContent = document.createElement("div");
    scrollContent.append(floor, content);
    scrollElement.append(scrollContent);
  }
  document.body.append(scrollElement);
  let viewportHeight = random.int(300, 900);
  const layout = installFakeFlowLayout({ scrollElement, viewportHeight });
  const elements = new Map<string, HTMLElement>();
  const render = () => {
    items.replaceChildren(
      ...rows.map((row) => {
        const element = elements.get(row.id) ?? document.createElement("div");
        elements.set(row.id, element);
        element.setAttribute("data-timeline-row-id", row.id);
        setFakeHeight(element, row.height);
        return element;
      }),
    );
  };
  render();
  const keeper = new ScrollPositionKeeper({
    bottomThresholdPx: THRESHOLD_PX,
    deferWritesWhileScrolling: deferWrites,
    getContentElement: () => content,
    getFloorElement: () => floor,
    getFooterElement: () => null,
    getScrollElement: () => scrollElement,
    getTopLevelRows: () =>
      items.querySelectorAll<HTMLElement>(":scope > [data-timeline-row-id]"),
    initiallyAttached,
  });
  const disconnect = keeper.connect(scrollElement);
  restoreLayout = () => {
    disconnect();
    layout.restore();
  };
  const writes = vi.spyOn(scrollElement, "scrollTop", "set");

  const history: string[] = [
    `seed ${seed} ${initiallyAttached ? "timeline" : "detail box"} deferWrites=${deferWrites}`,
  ];
  const fromEnd = () => layout.maxScrollTop() - layout.scrollTop;
  const topOf = (id: string) =>
    elements.get(id)?.isConnected === true
      ? elements.get(id)!.getBoundingClientRect().top
      : null;

  const browserLayout = () => {
    const fireScroll = () => {
      if (layout.takeClamp()) scrollElement.dispatchEvent(new Event("scroll"));
    };
    if (random.next() < 0.5) {
      fireScroll();
      layout.flushResizeObservers();
      fireScroll();
    } else {
      layout.flushResizeObservers();
      fireScroll();
    }
  };
  const changeRows = (next: Row[]) => {
    rows = next;
    render();
    browserLayout();
  };
  const randomIndex = () => random.int(0, Math.max(0, rows.length - 1));

  const steps: Array<{ weight: number; make: () => Step }> = [
    {
      weight: 6,
      make: () => {
        const toEnd = random.next() < 0.2;
        const delta = random.int(-900, 900);
        return {
          kind: "reader",
          label: toEnd ? "wheel to end" : `wheel ${delta}`,
          run: () =>
            layout.userScrollTo(
              toEnd ? layout.maxScrollTop() : layout.scrollTop + delta,
            ),
        };
      },
    },
    {
      weight: 4,
      make: () => {
        const delta = random.int(-700, 700);
        return {
          kind: "reader",
          label: `touch drag ${delta}`,
          run: () => {
            scrollElement.dispatchEvent(new TouchEvent("touchstart"));
            layout.layoutScrollTo(layout.scrollTop + delta);
            scrollElement.dispatchEvent(new TouchEvent("touchend"));
          },
        };
      },
    },
    {
      weight: deferWrites ? 3 : 0,
      make: () => {
        const landing = random.pick(["lands", "drops"] as const);
        const count = random.int(1, 4);
        const dragBefore = random.int(-300, 300);
        const dragAfter = random.int(-200, 200);
        let writesBeforeDrag = 0;
        let heldWrites = 0;
        let draggedTo = 0;
        return {
          kind: "reader",
          label: `touch prepend ${count} whose write ${landing} late, drag ${dragBefore} then ${dragAfter}`,
          run: () => {
            scrollElement.dispatchEvent(new TouchEvent("touchstart"));
            layout.holdScrollWrites();
            changeRows([...Array.from({ length: count }, newRow), ...rows]);
            keeper.reconcile();
            heldWrites = layout.heldScrollWrites.length;
            scrollElement.dispatchEvent(new TouchEvent("touchend"));
            scrollElement.dispatchEvent(new TouchEvent("touchstart"));
            writesBeforeDrag = writes.mock.calls.length;
            layout.layoutScrollTo(layout.scrollTop + dragBefore);
            draggedTo = layout.scrollTop;
            if (landing === "lands" && layout.heldScrollWrites.length > 0) {
              layout.landScrollWrite();
            }
            layout.releaseScrollWrites();
            layout.layoutScrollTo(layout.scrollTop + dragAfter);
            scrollElement.dispatchEvent(new TouchEvent("touchend"));
          },
          violation: () => {
            if (heldWrites > 1) {
              return `the keeper wrote ${heldWrites} times while its first write was still pending`;
            }
            const late = writes.mock.calls
              .slice(writesBeforeDrag)
              .filter(([value]) => Math.abs(value - draggedTo) >= 1).length;
            return keeper.isAttached() || late === 0
              ? null
              : `the keeper wrote ${late} times after the reader's new drag began, other than to undo its own late landing`;
          },
        };
      },
    },
    {
      weight: deferWrites ? 2 : 0,
      make: () => {
        const landing = random.pick(["lands", "drops"] as const);
        const before = random.int(1, 4);
        const after = random.int(1, 4);
        const drag = random.int(-300, 300);
        let mostHeld = 0;
        let reading: { id: string; top: number } | null = null;
        let landedAt: number | null = null;
        return {
          kind: "race",
          label: `touch prepend ${before}, drag ${drag}, prepend ${after} before the abandoned write ${landing}`,
          run: () => {
            const noteHeld = () => {
              mostHeld = Math.max(mostHeld, layout.heldScrollWrites.length);
            };
            scrollElement.dispatchEvent(new TouchEvent("touchstart"));
            layout.holdScrollWrites();
            changeRows([...Array.from({ length: before }, newRow), ...rows]);
            keeper.reconcile();
            noteHeld();
            scrollElement.dispatchEvent(new TouchEvent("touchend"));
            scrollElement.dispatchEvent(new TouchEvent("touchstart"));
            layout.layoutScrollTo(layout.scrollTop + drag);
            const row = rows.find((candidate) => {
              const top = topOf(candidate.id);
              return top !== null && top >= 0 && top < viewportHeight;
            });
            const top = row === undefined ? null : topOf(row.id);
            reading =
              row === undefined || top === null ? null : { id: row.id, top };
            changeRows([...Array.from({ length: after }, newRow), ...rows]);
            keeper.reconcile();
            noteHeld();
            if (landing === "drops" && layout.heldScrollWrites.length > 0) {
              layout.dropScrollWrite();
            }
            while (layout.heldScrollWrites.length > 0) {
              layout.landScrollWrite();
              scrollElement.dispatchEvent(new Event("scroll"));
              noteHeld();
              landedAt = layout.scrollTop;
            }
            layout.releaseScrollWrites();
            scrollElement.dispatchEvent(new TouchEvent("touchend"));
          },
          violation: () => {
            if (mostHeld > 1) {
              return `the keeper had ${mostHeld} writes outstanding at once`;
            }
            if (reading === null || keeper.isAttached()) return null;
            const top = topOf(reading.id);
            const clamped =
              layout.scrollTop <= 0.5 ||
              layout.scrollTop >= layout.maxScrollTop() - 0.5;
            const leftWhereItLanded =
              landedAt !== null && Math.abs(layout.scrollTop - landedAt) <= 1;
            return top === null ||
              clamped ||
              leftWhereItLanded ||
              Math.abs(top - reading.top) <= 1
              ? null
              : `the reading row ${reading.id} moved from ${reading.top} to ${top} across the late write, and the view left where it landed at ${landedAt}`;
          },
        };
      },
    },
    {
      weight: 4,
      make: () => {
        const visible = rows.filter((row) => {
          const top = topOf(row.id);
          return top !== null && top >= 0 && top < viewportHeight;
        });
        const row = visible.length === 0 ? null : random.pick(visible);
        const height = random.int(20, 600);
        return {
          kind: "layout",
          label: `tap toggle row ${row?.id ?? "none"} to ${height}`,
          ...(row === null ? {} : { heldRowId: row.id }),
          run: () => {
            if (row === null) return;
            scrollElement.dispatchEvent(new TouchEvent("touchstart"));
            scrollElement.dispatchEvent(new TouchEvent("touchend"));
            const element = elements.get(row.id);
            if (element !== undefined) keeper.hold(element, "top");
            changeRows(
              rows.map((candidate) =>
                candidate.id === row.id ? { ...candidate, height } : candidate,
              ),
            );
            keeper.reconcile();
          },
        };
      },
    },
    {
      weight: 4,
      make: () => {
        const index = randomIndex();
        const height = random.int(20, 600);
        return {
          kind: "layout",
          label: `resize row ${index} to ${height}`,
          run: () =>
            changeRows(
              rows.map((row, current) =>
                current === index ? { ...row, height } : row,
              ),
            ),
        };
      },
    },
    {
      weight: 4,
      make: () => {
        const count = random.int(1, 3);
        return {
          kind: "layout",
          label: `append ${count}`,
          run: () =>
            changeRows([...rows, ...Array.from({ length: count }, newRow)]),
        };
      },
    },
    {
      weight: 3,
      make: () => {
        const grow = random.int(5, 200);
        return {
          kind: "layout",
          label: `stream into last row +${grow}`,
          run: () =>
            changeRows(
              rows.map((row, index) =>
                index === rows.length - 1
                  ? { ...row, height: row.height + grow }
                  : row,
              ),
            ),
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const count = random.int(1, 3);
        return {
          kind: "layout",
          label: `remove last ${count}`,
          run: () =>
            changeRows(rows.slice(0, Math.max(1, rows.length - count))),
        };
      },
    },
    {
      weight: 3,
      make: () => {
        const count = random.int(1, 8);
        return {
          kind: "layout",
          label: `prepend ${count}`,
          run: () =>
            changeRows([...Array.from({ length: count }, newRow), ...rows]),
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const index = randomIndex();
        return {
          kind: "layout",
          label: `regroup rows ${index}..${index + 1}`,
          run: () => {
            const first = rows[index];
            const second = rows[index + 1];
            if (first === undefined || second === undefined) return;
            const merged = {
              id: `r${nextId++}`,
              height: first.height + second.height - random.int(0, 40),
            };
            changeRows([
              ...rows.slice(0, index),
              merged,
              ...rows.slice(index + 2),
            ]);
          },
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const index = randomIndex();
        const shrunk = random.int(10, 60);
        return {
          kind: "layout",
          label: `shrink row ${index} to ${shrunk} for one frame`,
          run: () => {
            const original = rows;
            changeRows(
              rows.map((row, current) =>
                current === index ? { ...row, height: shrunk } : row,
              ),
            );
            changeRows(original);
          },
        };
      },
    },
    {
      weight: floor === null ? 0 : 2,
      make: () => {
        const index = randomIndex();
        const shrunk = random.int(10, 60);
        return {
          kind: "layout",
          label: `shrink row ${index} to ${shrunk} and back before the frame ends`,
          run: () => {
            const original = rows;
            rows = rows.map((row, current) =>
              current === index ? { ...row, height: shrunk } : row,
            );
            render();
            // oxlint-disable-next-line typescript/no-meaningless-void-operator -- reading layout here forces a synchronous reflow
            void scrollElement.scrollHeight;
            rows = original;
            render();
            layout.flushResizeObservers();
            if (layout.takeClamp()) {
              scrollElement.dispatchEvent(new Event("scroll"));
            }
          },
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const height = random.int(250, 1000);
        return {
          kind: "layout",
          label: `viewport ${height}`,
          run: () => {
            viewportHeight = height;
            layout.setViewportHeight(height);
            browserLayout();
          },
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const delta = random.int(-600, 600);
        return {
          kind: keeper.isAttached() ? "layout" : "navigation",
          label: `scroll ${delta} without input`,
          run: () => layout.layoutScrollTo(layout.scrollTop + delta),
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const fraction = random.next();
        return {
          kind: "navigation",
          label: `navigate to ${fraction.toFixed(2)}`,
          run: () =>
            keeper.scrollTo(
              Math.round(fraction * (layout.maxScrollTop() + 200)),
              "instant",
            ),
        };
      },
    },
    {
      weight: 2,
      make: () => {
        const index = randomIndex();
        const missing = random.next() < 0.15;
        const offset = random.int(0, 300);
        const atBottom = random.next() < 0.2;
        return {
          kind: "navigation",
          label: `restore ${missing ? "missing row" : `row ${index}`} offset ${offset}${atBottom ? " at bottom" : ""}`,
          run: () =>
            keeper.restore({
              rowId: missing ? "not-loaded" : (rows[index]?.id ?? "none"),
              offsetWithinRow: offset,
              atBottom,
            }),
        };
      },
    },
    {
      weight: 1,
      make: () => ({
        kind: "navigation",
        label: "jump to bottom",
        run: () => keeper.scrollToBottom(),
      }),
    },
  ];
  const totalWeight = steps.reduce((sum, step) => sum + step.weight, 0);
  const nextStep = (): Step => {
    let roll = random.next() * totalWeight;
    for (const step of steps) {
      roll -= step.weight;
      if (roll < 0) return step.make();
    }
    return steps[0]!.make();
  };

  const settle = () => {
    vi.advanceTimersByTime(SETTLE_MS);
    keeper.reconcile();
    vi.advanceTimersByTime(50);
  };
  const fail = (message: string): never =>
    expect.fail(
      `${message}\n  scrollTop=${layout.scrollTop} max=${layout.maxScrollTop()} attached=${keeper.isAttached()}\n  ${history.join("\n  ")}`,
    );

  settle();
  for (let index = 0; index < STEPS_PER_SEED; index += 1) {
    const step = nextStep();
    history.push(step.label);
    const wasAttached = keeper.isAttached();
    const position = keeper.getPosition();
    const anchorKey =
      step.heldRowId ??
      (position.kind === "anchor" && keeper.pendingRestoreRowId() === null
        ? position.key
        : null);
    const anchorTop = anchorKey === null ? null : topOf(anchorKey);

    step.run();
    const afterGesture = layout.scrollTop;
    const transform = content.style.transform;
    const runState = `${Math.round(layout.scrollTop)}/${Math.round(layout.maxScrollTop())} ${keeper.isAttached() ? "attached" : "detached"}${transform === "" ? "" : ` ${transform}`}`;
    settle();
    history[history.length - 1] +=
      `  [after: ${runState}; settled: ${Math.round(layout.scrollTop)}/${Math.round(layout.maxScrollTop())} ${keeper.isAttached() ? "attached" : "detached"}]`;

    const violation = step.violation?.() ?? null;
    if (violation !== null) fail(violation);
    const attached = keeper.isAttached();
    const atEnd = fromEnd() <= THRESHOLD_PX;
    const placed = keeper.getPosition().kind !== "free";
    if (attached !== atEnd && (attached || placed)) {
      fail(
        attached
          ? "attached but not at the end"
          : "detached while at the end (scroll-to-bottom button shows at the bottom)",
      );
    }
    if (step.kind === "layout" && wasAttached && !attached) {
      fail("a content change detached the reader");
    }
    if (
      step.kind === "layout" &&
      !attached &&
      anchorKey !== null &&
      anchorTop !== null
    ) {
      const top = topOf(anchorKey);
      const clamped =
        layout.scrollTop <= 0.5 ||
        layout.scrollTop >= layout.maxScrollTop() - 0.5;
      if (top !== null && !clamped && Math.abs(top - anchorTop) > 1) {
        fail(
          `the reading row ${anchorKey} moved from ${anchorTop} to ${top} without the reader`,
        );
      }
    }
    if (step.kind === "reader" && !attached) {
      if (Math.abs(layout.scrollTop - afterGesture) > 1) {
        fail(
          `the reader's scroll to ${afterGesture} was moved to ${layout.scrollTop}`,
        );
      }
    }
  }
  return history;
}

describe("ScrollPositionKeeper model", () => {
  it(
    `keeps the button, the bottom, and the reading row consistent across ${SEED_COUNT} random sequences`,
    { timeout: SEED_COUNT * 200 },
    () => {
      vi.useFakeTimers({
        toFake: [
          "setTimeout",
          "clearTimeout",
          "requestAnimationFrame",
          "cancelAnimationFrame",
          "performance",
        ],
      });
      for (let seed = 1; seed <= SEED_COUNT; seed += 1) {
        runSeed(seed);
        restoreLayout?.();
        restoreLayout = null;
        document.body.replaceChildren();
      }
    },
  );
});

const RACE_ROW_HEIGHT = 200;
const RACE_VIEWPORT_HEIGHT = 500;

function createRaceTimeline({ attached = false } = {}) {
  const scrollElement = document.createElement("div");
  const content = document.createElement("div");
  const items = document.createElement("div");
  items.setAttribute("data-timeline-items", "");
  content.append(items);
  scrollElement.append(content);
  document.body.append(scrollElement);
  const layout = installFakeFlowLayout({
    scrollElement,
    viewportHeight: RACE_VIEWPORT_HEIGHT,
  });
  const elements = new Map<string, HTMLElement>();
  const setRows = (rows: readonly Row[]) => {
    items.replaceChildren(
      ...rows.map((row) => {
        const element = elements.get(row.id) ?? document.createElement("div");
        elements.set(row.id, element);
        element.setAttribute("data-timeline-row-id", row.id);
        setFakeHeight(element, row.height);
        return element;
      }),
    );
  };
  let rows: Row[] = Array.from({ length: 10 }, (_, index) => ({
    id: `r${index}`,
    height: RACE_ROW_HEIGHT,
  }));
  setRows(rows);
  const keeper = new ScrollPositionKeeper({
    bottomThresholdPx: THRESHOLD_PX,
    deferWritesWhileScrolling: true,
    getContentElement: () => content,
    getFloorElement: () => null,
    getFooterElement: () => null,
    getScrollElement: () => scrollElement,
    getTopLevelRows: () =>
      items.querySelectorAll<HTMLElement>(":scope > [data-timeline-row-id]"),
    initiallyAttached: attached,
  });
  const disconnect = keeper.connect(scrollElement);
  restoreLayout = () => {
    disconnect();
    layout.restore();
  };
  const writes = vi.spyOn(scrollElement, "scrollTop", "set");
  const touch = (type: "touchstart" | "touchend") =>
    scrollElement.dispatchEvent(new TouchEvent(type));
  return {
    content,
    keeper,
    layout,
    writes,
    touch,
    topOf: (id: string) => {
      const element = elements.get(id);
      if (element === undefined) throw new Error(`No row ${id}`);
      return element.getBoundingClientRect().top;
    },
    prependOlder(count: number, height: number) {
      rows = [
        ...Array.from({ length: count }, (_, index) => ({
          id: `older${index}`,
          height,
        })),
        ...rows,
      ];
      setRows(rows);
    },
    removeLast(count: number) {
      rows = rows.slice(0, rows.length - count);
      setRows(rows);
    },
    growLast(by: number) {
      rows = rows.map((row, index) =>
        index === rows.length - 1 ? { ...row, height: row.height + by } : row,
      );
      setRows(rows);
    },
    nativeScroll(scrollTop: number) {
      layout.bounceTo(scrollTop);
      scrollElement.dispatchEvent(new Event("scroll"));
    },
    settle() {
      vi.advanceTimersByTime(SETTLE_MS);
      layout.frame();
      keeper.reconcile();
      layout.frame();
      vi.advanceTimersByTime(50);
    },
  };
}

type RaceTimeline = ReturnType<typeof createRaceTimeline>;

function readRowThreeWithMomentum(timeline: RaceTimeline): void {
  timeline.layout.userScrollTo(450);
  vi.advanceTimersByTime(500);
  timeline.touch("touchstart");
  timeline.layout.layoutScrollTo(440);
  timeline.touch("touchend");
}

function prependWithHeldWrite(timeline: RaceTimeline): void {
  timeline.layout.holdScrollWrites();
  timeline.prependOlder(4, 100);
  timeline.keeper.reconcile();
}

describe("ScrollPositionKeeper late-write model", () => {
  afterEach(() => {
    restoreLayout?.();
    restoreLayout = null;
  });

  function useFrameClock() {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
  }

  it("consumes a correction whose write returns the old offset once, when it lands a frame later", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    readRowThreeWithMomentum(timeline);
    const reading = timeline.topOf("r3");

    prependWithHeldWrite(timeline);
    expect(timeline.layout.heldScrollWrites).toEqual([840]);
    expect(timeline.layout.scrollTop).toBe(440);
    expect(timeline.content.style.transform).toBe("");

    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop);
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(840);
    expect(timeline.topOf("r3")).toBe(reading);
    expect(timeline.content.style.transform).toBe("");
  });

  it("leaves a new drag that starts before the old write lands to the reader, and never corrects the late landing again", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    readRowThreeWithMomentum(timeline);
    prependWithHeldWrite(timeline);

    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(410);
    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop - 10);
    const afterNative = timeline.topOf("r3");
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(830);
    expect(timeline.topOf("r3")).toBe(afterNative);
    expect(timeline.content.style.transform).toBe("");
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it("leaves a drag that reverses before the old write lands to the reader, and never corrects the late landing again", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    timeline.layout.userScrollTo(450);
    vi.advanceTimersByTime(500);
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(440);
    prependWithHeldWrite(timeline);
    expect(timeline.layout.heldScrollWrites).toEqual([840]);

    timeline.layout.layoutScrollTo(470);
    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop + 20);
    const afterNative = timeline.topOf("r3");
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(860);
    expect(timeline.topOf("r3")).toBe(afterNative);
    expect(timeline.content.style.transform).toBe("");
  });

  it("leaves the reader's next drag alone after a write is dropped", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    readRowThreeWithMomentum(timeline);
    prependWithHeldWrite(timeline);
    timeline.layout.dropScrollWrite();

    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(420);
    timeline.layout.releaseScrollWrites();
    timeline.layout.layoutScrollTo(400);
    const afterNative = timeline.topOf("r3");
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(400);
    expect(timeline.topOf("r3")).toBe(afterNative);
    expect(timeline.content.style.transform).toBe("");
  });

  it("writes a pending correction once, however many times the keeper reconciles before it lands", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    readRowThreeWithMomentum(timeline);
    const reading = timeline.topOf("r3");

    prependWithHeldWrite(timeline);
    timeline.keeper.reconcile();
    timeline.keeper.remeasure();
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([840]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);

    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop);
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(840);
    expect(timeline.topOf("r3")).toBe(reading);
  });

  it("writes a newer target only after the pending write lands", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    readRowThreeWithMomentum(timeline);
    const reading = timeline.topOf("r3");
    prependWithHeldWrite(timeline);

    timeline.prependOlder(6, 100);
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([840]);

    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop);

    expect(timeline.writes.mock.calls).toEqual([[840], [1_040]]);
    expect(timeline.layout.scrollTop).toBe(1_040);
    expect(timeline.topOf("r3")).toBe(reading);
    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(2);
    expect(timeline.topOf("r3")).toBe(reading);
  });

  it("writes a dropped correction again once, when its landing window passes without the reader touching the view", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    timeline.layout.userScrollTo(450);
    vi.advanceTimersByTime(500);
    const reading = timeline.topOf("r3");
    prependWithHeldWrite(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    timeline.keeper.reconcile();
    vi.advanceTimersByTime(149);
    timeline.keeper.reconcile();
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(450);

    vi.advanceTimersByTime(1);
    expect(timeline.writes.mock.calls).toEqual([[850], [850]]);
    expect(timeline.layout.scrollTop).toBe(850);
    expect(timeline.topOf("r3")).toBe(reading);

    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(2);
    expect(timeline.topOf("r3")).toBe(reading);
  });

  it.each(["reading", "following"] as const)(
    "stops after one retry when the browser drops both writes while %s",
    (mode) => {
      useFrameClock();
      const timeline = createRaceTimeline({ attached: mode === "following" });
      if (mode === "reading") timeline.layout.userScrollTo(450);
      vi.advanceTimersByTime(500);
      const actual = timeline.layout.scrollTop;
      const target = mode === "following" ? 1_620 : 850;

      if (mode === "following") {
        timeline.layout.holdScrollWrites();
        timeline.growLast(120);
        timeline.keeper.reconcile();
      } else {
        prependWithHeldWrite(timeline);
      }
      expect(timeline.layout.heldScrollWrites).toEqual([target]);
      timeline.layout.dropScrollWrite();

      vi.advanceTimersByTime(150);
      expect(timeline.layout.heldScrollWrites).toEqual([target]);
      timeline.layout.dropScrollWrite();

      vi.advanceTimersByTime(600);
      timeline.keeper.reconcile();
      expect(timeline.writes.mock.calls).toEqual([[target], [target]]);
      expect(timeline.layout.heldScrollWrites).toEqual([]);
      expect(timeline.layout.scrollTop).toBe(actual);
      expect(timeline.keeper.isAttached()).toBe(false);
      expect(timeline.content.style.transform).toBe("");

      timeline.layout.releaseScrollWrites();
      timeline.keeper.scrollToBottom();
      expect(timeline.layout.scrollTop).toBe(timeline.layout.maxScrollTop());
      expect(timeline.keeper.isAttached()).toBe(true);
    },
  );

  it("acknowledges a late write that the browser clamps to a shorter extent, and attaches at the end instead of correcting it again", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    timeline.layout.userScrollTo(450);
    vi.advanceTimersByTime(500);
    prependWithHeldWrite(timeline);
    expect(timeline.layout.heldScrollWrites).toEqual([850]);

    timeline.removeLast(6);
    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop);
    expect(timeline.layout.scrollTop).toBe(700);
    const landed = timeline.topOf("r3");
    timeline.settle();

    expect(timeline.layout.scrollTop).toBe(timeline.layout.maxScrollTop());
    expect(timeline.topOf("r3")).toBe(landed);
    expect(timeline.keeper.isAttached()).toBe(true);
    expect(timeline.content.style.transform).toBe("");
  });

  it("lets a reader who drags away before a late write to the end lands leave the end", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    vi.advanceTimersByTime(500);
    expect(timeline.layout.scrollTop).toBe(1_500);
    timeline.layout.holdScrollWrites();
    timeline.growLast(120);
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);

    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_450);
    expect(timeline.keeper.isAttached()).toBe(false);
    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(timeline.layout.scrollTop - 30);
    const afterNative = timeline.layout.scrollTop;
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(afterNative);
    expect(timeline.keeper.isAttached()).toBe(false);
    expect(timeline.content.style.transform).toBe("");
  });

  it("restores a reader who dragged away from the end once, when the landing window ends, after the abandoned write to the end lands in its own scroll event after the finger lifts", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    vi.advanceTimersByTime(500);
    timeline.layout.holdScrollWrites();
    timeline.growLast(120);
    timeline.keeper.reconcile();
    const issuedAt = performance.now();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);

    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_450);
    const reading = timeline.topOf("r9");
    timeline.touch("touchend");
    timeline.layout.landScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.nativeScroll(1_620);

    expect(timeline.keeper.isAttached()).toBe(false);
    expect(timeline.layout.scrollTop).toBe(1_620);
    timeline.keeper.reconcile();
    timeline.layout.frame();
    vi.advanceTimersByTime(issuedAt + 149 - performance.now());
    timeline.keeper.reconcile();
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.keeper.isAttached()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(timeline.writes.mock.calls).toEqual([[1_620], [1_450]]);
    expect(timeline.layout.scrollTop).toBe(1_450);
    expect(timeline.topOf("r9")).toBe(reading);

    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(2);
    expect(timeline.keeper.isAttached()).toBe(false);
    expect(timeline.layout.scrollTop).toBe(1_450);
    expect(timeline.topOf("r9")).toBe(reading);
    expect(timeline.content.style.transform).toBe("");

    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_620);
    timeline.touch("touchend");
    expect(timeline.keeper.isAttached()).toBe(true);
  });

  function liftAfterReversingAwayFromHeldWriteToEnd(
    timeline: RaceTimeline,
    { beforeLandingWindowEnds }: { beforeLandingWindowEnds?: () => void } = {},
  ) {
    vi.advanceTimersByTime(500);
    timeline.layout.holdScrollWrites();
    timeline.growLast(120);
    if (beforeLandingWindowEnds !== undefined) {
      setTimeout(beforeLandingWindowEnds, 150);
    }
    timeline.keeper.reconcile();
    const issuedAt = performance.now();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_450);
    timeline.layout.layoutScrollTo(1_540);
    const reading = timeline.topOf("r9");
    timeline.touch("touchend");
    vi.advanceTimersByTime(60);
    timeline.layout.layoutScrollTo(1_620);
    return { issuedAt, reading };
  }

  it("writes nothing while momentum reaches an abandoned write's target after the finger lifts, and restores the reader once when its landing window ends", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt, reading } =
      liftAfterReversingAwayFromHeldWriteToEnd(timeline);

    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.keeper.isAttached()).toBe(false);

    timeline.keeper.reconcile();
    timeline.layout.frame();
    vi.advanceTimersByTime(issuedAt + 149 - performance.now());
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.keeper.isAttached()).toBe(false);

    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();
    vi.advanceTimersByTime(1);
    expect(timeline.writes.mock.calls).toEqual([[1_620], [1_540]]);
    expect(timeline.layout.scrollTop).toBe(1_540);
    expect(timeline.topOf("r9")).toBe(reading);

    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(2);
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it.each([
    [
      "a saved position is read",
      (timeline: RaceTimeline) => timeline.keeper.savedPosition(),
    ],
    [
      "a scroll event reports the same offset",
      (timeline: RaceTimeline) => timeline.layout.layoutScrollTo(1_620),
    ],
  ])(
    "restores the reader once when an abandoned write's landing window ends and %s just before the window's timer",
    (_, beforeTimer) => {
      useFrameClock();
      const timeline = createRaceTimeline({ attached: true });
      const { issuedAt, reading } = liftAfterReversingAwayFromHeldWriteToEnd(
        timeline,
        { beforeLandingWindowEnds: () => beforeTimer(timeline) },
      );
      timeline.layout.dropScrollWrite();
      timeline.layout.releaseScrollWrites();

      vi.advanceTimersByTime(issuedAt + 150 - performance.now());
      expect(timeline.writes.mock.calls).toEqual([[1_620], [1_540]]);
      expect(timeline.layout.scrollTop).toBe(1_540);
      expect(timeline.topOf("r9")).toBe(reading);

      timeline.settle();
      expect(timeline.writes).toHaveBeenCalledTimes(2);
      expect(timeline.keeper.isAttached()).toBe(false);
    },
  );

  it("takes the reader to the end once an abandoned write's landing window ends when they jump to the end after the view moved off where it landed", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 80 - performance.now());
    timeline.layout.layoutScrollTo(1_570);
    vi.advanceTimersByTime(issuedAt + 100 - performance.now());
    timeline.keeper.scrollToBottom();
    expect(timeline.writes.mock.calls).toEqual([[1_620]]);

    vi.advanceTimersByTime(issuedAt + 150 - performance.now());
    timeline.settle();
    expect(timeline.writes.mock.calls).toEqual([[1_620], [1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.keeper.isAttached()).toBe(true);
  });

  it("restores an explicitly restored position once an abandoned write's landing window ends, without attaching where that write landed", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 100 - performance.now());
    timeline.keeper.restore({
      rowId: "r3",
      offsetWithinRow: 0,
      atBottom: false,
    });
    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.keeper.isAttached()).toBe(false);

    vi.advanceTimersByTime(issuedAt + 150 - performance.now());
    timeline.settle();
    expect(timeline.writes.mock.calls).toEqual([[1_620], [600]]);
    expect(timeline.layout.scrollTop).toBe(600);
    expect(timeline.topOf("r3")).toBe(0);
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it("restores an explicitly restored position once an abandoned write's landing window ends when a tap came before the restore", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 90 - performance.now());
    timeline.touch("touchstart");
    timeline.touch("touchend");
    vi.advanceTimersByTime(issuedAt + 100 - performance.now());
    timeline.keeper.restore({
      rowId: "r3",
      offsetWithinRow: 0,
      atBottom: false,
    });
    expect(timeline.keeper.isAttached()).toBe(false);

    vi.advanceTimersByTime(issuedAt + 150 - performance.now());
    timeline.settle();
    expect(timeline.writes.mock.calls).toEqual([[1_620], [600]]);
    expect(timeline.layout.scrollTop).toBe(600);
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it("keeps the view where a newer touch moves it after an explicit restore inside an abandoned write's landing window", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 100 - performance.now());
    timeline.keeper.restore({
      rowId: "r3",
      offsetWithinRow: 0,
      atBottom: false,
    });
    vi.advanceTimersByTime(issuedAt + 120 - performance.now());
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_500);
    vi.advanceTimersByTime(issuedAt + 150 - performance.now());
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_500);
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it("keeps the view where a reader drags it after an explicit restore inside an abandoned write's landing window when a remeasure reads the new offset before its scroll event", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 100 - performance.now());
    timeline.keeper.restore({
      rowId: "r3",
      offsetWithinRow: 0,
      atBottom: false,
    });
    vi.advanceTimersByTime(issuedAt + 120 - performance.now());
    timeline.touch("touchstart");
    timeline.layout.bounceTo(1_500);
    timeline.keeper.remeasure();
    timeline.touch("touchend");
    timeline.layout.layoutScrollTo(1_500);
    vi.advanceTimersByTime(issuedAt + 150 - performance.now());

    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_500);

    timeline.settle();
    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_500);
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it("holds the row a programmatic scroll placed at the top when older rows load before an abandoned write's landing window ends", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 100 - performance.now());
    timeline.keeper.scrollTo(600, "auto");
    expect(timeline.layout.scrollTop).toBe(600);
    expect(timeline.topOf("r3")).toBe(0);
    vi.advanceTimersByTime(issuedAt + 120 - performance.now());
    timeline.prependOlder(1, 200);
    timeline.keeper.reconcile();
    vi.advanceTimersByTime(issuedAt + 150 - performance.now());
    timeline.settle();

    expect(timeline.writes.mock.calls).toEqual([[1_620], [600], [800]]);
    expect(timeline.layout.scrollTop).toBe(800);
    expect(timeline.topOf("r3")).toBe(0);
    expect(timeline.keeper.isAttached()).toBe(false);
  });

  it("keeps the view where an abandoned write landed once a newer touch begins inside its landing window", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    timeline.touch("touchstart");
    vi.advanceTimersByTime(90);
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.keeper.isAttached()).toBe(true);
  });

  it("keeps the view where it moved after an abandoned write landed when a remeasure reads the new offset before its scroll event", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 80 - performance.now());
    timeline.layout.bounceTo(1_570);
    timeline.keeper.remeasure();
    timeline.layout.layoutScrollTo(1_570);
    vi.advanceTimersByTime(issuedAt + 150 - performance.now());

    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_570);

    timeline.settle();
    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_570);
  });

  it("keeps the view where an abandoned write landed when a newer touch begins and layout reconciles as its landing window ends, before the window's timer", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    const { issuedAt } = liftAfterReversingAwayFromHeldWriteToEnd(timeline, {
      beforeLandingWindowEnds: () => timeline.keeper.reconcileAfterLayout(),
    });
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(issuedAt + 90 - performance.now());
    timeline.touch("touchstart");
    vi.advanceTimersByTime(issuedAt + 150 - performance.now());

    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_620);

    timeline.touch("touchend");
    timeline.settle();
    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_620);
  });

  it("lets a reader reach the end once the landing window of an abandoned write that never landed has passed", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    vi.advanceTimersByTime(500);
    timeline.layout.holdScrollWrites();
    timeline.growLast(120);
    timeline.keeper.reconcile();
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_450);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();
    expect(timeline.keeper.isAttached()).toBe(false);

    vi.advanceTimersByTime(200);
    timeline.layout.layoutScrollTo(1_620);

    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.keeper.isAttached()).toBe(true);
  });

  function dragAwayFromHeldWriteToEnd(timeline: RaceTimeline): void {
    vi.advanceTimersByTime(500);
    timeline.layout.holdScrollWrites();
    timeline.growLast(120);
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_450);
    expect(timeline.keeper.isAttached()).toBe(false);
  }

  it("leaves a finger that drags away from a held write to the end and back onto it to the reader, keeping that write as the only one outstanding", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    dragAwayFromHeldWriteToEnd(timeline);

    vi.advanceTimersByTime(60);
    timeline.layout.layoutScrollTo(1_620);

    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.keeper.isAttached()).toBe(true);

    vi.advanceTimersByTime(89);
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);

    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.touch("touchend");
    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.keeper.isAttached()).toBe(true);
  });

  it("keeps an abandoned write as the only outstanding write when older rows load before it lands, and leaves the view where it lands to the reader", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    dragAwayFromHeldWriteToEnd(timeline);

    timeline.prependOlder(2, 100);
    timeline.keeper.reconcile();
    timeline.keeper.remeasure();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);

    timeline.layout.landScrollWrite();
    timeline.nativeScroll(timeline.layout.scrollTop);
    const landed = timeline.topOf("r9");
    expect(timeline.layout.heldScrollWrites).toEqual([]);
    expect(timeline.layout.scrollTop).toBe(1_620);

    timeline.layout.releaseScrollWrites();
    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes.mock.calls).toEqual([[1_620]]);
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.topOf("r9")).toBe(landed);
    expect(timeline.keeper.isAttached()).toBe(false);
    expect(timeline.content.style.transform).toBe("");
  });

  it("keeps a held abandoned write as the only outstanding write when a new touch reaches its target and older rows load, until its landing window ends", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    dragAwayFromHeldWriteToEnd(timeline);
    timeline.touch("touchend");

    vi.advanceTimersByTime(60);
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_620);
    expect(timeline.layout.scrollTop).toBe(1_620);
    const reading = timeline.topOf("r9");

    timeline.prependOlder(2, 100);
    timeline.keeper.reconcile();
    timeline.keeper.remeasure();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(1_620);

    vi.advanceTimersByTime(89);
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    expect(timeline.writes).toHaveBeenCalledTimes(1);

    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();
    vi.advanceTimersByTime(1);
    expect(timeline.writes.mock.calls).toEqual([[1_620], [1_820]]);
    expect(timeline.layout.scrollTop).toBe(1_820);
    expect(timeline.topOf("r9")).toBe(reading);

    timeline.touch("touchend");
    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(2);
    expect(timeline.keeper.isAttached()).toBe(true);
  });

  it("leaves a drag onto a dropped abandoned write's target to the reader in the gesture that abandoned it", () => {
    useFrameClock();
    const timeline = createRaceTimeline();
    readRowThreeWithMomentum(timeline);
    prependWithHeldWrite(timeline);
    expect(timeline.layout.heldScrollWrites).toEqual([840]);

    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(810);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.layout.layoutScrollTo(840);
    expect(timeline.layout.scrollTop).toBe(840);
    const reading = timeline.topOf("r3");

    timeline.touch("touchend");
    timeline.settle();

    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(840);
    expect(timeline.topOf("r3")).toBe(reading);
    expect(timeline.content.style.transform).toBe("");
  });

  it("writes the correction for rows that loaded behind an abandoned write once that write's landing window ends without it landing", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    dragAwayFromHeldWriteToEnd(timeline);
    const reading = timeline.topOf("r9");

    timeline.prependOlder(2, 100);
    timeline.keeper.reconcile();
    expect(timeline.layout.heldScrollWrites).toEqual([1_620]);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();

    vi.advanceTimersByTime(149);
    timeline.keeper.reconcile();
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.layout.scrollTop).toBe(1_450);

    vi.advanceTimersByTime(1);
    expect(timeline.writes.mock.calls).toEqual([[1_620], [1_650]]);
    expect(timeline.layout.scrollTop).toBe(1_650);
    expect(timeline.topOf("r9")).toBe(reading);

    timeline.touch("touchend");
    timeline.settle();
    expect(timeline.writes).toHaveBeenCalledTimes(2);
    expect(timeline.topOf("r9")).toBe(reading);
  });

  it("leaves a new touch that reaches a dropped abandoned write's target to the reader", () => {
    useFrameClock();
    const timeline = createRaceTimeline({ attached: true });
    dragAwayFromHeldWriteToEnd(timeline);
    timeline.layout.dropScrollWrite();
    timeline.layout.releaseScrollWrites();
    timeline.touch("touchend");

    vi.advanceTimersByTime(60);
    timeline.touch("touchstart");
    timeline.layout.layoutScrollTo(1_620);

    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.writes).toHaveBeenCalledTimes(1);

    timeline.touch("touchend");
    timeline.settle();
    expect(timeline.layout.scrollTop).toBe(1_620);
    expect(timeline.writes).toHaveBeenCalledTimes(1);
    expect(timeline.keeper.isAttached()).toBe(true);
  });
});
