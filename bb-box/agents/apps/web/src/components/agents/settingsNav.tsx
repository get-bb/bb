/**
 * Agents' own settings pages: where they are, what they are called, and their part of the
 * settings sidebar. The app's own list of pages stays as it is; these are drawn under it, grouped
 * under "You" and "Workspace".
 */
import {
  BlocksIcon,
  BrainIcon,
  CalendarClockIcon,
  ChartColumnIcon,
  GitBranchIcon,
  GithubOutlineIcon,
  KeyRoundIcon,
  SparklesIcon,
  TimerIcon,
  WebhookIcon,
  WrenchIcon,
} from "~/lib/icons";
import type { ComponentType } from "react";

import { SidebarLink } from "@bb-box/ui";

export type AgentsSettingsPath =
  | "/settings/models"
  | "/settings/credentials"
  | "/settings/github"
  | "/settings/tools"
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

interface AgentsSettingsNavItem {
  readonly to: AgentsSettingsPath;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
}

export const AGENTS_SETTINGS_NAV: ReadonlyArray<{
  readonly heading: string;
  readonly items: ReadonlyArray<AgentsSettingsNavItem>;
}> = [
  {
    heading: "You",
    items: [
      { to: "/settings/credentials", label: "Credentials", icon: KeyRoundIcon },
      { to: "/settings/github", label: "GitHub", icon: GithubOutlineIcon },
      { to: "/settings/tools", label: "Tools", icon: WrenchIcon },
    ],
  },
  {
    heading: "Workspace",
    // Models, Credentials and Tools are here too, as the workspace's, under the same marks as
    // yours: one name, one icon, and the group's heading says whose they are.
    items: [
      { to: "/settings/worktrees", label: "Worktrees", icon: GitBranchIcon },
      { to: "/settings/workspace-models", label: "Models", icon: SparklesIcon },
      {
        to: "/settings/workspace-credentials",
        label: "Credentials",
        icon: KeyRoundIcon,
      },
      {
        to: "/settings/thread-behaviour",
        label: "Thread behaviour",
        icon: TimerIcon,
      },
      { to: "/settings/workspace-tools", label: "Tools", icon: WrenchIcon },
      {
        to: "/settings/skills",
        label: "Skills and connectors",
        icon: BlocksIcon,
      },
      {
        to: "/settings/schedules",
        label: "Schedules",
        icon: CalendarClockIcon,
      },
      { to: "/settings/memory", label: "Memory", icon: BrainIcon },
      { to: "/settings/usage", label: "Usage", icon: ChartColumnIcon },
      { to: "/settings/api", label: "API", icon: WebhookIcon },
    ],
  },
];

/** What the breadcrumb calls each page; those that share a name say whose they are. */
export const AGENTS_SETTINGS_LABELS: Readonly<
  Record<AgentsSettingsPath, string>
> = {
  "/settings/models": "Models and sign-ins",
  "/settings/credentials": "Your credentials",
  "/settings/github": "GitHub",
  "/settings/tools": "Your tools",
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
export const isAgentsSettingsPath = (
  pathname: string,
): pathname is AgentsSettingsPath =>
  Object.hasOwn(AGENTS_SETTINGS_LABELS, pathname.replace(/\/+$/, ""));

/** The first page of Agents' settings: the person's models and sign-ins, at the list's head. */
export function AgentsModelsNavItem({
  pathname,
  onNavigate,
}: {
  readonly pathname: string;
  readonly onNavigate: (to: AgentsSettingsPath) => void;
}) {
  return (
    <li>
      <SidebarLink
        label={AGENTS_SETTINGS_LABELS["/settings/models"]}
        icon={<KeyRoundIcon aria-hidden className="bbx-icon size-4" />}
        current={pathname === "/settings/models"}
        onClick={() => onNavigate("/settings/models")}
      />
    </li>
  );
}

export function AgentsSettingsNav({
  pathname,
  onNavigate,
}: {
  readonly pathname: string;
  readonly onNavigate: (to: AgentsSettingsPath) => void;
}) {
  return (
    <>
      {AGENTS_SETTINGS_NAV.map((group) => (
        <div
          key={group.heading}
          className="mt-3 flex flex-col gap-0.5"
          data-agents-nav-group
        >
          <h3 className="bbx-sidebar-label">{group.heading}</h3>
          <ul
            aria-label={`${group.heading} settings`}
            data-slot="sidebar-menu"
            className="flex flex-col gap-0.5"
          >
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <SidebarLink
                    label={item.label}
                    icon={<Icon aria-hidden className="bbx-icon size-4" />}
                    current={pathname === item.to}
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
