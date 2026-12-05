/**
 * Agents' own: the frame of an Agents settings page, and the pieces its pages share. The
 * sections and rows inside are the shared settings blocks (`SettingsSection`, `SettingsRow`), so
 * a page reads as one of the settings pages; what differs is the heading at the top, and on a
 * "Workspace" page, for a member, that only the owner changes it.
 */
import { Banner } from "@astryxdesign/core/Banner";
import { List } from "@astryxdesign/core/List";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { NOT_AVAILABLE_YET } from "@bb-box/agents-client/page";

import { cn } from "../../lib/utils";
import {
  WorkspacePageContainer,
  type WorkspacePageWidth,
} from "../WorkspacePageContainer";
import { AGENTS_SETTINGS_LABELS, isAgentsSettingsPath } from "./settingsNav";
import { useAgentsMe, type AgentsMe } from "./me";

import { SettingsPageHeader } from "../settings/settingsLayout";

export { SettingsRow, SettingsSection } from "../settings/settingsLayout";

/**
 * On the "Workspace" pages, for a member: only the owner changes these, and what of the kind is
 * her own to change (`yours`), where the page has some.
 */
function MemberNotice({
  state,
  yours,
}: {
  readonly state: AgentsMe;
  readonly yours: ReactNode;
}) {
  if (state.isOwner) return null;
  return (
    <Text type="supporting" color="secondary" data-agents-member-notice>
      You are a member here: only the owner can change these.
      {yours === undefined ? null : <> {yours}</>}
    </Text>
  );
}

/**
 * The page's own heading: what the settings list calls it, drawn as the app's other settings
 * pages draw theirs (General's), in line with the sections under it.
 */
function PageHeading() {
  const pathname = useLocation({
    select: (location) => location.pathname.replace(/\/+$/, ""),
  });
  if (!isAgentsSettingsPath(pathname)) return null;
  return <SettingsPageHeader title={AGENTS_SETTINGS_LABELS[pathname]} />;
}

/**
 * The page frame. `scope="workspace"` says whether the person may change what everyone shares
 * (the owner does); `yours` says, to a member, what of it is hers to change all the same ("Your
 * own skills are yours to change, below."). `children` are handed who is signed in, and are not
 * drawn until that is known.
 */
export function AgentsSettingsPage({
  scope = "you",
  yours,
  width = "readable",
  className,
  children,
}: {
  readonly scope?: "you" | "workspace";
  readonly yours?: ReactNode;
  readonly width?: WorkspacePageWidth;
  readonly className?: string;
  readonly children: ReactNode | ((state: AgentsMe) => ReactNode);
}) {
  const state = useAgentsMe();
  const ready = state.status === "ready" && state.me !== null;
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
      data-settings-page-scroll
      data-agents-settings-page={scope}
    >
      <WorkspacePageContainer width={width} className={cn("gap-8", className)}>
        <div className="flex flex-col gap-3">
          <PageHeading />
          {ready && scope === "workspace" ? (
            <MemberNotice state={state} yours={yours} />
          ) : null}
        </div>
        {state.status === "error" ? (
          <SettingsError>{state.error}</SettingsError>
        ) : !ready ? (
          <div className="flex items-center gap-2">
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

/**
 * One muted line under a page's heading or between its sections: what the page is for, where
 * things go. In line with the page's heading; one inside a section's card is given the card's
 * inset (`className="px-3 sm:px-4"`).
 */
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
        // agents: BB's body text, as a row's title is, in the quiet colour.
        "max-w-2xl text-(length:--text-body-size) leading-(--text-body-leading) text-muted-foreground",
        className,
      )}
    >
      {children}
    </p>
  );
}

/**
 * A refusal from the server, in the page where it happened. What bb box does not serve yet is
 * no failure: it is said in one plain line.
 */
export function SettingsError({ children }: { readonly children: ReactNode }) {
  if (children === null || children === undefined || children === "")
    return null;
  if (children === NOT_AVAILABLE_YET) {
    return (
      <SettingsNote className="px-3 py-3 sm:px-4">{children}</SettingsNote>
    );
  }
  return (
    <Banner status="error" role="alert" title={children} collapsible={false} />
  );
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
export function SettingsEmptyRow({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <div className="px-3 py-3 text-(length:--text-body-size) leading-(--text-body-leading) text-muted-foreground sm:px-4">
      {children}
    </div>
  );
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
      <span
        className="inline-flex [&_*]:pointer-events-none"
        tabIndex={0}
        title={reason}
      >
        {children}
      </span>
    </Tooltip>
  );
}
