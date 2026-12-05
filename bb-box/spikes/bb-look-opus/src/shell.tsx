/**
 * The pieces every screen is made of: the shell's rail, a sidebar, a header, a column of
 * sections. In the real restyle these are @bb-box/ui's (the rail stays the shell's own): thin
 * markup over Astryx components, styled by bb-look.css with the theme's tokens.
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useState, type ReactNode } from "react";
import { Icons } from "./icons.tsx";
import { WorkspaceSearch } from "./search.tsx";
import { ThreadStatusSlot, type Indicator } from "./status.tsx";

export type AppId = "home" | "agents" | "machines" | "settings";

/** The workspace, as every screen names it. */
export const workspaceName = "Ada's workspace";

/**
 * The rail, at the far left as BB's: the workspace's mark, which is Home (the apps, search,
 * what happened lately), one entry per app, then Settings and the person at the foot. BB's rail
 * carries its own pages (Home, Plugins, Automations); bb box's carries its apps.
 */
export function Rail({ open }: { readonly open: AppId }) {
  const entry = (id: AppId, label: string, href: string, icon: ReactNode) => (
    <Tooltip content={label} placement="end">
      <a
        href={href}
        className="bbl-rail-entry"
        aria-label={label}
        aria-current={open === id ? "page" : undefined}
      >
        {icon}
      </a>
    </Tooltip>
  );
  return (
    <nav className="bbl-rail" aria-label="Apps">
      <Tooltip content="Home, and search with Ctrl K" placement="end">
        <a
          href="#/home"
          className="bbl-rail-mark"
          aria-label="Home"
          aria-current={open === "home" ? "page" : undefined}
        >
          bb
        </a>
      </Tooltip>
      <div className="bbl-rail-apps">
        {entry("agents", "Agents", "#/agents/thread", <Icons.agents />)}
        {entry("machines", "Machines", "#/machines", <Icons.machines />)}
      </div>
      {entry("settings", "Settings", "#/settings/members", <Icons.settings />)}
      <Avatar name="Ada Lovelace" size={24} tooltip="Ada Lovelace" />
    </nav>
  );
}

/**
 * The whole window: the rail, then what Home, the open app or Settings draws beside it, with the
 * workspace's search over all of it (Ctrl K). `search`: open it at once.
 */
export function Workspace({
  open,
  search,
  children,
}: {
  readonly open: AppId;
  readonly search?: boolean | undefined;
  readonly children: ReactNode;
}) {
  return (
    <WorkspaceSearch isOpenAtFirst={search}>
      <div className="bbl-shell">
        <Rail open={open} />
        {children}
      </div>
    </WorkspaceSearch>
  );
}

/**
 * A sidebar: a row at its top (New thread, Search), its rows, which scroll, then what is pinned
 * under them (Archived), then the workspace's row at its foot.
 */
export function Sidebar({
  top,
  pinned,
  foot,
  children,
}: {
  readonly top: ReactNode;
  readonly pinned?: ReactNode;
  readonly foot?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <aside className="bbl-sidebar">
      <div className="bbl-sidebar-top">{top}</div>
      <div className="bbl-sidebar-body">{children}</div>
      {pinned !== undefined && (
        <div className="bbl-sidebar-pinned">{pinned}</div>
      )}
      {foot}
    </aside>
  );
}

/**
 * The workspace's row at the foot of a sidebar (after the Astra set's): its mark and name, and
 * the app it is in. In an app it opens the app's own settings (Agents': models, defaults);
 * the workspace's own (members, apps, tokens) stay in Settings on the rail.
 */
export function WorkspaceFoot({
  app,
  href,
  current = false,
}: {
  readonly app: string;
  readonly href: string;
  readonly current?: boolean;
}) {
  return (
    <a
      href={href}
      className="bbl-workspace-foot"
      aria-current={current ? "page" : undefined}
      aria-label={`${app} settings, in ${workspaceName}`}
    >
      <span className="bbl-workspace-mark" aria-hidden>
        A
      </span>
      <span className="bbl-workspace-name">{workspaceName}</span>
      <span className="bbl-pill">{app}</span>
      <Icons.settings size={14} />
    </a>
  );
}

/**
 * A shelf pinned to the foot of a sidebar, as Do Code's Settled is today: a quiet divider row of
 * its name, its count and a chevron. Opened, it grows upward from the foot, its rows under the
 * divider and the rows above giving way; it scrolls on its own past half the sidebar.
 */
export function Shelf({
  label,
  count,
  isOpenAtFirst = false,
  children,
}: {
  readonly label: string;
  readonly count: number;
  readonly isOpenAtFirst?: boolean;
  readonly children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(isOpenAtFirst);
  return (
    <div className="bbl-shelf" data-open={isOpen ? "" : undefined}>
      <button
        type="button"
        className="bbl-shelf-head"
        aria-expanded={isOpen}
        onClick={() => setOpen((was) => !was)}
      >
        <span>{label}</span>
        <span className="bbl-shelf-count">{count}</span>
        <span className="bbl-grow" />
        <Icons.forward size={12} />
      </button>
      <div className="bbl-shelf-body" inert={!isOpen}>
        <div className="bbl-shelf-rows">{children}</div>
      </div>
    </div>
  );
}

/** The small gray label over a group of rows ("Threads", "Archived"). */
export function SidebarLabel({
  children,
  end,
}: {
  readonly children: string;
  readonly end?: ReactNode;
}) {
  return (
    <div className="bbl-sidebar-label">
      <span>{children}</span>
      {end}
    </div>
  );
}

/** One row of a sidebar: a thread, a page of settings. The open one is filled. */
export function SidebarRow({
  icon,
  label,
  href,
  current = false,
  meta,
  status,
  search = false,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly href?: string;
  readonly current?: boolean;
  readonly meta?: ReactNode;
  /** A thread's status, drawn as BB draws it at the row's end. */
  readonly status?: Indicator | undefined;
  readonly search?: boolean;
}) {
  return (
    <a
      href={href ?? "#"}
      className={search ? "bbl-row-link bbl-row-search" : "bbl-row-link"}
      aria-current={current ? "page" : undefined}
      onClick={
        href === undefined ? (event) => event.preventDefault() : undefined
      }
    >
      {icon}
      <span className="bbl-row-text">{label}</span>
      {meta !== undefined && <span className="bbl-row-meta">{meta}</span>}
      {status !== undefined && <ThreadStatusSlot indicator={status} />}
    </a>
  );
}

/** BB's back and forward pair, at the end of a sidebar's top row. */
export function BackForward() {
  return (
    <>
      <IconButton
        label="Back"
        icon={<Icons.back />}
        variant="ghost"
        size="sm"
      />
      <IconButton
        label="Forward"
        icon={<Icons.forward />}
        variant="ghost"
        size="sm"
      />
    </>
  );
}

/** The view beside a sidebar: a 48px header over what scrolls. */
export function Main({
  title,
  strong = false,
  titleEnd,
  end,
  children,
}: {
  readonly title?: string;
  readonly strong?: boolean;
  readonly titleEnd?: ReactNode;
  readonly end?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <main className="bbl-main">
      <header
        className="bbl-header"
        data-bare={title === undefined ? "" : undefined}
      >
        {title !== undefined && (
          <span
            className="bbl-header-title"
            data-strong={strong ? "" : undefined}
          >
            {title}
          </span>
        )}
        {titleEnd}
        <span className="bbl-header-end">{end}</span>
      </header>
      {children}
    </main>
  );
}

/** A section of a page: a 13px title, a line under it, an action at its end, then cards. */
export function Section({
  title,
  description,
  end,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly end?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="bbl-section">
      <div className="bbl-section-head">
        <div className="bbl-section-titles">
          <h2 className="bbl-section-title">{title}</h2>
          {description !== undefined && (
            <p className="bbl-section-description">{description}</p>
          )}
        </div>
        {end}
      </div>
      {children}
    </section>
  );
}

/** A bordered card of rows, divided. `muted`: BB's tinted note. */
export function CardBox({
  muted = false,
  children,
}: {
  readonly muted?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="bbl-card" data-muted={muted ? "" : undefined}>
      {children}
    </div>
  );
}

/** One row of a card: what it is, a line on it, what can be done at its end. */
export function Setting({
  start,
  title,
  strong = false,
  description,
  end,
  under,
}: {
  readonly start?: ReactNode;
  readonly title: ReactNode;
  readonly strong?: boolean;
  readonly description?: ReactNode;
  readonly end?: ReactNode;
  readonly under?: ReactNode;
}) {
  return (
    <div
      className="bbl-setting"
      data-top={under !== undefined ? "" : undefined}
    >
      {start !== undefined && (
        <span className="bbl-setting-start">{start}</span>
      )}
      <div className="bbl-setting-text">
        <span
          className="bbl-setting-title"
          data-strong={strong ? "" : undefined}
        >
          {title}
        </span>
        {description !== undefined && (
          <span className="bbl-setting-description">{description}</span>
        )}
        {under !== undefined && (
          <div className="bbl-setting-under">{under}</div>
        )}
      </div>
      {end !== undefined && <div className="bbl-setting-end">{end}</div>}
    </div>
  );
}

/** BB's tinted note at the head of a page ("How machines connect"). */
export function Note({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <CardBox muted>
      <div className="bbl-info">
        <Icons.info />
        <div>
          <div className="bbl-info-title">{title}</div>
          <div className="bbl-info-text">{children}</div>
        </div>
      </div>
    </CardBox>
  );
}
