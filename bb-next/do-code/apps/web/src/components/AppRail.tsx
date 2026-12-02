// do-code: the rail at the far left of a wide screen, on the window chrome left of the sheet.
// The sidebar's toggle at the top, then its two tabs, Inbox and Channels, each with a count of
// what waits in it (a tab chooses what the sidebar shows), then each `nav.item` page an
// installed plugin adds (the workspaces' and the person's own), with its count where the
// manifest names a `badge`; at the bottom Team, Search, Settings and the account. At most
// RAIL_PLUGIN_LIMIT (6) plugin entries are drawn; with more, one fewer are and the rest are in a
// "More from plugins" menu. On a phone there is no rail: the mobile sidebar draws the same
// entries (AppRailMobile).
import { Badge } from "@astryxdesign/core/Badge";
import { Divider } from "@astryxdesign/core/Divider";
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { useLayoutEffect, useState, type ReactNode } from "react";

import {
  InboxIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  SearchIcon,
  SettingsIcon,
  UsersIcon,
} from "~/lib/icons";
import { railBadgeLabel, splitRailPages } from "./AppRail.logic";
import { DoCodeAccountMenu } from "./DoCodeAccountMenu";
import { useHasTeams } from "./docode/people/hooks";
import {
  doCodePluginBadgeKey,
  doCodePluginPageIcon,
  doCodePluginPageKey,
  useDoCodePluginBadges,
  useDoCodePluginNav,
  useKnownDoCodePluginBadges,
  useKnownDoCodePluginNav,
  type DoCodePluginPage,
} from "./preview/DoCodePluginPages";
import { useInboxWaitingCount } from "./Sidebar.inbox";
import { useChannelsRailCount } from "./channels/channelsStore";
import { openInboxSearch } from "./sidebar/inboxSearch";
import {
  isChannelsPage,
  isRailPage,
  isSidebarUtilityPage,
  useNavigateToThreads,
} from "./sidebar/mainAppLocation";
import { RouterAnchor } from "./shell/RouterAnchor";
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
  ...rest
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  count?: number | undefined;
  compact?: boolean;
  placement?: RailPlacement;
  onClick?: () => void;
  href?: string;
  "data-rail-plugin"?: string;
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
          {...(rest.href === undefined ? {} : { href: rest.href, as: RouterAnchor })}
          {...(rest["data-rail-plugin"] === undefined
            ? {}
            : { "data-rail-plugin": rest["data-rail-plugin"] })}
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
  // The plugin page open, as `workspaceId/pluginId/pageId`; a string, which a thread's own
  // params do not move.
  const open = useParams({
    strict: false,
    select: (params: { workspaceId?: string; pluginId?: string; pageId?: string }) =>
      params.workspaceId === undefined
        ? null
        : `${params.workspaceId}/${params.pluginId}/${params.pageId}`,
  });
  const onSettings = isSidebarUtilityPage(pathname);
  const onTeam = pathname === "/team";
  return {
    pathname,
    onSettings,
    onTeam,
    onChannels: isChannelsPage(pathname),
    onInbox: !onSettings && !isRailPage(pathname),
    isOpen: (page: DoCodePluginPage) => open === `${page.workspaceId}/${page.pluginId}/${page.id}`,
  };
}

/**
 * Asks for the plugin entries and their counts again on every move through the app, threads
 * included: coming back from the Plugins settings page, or after an install made elsewhere,
 * an entry shows. A component of its own, which draws nothing, so that the rail is not drawn
 * again for each move between threads.
 */
function RailPluginsAsker() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const pages = useDoCodePluginNav(pathname);
  useDoCodePluginBadges(pages, pathname);
  return null;
}

/** The plugin entries with their counts, as last answered (`RailPluginsAsker`). */
function useRailPlugins() {
  const pages = useKnownDoCodePluginNav() ?? [];
  const counts = useKnownDoCodePluginBadges();
  const countOf = (page: DoCodePluginPage) => {
    const key = doCodePluginBadgeKey(page);
    return key === null ? undefined : counts[key];
  };
  return { pages, countOf };
}

function pluginPagePath(page: DoCodePluginPage): string {
  return `/plugins/${encodeURIComponent(page.workspaceId)}/${encodeURIComponent(page.pluginId)}/${encodeURIComponent(page.id)}`;
}

function PluginEntry({
  page,
  active,
  count,
  compact = false,
  placement = "end",
  onChoose,
}: {
  page: DoCodePluginPage;
  active: boolean;
  count: number | undefined;
  compact?: boolean;
  placement?: RailPlacement;
  onChoose?: () => void;
}) {
  const Icon = doCodePluginPageIcon(page.icon);
  return (
    <RailButton
      label={page.title}
      icon={<Icon className="size-4" />}
      active={active}
      count={count}
      compact={compact}
      placement={placement}
      href={pluginPagePath(page)}
      data-rail-plugin={doCodePluginPageKey(page)}
      {...(onChoose ? { onClick: onChoose } : {})}
    />
  );
}

function MoreFromPlugins({
  pages,
  isOpen,
  countOf,
  compact = false,
  placement = "end",
  onChoose,
}: {
  pages: ReadonlyArray<DoCodePluginPage>;
  isOpen: (page: DoCodePluginPage) => boolean;
  countOf: (page: DoCodePluginPage) => number | undefined;
  compact?: boolean;
  placement?: RailPlacement;
  onChoose?: () => void;
}) {
  const navigate = useNavigate();
  const active = pages.some(isOpen);
  const [menuOpen, setMenuOpen] = useState(false);
  const total = pages.reduce((sum, page) => sum + (countOf(page) ?? 0), 0);
  return (
    <span className="relative inline-flex shrink-0">
      <DropdownMenu
        isMenuOpen={menuOpen}
        onOpenChange={setMenuOpen}
        placement={placement}
        alignment={placement === "end" ? "start" : "end"}
        menuWidth={224}
        renderTrigger={(trigger) => (
          <IconButton
            {...trigger}
            label="More from plugins"
            tooltip="More from plugins"
            icon={<MoreHorizontalIcon className="size-4" />}
            variant={active ? "secondary" : "ghost"}
            size={compact ? "sm" : "md"}
            data-rail-more=""
            data-active={active ? "" : undefined}
          />
        )}
      >
        {menuOpen ? (
          <>
            <DropdownMenuGroup title="More from plugins">
              {pages.map((page) => {
                const Icon = doCodePluginPageIcon(page.icon);
                const label = railBadgeLabel(countOf(page));
                return (
                  <DropdownMenuItem
                    key={doCodePluginPageKey(page)}
                    icon={<Icon className="size-4" />}
                    label={page.title}
                    endContent={label === null ? undefined : <Badge label={label} />}
                    onClick={() => {
                      onChoose?.();
                      void navigate({
                        to: "/plugins/$workspaceId/$pluginId/$pageId",
                        params: {
                          workspaceId: page.workspaceId,
                          pluginId: page.pluginId,
                          pageId: page.id,
                        },
                      });
                    }}
                  />
                );
              })}
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenu>
      <RailCount count={total} />
    </span>
  );
}

export function AppRail() {
  // A phone has the entries in the mobile sidebar instead (AppRailMobile).
  return useAppSidebar().isMobile ? null : (
    <>
      <RailPluginsAsker />
      <WideRail />
    </>
  );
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

/**
 * The threads sidebar's toggle, at the top of the rail as bb has it. A plugin's page from the
 * rail has no sidebar to toggle: there the button keeps its place, out of sight.
 */
function RailSidebarToggle() {
  const onPluginPage = useLocation({
    select: (location) => location.pathname.startsWith("/plugins/"),
  });
  return (
    <div className={onPluginPage ? "invisible" : undefined} data-rail-sidebar-toggle="">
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
  const { pages, countOf } = useRailPlugins();
  const hasTeams = useHasTeams();
  const channelsCount = useChannelsRailCount();
  const { shown, more } = splitRailPages(pages);

  return (
    <nav aria-label="App" className="app-rail" data-app-rail="">
      <RailSidebarToggle />
      <InboxTab
        active={where.onInbox}
        onClick={() => void (where.onInbox ? navigate({ to: "/" }) : navigateToThreads())}
      />
      <RailButton
        label="Channels"
        icon={<MessagesSquareIcon className="size-4" />}
        active={where.onChannels}
        count={channelsCount}
        onClick={() => void navigate({ to: "/channels" })}
      />
      {pages.length > 0 ? (
        <div className="flex flex-col items-center gap-1" data-testid="rail-plugins">
          <Divider className="my-1 w-5" />
          {shown.map((page) => (
            <PluginEntry
              key={doCodePluginPageKey(page)}
              page={page}
              active={where.isOpen(page)}
              count={countOf(page)}
            />
          ))}
          {more.length > 0 ? (
            <MoreFromPlugins pages={more} isOpen={where.isOpen} countOf={countOf} />
          ) : null}
        </div>
      ) : null}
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
 * The rail folded into the mobile sidebar: at the foot of its drawer, the same entries in a row
 * (the Inbox and Channels tabs with their counts, then each plugin's page with its count), before
 * the rail's foot (SidebarUtilityMenu). A tab keeps the drawer open on its own list; a plugin's
 * page closes it.
 */
export function AppRailMobile() {
  return useAppSidebar().isMobile ? (
    <>
      <RailPluginsAsker />
      <MobileRail />
    </>
  ) : null;
}

function MobileRail() {
  const navigate = useNavigate();
  const navigateToThreads = useNavigateToThreads();
  const { setOpenMobile } = useAppSidebar();
  const where = useRailLocation();
  const { pages, countOf } = useRailPlugins();
  const channelsCount = useChannelsRailCount();
  const close = () => setOpenMobile(false);
  const { shown, more } = splitRailPages(pages);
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
      <RailButton
        label="Channels"
        icon={<MessagesSquareIcon className="size-4" />}
        active={where.onChannels}
        count={channelsCount}
        compact
        placement="above"
        onClick={() => {
          if (!where.onChannels) void navigate({ to: "/channels" });
        }}
      />
      {pages.length > 0 ? <Divider orientation="vertical" className="h-5" /> : null}
      {shown.map((page) => (
        <PluginEntry
          key={doCodePluginPageKey(page)}
          page={page}
          active={where.isOpen(page)}
          count={countOf(page)}
          compact
          placement="above"
          onChoose={close}
        />
      ))}
      {more.length > 0 ? (
        <MoreFromPlugins
          pages={more}
          isOpen={where.isOpen}
          countOf={countOf}
          compact
          placement="above"
          onChoose={close}
        />
      ) : null}
    </nav>
  );
}
