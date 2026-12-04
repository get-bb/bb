import {
  CommandPaletteFooter,
  CommandPaletteInput,
  CommandPaletteList,
} from "@astryxdesign/core/CommandPalette";
import { Kbd } from "@astryxdesign/core/Kbd";
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  use,
  useEffect,
  useId,
  useRef,
} from "react";

import { cn } from "~/lib/utils";

export type CommandPaletteHighlightReason = "keyboard" | "pointer";

interface CommandPaletteNavigation {
  /** The option that Enter runs: the tracked highlight, else the first option. */
  readonly highlightedValue: string | null;
  readonly optionId: (value: string) => string;
  readonly highlight: (value: string) => void;
  readonly execute: (value: string) => void;
}

const CommandPaletteNavigationContext =
  createContext<CommandPaletteNavigation | null>(null);

/** Highlight and activation for the rows that `CommandPaletteContent` lists. */
export function useCommandPaletteNavigation(): CommandPaletteNavigation {
  const navigation = use(CommandPaletteNavigationContext);
  if (navigation === null) {
    throw new Error(
      "Command palette rows must render inside CommandPaletteContent.",
    );
  }
  return navigation;
}

function optionIdFor(listId: string, value: string): string {
  return `${listId}-option-${value.replace(/[^\w-]/g, "_")}`;
}

interface CommandPaletteContentProps {
  readonly children: ReactNode;
  /** Accessible name of the results listbox. */
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly isInputDisabled?: boolean;
  /** Runs before the palette's own arrow/Enter handling; `preventDefault` to claim a key. */
  readonly onInputKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Rendered before the query field (the submenu's Back button). */
  readonly inputStart?: ReactNode;
  /** Values of the selectable rows, in the order they are listed. */
  readonly itemValues: ReadonlyArray<string>;
  readonly highlightedValue: string | null;
  readonly onHighlight: (
    value: string,
    reason: CommandPaletteHighlightReason,
  ) => void;
  readonly onExecute: (value: string) => void;
  readonly escapeLabel?: string;
  readonly footerActionLabel?: string;
  readonly showBackHint?: boolean;
  /** "fill" leaves scrolling to a virtualized list inside; "list" scrolls the rows here. */
  readonly listLayout?: "list" | "fill";
  readonly testId?: string;
}

/**
 * The body of the command palette and the file picker: Astryx's palette input,
 * results listbox and footer. The palette's results are built from app state
 * (and virtualized), so it owns highlight and keyboard navigation here rather
 * than through `CommandPalette`'s search source.
 */
export function CommandPaletteContent({
  children,
  label,
  placeholder,
  query,
  onQueryChange,
  isInputDisabled,
  onInputKeyDown,
  inputStart,
  itemValues,
  highlightedValue: trackedHighlightedValue,
  onHighlight,
  onExecute,
  escapeLabel = "Close",
  footerActionLabel,
  showBackHint,
  listLayout = "list",
  testId,
}: CommandPaletteContentProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const highlightedValue =
    trackedHighlightedValue !== null &&
    itemValues.includes(trackedHighlightedValue)
      ? trackedHighlightedValue
      : (itemValues[0] ?? null);

  // Direct-open flows replace the initial palette view after the dialog has
  // already moved focus. Reclaim it when the replacement input mounts so
  // typing cannot continue in the composer behind the modal.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  function moveHighlight(offset: number): void {
    if (itemValues.length === 0) return;
    const current =
      highlightedValue === null ? -1 : itemValues.indexOf(highlightedValue);
    const next =
      current === -1
        ? offset > 0
          ? 0
          : itemValues.length - 1
        : (current + offset + itemValues.length) % itemValues.length;
    const value = itemValues[next];
    if (value !== undefined) onHighlight(value, "keyboard");
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    onInputKeyDown?.(event);
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveHighlight(1);
        return;
      case "ArrowUp":
        event.preventDefault();
        moveHighlight(-1);
        return;
      case "PageDown":
      case "PageUp": {
        event.preventDefault();
        const value =
          event.key === "PageDown" ? itemValues.at(-1) : itemValues[0];
        if (value !== undefined) onHighlight(value, "keyboard");
        return;
      }
      case "Enter":
        // Claimed so Astryx's input does not also act on it.
        event.preventDefault();
        if (highlightedValue !== null) onExecute(highlightedValue);
        return;
    }
  }

  const navigation: CommandPaletteNavigation = {
    highlightedValue,
    optionId: (value) => optionIdFor(listId, value),
    highlight: (value) => onHighlight(value, "pointer"),
    execute: onExecute,
  };

  return (
    <CommandPaletteNavigationContext value={navigation}>
      <div className="flex min-h-0 flex-1 flex-col" data-testid={testId}>
        <div className="flex shrink-0 items-center border-b border-border ps-1">
          {inputStart}
          <CommandPaletteInput
            ref={inputRef}
            className="min-w-0 flex-1"
            hasAutoFocus={false}
            label={label}
            placeholder={placeholder}
            value={query}
            onValueChange={onQueryChange}
            onKeyDown={handleKeyDown}
            // The input passes native attributes through; its props type lists only BaseProps.
            {...({ disabled: isInputDisabled } as Record<string, unknown>)}
            role="combobox"
            aria-expanded={itemValues.length > 0}
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={
              highlightedValue === null
                ? undefined
                : optionIdFor(listId, highlightedValue)
            }
          />
        </div>
        <CommandPaletteList
          id={listId}
          label={label}
          className={cn(
            "max-h-[min(28rem,70vh)] min-h-0",
            listLayout === "fill"
              ? "flex flex-col overflow-hidden p-0"
              : "scroll-py-2 overscroll-y-contain",
          )}
        >
          {children}
        </CommandPaletteList>
        <CommandPaletteFooter className="shrink-0 border-t border-border max-sm:hidden">
          <span className="flex items-center gap-1">
            <Kbd keys="up" />
            <Kbd keys="down" />
            Navigate
          </span>
          {footerActionLabel !== undefined ? (
            <span className="flex items-center gap-1">
              <Kbd keys="enter" />
              {footerActionLabel}
            </span>
          ) : null}
          {showBackHint ? (
            <span className="flex items-center gap-1">
              <Kbd keys="backspace" />
              Back
            </span>
          ) : null}
          <span className="flex items-center gap-1">
            <Kbd keys="escape" />
            {escapeLabel}
          </span>
        </CommandPaletteFooter>
      </div>
    </CommandPaletteNavigationContext>
  );
}
