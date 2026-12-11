import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { cn } from "@bb/shared-ui/lib/utils";

export const WIDE_BLOCK_START_OFFSET_VARIABLE = "--md-wide-block-start-offset";

export const WIDE_BLOCK_START_ALIGNED_CLASS_NAME =
  "[--md-wide-block-start-offset:0px]";

export const WideBlockContext = createContext(false);

interface SetMarkdownContentWidthVariableArgs {
  element: HTMLElement;
  width: number;
}

const WIDE_BLOCK_LIMIT_VARIABLE = "--md-wide-block-max";
const WIDE_BLOCK_WIDTH = `max(100%, min(1100px, 100cqw - 2rem, var(${WIDE_BLOCK_LIMIT_VARIABLE}, 100cqw)))`;
const WIDE_BLOCK_START_MARGIN = `var(${WIDE_BLOCK_START_OFFSET_VARIABLE}, calc((100% - ${WIDE_BLOCK_WIDTH}) / 2))`;
const MARKDOWN_CONTENT_WIDTH_VARIABLE = "--md-content-w";

function setMarkdownContentWidthVariable({
  element,
  width,
}: SetMarkdownContentWidthVariableArgs): void {
  if (width <= 0) {
    return;
  }
  element.style.setProperty(MARKDOWN_CONTENT_WIDTH_VARIABLE, `${width}px`);
}

interface WideBlockGeometryRegistration {
  block: HTMLElement;
  clip: HTMLElement | null | undefined;
  content: HTMLElement;
  lastClipWidth: number;
  lastContentWidth: number;
}

type WideBlockLimitMeasurement =
  | { kind: "remove" }
  | { kind: "set"; value: string }
  | { kind: "unchanged" };

interface WideBlockGeometryMeasurement {
  widthLimit: WideBlockLimitMeasurement;
  contentWidth: number;
}

function readWideBlockGeometry(
  registration: WideBlockGeometryRegistration,
): WideBlockGeometryMeasurement | null {
  const { block, content } = registration;
  const clip = (registration.clip ??= findHorizontalClipAncestor(content));
  const contentWidth = content.getBoundingClientRect().width;
  const clipWidth = clip?.clientWidth ?? -1;
  if (
    contentWidth === registration.lastContentWidth &&
    clipWidth === registration.lastClipWidth
  ) {
    return null;
  }
  registration.lastContentWidth = contentWidth;
  registration.lastClipWidth = clipWidth;
  return {
    widthLimit: readWideBlockLimit({ block, clip }),
    contentWidth,
  };
}

const wideBlockGeometryByColumn = new WeakMap<
  Element,
  WideBlockGeometryMeasurement
>();
interface WideBlockColumnState {
  blocks: number;
  unobserveIdleColumn: (() => void) | null;
}

const wideBlockColumns = new WeakMap<Element, WideBlockColumnState>();

function forgetWideBlockColumn(column: Element): void {
  wideBlockGeometryByColumn.delete(column);
  wideBlockColumns.delete(column);
}

function watchIdleWideBlockColumn(
  column: Element,
  state: WideBlockColumnState,
): void {
  if (state.blocks > 0 || wideBlockColumns.get(column) !== state) return;
  if (!column.isConnected || !wideBlockGeometryByColumn.has(column)) {
    forgetWideBlockColumn(column);
    return;
  }
  let idleWidth: number | null = null;
  const unobserve = observeSharedResize(column, {
    read: () => column.getBoundingClientRect().width,
    write: (width) => {
      if (idleWidth === null && width > 0) {
        idleWidth = width;
        return;
      }
      if (width === idleWidth) return;
      unobserve();
      state.unobserveIdleColumn = null;
      forgetWideBlockColumn(column);
    },
  });
  state.unobserveIdleColumn = unobserve;
}

function retainWideBlockColumn(column: Element): () => void {
  let state = wideBlockColumns.get(column);
  if (state === undefined) {
    state = { blocks: 0, unobserveIdleColumn: null };
    wideBlockColumns.set(column, state);
  }
  const retained = state;
  retained.blocks += 1;
  retained.unobserveIdleColumn?.();
  retained.unobserveIdleColumn = null;
  return () => {
    retained.blocks -= 1;
    if (retained.blocks > 0) return;
    queueMicrotask(() => watchIdleWideBlockColumn(column, retained));
  };
}

function wideBlockColumn(content: HTMLElement): Element | null {
  return content.closest('[data-message-column="assistant"]') === null
    ? null
    : content.closest("[data-timeline-row-list]");
}

function observeWideBlockGeometry(
  registration: WideBlockGeometryRegistration,
): () => void {
  const phases = {
    read: () => readWideBlockGeometry(registration),
    write: (measurement: WideBlockGeometryMeasurement | null) => {
      if (measurement === null) return;
      setMarkdownContentWidthVariable({
        element: registration.block,
        width: measurement.contentWidth,
      });
      applyWideBlockLimit({
        block: registration.block,
        measurement: measurement.widthLimit,
      });
    },
  };
  let unobserveClip: (() => void) | null = null;
  let clipFrame: number | null = null;
  const observeClip = () => {
    const clip = registration.clip;
    if (clip && clip !== registration.content) {
      clipFrame = requestAnimationFrame(() => {
        clipFrame = null;
        unobserveClip = observeSharedResize(clip, phases);
      });
    }
  };
  const column = wideBlockColumn(registration.content);
  const releaseColumn = column === null ? null : retainWideBlockColumn(column);
  const remembered =
    column === null ? undefined : wideBlockGeometryByColumn.get(column);
  if (remembered === undefined) {
    const measured = phases.read();
    observeClip();
    phases.write(measured);
    if (column !== null && measured !== null) {
      wideBlockGeometryByColumn.set(column, measured);
    }
  } else {
    phases.write(remembered);
  }
  const unobserveContent = observeSharedResize(registration.content, {
    read: () => {
      const firstRead = registration.clip === undefined;
      const measurement = phases.read();
      if (firstRead) observeClip();
      return measurement;
    },
    write: (measurement) => {
      if (measurement !== null && column !== null) {
        wideBlockGeometryByColumn.set(column, measurement);
      }
      phases.write(measurement);
    },
  });
  return () => {
    releaseColumn?.();
    unobserveContent();
    unobserveClip?.();
    if (clipFrame !== null) cancelAnimationFrame(clipFrame);
  };
}

function useWideBlockGeometry() {
  const blockRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const block = blockRef.current;
    const content = block?.closest<HTMLElement>("[data-markdown-preview]");
    if (!block || !content || typeof ResizeObserver === "undefined") {
      return;
    }
    return observeWideBlockGeometry({
      block,
      clip: undefined,
      content,
      lastClipWidth: -1,
      lastContentWidth: -1,
    });
  }, []);

  return blockRef;
}

const HORIZONTAL_CLIP_OVERFLOW_VALUES = new Set([
  "hidden",
  "clip",
  "auto",
  "scroll",
]);

function findHorizontalClipAncestor(element: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = element;
  while (current && current !== document.body) {
    if (
      HORIZONTAL_CLIP_OVERFLOW_VALUES.has(getComputedStyle(current).overflowX)
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function readWideBlockLimit({
  block,
  clip,
}: {
  block: HTMLElement;
  clip: HTMLElement | null;
}): WideBlockLimitMeasurement {
  const parent = block.parentElement;
  if (!clip || !parent) {
    return { kind: "remove" };
  }
  const parentStyle = getComputedStyle(parent);
  const parentPaddingLeft =
    parent.getBoundingClientRect().left + parent.clientLeft + clip.scrollLeft;
  const parentLeft = parentPaddingLeft + cssPixels(parentStyle.paddingLeft);
  const parentRight =
    parentPaddingLeft +
    parent.clientWidth -
    cssPixels(parentStyle.paddingRight);
  const parentWidth = parentRight - parentLeft;
  if (parentWidth <= 0) {
    return { kind: "unchanged" };
  }
  const clipLeft = clip.getBoundingClientRect().left + clip.clientLeft;
  const clipRight = clipLeft + clip.clientWidth;
  const endRoom = Math.max(0, clipRight - parentRight);
  if (
    parentStyle.getPropertyValue(WIDE_BLOCK_START_OFFSET_VARIABLE).trim() !== ""
  ) {
    return { kind: "set", value: `calc(${parentWidth + endRoom}px - 1rem)` };
  }
  const room = Math.min(Math.max(0, parentLeft - clipLeft), endRoom);
  return { kind: "set", value: `calc(${parentWidth + 2 * room}px - 2rem)` };
}

function applyWideBlockLimit({
  block,
  measurement,
}: {
  block: HTMLElement;
  measurement: WideBlockLimitMeasurement;
}): void {
  if (measurement.kind === "remove") {
    block.style.removeProperty(WIDE_BLOCK_LIMIT_VARIABLE);
  } else if (measurement.kind === "set") {
    block.style.setProperty(WIDE_BLOCK_LIMIT_VARIABLE, measurement.value);
  }
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function WideBlock(props: WideBlockProps) {
  if (!useContext(WideBlockContext)) {
    return (
      <div className={cn("max-w-full overflow-x-auto", props.className)}>
        {props.children}
      </div>
    );
  }
  return <GrowingWideBlock {...props} />;
}

interface WideBlockProps {
  fit: "content" | "fill";
  className?: string;
  children: ReactNode;
}

function GrowingWideBlock({ fit, className, children }: WideBlockProps) {
  const blockRef = useWideBlockGeometry();

  return (
    <div
      ref={blockRef}
      data-wide-block={fit}
      className={className}
      style={{
        width: WIDE_BLOCK_WIDTH,
        marginInlineStart: WIDE_BLOCK_START_MARGIN,
        marginInlineEnd: `calc(100% - ${WIDE_BLOCK_WIDTH} - ${WIDE_BLOCK_START_MARGIN})`,
      }}
    >
      {fit === "fill" ? (
        children
      ) : (
        <div
          className="w-max max-w-full overflow-x-auto"
          style={{
            minWidth: `min(var(${MARKDOWN_CONTENT_WIDTH_VARIABLE}, 100%), 100%)`,
            marginInlineStart: `var(${WIDE_BLOCK_START_OFFSET_VARIABLE}, auto)`,
            marginInlineEnd: "auto",
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
