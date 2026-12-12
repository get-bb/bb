import {
  type CSSProperties,
  type KeyboardEventHandler,
  type ReactNode,
  type Ref,
} from "react";
import { cn } from "@bb/shared-ui/lib/utils";

import {
  CONTEXT_CARD_CLASS,
  CONTEXT_CARD_INSET_CLASS,
  CONTEXT_CARD_SEGMENT_CLASS,
} from "@bb/shared-ui/chrome-style-tokens";

export const PROMPT_STACK_CARD_ROW_HEIGHT = 32;
export const PROMPT_CONTEXT_BANNER_COLLAPSED_HEIGHT = 35;
export const PROMPT_STACK_CARD_HEADER_BUTTON_CLASS =
  "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80";
export const PROMPT_STACK_INLAY_INSET_CLASS = CONTEXT_CARD_INSET_CLASS;
export const PROMPT_STACK_INLAY_SEGMENT_CLASS = CONTEXT_CARD_SEGMENT_CLASS;
export const PROMPT_STACK_EDGE_CARET_BUTTON_WIDTH_CLASS = "w-6 px-0";
const BASE_CHROME = CONTEXT_CARD_CLASS;

export const PROMPT_STACK_TRACK_CLASS = "grid-cols-[minmax(0,1fr)]";

export interface PromptStackCardProps {
  children: ReactNode;
  ariaLabel?: string;
  collapsedHeight?: number;
  className?: string;
  rootRef?: Ref<HTMLElement>;
  style?: CSSProperties;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}

export function PromptStackCard({
  children,
  ariaLabel,
  collapsedHeight,
  className,
  rootRef,
  style,
  onKeyDown,
}: PromptStackCardProps) {
  if (ariaLabel) {
    return (
      <section
        ref={rootRef}
        aria-label={ariaLabel}
        data-prompt-stack-collapsed-height={collapsedHeight}
        className={cn(BASE_CHROME, className)}
        style={style}
        onKeyDown={onKeyDown}
      >
        {children}
      </section>
    );
  }
  return (
    <div
      ref={rootRef as Ref<HTMLDivElement>}
      data-prompt-stack-collapsed-height={collapsedHeight}
      className={cn(BASE_CHROME, className)}
      style={style}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
