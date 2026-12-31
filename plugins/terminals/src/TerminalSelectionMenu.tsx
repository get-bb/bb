import { useEffect, useMemo, useRef } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Icon } from "@/components/ui/icon";
import { preventOverlayTriggerSelection } from "@/components/ui/overlay-trigger";
import { usePortalScopeProps } from "@/lib/portal-scope";
import type { TerminalSelection } from "./terminal-selection";

const EDGE_PADDING_PX = 8;

interface TerminalSelectionMenuProps {
  selection: TerminalSelection | null;
  onAddToChat: ((text: string) => void) | null;
  onDismiss: () => void;
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, EDGE_PADDING_PX), max - EDGE_PADDING_PX);
}

function selectionPoint({ anchorPoint, rect }: TerminalSelection): DOMRect {
  return new DOMRect(
    clamp(anchorPoint?.x ?? rect.left + rect.width / 2, window.innerWidth),
    clamp(anchorPoint?.y ?? rect.top, window.innerHeight),
    0,
    0,
  );
}

export function TerminalSelectionMenu({
  selection,
  onAddToChat,
  onDismiss,
}: TerminalSelectionMenuProps) {
  const portalScopeProps = usePortalScopeProps();
  const touchPressRef = useRef(false);
  const anchorRef = useMemo(() => {
    const point = selection === null ? null : selectionPoint(selection);
    return {
      current: { getBoundingClientRect: () => point ?? new DOMRect() },
    };
  }, [selection]);

  useEffect(() => {
    if (selection === null) return;
    window.addEventListener("scroll", onDismiss, true);
    window.addEventListener("resize", onDismiss);
    return () => {
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("resize", onDismiss);
    };
  }, [selection, onDismiss]);

  if (selection === null || onAddToChat === null) return null;
  const { anchorSide, text } = selection;

  return (
    <PopoverPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <PopoverPrimitive.Anchor virtualRef={anchorRef} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          role="group"
          aria-label="Selection actions"
          data-touch-selection-passthrough
          side={anchorSide ?? "top"}
          align="center"
          sideOffset={6}
          collisionPadding={EDGE_PADDING_PX}
          className="pointer-events-auto z-50 flex w-auto items-center rounded-md border bg-popover p-0.5 text-popover-foreground shadow-md outline-none"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className="inline-flex cursor-pointer select-none items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-7 max-md:pointer-coarse:px-2 max-md:pointer-coarse:py-1"
            onMouseDown={preventOverlayTriggerSelection}
            onPointerDown={(event) => {
              if (event.pointerType === "mouse") return;
              event.preventDefault();
              touchPressRef.current = true;
            }}
            onPointerUp={() => {
              if (!touchPressRef.current) return;
              touchPressRef.current = false;
              onAddToChat(text);
            }}
            onPointerCancel={() => {
              touchPressRef.current = false;
            }}
            onClick={() => onAddToChat(text)}
          >
            <Icon
              name="MessageSquarePlus"
              className="size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            Add to chat
          </button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
