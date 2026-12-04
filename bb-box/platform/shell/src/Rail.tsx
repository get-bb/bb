/**
 * The rail, after Do Code's (apps/web/src/components/AppRail.tsx there): a narrow column of icon
 * buttons at the far left of a wide screen, each with its name as a tooltip, the open one filled.
 * At the top one entry per app; at the bottom bb box's own Settings, then the person's account
 * as a menu. No counts, and nothing of an app's own. On a phone there is no rail: the same
 * entries are a row at the foot of the screen, in the form of the row at the foot of Do Code's
 * phone sidebar (AppRailMobile there).
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { AppInfo, Me } from "./api.ts";
import { LogOutIcon, SettingsIcon } from "./icons.tsx";

type Placement = "end" | "above";

/** A screen narrower than Do Code's own breakpoint (768px) is a phone's: no rail. */
const phoneQuery = "(max-width: 767px)";
export const usePhone = () =>
  useSyncExternalStore(
    (changed) => {
      const query = matchMedia(phoneQuery);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(phoneQuery).matches,
  );

export interface RailProps {
  me: Me;
  apps: AppInfo[];
  /** The open app's id, or undefined on Settings. */
  open: string | undefined;
  go: (path: string) => void;
  signOut: () => void;
}

/** The rail of a wide screen. */
export function Rail(props: RailProps) {
  return (
    <nav aria-label="Apps" className="rail">
      <div className="rail-apps">
        <AppEntries {...props} placement="end" />
      </div>
      <div className="rail-foot">
        <SettingsEntry {...props} placement="end" />
        <AccountMenu {...props} placement="end" />
      </div>
    </nav>
  );
}

/** The same entries on a phone: a row at the foot of the screen. */
export function PhoneBar(props: RailProps) {
  return (
    <nav aria-label="Apps" className="phone-bar">
      <div className="phone-bar-apps">
        <AppEntries {...props} placement="above" />
      </div>
      <div className="phone-bar-foot">
        <SettingsEntry {...props} placement="above" />
        <AccountMenu {...props} placement="above" />
      </div>
    </nav>
  );
}

function AppEntries({
  apps,
  open,
  go,
  placement,
}: RailProps & { placement: Placement }) {
  return apps.map((app) => (
    <RailEntry
      key={app.id}
      label={app.name}
      icon={<AppGlyph app={app} />}
      active={open === app.id}
      path={`/a/${app.id}/`}
      go={go}
      placement={placement}
    />
  ));
}

/** bb box's own settings (Members, for now), open whenever no app is. */
function SettingsEntry({
  open,
  go,
  placement,
}: RailProps & { placement: Placement }) {
  return (
    <RailEntry
      label="Settings"
      icon={<SettingsIcon />}
      active={open === undefined}
      path="/settings"
      go={go}
      placement={placement}
    />
  );
}

/**
 * One entry: a link drawn as an icon button, with its name as a tooltip, filled while its page is
 * open. A click goes through the shell's one navigation state, as the frame's own moves do.
 */
function RailEntry({
  label,
  icon,
  active,
  path,
  go,
  placement,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  path: string;
  go: (path: string) => void;
  placement: Placement;
}) {
  return (
    <Tooltip content={label} placement={placement}>
      <IconButton
        label={label}
        icon={icon}
        href={path}
        variant={active ? "secondary" : "ghost"}
        aria-current={active ? "page" : undefined}
        data-rail-entry=""
        onClick={(event) => {
          event.preventDefault();
          go(path);
        }}
      />
    </Tooltip>
  );
}

/**
 * An app's icon: its own SVG file, as an image (it is the app's file, never put into the shell's
 * document), or, with none, the first letter of its name on a neutral tile.
 */
function AppGlyph({ app }: { app: AppInfo }) {
  if (app.icon !== undefined) {
    return <img className="app-icon" src={app.icon} alt="" draggable={false} />;
  }
  const letter = [...app.name.trim()][0]?.toLocaleUpperCase() ?? "?";
  return (
    <span className="app-letter" aria-hidden>
      {letter}
    </span>
  );
}

/** The person: their initials, and a menu with who they are and Sign out. */
function AccountMenu({
  me,
  signOut,
  placement,
}: RailProps & { placement: Placement }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const person = me.me;
  const role = person.role === "owner" ? "Owner" : "Member";
  return (
    <DropdownMenu
      aria-label="Account"
      presentation="adaptive"
      isMenuOpen={menuOpen}
      onOpenChange={setMenuOpen}
      placement={placement}
      alignment="end"
      menuWidth={240}
      header={
        menuOpen ? (
          <div className="account-head">
            <Text type="body" weight="semibold" maxLines={1}>
              {person.name}
            </Text>
            <Text type="supporting" color="secondary" maxLines={1}>
              {person.email}
            </Text>
            <Text type="supporting" color="secondary" maxLines={1}>
              {role} of {me.workspace.name}
            </Text>
          </div>
        ) : undefined
      }
      renderTrigger={(trigger) => (
        <IconButton
          {...trigger}
          label={`${person.name} (${person.role})`}
          variant="ghost"
          data-rail-account=""
          icon={
            <Avatar
              name={person.name || person.email}
              size="sm"
              tooltip={false}
            />
          }
        />
      )}
      items={[{ icon: <LogOutIcon />, label: "Sign out", onClick: signOut }]}
    />
  );
}
