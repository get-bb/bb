import { useSyncExternalStore } from "react";
import type { ThreadQueuedMessage } from "@bb/domain";
import { useCompactPointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { queuedMessageHasWaitLine } from "@/lib/queued-message-wait";

export const QUEUED_MESSAGES_COLLAPSED_HEIGHT = 44;
const DRAWER_MIN_MAX_HEIGHT = 198;
const DRAWER_MAX_MAX_HEIGHT = 360;
const DRAWER_VIEWPORT_SHARE = 0.3;
const DRAWER_HEADER_HEIGHT = 32;
const DRAWER_FIXED_HEIGHT = 1 + 18 + 12 + 2;
const DRAWER_LIST_PADDING = 4;
export const QUEUED_MESSAGES_TIMELINE_RESERVE = 96;

export const QUEUED_MESSAGE_ROW_HEIGHT = 33;
const QUEUED_MESSAGE_SECOND_LINE_HEIGHT = 16;
const QUEUED_MESSAGE_SENDER_PILL_LINE_HEIGHT = 22;

export interface QueuedMessagesDrawerViewport {
  viewportHeight: number;
  compactTouch: boolean;
}

function queuedMessageSecondLineHeight(
  queuedMessage: ThreadQueuedMessage,
  processingMessageId: string | null,
): number {
  if (
    queuedMessage.initiator === "agent" &&
    queuedMessage.senderThreadId !== null &&
    queuedMessage.payload.kind !== "retry"
  ) {
    return QUEUED_MESSAGE_SENDER_PILL_LINE_HEIGHT;
  }
  if (
    (queuedMessage.initiator === "agent" &&
      queuedMessage.payload.kind !== "retry") ||
    queuedMessageHasWaitLine(queuedMessage) ||
    queuedMessage.id === processingMessageId
  ) {
    return QUEUED_MESSAGE_SECOND_LINE_HEIGHT;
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

const DRAWER_MIN_HEIGHT =
  DRAWER_FIXED_HEIGHT +
  DRAWER_HEADER_HEIGHT +
  DRAWER_LIST_PADDING +
  QUEUED_MESSAGE_ROW_HEIGHT;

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
      DRAWER_MIN_HEIGHT,
      availableSurfaceHeight - QUEUED_MESSAGES_TIMELINE_RESERVE,
    ),
  );
}

function getQueuedMessagesRowsHeight({
  queuedMessages,
  processingMessageId,
}: {
  queuedMessages: readonly ThreadQueuedMessage[];
  processingMessageId: string | null;
}): number {
  if (queuedMessages.length === 0) return QUEUED_MESSAGE_ROW_HEIGHT;
  return queuedMessages.reduce(
    (total, queuedMessage) =>
      total +
      QUEUED_MESSAGE_ROW_HEIGHT +
      queuedMessageSecondLineHeight(queuedMessage, processingMessageId),
    0,
  );
}

export function getQueuedMessagesDrawerHeight({
  queuedMessages,
  processingMessageId,
  viewport,
  availableSurfaceHeight,
  headerHeight,
  listHeight,
}: {
  headerHeight?: number | null;
  listHeight?: number | null;
  queuedMessages: readonly ThreadQueuedMessage[];
  processingMessageId: string | null;
  viewport: QueuedMessagesDrawerViewport;
  availableSurfaceHeight: number | null;
}): number {
  return Math.min(
    getQueuedMessagesDrawerMaxHeight({ viewport, availableSurfaceHeight }),
    DRAWER_FIXED_HEIGHT +
      (headerHeight ?? DRAWER_HEADER_HEIGHT) +
      (listHeight ??
        DRAWER_LIST_PADDING +
          getQueuedMessagesRowsHeight({ queuedMessages, processingMessageId })),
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
