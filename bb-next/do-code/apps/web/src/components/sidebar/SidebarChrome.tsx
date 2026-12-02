import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { memo } from "react";

import { ArrowLeftIcon, SearchIcon, SettingsIcon, UsersIcon } from "~/lib/icons";
import { observeResize } from "~/lib/observeResize";
// do-code: the brand is the text "Do Code", so DoCodeMark is not imported here.
import { DO_CODE_APP_NAME } from "../../doCode";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { AppRailMobile } from "../AppRail"; // do-code
import { DoCodeAccountMenu } from "../DoCodeAccountMenu";
import { useHasTeams } from "../docode/people/hooks"; // do-code
import { useAppSidebar } from "../shell/appSidebar";
import { SidebarToggleButton } from "../shell/SidebarToggleButton";
import {
  resolveEnvironmentIdentificationPillLabel,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { openInboxSearch } from "./inboxSearch";
import {
  isRailPage,
  isSidebarUtilityPage,
  useNavigateToMainApp,
  useNavigateToThreads,
} from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";

/** A dev or nightly build says so in the sidebar's header, unless the person turned it off. */
function EnvironmentStageBadge() {
  const stageLabel = useEnvironmentStageLabel();
  const mode = useEnvironmentIdentificationMode();
  const label = mode === "none" ? null : resolveEnvironmentIdentificationPillLabel(stageLabel);
  if (label === null) return null;
  return (
    <span data-environment-identification="pill" className="flex shrink-0">
      <Badge label={label} variant="info" />
    </span>
  );
}

/**
 * The sidebar's top row. With children (the threads list's New thread and search row) they take
 * the brand's place; on a phone the sidebar toggle stays at its start.
 */
export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  children,
}: {
  children?: ReactNode;
}) {
  return (
    <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 px-2">
      <div className="flex shrink-0 items-center md:hidden">
        <SidebarToggleButton size="sm" />
      </div>
      {children ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {children}
          <EnvironmentStageBadge />
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2 pl-2 max-md:pl-1">
          <SidebarBrand />
          <EnvironmentStageBadge />
        </div>
      )}
    </div>
  );
});

/** Measures the brand, so that the sidebar is never narrower than its header needs. */
export function SidebarBrandWidthProbe({
  onWidthChange,
}: {
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max pr-3 pl-4"
      ref={observeWidth}
    >
      <SidebarBrandMark />
    </div>
  );
}

function SidebarBrand() {
  return (
    <Link
      aria-label="Go to threads"
      className="flex h-7 min-w-0 shrink-0 items-center rounded-md text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      to="/"
    >
      <SidebarBrandMark />
    </Link>
  );
}

function SidebarBrandMark() {
  // do-code: the name as plain text, "Do Code".
  return (
    <span className="truncate text-sm font-semibold tracking-tight text-foreground">
      {DO_CODE_APP_NAME}
    </span>
  );
}

/**
 * The foot of the sidebar on a phone (on a wide screen these are in the rail's foot): Team,
 * Search, Settings and the account; on a settings page, the way back.
 */
export const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const navigateToThreads = useNavigateToThreads();
  const { isMobile, setOpenMobile } = useAppSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const isOnUtilityPage = isSidebarUtilityPage(pathname);
  const doCodeHasTeams = useHasTeams();
  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };

  if (isOnUtilityPage) {
    return (
      <div className="flex items-center">
        <Button
          label="Back"
          variant="ghost"
          size="sm"
          icon={<ArrowLeftIcon className="size-4" />}
          onClick={() => {
            closeMobileSidebar();
            void navigateToMainApp();
          }}
        />
      </div>
    );
  }

  return (
    // do-code: on a wide screen Team, Search, Settings and the account are in the rail (AppRail).
    <div className="ml-auto flex items-center gap-3 md:hidden">
      {doCodeHasTeams ? (
        <IconButton
          label="Team"
          tooltip="Team"
          variant="ghost"
          size="sm"
          icon={<UsersIcon className="size-4" />}
          onClick={() => {
            closeMobileSidebar();
            void navigate({ to: "/team" });
          }}
        />
      ) : null}
      <IconButton
        label="Search"
        tooltip="Search"
        variant="ghost"
        size="sm"
        icon={<SearchIcon className="size-4" />}
        onClick={() => {
          // The inbox's search, in the drawer: from anywhere else, the inbox's list first.
          if (isRailPage(pathname)) void navigateToThreads();
          openInboxSearch();
        }}
      />
      <IconButton
        label="Settings"
        tooltip="Settings"
        variant="ghost"
        size="sm"
        icon={<SettingsIcon className="size-4" />}
        onClick={() => {
          closeMobileSidebar();
          void navigate({ to: "/settings" });
        }}
      />
      <DoCodeAccountMenu />
    </div>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  const hasNotice = useThreadUndoNotice((state) => state.notice !== null);
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });
  const { isMobile } = useAppSidebar();
  // do-code: on a wide screen the footer is empty but for the undo notice (and Back, on a
  // utility page), and an empty one takes no room, so the list's last shelf lines up with the
  // rail's account button.
  const empty = !isMobile && !hasNotice && !isOnUtilityPage;
  return (
    <div
      className={empty ? "flex shrink-0 flex-col" : "flex shrink-0 flex-col gap-2 px-2 pt-1 pb-2"}
    >
      <SidebarThreadUndoNotice />
      {/* do-code: the rail's entries, on a phone, in one row with its foot's */}
      <div className="flex flex-wrap items-center gap-3 empty:hidden">
        {isOnUtilityPage ? null : <AppRailMobile />}
        <SidebarUtilityMenu />
      </div>
    </div>
  );
});
