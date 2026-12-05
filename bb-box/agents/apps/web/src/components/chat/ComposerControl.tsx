import { Divider } from "@astryxdesign/core/Divider";
import {
  cloneElement,
  type ComponentProps,
  type ComponentType,
  type ReactElement,
  type SVGProps,
} from "react";
import { ChevronDownIcon } from "~/lib/icons";

import { cn } from "~/lib/utils";

export type ComposerControlSize = "sm" | "xs";

/**
 * The composer row's quiet controls (model, effort, access, where): Astryx's ghost button, kept
 * as the app's own element because the resting composer measures and collapses their labels
 * (`data-composer-control-label`) to fit one row.
 */
function composerControlClassName(
  size: ComposerControlSize,
  className?: string,
) {
  return cn(
    "relative inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-(--radius-element) text-base outline-none transition-[background-color,color] duration-100",
    "hover:bg-(--color-overlay-hover) aria-expanded:bg-(--color-overlay-hover) data-pressed:bg-(--color-overlay-hover) active:bg-(--color-overlay-pressed)",
    // `outline-none` leaves Tailwind's outline style at none, which `outline-2` reads: the ring
    // is drawn only with its style said again (no ring showed on the default model picker).
    "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-(--focus-outline-color,var(--color-accent))",
    "disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50",
    "pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:-mx-0.5 [&_svg[data-composer-control-icon]]:mx-0",
    size === "xs"
      ? "h-7 gap-1 px-1.75 font-normal text-muted-foreground text-sm hover:text-foreground sm:h-6 sm:text-xs [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5 [&_svg[data-composer-control-chevron]]:ms-0 [&_svg[data-composer-control-chevron]]:-me-1"
      : // The row's labels are quieter than what is typed above them: regular weight in the muted
        // tone (at 500 in ink they read as bold beside a 14px draft), ink under the pointer.
        "h-7 gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground aria-expanded:text-foreground sm:text-[0.8125rem] sm:leading-4 [&_svg:not([class*='text-'])]:text-muted-foreground [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4",
    "aria-pressed:bg-(--color-overlay-hover) aria-pressed:text-foreground",
    className,
  );
}

type ComposerControlProps = ComponentProps<"button"> & {
  size?: ComposerControlSize;
  /** An element to render the control as (it keeps its own props; class names join). */
  render?: ReactElement<{ className?: string }>;
};

export function ComposerControl({
  className,
  size = "sm",
  render,
  ...props
}: ComposerControlProps) {
  const merged = {
    ...props,
    className: composerControlClassName(size, className),
  };
  if (render) {
    return cloneElement(render, {
      ...merged,
      ...render.props,
      className: cn(merged.className, render.props.className),
    });
  }
  return <button type="button" {...merged} />;
}

export function ComposerControlIcon({
  icon: Icon,
  className,
  opticalSize = "default",
  size = "sm",
}: {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  className?: string | undefined;
  opticalSize?: "default" | "large";
  size?: ComposerControlSize;
}) {
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        "shrink-0",
        size === "xs"
          ? "size-3"
          : opticalSize === "large"
            ? "size-4.5"
            : "size-4",
        className,
      )}
      data-composer-control-icon
    />
  );
}

export function ComposerControlChevron({
  className,
  size = "sm",
}: {
  className?: string;
  size?: ComposerControlSize;
} = {}) {
  return (
    // One chevron for every picker in the row, in the faint tone: it is a mark, not text. (The
    // access picker is Astryx's selector; index.css sets its trigger and chevron as these.)
    <ChevronDownIcon
      aria-hidden="true"
      className={cn(
        "shrink-0 text-faint",
        size === "xs" ? "size-3" : "size-3.5",
        className,
      )}
      data-composer-control-chevron
    />
  );
}

export function ComposerControlSeparator({
  className,
  size = "sm",
  ...props
}: {
  className?: string;
  size?: ComposerControlSize;
} & Record<`data-${string}`, string | boolean | undefined>) {
  return (
    <span
      aria-hidden
      className={cn(
        "mx-0.5 hidden items-center sm:flex",
        size === "xs" ? "h-3.5" : "h-4",
        className,
      )}
      {...props}
    >
      <Divider orientation="vertical" />
    </span>
  );
}
