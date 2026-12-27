import type { CSSProperties, ReactNode } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { AppPageHeader } from "@/components/layout/AppPageHeader";
import { SettingsSidebarContent } from "@/components/settings/SettingsSidebar";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { CORE_SETTINGS_SECTIONS } from "@/test/fixtures/settings-sections";
import type { PluginSettingsEntry } from "@/lib/plugin-settings-entries";
import type { HiddenSettings } from "@/components/settings/settings-search";
import {
  type SettingsSectionId,
  getSettingsSectionPath,
  isSettingsSectionId,
} from "@/lib/settings-sections";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { PageShell } from "@/components/ui/page-shell";
import {
  SETTINGS_ROUTE_PATH,
  SETTINGS_MACHINE_ROUTE_PATH,
  SETTINGS_PROJECT_ROUTE_PATH,
} from "@/lib/route-paths";

export type SettingsStoryRoute =
  | { kind: "machine"; id: string }
  | { kind: "project"; id: string }
  | { kind: "section"; id: SettingsSectionId };

export function useSettingsStoryRoute(): SettingsStoryRoute {
  const { pathname } = useLocation();
  const machineMatch = matchPath(SETTINGS_MACHINE_ROUTE_PATH, pathname);
  if (machineMatch?.params.hostId !== undefined) {
    return { kind: "machine", id: machineMatch.params.hostId };
  }
  const projectMatch = matchPath(SETTINGS_PROJECT_ROUTE_PATH, pathname);
  if (projectMatch?.params.projectId !== undefined) {
    return { kind: "project", id: projectMatch.params.projectId };
  }
  const section = CORE_SETTINGS_SECTIONS.find((entry) =>
    entry.id === "general"
      ? pathname === SETTINGS_ROUTE_PATH
      : getSettingsSectionPath(entry.id) === pathname,
  );
  return {
    kind: "section",
    id:
      section !== undefined && isSettingsSectionId(section.id)
        ? section.id
        : "general",
  };
}

const STORY_HIDDEN_SETTINGS: HiddenSettings = {
  general: ["Ask before quitting", "Rewrite localhost links"],
  appearance: [
    "Navigation",
    "Sidebar thread list",
    "Source code",
    "Diffs",
    "Terminal",
    "Composer",
    "Thread header title",
    "Thread outline",
    "Markdown",
  ],
  files: ["File openers"],
  updates: ["Plugins"],
};

const STORY_PLUGIN_ENTRIES: readonly PluginSettingsEntry[] = [
  {
    hasSettingsForm: true,
    icon: "Layers",
    id: "account-pool",
    label: "Account Pooler [Experimental]",
  },
  {
    hasSettingsForm: true,
    icon: "GitPullRequest",
    id: "github-pr-status",
    label: "GitHub PR Status",
  },
  {
    hasSettingsForm: true,
    icon: "Cloud",
    id: "environment-modal-sandbox",
    label: "Modal Sandbox [Experimental]",
  },
  {
    hasSettingsForm: true,
    icon: "ArchiveRestore",
    id: "storage-retention",
    label: "Storage & retention [Experimental]",
  },
];

export function SettingsStoryChrome({
  activeSection,
  children,
  contentOwnsPageShell = false,
}: {
  activeSection?: SettingsSectionId;
  children: ReactNode;
  contentOwnsPageShell?: boolean;
}) {
  const route = useSettingsStoryRoute();
  const resolvedActiveSection =
    activeSection ??
    (route.kind === "section"
      ? route.id
      : route.kind === "project"
        ? "projects"
        : "machines");
  const activeEntry = CORE_SETTINGS_SECTIONS.find(
    (entry) => entry.id === resolvedActiveSection,
  );

  return (
    <SidebarProvider
      className="h-screen min-h-[640px] bg-background"
      style={{ "--bb-shell-height": "100vh" } as CSSProperties}
    >
      <Sidebar>
        <SettingsSidebarContent
          backTo={null}
          isResizing={false}
          navigation={{
            activePluginId: null,
            activeSection: resolvedActiveSection,
            pluginEntries: STORY_PLUGIN_ENTRIES,
            sections: CORE_SETTINGS_SECTIONS,
          }}
          onResizeMouseDown={() => {}}
          pluginSettingSearch={{
            entries: [],
            isLoading: false,
            onActivate: () => {},
          }}
          hiddenSettings={STORY_HIDDEN_SETTINGS}
          testIdPrefix="settings-story"
        />
      </Sidebar>
      <SidebarInset>
        <div className="relative flex h-full min-h-0 min-w-0 flex-col">
          <AppPageHeader
            center={
              <div className="flex min-w-0 items-center gap-2">
                <SidebarTrigger className="-ml-2" />
                <span className="truncate text-sm font-semibold">Settings</span>
              </div>
            }
          />
          <main className="flex min-h-0 flex-1 flex-col p-4 md:p-5">
            {contentOwnsPageShell ? (
              children
            ) : (
              <PageShell contentClassName="pt-4 md:pt-5">
                <div className="mx-auto w-full max-w-3xl pb-10">
                  {activeEntry?.layout === "own-header" ? (
                    children
                  ) : (
                    <SettingsPage description={activeEntry?.description}>
                      {children}
                    </SettingsPage>
                  )}
                </div>
              </PageShell>
            )}
          </main>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
