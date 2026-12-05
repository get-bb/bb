/**
 * An app's sidebar, as BB draws its own: flat, a step of gray into the canvas, beside the view
 * with a faint seam. A row at its top, sections of 28px rows under small labels (these scroll),
 * what is pinned under them (a `Shelf`), and the workspace's row at its foot, which leads to
 * the app's own settings. Plain markup over the theme's tokens; Astryx's `SideNav` is built
 * otherwise than BB's flat list.
 */
import { ArrowRight01Icon, Settings01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import type { DataAttributes } from "./page.tsx";
import { ThreadStatusSlot, type ThreadIndicator } from "./status.tsx";

/** An app with a sidebar: the sidebar, then its view (a `View`), edge to edge. */
export function SidebarLayout({
  sidebar,
  children,
}: {
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="bbx-layout">
      {sidebar}
      {children}
    </div>
  );
}

/**
 * The sidebar: `top`, the 48px row at its top (New thread, Back to threads); its sections,
 * which scroll; `pinned`, what stays under them behind a seam (Agents' Archived); `foot`, the
 * `WorkspaceFoot`. `label` names it for a screen reader ("Threads", "Settings").
 */
export function Sidebar({
  label,
  top,
  pinned,
  foot,
  children,
  ...data
}: {
  readonly label: string;
  readonly top?: ReactNode;
  readonly pinned?: ReactNode;
  readonly foot?: ReactNode;
  readonly children?: ReactNode;
} & DataAttributes) {
  return (
    <aside className="bbx-sidebar" aria-label={label} {...data}>
      {top !== undefined && <div className="bbx-sidebar-top">{top}</div>}
      <div className="bbx-sidebar-body">{children}</div>
      {pinned !== undefined && (
        <div className="bbx-sidebar-pinned">{pinned}</div>
      )}
      {foot}
    </aside>
  );
}

/**
 * A section of a sidebar: its small gray label ("Today", "Workspace"), with something at its
 * end if it has one (a count, an add button), over its rows. Without a label, rows alone.
 */
export function SidebarSection({
  label,
  end,
  children,
  ...data
}: {
  readonly label?: string;
  readonly end?: ReactNode;
  readonly children: ReactNode;
} & DataAttributes) {
  const id = useId();
  return (
    <div
      className="bbx-sidebar-section"
      role="group"
      {...(label === undefined ? {} : { "aria-labelledby": id })}
      {...data}
    >
      {label !== undefined && (
        <SidebarLabel id={id} end={end}>
          {label}
        </SidebarLabel>
      )}
      {children}
    </div>
  );
}

/** The small gray label over a group of rows, on its own. */
export function SidebarLabel({
  id,
  end,
  children,
}: {
  readonly id?: string;
  readonly end?: ReactNode;
  readonly children: string;
}) {
  return (
    <div className="bbx-sidebar-label">
      <span id={id}>{children}</span>
      {end}
    </div>
  );
}

/**
 * One row of a sidebar, 28px: a thread, a page of settings, New thread. A link when it has an
 * `href` (`onClick` may then take the navigation over: call `preventDefault()` and route),
 * otherwise a button. The open one (`current`) is filled and is `aria-current="page"`. At its
 * end, `meta` (a time, a count) and a thread's `status`, drawn as BB draws it.
 */
export function SidebarLink({
  label,
  href,
  onClick,
  current = false,
  icon,
  meta,
  status,
  quiet = false,
  ...data
}: {
  readonly label: string;
  readonly href?: string;
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly current?: boolean;
  /** A 16px icon before the label. */
  readonly icon?: ReactNode;
  readonly meta?: ReactNode;
  readonly status?: ThreadIndicator;
  /** In the secondary gray (All archived threads, Search). */
  readonly quiet?: boolean;
} & DataAttributes) {
  const content = (
    <>
      {icon}
      <span className="bbx-nav-text">{label}</span>
      {meta !== undefined && <span className="bbx-nav-meta">{meta}</span>}
      {status !== undefined && <ThreadStatusSlot indicator={status} />}
    </>
  );
  const shared = {
    className: "bbx-nav-row",
    "aria-current": current ? ("page" as const) : undefined,
    "data-quiet": quiet ? "" : undefined,
    onClick,
    ...data,
  };
  return href === undefined ? (
    <button type="button" {...shared}>
      {content}
    </button>
  ) : (
    <a href={href} {...shared}>
      {content}
    </a>
  );
}

/**
 * A shelf pinned to the foot of a sidebar (in `Sidebar`'s `pinned`), as Agents' Archived: a
 * quiet divider row of its name, its count and a chevron. Opened, it unfolds upward from the
 * foot, the rows above giving way; past half the sidebar it scrolls on its own. Open or shut by
 * itself, or as `open` and `onOpenChange` say.
 */
export function Shelf({
  label,
  count,
  open,
  defaultOpen = false,
  onOpenChange,
  children,
  ...data
}: {
  readonly label: string;
  readonly count?: number;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
} & DataAttributes) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const isOpen = open ?? ownOpen;
  const id = useId();
  return (
    <div className="bbx-shelf" data-open={isOpen ? "" : undefined} {...data}>
      <button
        type="button"
        className="bbx-shelf-head"
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={() => {
          setOwnOpen(!isOpen);
          onOpenChange?.(!isOpen);
        }}
      >
        <span>{label}</span>
        {count !== undefined && (
          <span className="bbx-shelf-count">{count}</span>
        )}
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          size={12}
          className="bbx-icon"
          aria-hidden
        />
      </button>
      <div className="bbx-shelf-body" id={id} inert={!isOpen}>
        <div className="bbx-shelf-rows">{children}</div>
      </div>
    </div>
  );
}

/**
 * The workspace's row at the very foot of an app's sidebar: the workspace's mark and name, the
 * app it is in, and a gear. It leads to the app's own settings (`current` while they are open);
 * the workspace's own settings stay in Settings on the rail. A link with an `href`, otherwise a
 * button.
 */
export function WorkspaceFoot({
  workspace,
  app,
  href,
  onClick,
  current = false,
  ...data
}: {
  /** The workspace's name ("Ada's workspace"); its mark is its first letter. */
  readonly workspace: string;
  /** The app's name ("Agents"). */
  readonly app: string;
  readonly href?: string;
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly current?: boolean;
} & DataAttributes) {
  const letter = [...workspace.trim()][0]?.toLocaleUpperCase() ?? "?";
  const content = (
    <>
      <span className="bbx-workspace-mark" aria-hidden>
        {letter}
      </span>
      <span className="bbx-workspace-name">{workspace}</span>
      <span className="bbx-pill">{app}</span>
      <HugeiconsIcon
        icon={Settings01Icon}
        size={14}
        className="bbx-icon"
        aria-hidden
      />
    </>
  );
  const shared = {
    className: "bbx-workspace-foot",
    "aria-current": current ? ("page" as const) : undefined,
    "aria-label": `${app} settings, in ${workspace}`,
    onClick,
    ...data,
  };
  return href === undefined ? (
    <button type="button" {...shared}>
      {content}
    </button>
  ) : (
    <a href={href} {...shared}>
      {content}
    </a>
  );
}
