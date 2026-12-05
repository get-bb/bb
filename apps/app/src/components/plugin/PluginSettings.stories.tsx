import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { InstalledPlugin } from "@bb/server-contract";
import { SettingsStoryFixtures } from "../../../.ladle/settings-story-fixtures";
import { SettingsStoryChrome } from "../../../.ladle/story-settings-chrome";
import { pluginListQueryKey } from "@/hooks/queries/query-keys";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { PluginSettingsPage } from "./PluginSettings";

export default { title: "settings/Plugin settings page" };

const PLUGINS: InstalledPlugin[] = [
  makeInstalledPlugin({
    id: "account-pool",
    name: "Account Pooler [Experimental]",
    icon: "Layers",
    description:
      "Pool provider accounts and route each turn to the account with the most quota left.",
  }),
  makeInstalledPlugin({
    id: "storage-retention",
    name: "Storage & retention [Experimental]",
    icon: "ArchiveRestore",
    description:
      "Archive, cold-store, or delete old threads to keep this machine's storage in check.",
  }),
  makeInstalledPlugin({
    id: "github-pr-status",
    name: "GitHub PR Status",
    icon: "GitPullRequest",
    description: "Show pull request status for each thread's branch.",
  }),
];

function SeededPlugins({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [seeded] = useState(() => {
    queryClient.setQueryData(pluginListQueryKey(true), PLUGINS);
    return true;
  });
  return seeded ? children : null;
}

function PluginSettingsStory({ pluginId }: { pluginId: string }) {
  return (
    <SettingsStoryFixtures>
      <SeededPlugins>
        <SettingsStoryChrome>
          <PluginSettingsPage pluginId={pluginId} />
        </SettingsStoryChrome>
      </SeededPlugins>
    </SettingsStoryFixtures>
  );
}

export function TaggedName() {
  return <PluginSettingsStory pluginId="account-pool" />;
}

export function LongTaggedName() {
  return <PluginSettingsStory pluginId="storage-retention" />;
}

export function PlainName() {
  return <PluginSettingsStory pluginId="github-pr-status" />;
}
