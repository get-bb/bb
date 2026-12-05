/**
 * The rail's look, as BB's: a 48px column at the far left, a step darker than a sidebar, with
 * the workspace's mark at its top (it leads Home), 24px entries with the open one filled, and
 * what sits at its foot. The rail itself is the shell's (it knows the apps and the routes);
 * these are the parts it is drawn with.
 */
import { Tooltip } from "@astryxdesign/core/Tooltip";
import type { MouseEvent, ReactNode } from "react";
import type { DataAttributes } from "./page.tsx";

/** The rail: a navigation landmark named `label` ("Apps"), its `RailGroup`s top to bottom. */
export function Rail({
  label,
  children,
  ...data
}: {
  readonly label: string;
  readonly children: ReactNode;
} & DataAttributes) {
  return (
    <nav className="bbx-rail" aria-label={label} {...data}>
      {children}
    </nav>
  );
}

/** Entries kept together; `grow` takes the room left, pushing the groups after it down. */
export function RailGroup({
  grow = false,
  children,
}: {
  readonly grow?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="bbx-rail-group" data-grow={grow ? "" : undefined}>
      {children}
    </div>
  );
}

/**
 * The workspace's mark at the top of the rail: a few letters on an ink tile, a link (to Home),
 * ringed while it is `current`. `label` is its name and its tooltip.
 */
export function RailMark({
  label,
  href,
  onClick,
  current = false,
  tooltip = label,
  children,
  ...data
}: {
  readonly label: string;
  readonly href: string;
  readonly onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly current?: boolean;
  readonly tooltip?: string;
  /** One or two letters. */
  readonly children: string;
} & DataAttributes) {
  return (
    <Tooltip content={tooltip} placement="end">
      <a
        href={href}
        className="bbx-rail-mark"
        aria-label={label}
        aria-current={current ? "page" : undefined}
        onClick={onClick}
        {...data}
      >
        {children}
      </a>
    </Tooltip>
  );
}

/**
 * One entry of the rail: a 24px link with a 16px icon, its name as its tooltip, filled while
 * its page is open (`current`). `onClick` may take the navigation over.
 */
export function RailEntry({
  label,
  icon,
  href,
  onClick,
  current = false,
  placement = "end",
  ...data
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly href: string;
  readonly onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  readonly current?: boolean;
  /** Where the tooltip opens: beside the rail, or above a row of entries on a phone. */
  readonly placement?: "end" | "above";
} & DataAttributes) {
  return (
    <Tooltip content={label} placement={placement}>
      <a
        href={href}
        className="bbx-rail-entry"
        aria-label={label}
        aria-current={current ? "page" : undefined}
        onClick={onClick}
        {...data}
      >
        {icon}
      </a>
    </Tooltip>
  );
}
