/**
 * Do Code's own: the frame of a Do Code settings page, and the pieces its pages share. The
 * sections and rows inside are the shared settings blocks (`SettingsSection`, `SettingsRow`), so
 * a page reads as one of the settings pages; what differs is the heading at the top, and on a
 * "Workspace" page the picker of the workspace it applies to.
 */
import { Banner } from "@astryxdesign/core/Banner";
import { Heading } from "@astryxdesign/core/Heading";
import { List } from "@astryxdesign/core/List";
import { Selector } from "@astryxdesign/core/Selector";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { WorkspacePageContainer, type WorkspacePageWidth } from "../WorkspacePageContainer";
import { DO_CODE_SETTINGS_LABELS, isDoCodeSettingsPath } from "./settingsNav";
import { useDoCodeWorkspaces, workspaceLabel, type DoCodeWorkspaces } from "./workspaces";

export { SettingsRow, SettingsSection } from "../settings/settingsLayout";

/** "Applying settings for [workspace]": the picker of the "Workspace" pages. */
export function WorkspacePicker({ state }: { readonly state: DoCodeWorkspaces }) {
  const { workspaces, workspace, select } = state;
  if (workspace === null) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 sm:px-4">
      <Text type="supporting" color="secondary" className="shrink-0">
        Applying settings for
      </Text>
      <Selector
        presentation="adaptive"
        label="Workspace"
        isLabelHidden
        size="sm"
        variant="secondary"
        value={workspace.id}
        options={workspaces.map((item) => ({ value: item.id, label: workspaceLabel(item) }))}
        onChange={select}
      />
      {state.isAdmin ? null : (
        <Text type="supporting" color="secondary" data-docode-member-notice>
          You are a member here: only an owner or admin can change these.
        </Text>
      )}
    </div>
  );
}

/** The page's own heading: what the settings list calls it. */
function PageHeading() {
  const pathname = useLocation({ select: (location) => location.pathname.replace(/\/+$/, "") });
  if (!isDoCodeSettingsPath(pathname)) return null;
  return (
    <Heading level={1} className="px-3 sm:px-4" data-docode-settings-heading>
      {DO_CODE_SETTINGS_LABELS[pathname]}
    </Heading>
  );
}

/**
 * The page frame. `scope="workspace"` draws the workspace picker and hands the chosen
 * workspace to `children`; the page is not drawn until the person's workspaces are known.
 */
export function DoCodeSettingsPage({
  scope = "you",
  width = "readable",
  className,
  children,
}: {
  readonly scope?: "you" | "workspace";
  readonly width?: WorkspacePageWidth;
  readonly className?: string;
  readonly children: ReactNode | ((state: DoCodeWorkspaces) => ReactNode);
}) {
  const state = useDoCodeWorkspaces();
  const ready = state.status === "ready" && state.me !== null && state.workspace !== null;
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
      data-settings-page-scroll
      data-docode-settings-page={scope}
    >
      <WorkspacePageContainer width={width} className={cn("gap-8", className)}>
        <div className="flex flex-col gap-3">
          <PageHeading />
          {ready && scope === "workspace" ? <WorkspacePicker state={state} /> : null}
        </div>
        {state.status === "error" ? (
          <SettingsError>{state.error}</SettingsError>
        ) : !ready ? (
          <div className="flex items-center gap-2 px-3 sm:px-4">
            <Spinner size="sm" aria-label="Loading" />
            <Text type="supporting" color="secondary">
              Loading
            </Text>
          </div>
        ) : typeof children === "function" ? (
          children(state)
        ) : (
          children
        )}
      </WorkspacePageContainer>
    </div>
  );
}

/** One muted line under a page's picker or a section: what the page is for, where things go. */
export function SettingsNote({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <p
      className={cn(
        "max-w-2xl px-3 text-sm leading-relaxed text-muted-foreground sm:px-4",
        className,
      )}
    >
      {children}
    </p>
  );
}

/** A refusal from the server, in the page where it happened. */
export function SettingsError({ children }: { readonly children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return <Banner status="error" role="alert" title={children} collapsible={false} />;
}

/**
 * A list of things (tokens, members, plugins) inside a `SettingsSection`: Astryx's `List` of
 * `ListItem`s, its rows' text in line with the section's own rows.
 */
export function SettingsList({
  density = "balanced",
  children,
  ...rest
}: {
  readonly density?: "compact" | "balanced" | "spacious";
  readonly children: ReactNode;
  readonly "aria-label"?: string;
}) {
  return (
    <List hasDividers density={density} className="px-1 sm:px-2" {...rest}>
      {children}
    </List>
  );
}

/** A row that says a list is empty, or still loading, inside a `SettingsSection`. */
export function SettingsEmptyRow({ children }: { readonly children: ReactNode }) {
  return <div className="px-3 py-3 text-sm text-muted-foreground sm:px-4">{children}</div>;
}

/**
 * Wraps a control that is disabled for a reason, so that hovering it says why. With no
 * reason the control is drawn as it is.
 */
export function DisabledReason({
  reason,
  children,
}: {
  readonly reason: string | null;
  readonly children: ReactNode;
}) {
  if (reason === null) return children;
  return (
    <Tooltip content={reason}>
      {/* A disabled control takes no pointer events, so the wrapper is what is hovered. */}
      <span className="inline-flex [&_*]:pointer-events-none" tabIndex={0} title={reason}>
        {children}
      </span>
    </Tooltip>
  );
}
