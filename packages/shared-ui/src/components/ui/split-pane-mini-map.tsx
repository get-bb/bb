import { ActivityMotion } from "./activity-motion";
import { cn } from "../../lib/utils";

export interface SplitPaneMiniMapSlot {
  paneId: string;
  rect: { x: number; y: number; width: number; height: number };
  isMe: boolean;
  isFocused: boolean;
}

const GLYPH_SIZE = 14;
const GLYPH_PADDING = 1;
const INNER = GLYPH_SIZE - 2 * GLYPH_PADDING;
const OUTLINE_WIDTH = 1;

interface SplitPaneMiniMapProps {
  slots: readonly SplitPaneMiniMapSlot[];
  label: string;
  isWorking?: boolean;
}

function offset(value: number): number {
  return GLYPH_PADDING + value * INNER;
}

function extent(value: number): number {
  return value * INNER;
}

function outlineInset(isFilled: boolean): number {
  return isFilled ? 0 : OUTLINE_WIDTH / 2;
}

export function splitPaneMiniMapSlotGeometry(slot: SplitPaneMiniMapSlot) {
  const inset = outlineInset(slot.isMe);
  return {
    x: offset(slot.rect.x) + inset,
    y: offset(slot.rect.y) + inset,
    width: Math.max(extent(slot.rect.width) - 2 * inset, 0),
    height: Math.max(extent(slot.rect.height) - 2 * inset, 0),
    strokeWidth: slot.isMe ? 0 : OUTLINE_WIDTH,
  };
}

export function splitPaneMiniMapRepresentsFocusedPane(
  slots: readonly SplitPaneMiniMapSlot[],
): boolean {
  return slots.some((slot) => slot.isMe && slot.isFocused);
}

export function SplitPaneMiniMap({
  slots,
  label,
  isWorking = false,
}: SplitPaneMiniMapProps) {
  const representsFocusedPane = splitPaneMiniMapRepresentsFocusedPane(slots);

  return (
    <ActivityMotion
      motion="shine"
      active={isWorking}
      className="pointer-events-none inline-flex shrink-0"
    >
      <svg
        width={GLYPH_SIZE}
        height={GLYPH_SIZE}
        viewBox={`0 0 ${GLYPH_SIZE} ${GLYPH_SIZE}`}
        className={cn(
          "pointer-events-none !size-3.5 shrink-0",
          !representsFocusedPane && "opacity-60",
        )}
        shapeRendering="crispEdges"
        role="img"
        aria-label={label}
      >
        {slots.map((slot) => {
          const geometry = splitPaneMiniMapSlotGeometry(slot);
          return (
            <rect
              key={slot.paneId}
              x={geometry.x}
              y={geometry.y}
              width={geometry.width}
              height={geometry.height}
              strokeWidth={geometry.strokeWidth}
              className={cn(
                slot.isMe
                  ? slot.isFocused
                    ? "fill-primary/70 stroke-none"
                    : "fill-muted-foreground/45 stroke-none"
                  : "fill-none stroke-muted-foreground/30",
              )}
            />
          );
        })}
      </svg>
    </ActivityMotion>
  );
}
