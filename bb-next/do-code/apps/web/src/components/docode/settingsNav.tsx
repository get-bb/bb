/**
 * Do Code's own settings pages: where they are, what they are called, and their part of the
 * settings sidebar. The app's own list of pages stays as it is; these are drawn under it, grouped
 * under "You" and "Workspace".
 */
import {
  BlocksIcon,
  BrainIcon,
  CalendarClockIcon,
  ChartColumnIcon,
  CircleUserRoundIcon,
  GitBranchIcon,
  GithubOutlineIcon,
  KeyRoundIcon,
  LaptopIcon,
  ServerIcon,
  SparklesIcon,
  TimerIcon,
  UsersIcon,
  WebhookIcon,
  WrenchIcon,
} from "~/lib/icons";
import type { ComponentType } from "react";

import { SideNavItem } from "@astryxdesign/core/SideNav";

export type DoCodeSettingsPath =
  | "/settings/account"
  | "/settings/models"
  | "/settings/credentials"
  | "/settings/github"
  | "/settings/computers"
  | "/settings/tools"
  | "/settings/people"
  | "/settings/machines"
  | "/settings/worktrees"
  | "/settings/workspace-models"
  | "/settings/workspace-credentials"
  | "/settings/thread-behaviour"
  | "/settings/workspace-tools"
  | "/settings/skills"
  | "/settings/schedules"
  | "/settings/memory"
  | "/settings/usage"
  | "/settings/api";

interface DoCodeSettingsNavItem {
  readonly to: DoCodeSettingsPath;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
}

export const DO_CODE_SETTINGS_NAV: ReadonlyArray<{
  readonly heading: string;
  readonly items: ReadonlyArray<DoCodeSettingsNavItem>;
}> = [
  {
    heading: "You",
    items: [
      { to: "/settings/account", label: "Account", icon: CircleUserRoundIcon },
      { to: "/settings/models", label: "Models", icon: SparklesIcon },
      { to: "/settings/credentials", label: "Credentials", icon: KeyRoundIcon },
      { to: "/settings/github", label: "GitHub", icon: GithubOutlineIcon },
      { to: "/settings/computers", label: "Computers", icon: LaptopIcon },
      { to: "/settings/tools", label: "Tools", icon: WrenchIcon },
    ],
  },
  {
    heading: "Workspace",
    // Models, Credentials and Tools are here too, as the workspace's, under the same marks as
    // yours: one name, one icon, and the group's heading says whose they are.
    items: [
      { to: "/settings/people", label: "People", icon: UsersIcon },
      { to: "/settings/machines", label: "Machines", icon: ServerIcon },
      { to: "/settings/worktrees", label: "Worktrees", icon: GitBranchIcon },
      { to: "/settings/workspace-models", label: "Models", icon: SparklesIcon },
      { to: "/settings/workspace-credentials", label: "Credentials", icon: KeyRoundIcon },
      { to: "/settings/thread-behaviour", label: "Thread behaviour", icon: TimerIcon },
      { to: "/settings/workspace-tools", label: "Tools", icon: WrenchIcon },
      { to: "/settings/skills", label: "Skills and connectors", icon: BlocksIcon },
      { to: "/settings/schedules", label: "Schedules", icon: CalendarClockIcon },
      { to: "/settings/memory", label: "Memory", icon: BrainIcon },
      { to: "/settings/usage", label: "Usage", icon: ChartColumnIcon },
      { to: "/settings/api", label: "API", icon: WebhookIcon },
    ],
  },
];

/** What the breadcrumb calls each page; those that share a name say whose they are. */
export const DO_CODE_SETTINGS_LABELS: Readonly<Record<DoCodeSettingsPath, string>> = {
  "/settings/account": "Account",
  "/settings/models": "Your models",
  "/settings/credentials": "Your credentials",
  "/settings/github": "GitHub",
  "/settings/computers": "Your computers",
  "/settings/tools": "Your tools",
  "/settings/people": "People",
  "/settings/machines": "Machines",
  "/settings/worktrees": "Worktrees",
  "/settings/workspace-models": "Workspace models",
  "/settings/workspace-credentials": "Workspace credentials",
  "/settings/thread-behaviour": "Thread behaviour",
  "/settings/workspace-tools": "Workspace tools",
  "/settings/skills": "Skills and connectors",
  "/settings/schedules": "Schedules",
  "/settings/memory": "Memory",
  "/settings/usage": "Usage",
  "/settings/api": "API",
};

/** These pages are not scoped by the project and environment pickers. */
export const isDoCodeSettingsPath = (pathname: string): pathname is DoCodeSettingsPath =>
  Object.hasOwn(DO_CODE_SETTINGS_LABELS, pathname.replace(/\/+$/, ""));

export function DoCodeSettingsNav({
  pathname,
  onNavigate,
}: {
  readonly pathname: string;
  readonly onNavigate: (to: DoCodeSettingsPath) => void;
}) {
  return (
    <>
      {DO_CODE_SETTINGS_NAV.map((group) => (
        <div key={group.heading} className="mt-4 flex flex-col gap-1" data-docode-nav-group>
          <h3 className="px-2 font-medium text-muted-foreground text-xs">{group.heading}</h3>
          <ul
            aria-label={`${group.heading} settings`}
            data-slot="sidebar-menu"
            className="flex flex-col gap-0.5"
          >
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <SideNavItem
                    label={item.label}
                    icon={<Icon className="size-4" />}
                    isSelected={pathname === item.to}
                    onClick={() => onNavigate(item.to)}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}
