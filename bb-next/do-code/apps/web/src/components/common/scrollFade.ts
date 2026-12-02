import { cn } from "~/lib/utils";

/**
 * Classes that fade a scrolling element's top and/or bottom edge with a mask, for a list that
 * has more above or below. index.css's `.virtualized-scroll-fade` applies the mask.
 */
export function getVirtualizedScrollFadeClassName({
  top,
  bottom,
}: {
  top: boolean;
  bottom: boolean;
}) {
  if (!top && !bottom) return undefined;

  return cn(
    "virtualized-scroll-fade [--fade-size:1.5rem]",
    top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size),black_calc(100%-var(--fade-size)),transparent)]",
    top &&
      !bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,transparent,black_var(--fade-size))]",
    !top &&
      bottom &&
      "[--virtualized-scroll-fade-mask:linear-gradient(to_bottom,black_calc(100%-var(--fade-size)),transparent)]",
  );
}
