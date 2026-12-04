import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

// The composer's geometry. Drawers above it (banners, the typeahead, the stash) are inset from
// its sides by more than its corner radius, so their edges land on its straight top edge. The
// typeahead and stash menus are portaled to <body>, outside the shell, so they set these again
// (ComposerCommandMenuLayer).
export const COMPOSER_SURFACE_VARS_CLASS =
  "[--composer-radius:var(--radius-container)] [--chat-composer-drawer-inset:1.375rem]";

/**
 * The composer floats at the foot of the thread: a solid Astryx surface with the hairline border
 * and the medium shadow (ComposerSurface.Main), the drawers stacked above it, and a quiet row of
 * controls under it (ContextStrip).
 */
function Shell({
  contextStrip = false,
  className,
  ...props
}: ComponentProps<"div"> & { contextStrip?: boolean }) {
  return (
    <div
      data-slot="composer-shell"
      data-with-context={contextStrip || undefined}
      className={cn(
        "@container/composer-surface group/composer-surface relative isolate mx-auto w-full max-w-(--chat-content-max-width)",
        COMPOSER_SURFACE_VARS_CLASS,
        className,
      )}
      {...props}
    />
  );
}

/** Holds the drawers and the composer card; paints nothing of its own. */
function Host({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-host"
      className={cn("relative z-10 w-full", className)}
      {...props}
    />
  );
}

/** The composer card. */
function Main({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-main-surface="true"
      className={cn(
        // The card is raised: in dark it is the popover's step lighter than the page it floats
        // over (in light both are white). The surface token is set for everything in the card,
        // so what is masked or ringed in "the surface's colour" inside it still matches.
        "group relative z-10 rounded-(--composer-radius) border border-(--border-raised) bg-(--color-background-surface) shadow-(--shadow-med) [--color-background-surface:var(--color-background-popover)]",
        className,
      )}
      {...props}
    />
  );
}

/** The row of quiet controls under the card (the resting composer's controls, "where"). */
function ContextStrip({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-context-strip"
      className={cn(
        "group/composer-context relative isolate mx-auto flex w-full items-center gap-2 overflow-x-clip overflow-y-visible px-2.5 pt-1.5",
        className,
      )}
      {...props}
    />
  );
}

export const ComposerSurface = { Shell, Host, Main, ContextStrip };
