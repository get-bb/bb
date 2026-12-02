/**
 * The rail, after Do Code's (apps/web/src/components/AppRail.tsx there): a narrow column of icon
 * buttons at the far left of a wide screen, each with its name as a tooltip, the open one filled.
 * At the top one entry per app; at the bottom the open app's own entries (places inside it, from
 * its manifest), then Members, then the person's account as a menu. No counts. On a phone there is no rail: the same entries are a row at the foot of the screen, in
 * the form of the row at the foot of Do Code's phone sidebar (AppRailMobile there).
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { AppInfo, Me, RailEntry as AppRailEntry } from "./api.ts";
import { LogOutIcon, UsersIcon } from "./icons.tsx";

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
  /** The open app's id, or undefined on Members. */
  open: string | undefined;
  /** The path inside the open app. */
  openPath: string | undefined;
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
        <OpenAppEntries {...props} placement="end" />
        <MembersEntry {...props} placement="end" />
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
        <OpenAppEntries {...props} placement="above" />
        <MembersEntry {...props} placement="above" />
        <AccountMenu {...props} placement="above" />
      </div>
    </nav>
  );
}

/**
 * How closely the app's address (path, query and fragment) is at this entry's place, or 0 when
 * it is not: the path is the entry's or under it (`/settings/account` for `/settings`), and each
 * part of the entry's query is in the address's (`/?search=1` while the address is
 * `/?search=1&q=hinges`). The fragment does not count. The more of the entry that matched, the
 * higher, so that `/?search=1` is chosen over `/` at `/?search=1`.
 */
export const closeness = (entryPath: string, address: string | undefined) => {
  if (address === undefined) return 0;
  const entry = new URL(entryPath, "http://app");
  const at = new URL(address, "http://app");
  const under =
    at.pathname === entry.pathname ||
    (entry.pathname !== "/" &&
      at.pathname.startsWith(entry.pathname.endsWith("/") ? entry.pathname : `${entry.pathname}/`));
  if (!under) return 0;
  const wanted = [...entry.searchParams];
  if (!wanted.every(([key, value]) => at.searchParams.getAll(key).includes(value))) return 0;
  return 1 + entry.pathname.length + 1000 * wanted.length;
};

/** The open app's entry of its own whose place is open, if one is: the closest. */
const openEntryOf = (app: AppInfo | undefined, address: string | undefined) => {
  let best: AppRailEntry | undefined;
  let bestScore = 0;
  for (const entry of app?.rail ?? []) {
    const score = closeness(entry.path, address);
    if (score > bestScore) [best, bestScore] = [entry, score];
  }
  return best;
};

function AppEntries({ apps, open, openPath, go, placement }: RailProps & { placement: Placement }) {
  // An app is marked while it is open, unless one of its places in the rail is (as Do Code's
  // Inbox is not marked on Settings).
  return apps.map((app) => (
    <RailEntry
      key={app.id}
      label={app.name}
      icon={<AppGlyph app={app} />}
      active={open === app.id && openEntryOf(app, openPath) === undefined}
      path={`/a/${app.id}/`}
      go={go}
      placement={placement}
    />
  ));
}

/**
 * The open app's places of its own, as Do Code's rail has Search and Settings: going to one is a
 * move inside the app, through the shell's one navigation state, so the frame is told as it is
 * for Back. Each icon is the app's file, as an image.
 */
function OpenAppEntries({
  apps,
  open,
  openPath,
  go,
  placement,
}: RailProps & { placement: Placement }) {
  const app = apps.find((candidate) => candidate.id === open);
  if (app?.rail === undefined) return null;
  const marked = openEntryOf(app, openPath);
  return app.rail.map((entry) => (
    <RailEntry
      key={entry.icon}
      label={entry.label}
      icon={<img className="app-icon" src={entry.icon} alt="" draggable={false} />}
      active={entry === marked}
      path={`/a/${app.id}${entry.path}`}
      go={go}
      placement={placement}
    />
  ));
}

function MembersEntry({ open, go, placement }: RailProps & { placement: Placement }) {
  return (
    <RailEntry
      label="Members"
      icon={<UsersIcon />}
      active={open === undefined}
      path="/"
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
function AccountMenu({ me, signOut, placement }: RailProps & { placement: Placement }) {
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
          icon={<Avatar name={person.name || person.email} size="sm" tooltip={false} />}
        />
      )}
      items={[{ icon: <LogOutIcon />, label: "Sign out", onClick: signOut }]}
    />
  );
}
