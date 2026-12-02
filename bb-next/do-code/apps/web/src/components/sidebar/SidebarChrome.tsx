import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { memo } from "react";

import { ArrowLeftIcon, SettingsIcon } from "~/lib/icons";
import { observeResize } from "~/lib/observeResize";
// do-code: the brand is the text "Do Code", so DoCodeMark is not imported here.
import { DO_CODE_APP_NAME } from "../../doCode";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useAppSidebar } from "../shell/appSidebar";
import { SidebarToggleButton } from "../shell/SidebarToggleButton";
import { RouterAnchor } from "../shell/RouterAnchor";
import { Initials } from "../docode/people/marks";
import { frame } from "../../frame";
import {
  resolveEnvironmentIdentificationPillLabel,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";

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
 * the brand's place; the sidebar toggle stays at its start (the platform's rail, which took the
 * place of the app's own, has none).
 */
export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  children,
}: {
  children?: ReactNode;
}) {
  return (
    <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 px-2">
      <div className="flex shrink-0 items-center">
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
 * do-code: the foot of the sidebar, on a wide screen and in the phone's drawer: who is signed in,
 * and Settings, which the app's own rail had (the platform's rail holds only the apps and the platform's settings);
 * on a settings page, the way back to the threads. Search is the Inbox's own, in its head.
 */
export const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useAppSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const isOnUtilityPage = isSidebarUtilityPage(pathname);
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

  // Who is signed in, as the platform said when it opened the frame: the shell has their account.
  const me = frame().me;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="flex min-w-0 flex-1 items-center gap-2 px-1" data-sidebar-person={me.id}>
        <Initials name={me.name} userId={me.id} size="md" />
        <span className="min-w-0 truncate text-sm text-foreground">{me.name}</span>
      </span>
      <Button
        label="Settings"
        variant="ghost"
        size="sm"
        icon={<SettingsIcon className="size-4" />}
        href="/settings"
        as={RouterAnchor}
        data-sidebar-settings=""
        onClick={closeMobileSidebar}
      />
    </div>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  return (
    <div className="flex shrink-0 flex-col gap-2 px-2 pt-1 pb-2" data-sidebar-footer="">
      <SidebarThreadUndoNotice />
      <div className="flex flex-wrap items-center gap-3 empty:hidden">
        <SidebarUtilityMenu />
      </div>
    </div>
  );
});
