import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";
import {
  THREAD_DETAILS_PANEL_ROW_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_PRIMARY_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SECONDARY_CLASS,
  THREAD_DETAILS_PANEL_ICON_ACTION_CLASS,
} from "./threadDetailsPanelStyles";

const parts = {
  row: THREAD_DETAILS_PANEL_ROW_CLASS,
  primary: THREAD_DETAILS_PANEL_SPLIT_PRIMARY_CLASS,
  secondary: THREAD_DETAILS_PANEL_SPLIT_SECONDARY_CLASS,
  icon: THREAD_DETAILS_PANEL_ICON_ACTION_CLASS,
};

/**
 * A row, half of a split row, or an icon action in the thread details card. It is a plain
 * button so a menu or tooltip trigger can spread its props onto it.
 */
export function ThreadDetailsControl({
  part = "row",
  multiline = false,
  tone = "default",
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  part?: keyof typeof parts;
  multiline?: boolean;
  tone?: "default" | "muted" | "primary" | "destructive";
}) {
  return (
    <button
      type={type}
      {...props}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 [&_svg]:shrink-0",
        parts[part],
        multiline && "h-auto min-h-8 py-0.75 disabled:opacity-100 sm:h-auto",
        tone === "muted" && "text-muted-foreground hover:text-foreground",
        tone === "primary" && "text-primary hover:text-primary",
        tone === "destructive" &&
          "text-destructive-foreground hover:text-destructive-foreground",
        className,
      )}
    />
  );
}
