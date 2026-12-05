/**
 * The pieces every screen is made of: the shell's rail, a sidebar, a header, a column of
 * sections. In the real restyle these are @bb-box/ui's (the rail stays the shell's own): thin
 * markup over Astryx components, styled by bb-look.css with the theme's tokens.
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import type { ReactNode } from "react";
import { Icons } from "./icons.tsx";

export type AppId = "agents" | "machines" | "settings";

/**
 * The rail, at the far left as BB's: the workspace's mark, one entry per app, then Settings and
 * the person at the foot. BB's rail carries its own pages (Home, Plugins, Automations); bb box's
 * carries its apps.
 */
export function Rail({ open }: { readonly open: AppId }) {
  const entry = (id: AppId, label: string, icon: ReactNode) => (
    <Tooltip content={label} placement="end">
      <button
        type="button"
        className="bbl-rail-entry"
        aria-label={label}
        aria-current={open === id ? "page" : undefined}
      >
        {icon}
      </button>
    </Tooltip>
  );
  return (
    <nav className="bbl-rail" aria-label="Apps">
      <span className="bbl-rail-mark" aria-hidden>
        bb
      </span>
      <div className="bbl-rail-apps">
        {entry("agents", "Agents", <Icons.agents />)}
        {entry("machines", "Machines", <Icons.machines />)}
      </div>
      {entry("settings", "Settings", <Icons.settings />)}
      <Avatar name="Ada Lovelace" size={24} tooltip="Ada Lovelace" />
    </nav>
  );
}

/** The whole window: the rail, then what the open app or Settings draws beside it. */
export function Workspace({
  open,
  children,
}: {
  readonly open: AppId;
  readonly children: ReactNode;
}) {
  return (
    <div className="bbl-shell">
      <Rail open={open} />
      {children}
    </div>
  );
}

/** A sidebar: a row at its top (New thread, Search), its rows, and a row at its foot. */
export function Sidebar({
  top,
  foot,
  children,
}: {
  readonly top: ReactNode;
  readonly foot?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <aside className="bbl-sidebar">
      <div className="bbl-sidebar-top">{top}</div>
      <div className="bbl-sidebar-body">{children}</div>
      {foot !== undefined && <div className="bbl-sidebar-foot">{foot}</div>}
    </aside>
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
  current = false,
  meta,
  search = false,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly current?: boolean;
  readonly meta?: ReactNode;
  readonly search?: boolean;
}) {
  return (
    <a
      href="#"
      className={search ? "bbl-row-link bbl-row-search" : "bbl-row-link"}
      aria-current={current ? "page" : undefined}
      onClick={(event) => event.preventDefault()}
    >
      {icon}
      <span className="bbl-row-text">{label}</span>
      {meta !== undefined && <span className="bbl-row-meta">{meta}</span>}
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
