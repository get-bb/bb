const motionTiming = { duration: 150, easing: "ease-out" };
const rowTravel = (height: number) => Math.min(height, 40);
// Fades are the expensive part: every removed row gets a deep clone and every
// clone and entering row gets its own animation, and the layout reads in
// between force synchronous reflows.
const MAX_FADED_ROWS_PER_UPDATE = 40;

type RowPosition = { top: number; left: number; width: number; height: number };
/** Where the next retained row below starts, at the start and the end of a pass. */
type Edge = { from: number; to: number };

/** A row travelling with its shelf is cut off where the next row below begins, so an opening
 * or closing shelf slides out from under the row beneath it instead of passing over it. Its
 * bottom and that row's top travel with the same timing, so the cut is linear between the two
 * ends; a negative inset means nothing is cut. */
function clipFrames(bottom: Edge, edge: Edge | undefined) {
  if (edge === undefined) return null;
  const from = bottom.from - edge.from;
  const to = bottom.to - edge.to;
  if (from <= 0 && to <= 0) return null;
  return [
    `inset(0px 0px ${from}px 0px)`,
    `inset(0px 0px ${to}px 0px)`,
  ] as const;
}

function progress(animation: Animation) {
  return animation.playState === "finished"
    ? 1
    : (animation.effect?.getComputedTiming().progress ?? 0);
}

/** The list must be
 * positioned so every direct child's offsetTop has the same origin. */
export function createSidebarListMotion(parent: HTMLUListElement) {
  let positions: Map<HTMLElement, RowPosition> | null = null;
  let disposed = false;
  const reducedMotion = parent.ownerDocument.defaultView?.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  const running = new Map<
    HTMLElement,
    { animation: Animation; offset: number }
  >();
  const entering = new Map<
    HTMLElement,
    { animation: Animation; travel: number }
  >();
  const exiting = new Map<HTMLElement, Animation>();
  let released: Map<HTMLElement, number> | null = null;

  const remainingOffset = (node: HTMLElement) => {
    const current = running.get(node);
    const run = current
      ? current.offset * (1 - progress(current.animation))
      : 0;
    const entry = entering.get(node);
    const enter = entry ? entry.travel * (1 - progress(entry.animation)) : 0;
    return run + enter;
  };
  const clearFades = () => {
    for (const entry of entering.values()) entry.animation.cancel();
    for (const animation of exiting.values()) animation.cancel();
    for (const node of exiting.keys()) node.remove();
    entering.clear();
    exiting.clear();
  };
  const fadeOut = (
    node: HTMLElement,
    position: RowPosition,
    travel: number,
    edge: Edge | undefined,
  ) => {
    if (position.height === 0) return;
    const clone = node.cloneNode(true) as HTMLElement;
    for (const element of [clone, ...clone.querySelectorAll("*")]) {
      for (const attribute of Array.from(element.attributes)) {
        if (
          (attribute.name === "id" &&
            element.namespaceURI !== "http://www.w3.org/2000/svg") ||
          attribute.name === "data-thread-item" ||
          attribute.name === "data-thread-selection-safe" ||
          attribute.name === "data-testid"
        ) {
          element.removeAttribute(attribute.name);
        }
      }
    }
    clone.setAttribute("aria-hidden", "true");
    clone.inert = true;
    Object.assign(clone.style, {
      position: "absolute",
      top: `${position.top + remainingOffset(node)}px`,
      left: `${position.left}px`,
      width: `${position.width}px`,
      height: `${position.height}px`,
      margin: "0",
      boxSizing: "border-box",
      contentVisibility: "visible",
      transform: "none",
      transition: "none",
      pointerEvents: "none",
    });
    parent.append(clone);
    const entry = entering.get(node);
    const entryProgress = entry ? progress(entry.animation) : 1;
    const bottom = position.top + remainingOffset(node) + position.height;
    const clip = clipFrames({ from: bottom, to: bottom + travel }, edge);
    const animation = clone.animate(
      [
        {
          opacity: entryProgress,
          transform: "translateY(0px)",
          ...(clip && { clipPath: clip[0] }),
        },
        {
          opacity: 0,
          transform: `translateY(${travel}px)`,
          ...(clip && { clipPath: clip[1] }),
        },
      ],
      motionTiming,
    );
    exiting.set(clone, animation);
    animation.addEventListener(
      "finish",
      () => {
        clone.remove();
        exiting.delete(clone);
      },
      { once: true },
    );
  };

  const cancel = (node: HTMLElement) => {
    running.get(node)?.animation.cancel();
    running.delete(node);
  };
  const suspend = () => {
    for (const node of running.keys()) cancel(node);
    clearFades();
    positions = null;
    released = null;
  };
  const move = (node: HTMLElement, offset: number) => {
    cancel(node);
    const entry = entering.get(node);
    if (entry) entry.travel = 0;
    if (offset === 0 && !entry) return;
    const animation = node.animate(
      [
        { transform: `translateY(${offset}px)` },
        { transform: "translateY(0px)" },
      ],
      motionTiming,
    );
    running.set(node, { animation, offset });
    animation.addEventListener(
      "finish",
      () => {
        if (running.get(node)?.animation === animation) running.delete(node);
      },
      { once: true },
    );
  };

  return {
    update(animate: boolean) {
      if (disposed) return;
      const next = new Map(
        Array.from(parent.children)
          .filter(
            (node): node is HTMLElement =>
              node instanceof HTMLElement && !exiting.has(node),
          )
          .map((node) => [
            node,
            {
              top: node.offsetTop,
              left: node.offsetLeft,
              width: node.offsetWidth,
              height: node.offsetHeight,
            },
          ]),
      );
      let fadeCount = 0;
      if (positions !== null) {
        for (const [node, position] of positions) {
          if (!next.has(node) && position.height > 0) fadeCount++;
        }
        for (const [node, position] of next) {
          if (!positions.has(node) && position.height > 0) fadeCount++;
        }
      }
      const shouldAnimate =
        animate &&
        positions !== null &&
        !reducedMotion?.matches &&
        fadeCount <= MAX_FADED_ROWS_PER_UPDATE;
      const movedDelta = new Map<HTMLElement, number>();
      const nextOrder = [...next.keys()];
      const oldOrder = positions === null ? [] : [...positions.keys()];
      const ridingDelta = (
        order: readonly HTMLElement[],
        index: number,
        retained: (node: HTMLElement) => boolean,
      ) => {
        for (let cursor = index - 1; cursor >= 0; cursor--) {
          const node = order[cursor]!;
          const delta = movedDelta.get(node);
          if (delta !== undefined) return delta;
          if (retained(node)) return remainingOffset(node);
        }
        return undefined;
      };
      // The first row after `index` in `order` that is in both layouts, as it is seen now and
      // where it comes to rest.
      const edgeBelow = (
        order: readonly HTMLElement[],
        index: number,
      ): Edge | undefined => {
        for (let cursor = index + 1; cursor < order.length; cursor++) {
          const node = order[cursor]!;
          const position = next.get(node);
          if (
            position === undefined ||
            !positions!.has(node) ||
            position.height === 0
          )
            continue;
          return {
            from:
              position.top + (movedDelta.get(node) ?? remainingOffset(node)),
            to: position.top,
          };
        }
        return undefined;
      };
      if (!shouldAnimate) clearFades();
      else {
        for (const [node, position] of next) {
          const previousTop = positions!.get(node)?.top;
          if (previousTop === undefined || previousTop === position.top)
            continue;
          movedDelta.set(
            node,
            previousTop + remainingOffset(node) - position.top,
          );
        }
        for (const [node, position] of positions!) {
          if (next.has(node)) continue;
          const delta = ridingDelta(oldOrder, oldOrder.indexOf(node), (n) =>
            next.has(n),
          );
          fadeOut(
            node,
            position,
            delta === undefined ? rowTravel(position.height) : -delta,
            edgeBelow(oldOrder, oldOrder.indexOf(node)),
          );
        }
      }
      for (const [node, entry] of entering) {
        if (!next.has(node)) {
          entry.animation.cancel();
          entering.delete(node);
        }
      }
      for (const node of running.keys()) {
        if (!shouldAnimate || !next.has(node)) cancel(node);
      }
      if (shouldAnimate) {
        for (const [index, node] of nextOrder.entries()) {
          const position = next.get(node)!;
          const previousTop = positions!.get(node)?.top;
          if (previousTop === undefined) {
            if (position.height > 0) {
              const delta = ridingDelta(nextOrder, index, (n) =>
                positions!.has(n),
              );
              const travel =
                delta === undefined ? -rowTravel(position.height) : delta;
              const bottom = position.top + position.height;
              const clip = clipFrames(
                { from: bottom + travel, to: bottom },
                edgeBelow(nextOrder, index),
              );
              const animation = node.animate(
                [
                  {
                    opacity: 0,
                    transform: `translateY(${travel}px)`,
                    ...(clip && { clipPath: clip[0] }),
                  },
                  {
                    opacity: 1,
                    transform: "translateY(0px)",
                    ...(clip && { clipPath: clip[1] }),
                  },
                ],
                motionTiming,
              );
              entering.set(node, { animation, travel });
              animation.addEventListener(
                "finish",
                () => {
                  if (entering.get(node)?.animation === animation)
                    entering.delete(node);
                },
                { once: true },
              );
            }
            continue;
          }
          const delta = movedDelta.get(node);
          // Computed progress includes the effect's easing. Only our own
          // translate is carried forward; dnd-kit's transforms are never read.
          if (delta !== undefined) move(node, delta);
        }
      }
      if (released !== null) {
        if (!reducedMotion?.matches) {
          for (const [node, position] of next) {
            const top = released.get(node);
            if (top !== undefined) move(node, top - position.top);
          }
        }
        released = null;
      }
      positions = next;
    },
    release() {
      suspend();
      const origin = parent.getBoundingClientRect().top;
      released = new Map(
        Array.from(parent.children)
          .filter(
            (node): node is HTMLElement =>
              node instanceof HTMLElement && !exiting.has(node),
          )
          .map((node) => [node, node.getBoundingClientRect().top - origin]),
      );
    },
    suspend,
    dispose() {
      suspend();
      disposed = true;
    },
  };
}
