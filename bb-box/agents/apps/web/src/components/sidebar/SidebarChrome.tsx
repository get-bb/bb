import { Badge } from "@astryxdesign/core/Badge";
import { Shelf, SidebarLink, WorkspaceFoot } from "@bb-box/ui";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { memo } from "react";

import { ArrowLeftIcon } from "~/lib/icons";
import { observeResize } from "~/lib/observeResize";
import { frame, inFrame } from "../../frame";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useArchivedThreads } from "../../lib/archivedThreadsState";
import {
  resolveSettledThreadTimestamp,
  type SettledThreadTimestampInput,
} from "../../model/state/threadSort";
// agents: the brand is the text "Agents", so AgentsMark is not imported here.
import { AGENTS_APP_NAME } from "../../agents";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useAppSidebar } from "../shell/appSidebar";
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
  const label =
    mode === "none"
      ? null
      : resolveEnvironmentIdentificationPillLabel(stageLabel);
  if (label === null) return null;
  return (
    <span data-environment-identification="pill" className="flex shrink-0">
      <Badge label={label} variant="info" />
    </span>
  );
}

/**
 * The sidebar's top row, 48px as BB's: its children (the threads list's New thread, back and
 * forward; Settings' Back to threads). The sidebar is shown and hidden by its shortcut, and
 * while it is hidden by the toggle at the top left of the view.
 */
export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  children,
}: {
  children?: ReactNode;
}) {
  return (
    <div className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 px-2">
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
      if (entry)
        onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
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
  // agents: the name as plain text, "Agents".
  return (
    <span className="truncate text-sm font-semibold tracking-tight text-foreground">
      {AGENTS_APP_NAME}
    </span>
  );
}

/** The name of the workspace Agents was opened in, for its row at the sidebar's foot. */
function useWorkspaceName(): string {
  if (!inFrame()) return "Workspace";
  const session = frame();
  return (
    session.workspaces.find((workspace) => workspace.id === session.home)
      ?.name ?? "Workspace"
  );
}

/**
 * agents: the workspace's row at the very foot of the sidebar, as BB's (@bb-box/ui's
 * WorkspaceFoot): the workspace's mark and name, the app, a gear. It leads to Agents' own
 * settings, and is lit while they are open; the workspace's settings are the rail's gear.
 */
export const AgentsWorkspaceFoot = memo(function AgentsWorkspaceFoot() {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useAppSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const workspace = useWorkspaceName();
  return (
    <WorkspaceFoot
      workspace={workspace}
      app={AGENTS_APP_NAME}
      current={isSidebarUtilityPage(pathname)}
      data-sidebar-settings=""
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void navigate({ to: "/settings" });
      }}
    />
  );
});

/** How many archived threads the shelf lists before All archived threads. */
const ARCHIVED_SHELF_ROWS = 6;
const ARCHIVED_SHELF_OPEN_KEY = "agents:sidebar:archived-open";

const shortDate = (at: string): string => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

/** A settled thread, as Archived lists it. */
export type SettledShelfThread = SettledThreadTimestampInput & {
  readonly id: string;
  readonly title: string;
};

/**
 * agents: Archived, pinned under the threads that scroll (@bb-box/ui's Shelf): its name, its
 * count and a chevron. Opened, it unfolds upward with the latest archived threads and their
 * dates, then All archived threads, which is Settings' Archive. The settled are put away here
 * too, counted with the archived and said to be settled at their end: each stays settled as it
 * was (it comes back to the list when something new happens in it), only where it shows moved.
 */
export function ArchivedShelf({
  settled = [],
}: {
  readonly settled?: readonly SettledShelfThread[] | undefined;
}) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useAppSidebar();
  const [open, setOpen] = useLocalStorage(
    ARCHIVED_SHELF_OPEN_KEY,
    false,
    Schema.Boolean,
  );
  const { threads } = useArchivedThreads();
  const rows = [
    ...threads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      at: thread.archivedAt ?? thread.createdAt,
      settled: false,
    })),
    ...settled.map((thread) => ({
      id: thread.id,
      title: thread.title,
      at: resolveSettledThreadTimestamp(thread) ?? "",
      settled: true,
    })),
  ].toSorted(
    (left, right) =>
      Date.parse(right.at || "0") - Date.parse(left.at || "0") ||
      right.id.localeCompare(left.id),
  );
  const go = (to: () => Promise<void>) => {
    if (isMobile) setOpenMobile(false);
    void to();
  };
  return (
    <Shelf
      label="Archived"
      count={rows.length}
      open={open}
      onOpenChange={setOpen}
      data-sidebar-archived=""
    >
      {rows.slice(0, ARCHIVED_SHELF_ROWS).map((thread) => (
        <SidebarLink
          key={thread.id}
          label={thread.title}
          meta={thread.settled ? "Settled" : shortDate(thread.at)}
          data-archived-thread={thread.settled ? undefined : thread.id}
          data-settled-thread={thread.settled ? thread.id : undefined}
          onClick={() =>
            go(() =>
              navigate({ to: "/$threadId", params: { threadId: thread.id } }),
            )
          }
        />
      ))}
      <SidebarLink
        label="All archived threads"
        meta={threads.length}
        quiet
        onClick={() => go(() => navigate({ to: "/settings/archived" }))}
      />
    </Shelf>
  );
}

/**
 * agents: the foot of the sidebar, on a wide screen and in the phone's drawer: a thread's undo,
 * Archived pinned over the foot (the threads' sidebar only), then the workspace's row.
 */
export const SidebarChromeFooter = memo(function SidebarChromeFooter({
  archived = true,
  settled,
}: {
  /** Whether Archived is pinned over the foot: on the threads' sidebar, not Settings'. */
  readonly archived?: boolean;
  /** The settled threads Archived lists with the archived (the one-line list's). */
  readonly settled?: readonly SettledShelfThread[] | undefined;
}) {
  return (
    <div className="contents" data-sidebar-footer="">
      <div className="shrink-0 px-2 empty:hidden">
        <SidebarThreadUndoNotice />
      </div>
      {archived ? (
        <div className="bbx-sidebar-pinned">
          <ArchivedShelf settled={settled ?? []} />
        </div>
      ) : null}
      <AgentsWorkspaceFoot />
    </div>
  );
});

/** agents: the top row of Settings' sidebar, as BB's: Back to threads, where they were. */
export function BackToThreads() {
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useAppSidebar();
  return (
    <button
      type="button"
      className="bbx-nav-row"
      data-settings-back=""
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        void navigateToMainApp();
      }}
    >
      <ArrowLeftIcon aria-hidden className="bbx-icon size-4" />
      <span className="bbx-nav-text">Back to threads</span>
    </button>
  );
}
