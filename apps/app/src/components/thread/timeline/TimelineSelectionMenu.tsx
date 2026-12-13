import {
  useEffect,
  useMemo,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { preventOverlayTriggerSelection } from "@bb/shared-ui/overlay-trigger";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { Icon } from "@bb/shared-ui/icon";
import { PluginItemIcon } from "@/components/plugin/PluginIcon";
import {
  firstClientRect,
  readSelectedMessageMarkdown,
  type MessageProseSelection,
} from "./SelectableMessageProse.js";
import type { ThreadTimelineMessageAction } from "./types.js";

const SELECTION_ACTION_BUTTON_CLASS =
  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-foreground transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring select-none disabled:pointer-events-none disabled:opacity-40 max-md:pointer-coarse:min-h-7 max-md:pointer-coarse:px-2 max-md:pointer-coarse:py-1";
const SELECTION_MENU_COLLISION_PADDING = 8;
const SELECTION_MENU_CONTENT_CLASS =
  "pointer-events-auto z-50 flex w-auto items-center gap-0.5 rounded-md border bg-popover p-0.5 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95";

export interface TimelineSelectionMenuProps {
  selection: MessageProseSelection | null;
  onAddToChat?: (text: string) => void;
  actions?: readonly ThreadTimelineMessageAction[];
  onDismiss: () => void;
  container?: HTMLElement | null;
}

interface SelectionAnchorElement {
  contextElement?: Element;
  getBoundingClientRect: () => DOMRect;
  hold: () => void;
  release: () => void;
}

const DETACHED_ANCHOR: SelectionAnchorElement = {
  getBoundingClientRect: () => new DOMRect(0, 0, 0, 0),
  hold: () => {},
  release: () => {},
};

function liveSelectionRange(): Range | null {
  const live = window.getSelection();
  if (live === null || live.rangeCount === 0 || live.isCollapsed) return null;
  return live.getRangeAt(0);
}

function findClippingAncestor(element: HTMLElement): HTMLElement | undefined {
  for (
    let ancestor = element.parentElement;
    ancestor !== null;
    ancestor = ancestor.parentElement
  ) {
    const style = getComputedStyle(ancestor);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      return ancestor;
    }
  }
  return undefined;
}

function clampWithin(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function visibleBounds(boundary: HTMLElement | undefined): DOMRect {
  return (
    boundary?.getBoundingClientRect() ??
    new DOMRect(0, 0, window.innerWidth, window.innerHeight)
  );
}

function createSelectionAnchor(
  selection: MessageProseSelection,
  boundary: HTMLElement | undefined,
): SelectionAnchorElement {
  const side = selection.anchorSide ?? "top";
  const bounds = typeof window === "undefined" ? null : visibleBounds(boundary);
  const inset = SELECTION_MENU_COLLISION_PADDING;
  const pointLeft =
    selection.anchorPoint?.x ?? selection.rect.left + selection.rect.width / 2;
  const pointTop =
    selection.anchorPoint?.y ??
    (side === "bottom" ? selection.rect.bottom : selection.rect.top);
  const left =
    bounds === null
      ? pointLeft
      : clampWithin(pointLeft, bounds.left + inset, bounds.right - inset);
  const top =
    bounds === null
      ? pointTop
      : clampWithin(pointTop, bounds.top + inset, bounds.bottom - inset);
  const range =
    selection.virtualRoot || typeof window === "undefined"
      ? null
      : liveSelectionRange();
  const start = range?.startContainer ?? null;
  const contextElement =
    start instanceof Element ? start : (start?.parentElement ?? undefined);
  const liveRect = () => {
    const rect = range === null ? null : firstClientRect(range);
    return new DOMRect(
      left + (rect === null ? 0 : rect.left - selection.rect.left),
      top + (rect === null ? 0 : rect.top - selection.rect.top),
      0,
      0,
    );
  };
  let held: DOMRect | null = null;
  return {
    ...(contextElement === undefined ? {} : { contextElement }),
    getBoundingClientRect: () => held ?? liveRect(),
    hold: () => {
      held = liveRect();
    },
    release: () => {
      held = null;
    },
  };
}

interface SelectionMenuButton {
  key: string;
  icon: ReactNode;
  label: string;
  disabled: boolean;
  activate: () => void;
}

const SELECTION_ICON_CLASS = "size-3.5 text-muted-foreground";

function messageActionButton(
  action: ThreadTimelineMessageAction,
): SelectionMenuButton {
  return {
    key: action.key,
    icon: (
      <PluginItemIcon
        pluginId={action.pluginId}
        icon={action.icon}
        className={SELECTION_ICON_CLASS}
      />
    ),
    label: action.label,
    disabled: action.disabled,
    activate: () => {
      void action.run("selection");
    },
  };
}

function ActionButton({
  action,
  onDismiss,
}: {
  action: SelectionMenuButton;
  onDismiss: () => void;
}) {
  const ignoreNextClickRef = useRef(false);
  const activate = () => {
    flushSync(() => {
      action.activate();
      onDismiss();
    });
  };
  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse") return;
    event.preventDefault();
    ignoreNextClickRef.current = true;
  };
  const handlePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" || !ignoreNextClickRef.current) return;
    activate();
  };
  return (
    <button
      type="button"
      disabled={action.disabled}
      className={SELECTION_ACTION_BUTTON_CLASS}
      onMouseDown={(event: MouseEvent) => preventOverlayTriggerSelection(event)}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        ignoreNextClickRef.current = false;
      }}
      onClick={() => {
        if (ignoreNextClickRef.current) {
          ignoreNextClickRef.current = false;
          return;
        }
        activate();
      }}
    >
      {action.icon}
      {action.label}
    </button>
  );
}

export function TimelineSelectionMenu({
  selection,
  onAddToChat,
  actions = [],
  onDismiss,
  container,
}: TimelineSelectionMenuProps) {
  const portalScopeProps = usePortalScopeProps();

  useEffect(() => {
    if (selection === null || typeof window === "undefined") return;
    const dismissWhenSelectionLeaves = (event: Event) => {
      const root = selection.virtualRoot;
      if (root) {
        const target = event.target;
        if (
          !root.isConnected ||
          !(target instanceof Element) ||
          root.contains(target) ||
          target.contains(root)
        ) {
          onDismiss();
        }
        return;
      }
      const range = liveSelectionRange();
      const rect = range === null ? null : firstClientRect(range);
      if (rect === null || rect.bottom < 0 || rect.top > window.innerHeight) {
        onDismiss();
      }
    };
    window.addEventListener("scroll", dismissWhenSelectionLeaves, true);
    window.addEventListener("resize", dismissWhenSelectionLeaves);
    return () => {
      window.removeEventListener("scroll", dismissWhenSelectionLeaves, true);
      window.removeEventListener("resize", dismissWhenSelectionLeaves);
    };
  }, [selection, onDismiss]);

  const anchorSide = selection?.anchorSide ?? "top";
  const collisionBoundary = useMemo(
    () => (container ? findClippingAncestor(container) : undefined),
    [container],
  );
  const virtualAnchor = useMemo(
    () =>
      selection === null
        ? DETACHED_ANCHOR
        : createSelectionAnchor(selection, collisionBoundary),
    [selection, collisionBoundary],
  );
  const virtualAnchorRef = useMemo(
    () => ({ current: virtualAnchor }),
    [virtualAnchor],
  );

  if (!selection) return null;

  const dismissAfterAction = () => {
    if (!selection.virtualRoot) window.getSelection()?.removeAllRanges();
    onDismiss();
  };
  const buttons: SelectionMenuButton[] = [
    ...(onAddToChat
      ? [
          {
            key: "add-to-chat",
            icon: (
              <Icon
                name="MessageSquarePlus"
                className={SELECTION_ICON_CLASS}
                aria-hidden="true"
              />
            ),
            label: "Add to chat",
            disabled: false,
            activate: () =>
              onAddToChat(
                selection.virtualRoot
                  ? selection.text
                  : (readSelectedMessageMarkdown() ?? selection.text),
              ),
          },
        ]
      : []),
    ...actions.map(messageActionButton),
  ];
  if (buttons.length === 0) return null;

  return (
    <PopoverPrimitive.Root
      open
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <PopoverPrimitive.Anchor virtualRef={virtualAnchorRef} />
      <PopoverPrimitive.Portal container={container ?? undefined}>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          role="group"
          aria-label="Selection actions"
          data-touch-selection-passthrough
          side={anchorSide}
          align="center"
          sideOffset={6}
          collisionPadding={SELECTION_MENU_COLLISION_PADDING}
          collisionBoundary={collisionBoundary}
          className={SELECTION_MENU_CONTENT_CLASS}
          onPointerEnter={() => virtualAnchor.hold()}
          onPointerLeave={() => virtualAnchor.release()}
          onEscapeKeyDown={(event) => {
            if (selection.virtualRoot) event.stopPropagation();
          }}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {buttons.map((action, index) => (
            <div key={action.key} className="flex items-center">
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className="mx-0.5 h-4 w-px bg-border"
                />
              ) : null}
              <ActionButton action={action} onDismiss={dismissAfterAction} />
            </div>
          ))}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
