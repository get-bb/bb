import { useSyncExternalStore } from "react";
import type { ThreadQueuedMessage } from "@bb/domain";
import { useCompactPointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { queuedMessageHasWaitLine } from "@/lib/queued-message-wait";

export const QUEUED_MESSAGES_COLLAPSED_HEIGHT = 44;
const DRAWER_MIN_MAX_HEIGHT = 198;
const DRAWER_MAX_MAX_HEIGHT = 360;
const DRAWER_VIEWPORT_SHARE = 0.3;
const DRAWER_CHROME_HEIGHT = 1 + 32 + 18 + 12 + 2;
const DRAWER_LIST_PADDING = 4;
export const QUEUED_MESSAGES_TIMELINE_RESERVE = 96;

interface QueuedMessageRowMetrics {
  rowHeight: number;
  secondLineHeight: number;
  senderPillLineHeight: number;
  groupDividerHeight: number;
}

const FINE_POINTER_QUEUED_MESSAGE_ROW_METRICS: QueuedMessageRowMetrics = {
  rowHeight: 33,
  secondLineHeight: 16,
  senderPillLineHeight: 22,
  groupDividerHeight: 0,
};

const COARSE_POINTER_QUEUED_MESSAGE_ROW_METRICS: QueuedMessageRowMetrics = {
  rowHeight: 49,
  secondLineHeight: 2,
  senderPillLineHeight: 8,
  groupDividerHeight: 44,
};

export interface QueuedMessagesDrawerViewport {
  viewportHeight: number;
  compactTouch: boolean;
}

export function queuedMessageRowMetrics(
  compactTouch: boolean,
): QueuedMessageRowMetrics {
  return compactTouch
    ? COARSE_POINTER_QUEUED_MESSAGE_ROW_METRICS
    : FINE_POINTER_QUEUED_MESSAGE_ROW_METRICS;
}

function queuedMessageSecondLineHeight(
  queuedMessage: ThreadQueuedMessage,
  processingMessageId: string | null,
  rowMetrics: QueuedMessageRowMetrics,
): number {
  if (
    queuedMessage.initiator === "agent" &&
    queuedMessage.senderThreadId !== null &&
    queuedMessage.payload.kind !== "retry"
  ) {
    return rowMetrics.senderPillLineHeight;
  }
  if (
    (queuedMessage.initiator === "agent" &&
      queuedMessage.payload.kind !== "retry") ||
    queuedMessageHasWaitLine(queuedMessage) ||
    queuedMessage.id === processingMessageId
  ) {
    return rowMetrics.secondLineHeight;
  }
  return 0;
}

function getViewportShareMaxHeight(viewportHeight: number): number {
  return Math.min(
    DRAWER_MAX_MAX_HEIGHT,
    Math.max(
      DRAWER_MIN_MAX_HEIGHT,
      Math.floor(viewportHeight * DRAWER_VIEWPORT_SHARE),
    ),
  );
}

function getQueuedMessagesDrawerMinHeight(compactTouch: boolean): number {
  return (
    DRAWER_CHROME_HEIGHT +
    DRAWER_LIST_PADDING +
    queuedMessageRowMetrics(compactTouch).rowHeight
  );
}

export function getQueuedMessagesDrawerMaxHeight({
  viewport,
  availableSurfaceHeight,
}: {
  viewport: QueuedMessagesDrawerViewport;
  availableSurfaceHeight: number | null;
}): number {
  const viewportShareMaxHeight = getViewportShareMaxHeight(
    viewport.viewportHeight,
  );
  if (!viewport.compactTouch || availableSurfaceHeight === null) {
    return viewportShareMaxHeight;
  }
  return Math.min(
    viewportShareMaxHeight,
    Math.max(
      getQueuedMessagesDrawerMinHeight(viewport.compactTouch),
      availableSurfaceHeight - QUEUED_MESSAGES_TIMELINE_RESERVE,
    ),
  );
}

function getQueuedMessagesRowsHeight({
  queuedMessages,
  processingMessageId,
  rowMetrics,
}: {
  queuedMessages: readonly ThreadQueuedMessage[];
  processingMessageId: string | null;
  rowMetrics: QueuedMessageRowMetrics;
}): number {
  if (queuedMessages.length === 0) return rowMetrics.rowHeight;
  const groupDividerHeight =
    queuedMessages.length < 2 ? 0 : rowMetrics.groupDividerHeight;
  return queuedMessages.reduce(
    (total, queuedMessage) =>
      total +
      rowMetrics.rowHeight +
      queuedMessageSecondLineHeight(
        queuedMessage,
        processingMessageId,
        rowMetrics,
      ),
    groupDividerHeight,
  );
}

export function getQueuedMessagesDrawerHeight({
  queuedMessages,
  processingMessageId,
  viewport,
  availableSurfaceHeight,
}: {
  queuedMessages: readonly ThreadQueuedMessage[];
  processingMessageId: string | null;
  viewport: QueuedMessagesDrawerViewport;
  availableSurfaceHeight: number | null;
}): number {
  return Math.min(
    getQueuedMessagesDrawerMaxHeight({ viewport, availableSurfaceHeight }),
    DRAWER_CHROME_HEIGHT +
      DRAWER_LIST_PADDING +
      getQueuedMessagesRowsHeight({
        queuedMessages,
        processingMessageId,
        rowMetrics: queuedMessageRowMetrics(viewport.compactTouch),
      }),
  );
}

function subscribeToViewportResize(onChange: () => void): () => void {
  const visualViewport = window.visualViewport;
  visualViewport?.addEventListener("resize", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    visualViewport?.removeEventListener("resize", onChange);
    window.removeEventListener("resize", onChange);
  };
}

function readViewportHeight(): number {
  const visualViewport = window.visualViewport;
  if (!visualViewport) return window.innerHeight;
  return Math.round(visualViewport.height * visualViewport.scale);
}

function readServerViewportHeight(): number {
  return 0;
}

function useVisualViewportHeight(): number {
  return useSyncExternalStore(
    subscribeToViewportResize,
    readViewportHeight,
    readServerViewportHeight,
  );
}

export function useQueuedMessagesDrawerViewport(): QueuedMessagesDrawerViewport {
  return {
    viewportHeight: useVisualViewportHeight(),
    compactTouch: useCompactPointerCoarse(),
  };
}
