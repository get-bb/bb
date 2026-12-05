// Reading a sidebar thread before it is clicked: when the pointer rests on its row, when a mouse
// presses it or the keyboard focuses it, and, once the page is idle, the first few rows. A thread
// read this way is kept as one left a moment ago is (`Threads.prefetch` in @bb-box/agents-client),
// so the click shows it at once, and its socket's snapshot then says it again.
//
// Kept cheap: one read per thread a minute at most, two at a time, none for a touch (a finger
// that scrolls the sidebar presses every row it starts on), none while the page is hidden or the
// browser asks to save data.
import { useEffect } from "react";

import { prefetchThread } from "../state/threadViews";

const ROW_SELECTOR = "li[data-thread-item]";
/** How long the pointer stays on a row before it is read: a pointer passing over is not. */
const HOVER_MS = 60;
const MAX_IN_FLIGHT = 2;
/** A thread asked for is not asked for again within this long. */
const REPEAT_AFTER_MS = 60_000;
/** How many of the sidebar's first rows are read when the page is idle. */
const IDLE_ROWS = 3;
const IDLE_START_MS = 1_500;
const IDLE_RETRIES = 5;

type Prefetcher = {
  /** Ask for a thread; `urgent` goes before what waits (a press, not a hover). */
  want(threadId: string, urgent: boolean): void;
};

function createPrefetcher(): Prefetcher {
  const askedAt = new Map<string, number>();
  const waiting: string[] = [];
  let inFlight = 0;
  const pump = () => {
    while (inFlight < MAX_IN_FLIGHT && waiting.length > 0) {
      const threadId = waiting.shift()!;
      inFlight += 1;
      void prefetchThread(threadId)
        .then((result) => {
          // Not connected yet: worth asking again.
          if (result === "offline") askedAt.delete(threadId);
        })
        .finally(() => {
          inFlight -= 1;
          pump();
        });
    }
  };
  return {
    want(threadId, urgent) {
      const at = askedAt.get(threadId);
      const now = performance.now();
      if (at !== undefined && now - at < REPEAT_AFTER_MS) {
        // Asked, still waiting: a press moves it to the front.
        const index = waiting.indexOf(threadId);
        if (urgent && index > 0) waiting.unshift(...waiting.splice(index, 1));
        return;
      }
      askedAt.set(threadId, now);
      if (urgent) waiting.unshift(threadId);
      else waiting.push(threadId);
      pump();
    },
  };
}

const sparing = () =>
  document.visibilityState === "hidden" ||
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
    ?.saveData === true;

/** The thread of the sidebar row the event is in, unless that row is the open thread. */
function rowThreadId(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined;
  const row = target.closest<HTMLElement>(ROW_SELECTOR);
  if (row === null || row.querySelector('[aria-current="page"]') !== null)
    return undefined;
  const key = row.dataset.threadItem;
  return key === undefined || key === "" ? undefined : key;
}

/** Mounted once, by the sidebar: listens on the document for its rows. */
export function useThreadPrefetch(): void {
  useEffect(() => startThreadPrefetch(), []);
}

/** Listen for the sidebar's rows on the document; returns how to stop. */
function startThreadPrefetch(): () => void {
  const prefetcher = createPrefetcher();
  let hover:
    | { threadId: string; timer: ReturnType<typeof setTimeout> }
    | undefined;
  const cancelHover = () => {
    if (hover !== undefined) clearTimeout(hover.timer);
    hover = undefined;
  };
  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const threadId = rowThreadId(event.target);
    if (threadId === hover?.threadId) return;
    cancelHover();
    if (threadId === undefined || sparing()) return;
    hover = {
      threadId,
      timer: setTimeout(() => {
        hover = undefined;
        prefetcher.want(threadId, false);
      }, HOVER_MS),
    };
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.button !== 0) return;
    const threadId = rowThreadId(event.target);
    if (threadId === undefined) return;
    cancelHover();
    prefetcher.want(threadId, true);
  };
  const onFocusIn = (event: FocusEvent) => {
    // A row reached with the keyboard; a press already asked.
    const threadId = rowThreadId(event.target);
    if (threadId !== undefined && !sparing()) prefetcher.want(threadId, false);
  };

  // The first rows, once the page has nothing else to do and the sidebar has its rows.
  let idleTries = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let idleCallback: number | undefined;
  const idle = () => {
    idleCallback = undefined;
    const rows = [...document.querySelectorAll<HTMLElement>(ROW_SELECTOR)]
      .map((row) => rowThreadId(row))
      .filter((threadId): threadId is string => threadId !== undefined)
      .slice(0, IDLE_ROWS);
    if (!sparing())
      for (const threadId of rows) prefetcher.want(threadId, false);
    // No rows yet, or not connected yet (a read that found no connection may be asked again).
    if (++idleTries < IDLE_RETRIES)
      idleTimer = setTimeout(scheduleIdle, IDLE_START_MS * 2);
  };
  const scheduleIdle = () => {
    if (typeof requestIdleCallback === "function") {
      idleCallback = requestIdleCallback(idle, { timeout: 5_000 });
    } else idle();
  };
  idleTimer = setTimeout(scheduleIdle, IDLE_START_MS);

  document.addEventListener("pointerover", onPointerOver, { passive: true });
  document.addEventListener("pointerdown", onPointerDown, {
    capture: true,
    passive: true,
  });
  document.addEventListener("focusin", onFocusIn);
  return () => {
    cancelHover();
    clearTimeout(idleTimer);
    if (idleCallback !== undefined) cancelIdleCallback(idleCallback);
    document.removeEventListener("pointerover", onPointerOver);
    document.removeEventListener("pointerdown", onPointerDown, {
      capture: true,
    });
    document.removeEventListener("focusin", onFocusIn);
  };
}
