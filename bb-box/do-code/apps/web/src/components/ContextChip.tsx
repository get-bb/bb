import { cloneElement, type ReactElement } from "react";
import type * as React from "react";

import { cn } from "~/lib/utils";

/** Each kind's hue, mixed into the chip's border, fill and text so chips read apart. */
const CHIP_ACCENTS = {
  image: "oklch(0.62 0.16 16)",
  video: "oklch(0.62 0.16 48)",
  file: "oklch(0.62 0.136 237)",
  mention: "oklch(0.62 0.11 215)",
  terminal: "oklch(0.62 0.134 163)",
  element: "oklch(0.62 0.134 70)",
  "preview-annotation": "oklch(0.62 0.134 70)",
  "review-comment": "oklch(0.62 0.16 292)",
  "pull-request": "oklch(0.62 0.16 277)",
  "pr-open": "oklch(0.62 0.134 163)",
  "pr-draft": "oklch(0.62 0.02 259)",
  "pr-merged": "oklch(0.62 0.16 292)",
  "pr-closed": "oklch(0.62 0.16 16)",
  skill: "oklch(0.62 0.16 322)",
  thread: "oklch(0.62 0.12 190)",
  citation: "oklch(0.62 0.16 259)",
} as const;

type ContextChipKind = "neutral" | keyof typeof CHIP_ACCENTS;

/**
 * do-code: no blue anywhere in Do Code: the kinds whose hue is blue are drawn as neutral, and so
 * is a picture, which would otherwise take on its own colours.
 */
const DRAWN_NEUTRAL: ReadonlySet<ContextChipKind> = new Set([
  "image",
  "file",
  "mention",
  "citation",
  "pull-request",
]);

const CHIP_BASE =
  "inline-flex h-[1.41em] max-w-full items-center gap-[0.33em] rounded-[0.5em] border px-[0.5em] align-middle font-medium text-[0.86em] leading-none [&_svg]:block [&_svg]:size-[1.17em] [&_svg]:shrink-0 [&_svg]:self-center [button&,a&,[data-popup-open]&,[aria-expanded]&]:cursor-pointer [button&,a&]:transition-colors [button&,a&]:motion-reduce:transition-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-foreground disabled:cursor-default";

const CHIP_NEUTRAL = "border-border bg-muted text-foreground";

const CHIP_ACCENTED =
  "[--context-chip-border:color-mix(in_oklab,var(--context-chip-accent)_34%,var(--color-border))] [--context-chip-border-hover:color-mix(in_oklab,var(--context-chip-accent)_48%,var(--color-border))] [--context-chip-foreground:color-mix(in_oklab,var(--context-chip-accent)_22%,var(--color-text-primary))] border-(--context-chip-border) bg-(--context-chip-accent)/11 text-(--context-chip-foreground) [button:enabled&,a&]:hover:border-(--context-chip-border-hover) [button:enabled&,a&]:hover:bg-(--context-chip-accent)/17";

function contextChipClassName(
  kind: ContextChipKind,
  state: "unresolved" | "invalid" | undefined,
) {
  return cn(
    CHIP_BASE,
    kind === "neutral" || DRAWN_NEUTRAL.has(kind)
      ? CHIP_NEUTRAL
      : CHIP_ACCENTED,
    state === "unresolved" && "border-dashed text-foreground",
    state === "invalid" &&
      "border-destructive/35 bg-destructive/8 text-destructive",
  );
}

type RenderTarget = ReactElement<{ className?: string }>;

/** Puts `props` on `render` when given (its own props win; class names join), else on `fallback`. */
function renderOnto(
  render: RenderTarget | undefined,
  fallback: "span" | "button",
  props: Record<string, unknown> & { className?: string },
) {
  if (!render) {
    return fallback === "button" ? (
      <button {...(props as React.ComponentProps<"button">)} />
    ) : (
      <span {...(props as React.ComponentProps<"span">)} />
    );
  }
  return cloneElement(render, {
    ...props,
    ...render.props,
    className: cn(props.className, render.props.className),
  });
}

interface ContextChipProps extends React.ComponentProps<"span"> {
  kind?: ContextChipKind;
  state?: "unresolved" | "invalid";
  render?: RenderTarget;
}

function ContextChip({
  className,
  kind = "neutral",
  state,
  render,
  style,
  ...props
}: ContextChipProps) {
  return renderOnto(render, "span", {
    ...props,
    className: cn(contextChipClassName(kind, state), className),
    style:
      kind === "neutral" || DRAWN_NEUTRAL.has(kind)
        ? style
        : ({
            "--context-chip-accent": CHIP_ACCENTS[kind],
            ...style,
          } as React.CSSProperties),
    "data-slot": "context-chip",
    "data-state": state,
  });
}

function ContextChipLabel({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "block min-w-0 self-center truncate leading-tight",
        className,
      )}
      data-slot="context-chip-label"
      {...props}
    />
  );
}

function ContextChipAction({
  className,
  render,
  ...props
}: React.ComponentProps<"button"> & { render?: RenderTarget }) {
  return renderOnto(render, "button", {
    ...(render ? {} : { type: "button" }),
    ...props,
    className: cn(
      "ml-[0.17em] inline-flex size-[1.17em] shrink-0 cursor-pointer items-center justify-center rounded-sm text-current transition-colors hover:bg-(--context-chip-accent,var(--color-foreground))/17 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none [&_svg]:size-[0.85em]",
      className,
    ),
    "data-slot": "context-chip-action",
  });
}

export {
  ContextChip,
  ContextChipAction,
  ContextChipLabel,
  type ContextChipKind,
};
