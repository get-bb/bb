import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { memo } from "react";

import { ArrowLeftIcon } from "~/lib/icons";
import { observeResize } from "~/lib/observeResize";
// do-code: the brand is the text "Do Code", so DoCodeMark is not imported here.
import { DO_CODE_APP_NAME } from "../../doCode";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useAppSidebar } from "../shell/appSidebar";
import { SidebarToggleButton } from "../shell/SidebarToggleButton";
import {
  resolveEnvironmentIdentificationPillLabel,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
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
 * The foot of the sidebar on a settings page: the way back to the threads.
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

  // do-code: Search and Settings are entries of the platform's rail, on a phone too.
  return null;
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  const hasNotice = useThreadUndoNotice((state) => state.notice !== null);
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });
  const {} = useAppSidebar();
  // do-code: the footer is empty but for the undo notice (and Back, on a utility page), and an
  // empty one takes no room.
  const empty = !hasNotice && !isOnUtilityPage;
  return (
    <div
      className={empty ? "flex shrink-0 flex-col" : "flex shrink-0 flex-col gap-2 px-2 pt-1 pb-2"}
    >
      <SidebarThreadUndoNotice />
      <div className="flex flex-wrap items-center gap-3 empty:hidden">
        <SidebarUtilityMenu />
      </div>
    </div>
  );
});
