const DRAG_DOWN_THRESHOLD_PX = 4;

export interface SelectionAnchorPoint {
  x: number;
  y: number;
}

export interface SelectionAnchor {
  point: SelectionAnchorPoint;
  side: "top" | "bottom";
}

export interface TerminalSelection {
  text: string;
  rect: DOMRect;
  anchorPoint?: SelectionAnchorPoint;
  anchorSide?: SelectionAnchor["side"];
}

export function anchorPointFromMouseEvent(
  event: Pick<MouseEvent, "clientX" | "clientY">,
): SelectionAnchorPoint {
  return { x: event.clientX, y: event.clientY };
}

export function selectionAnchorFromPointerRelease(
  start: SelectionAnchorPoint | null,
  release: Pick<MouseEvent, "clientX" | "clientY">,
): SelectionAnchor {
  const point = anchorPointFromMouseEvent(release);
  const draggedDown =
    start !== null && point.y - start.y > DRAG_DOWN_THRESHOLD_PX;
  return { point, side: draggedDown ? "bottom" : "top" };
}
