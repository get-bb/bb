import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, type ReactNode } from "react";

import { InboxIcon, SearchIcon, SettingsIcon, UsersIcon } from "~/lib/icons";
import { railBadgeLabel } from "./AppRail.logic";
import { DoCodeAccountMenu } from "./DoCodeAccountMenu";
import { useHasTeams } from "./docode/people/hooks";
import { useInboxWaitingCount } from "./Sidebar.inbox";
import { openInboxSearch } from "./sidebar/inboxSearch";
import {
  isRailPage,
  isSidebarUtilityPage,
  useNavigateToThreads,
} from "./sidebar/mainAppLocation";
import { SidebarToggleButton } from "./shell/SidebarToggleButton";
import { useAppSidebar } from "./shell/appSidebar";

type RailPlacement = "end" | "above";

/** A count on an entry: a small number pill, drawn only above zero. */
export function RailCount({ count }: { count: number | undefined }) {
  const label = railBadgeLabel(count);
  if (label === null) return null;
  return (
    <span
      data-rail-count=""
      aria-hidden
      className="pointer-events-none absolute -top-1 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-3xs leading-none font-semibold text-background tabular-nums"
    >
      {label}
    </span>
  );
}

/**
 * One entry of the rail: an icon button with its name as a tooltip, filled while its page is
 * open, and its count at the corner.
 */
function RailButton({
  label,
  icon,
  active,
  count,
  compact = false,
  placement = "end",
  onClick,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  count?: number | undefined;
  compact?: boolean;
  placement?: RailPlacement;
  onClick?: () => void;
}) {
  const badge = railBadgeLabel(count);
  return (
    // The entry, its count beside the button (an e2e test finds the count by it).
    <span className="relative inline-flex shrink-0" data-rail-entry="">
      <Tooltip content={label} placement={placement}>
        <IconButton
          label={badge === null ? label : `${label}, ${badge}`}
          icon={icon}
          variant={active ? "secondary" : "ghost"}
          size={compact ? "sm" : "md"}
          aria-current={active ? "page" : undefined}
          data-active={active ? "" : undefined}
          {...(onClick ? { onClick } : {})}
        />
      </Tooltip>
      <RailCount count={count} />
    </span>
  );
}

/**
 * Where the rail is: the path of a page of its own or of settings, and "/" for every thread, so
 * that moving between threads neither draws the rail again nor asks for its plugins.
 */
const railPathOf = (pathname: string) =>
  isSidebarUtilityPage(pathname) || isRailPage(pathname) ? pathname : "/";

/** Which rail page is open, from the route. */
function useRailLocation() {
  const pathname = useLocation({ select: (location) => railPathOf(location.pathname) });
  const onSettings = isSidebarUtilityPage(pathname);
  const onTeam = pathname === "/team";
  return {
    pathname,
    onSettings,
    onTeam,
    onInbox: !onSettings && !isRailPage(pathname),
  };
}


export function AppRail() {
  // A phone has the entries in the mobile sidebar instead (AppRailMobile).
  return useAppSidebar().isMobile ? null : <WideRail />;
}

// index.css widens the window's left edge for the rail (--app-rail-width on :root) while one is
// drawn, for the controls fixed to the window (the titlebar insets).
let wideRailsDrawn = 0;
function useMarkRailDrawn() {
  useLayoutEffect(() => {
    wideRailsDrawn += 1;
    document.documentElement.setAttribute("data-app-rail", "");
    return () => {
      wideRailsDrawn -= 1;
      if (wideRailsDrawn === 0) document.documentElement.removeAttribute("data-app-rail");
    };
  }, []);
}

/** The threads sidebar's toggle, at the top of the rail as bb has it. */
function RailSidebarToggle() {
  return (
    <div data-rail-sidebar-toggle="">
      <SidebarToggleButton placement="end" />
    </div>
  );
}

function WideRail() {
  useMarkRailDrawn();
  const navigate = useNavigate();
  const navigateToThreads = useNavigateToThreads();
  const { open, setOpen } = useAppSidebar();
  const where = useRailLocation();
  const hasTeams = useHasTeams();

  return (
    <nav aria-label="App" className="app-rail" data-app-rail="">
      <RailSidebarToggle />
      <InboxTab
        active={where.onInbox}
        onClick={() => void (where.onInbox ? navigate({ to: "/" }) : navigateToThreads())}
      />
      <div className="flex-1" />
      {hasTeams ? (
        <RailButton
          label="Team"
          icon={<UsersIcon className="size-4" />}
          active={where.onTeam}
          onClick={() => void navigate({ to: "/team" })}
        />
      ) : null}
      <RailButton
        label="Search"
        icon={<SearchIcon className="size-4" />}
        active={false}
        onClick={() => {
          // The inbox's search: from anywhere else, back to the inbox first.
          if (!open) setOpen(true);
          if (!where.onInbox) void navigateToThreads();
          openInboxSearch();
        }}
      />
      <RailButton
        label="Settings"
        icon={<SettingsIcon className="size-4" />}
        active={where.onSettings}
        onClick={() => void navigate({ to: "/settings" })}
      />
      <DoCodeAccountMenu rail />
    </nav>
  );
}

/** The Inbox tab, with the count of the sessions that need the person: drawn again alone. */
function InboxTab(props: {
  active: boolean;
  compact?: boolean;
  placement?: RailPlacement;
  onClick: () => void;
}) {
  return (
    <RailButton
      label="Inbox"
      icon={<InboxIcon className="size-4" />}
      count={useInboxWaitingCount()}
      {...props}
    />
  );
}

/**
 * The rail folded into the mobile sidebar: at the foot of its drawer, the Inbox tab with its
 * count, before the rail's foot (SidebarUtilityMenu). The tab keeps the drawer open on its list.
 */
export function AppRailMobile() {
  return useAppSidebar().isMobile ? <MobileRail /> : null;
}

function MobileRail() {
  const navigate = useNavigate();
  const navigateToThreads = useNavigateToThreads();
  const where = useRailLocation();
  return (
    <nav
      aria-label="App"
      className="flex shrink-0 flex-wrap items-center gap-3"
      data-testid="rail-plugins-mobile"
      data-rail-mobile=""
    >
      <InboxTab
        active={where.onInbox}
        compact
        placement="above"
        onClick={() => void (where.onInbox ? navigate({ to: "/" }) : navigateToThreads())}
      />
    </nav>
  );
}
