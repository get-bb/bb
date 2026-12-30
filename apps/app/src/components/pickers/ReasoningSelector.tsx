import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { ReasoningLevel } from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { LIST_HOVER_TRANSITION } from "@bb/shared-ui/motion";
import type { PickerOption } from "@bb/shared-ui/option-picker";
import { ToggleGroup, ToggleGroupItem } from "@bb/shared-ui/toggle-group";
import { cn } from "@bb/shared-ui/lib/utils";

interface ReasoningChoices {
  options: readonly PickerOption<ReasoningLevel>[];
  value: ReasoningLevel;
  disabled: boolean;
}

export function ReasoningRow({
  label,
  children,
  disabled,
  triggerRef,
  onOpen,
}: {
  label: string;
  children?: ReactNode;
  disabled: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onOpen: () => void;
}) {
  return (
    <div className="shrink-0 border-t border-border p-1">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={`Reasoning ${label}`}
        onClick={onOpen}
        onKeyDown={(event) => {
          if (
            event.key !== "ArrowRight" ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          onOpen();
        }}
        className={cn(
          "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-xs hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none disabled:opacity-50 max-md:min-h-11 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2.5 max-md:pointer-coarse:text-sm",
          LIST_HOVER_TRANSITION,
        )}
      >
        Reasoning
        <span className="ml-auto truncate text-muted-foreground">{label}</span>
        <Icon
          name="ChevronRight"
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
      </button>
      {children}
    </div>
  );
}

export function ReasoningPage({
  options,
  value,
  disabled,
  onBack,
  onSelect,
}: ReasoningChoices & {
  onBack: () => void;
  onSelect: (value: ReasoningLevel) => void;
}) {
  const initialFocus = useRef<HTMLButtonElement>(null);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  useLayoutEffect(() => {
    initialFocus.current?.focus();
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border p-1">
        <button
          type="button"
          aria-label="Back to models"
          onClick={onBack}
          className={cn(
            "flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-xs font-medium hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none max-md:min-h-11 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2.5 max-md:pointer-coarse:text-sm",
            LIST_HOVER_TRANSITION,
          )}
        >
          <Icon name="ChevronLeft" className="size-3.5" aria-hidden />
          Reasoning
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain p-1 md:max-h-96">
        <ToggleGroup
          type="single"
          orientation="vertical"
          aria-label="Reasoning"
          value={value}
          disabled={disabled}
          className="flex-col items-stretch gap-0"
        >
          {options.map((option, index) => {
            const description =
              option.description &&
              option.description.toLowerCase() !== option.label.toLowerCase()
                ? option.description
                : undefined;
            return (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                ref={index === selectedIndex ? initialFocus : undefined}
                aria-label={option.label}
                aria-description={description}
                onClick={() => {
                  if (option.value !== value) onSelect(option.value);
                  onBack();
                }}
                className={cn(
                  "h-auto min-w-0 justify-between gap-3 rounded-sm px-2 py-1.5 text-left text-xs font-normal shadow-none hover:bg-state-hover hover:text-foreground focus-visible:bg-state-hover focus-visible:ring-inset data-[state=on]:bg-state-active data-[state=on]:text-foreground max-md:min-h-11 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2.5 max-md:pointer-coarse:text-sm",
                  LIST_HOVER_TRANSITION,
                )}
              >
                <span className="min-w-0 break-words">
                  {option.label}
                  {description ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {description}
                    </span>
                  ) : null}
                </span>
                {option.value === value ? (
                  <Icon
                    name="Check"
                    className="size-3.5 shrink-0"
                    aria-hidden
                  />
                ) : null}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      </div>
    </div>
  );
}
