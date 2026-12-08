import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@/components/ui/motion";
import { CompactLongPressMenu } from "@/components/ui/compact-long-press-menu";
import {
  experimental_useComposerContributions as useComposerContributions,
  type ExperimentalComposerAction,
} from "@get-bb/plugin-sdk/app";

const MODIFIER_LABELS: Record<ExperimentalComposerAction["kind"], string> = {
  send: "Send",
  queue: "Queue",
  steer: "Steer",
};

export function ComposerSendMenu({
  children,
  isPointerCoarse,
  modifierKind,
  hasInput,
  canSubmit,
  onSubmit,
}: {
  children: ReactNode;
  isPointerCoarse: boolean;
  modifierKind: ExperimentalComposerAction["kind"] | null;
  hasInput: boolean;
  canSubmit: boolean;
  onSubmit: (() => void) | undefined;
}) {
  const isCompactViewport = useIsCompactViewport();
  const isCompactTouch = isPointerCoarse && isCompactViewport;
  const triggerSize = isCompactTouch ? "size-10" : "w-6";
  const { sendMenuItems: contributions, MenuEntry } =
    useComposerContributions();
  const [open, setOpen] = useState(false);
  const [longPressOpen, setLongPressOpen] = useState(false);
  const queue = modifierKind === "queue";

  useEffect(() => {
    if (!canSubmit) setOpen(false);
    if (!canSubmit || !isCompactTouch) setLongPressOpen(false);
  }, [canSubmit, isCompactTouch]);
  const handleOpenChange = (nextOpen: boolean) =>
    setOpen(nextOpen && canSubmit);

  if (!onSubmit && contributions.length === 0) return children;

  const items = canSubmit ? (
    <>
      {onSubmit ? (
        <DropdownMenuItem disabled={!canSubmit} onSelect={onSubmit}>
          <Icon
            name={queue ? "ListEnd" : "CornerDownRight"}
            className={cn("size-4", queue && "-scale-x-100")}
          />
          {MODIFIER_LABELS[modifierKind ?? "steer"]}
        </DropdownMenuItem>
      ) : null}
      {contributions.map((contribution) => (
        <MenuEntry
          key={contribution.key}
          kind="send"
          contribution={contribution}
        />
      ))}
    </>
  ) : null;

  const primary =
    isCompactTouch && canSubmit ? (
      <CompactLongPressMenu
        label="Send options"
        onOpenChange={setLongPressOpen}
        items={items}
      >
        <span
          className="inline-flex"
          onPointerUpCapture={(event) => {
            if (!longPressOpen) return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {children}
        </span>
      </CompactLongPressMenu>
    ) : (
      children
    );

  return (
    <div
      data-promptbox-send-menu=""
      className={cn(
        "group/send ml-1 inline-flex items-center rounded-md [&_[data-promptbox-submit-action]]:ml-0",
        CONTROL_HOVER_TRANSITION,
        "bg-foreground text-background [&_button]:!bg-transparent [&_button]:!text-inherit [&_button]:!opacity-100",
        hasInput && "[&_[data-promptbox-submit-action]]:rounded-r-none",
        canSubmit
          ? "[&_button:hover]:!bg-background/15 [&_button[data-state=open]]:!bg-background/15"
          : "opacity-50",
      )}
    >
      {primary}
      <DropdownMenu open={open && canSubmit} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label="Send options"
            disabled={!canSubmit}
            aria-hidden={hasInput ? undefined : true}
            className={cn(
              "min-w-0 overflow-hidden rounded-l-none px-0 transition-[width] duration-150 ease-out motion-reduce:transition-none",
              hasInput ? triggerSize : "w-0",
            )}
          >
            <Icon
              name="ChevronDown"
              className={cn(
                "transition-opacity duration-150 group-hover/send:opacity-100 group-focus-within/send:opacity-100 motion-reduce:transition-none",
                isCompactTouch ? "opacity-100" : "opacity-50",
              )}
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" mobileTitle="Send options">
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
