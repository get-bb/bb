import { useCallback, useEffect, useId, useRef } from "react";
import { useActivityMotion } from "./activity-motion";
import { Icon } from "./icon";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "./coarse-pointer-sizing";
import { cn } from "../../lib/utils";
import { SIDEBAR_CONTROL_BUTTON_CLASS } from "./sidebar-row-classes";
import type { InlineRenameEditorProps } from "./inline-rename";
import { isImeComposing, isNonImeKey } from "../../lib/ime-keyboard";

export function InlineRenameEditor({
  session,
  controller,
  fitContent = false,
}: InlineRenameEditorProps) {
  const isPending = Boolean(session.pending);
  const inputRef = useRef<HTMLInputElement>(null);
  const {
    attach: attachShine,
    className: shineClassName,
    "data-motion": shineMotion,
  } = useActivityMotion("shine", isPending);
  const setInputRef = useCallback(
    (element: HTMLInputElement | null) => {
      inputRef.current = element;
      const release = attachShine(element);
      return () => {
        release?.();
        inputRef.current = null;
      };
    },
    [attachShine],
  );
  const groupRef = useRef<HTMLSpanElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);
  const composingRef = useRef(false);
  const openingRef = useRef(true);
  const errorId = useId();

  useEffect(() => {
    const input = inputRef.current;
    const row = input?.closest("[data-sidebar-rename-row]");
    anchorRef.current =
      row?.querySelector<HTMLElement>("[data-sidebar-rename-anchor]") ?? null;
    const frame = requestAnimationFrame(() => {
      input?.focus({ preventScroll: true });
      input?.select();
      openingRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const restoreFocus = () => {
    const anchor = anchorRef.current;
    requestAnimationFrame(() => {
      if (
        anchor?.isConnected &&
        (document.activeElement === document.body ||
          groupRef.current?.contains(document.activeElement))
      ) {
        anchor.focus({ preventScroll: true });
      }
    });
  };

  const submit = async (restore: boolean, clear = false) => {
    restoreFocusRef.current = restore;
    const input = inputRef.current;
    input?.setSelectionRange(input.value.length, input.value.length);
    const saved = await controller.save(clear);
    if (saved && restoreFocusRef.current) restoreFocus();
  };

  const cancel = (restore: boolean) => {
    if (isPending) return;
    controller.cancel();
    if (restore) restoreFocus();
  };

  return (
    <span
      ref={groupRef}
      data-sidebar-rename-editor=""
      className="relative z-50 flex min-w-0 flex-1 items-center gap-1"
      aria-busy={isPending}
      onBlur={(event) => {
        if (
          openingRef.current ||
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        restoreFocusRef.current = false;
        if (!isPending) void submit(false);
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onDragStart={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyUp={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (isImeComposing(event) || composingRef.current) return;
        if (isNonImeKey(event, "Escape")) {
          event.preventDefault();
          cancel(true);
        } else if (
          isNonImeKey(event, "Enter") &&
          event.target === inputRef.current
        ) {
          event.preventDefault();
          void submit(true);
        }
      }}
    >
      <input
        ref={setInputRef}
        data-motion={shineMotion}
        aria-label={session.label}
        aria-invalid={Boolean(session.error)}
        aria-describedby={session.error ? errorId : undefined}
        autoCapitalize="sentences"
        autoCorrect="off"
        className={cn(
          "min-w-0 flex-1 appearance-none border-0 bg-transparent px-0 py-0 [font:inherit] outline-none",
          fitContent && "field-sizing-content",
          shineClassName,
          isPending && "motion-reduce:opacity-60",
        )}
        spellCheck={false}
        value={session.draft}
        placeholder={session.placeholder}
        readOnly={isPending || session.cannotRetry}
        onChange={(event) => controller.change(event.target.value)}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
      />
      {isPending && (
        <span role="status" aria-label="Saving name" className="sr-only">
          Saving name
        </span>
      )}
      {session.onClear && session.name && (
        <button
          type="button"
          aria-label="Clear custom name"
          disabled={isPending || session.cannotRetry}
          className={cn(
            SIDEBAR_CONTROL_BUTTON_CLASS,
            "inline-flex items-center justify-center disabled:opacity-50",
          )}
          onClick={(event) => {
            void submit(event.detail === 0, true);
          }}
        >
          <Icon name="RotateCcw" className={COARSE_POINTER_ICON_SIZE_CLASS} />
        </button>
      )}
      {session.error && (
        <span
          id={errorId}
          role="alert"
          className="absolute left-0 top-full z-50 mt-1 w-full min-w-40 rounded-md border border-border bg-popover px-2 py-1 text-xs text-destructive shadow-md whitespace-normal"
        >
          {session.error}
        </span>
      )}
    </span>
  );
}
