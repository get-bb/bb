import { appQueryClient } from "@/lib/app-query-client";
import { applicationLinkApprovals } from "@/lib/application-url";
import { APP_COMMAND_GROUPS } from "@/lib/app-command-metadata";
import { applicationLinkApprovalsQueryKey } from "@/hooks/cache-owners/application-link-approvals-cache-owner";
import { createAppThemePreview } from "@/hooks/useAppThemePreview";
import { pluginCommandDefaults } from "@/lib/plugin-command-defaults";
import { builtinPluginIdStore, pluginSlotStore } from "@/lib/plugin-slots";
import { pluginCommandId } from "@bb/domain";
import { QueryObserver } from "@tanstack/react-query";
import type {
  Commands,
  Observable,
  Snapshot,
} from "@get-bb/plugin-sdk/internal/graph-types";
import { derive, type JotaiStore } from "./observables";
import { createOpenTargets } from "./open-targets";
import { createPluginChoices } from "./plugin-choices";
import { createSidebarFooterChoices } from "./sidebar-footer";

function followAppLinks(): Observable<Snapshot<readonly string[]>> {
  const queryKey = applicationLinkApprovalsQueryKey;
  const readState = () => appQueryClient.getQueryState<string[]>(queryKey);
  const state = derive(
    [
      { getSnapshot: () => readState()?.data, subscribe: () => () => {} },
      { getSnapshot: () => readState()?.error, subscribe: () => () => {} },
    ],
    (): Snapshot<readonly string[]> => {
      const current = readState();
      if (current?.error) return { status: "error", error: current.error };
      return current?.data === undefined
        ? { status: "loading" }
        : { status: "ready", data: current.data };
    },
  );
  return {
    getSnapshot: () => state.getSnapshot().data,
    subscribe: (listener) =>
      new QueryObserver(appQueryClient, {
        queryKey,
        queryFn: applicationLinkApprovals.list,
        staleTime: 0,
        refetchOnWindowFocus: true,
      }).subscribe(listener),
  };
}

function followCommands() {
  const actions = pluginSlotStore("commandPaletteActions");
  return derive([actions, builtinPluginIdStore], (): Commands => {
    const commands = actions.getSnapshot();
    const { pluginDefaults, bundledCommands } = pluginCommandDefaults(
      commands,
      builtinPluginIdStore.getSnapshot(),
    );
    return {
      groups: [
        ...APP_COMMAND_GROUPS,
        {
          label: "Plugin commands",
          commands: commands.map((command) => ({
            command: pluginCommandId(command.pluginId, command.id),
            label: command.title,
            description: `Plugin: ${command.pluginId}`,
          })),
        },
      ],
      pluginDefaults,
      bundled: bundledCommands,
    };
  });
}

export function createLocalSettingsDetails(store: JotaiStore) {
  return {
    appLinks: followAppLinks(),
    async revokeAppLink(scheme: string): Promise<void> {
      await applicationLinkApprovals.revoke(scheme);
    },
    palettes: createAppThemePreview(appQueryClient),
    pluginChoices: createPluginChoices(store),
    sidebarFooter: createSidebarFooterChoices(store),
    openTargets: createOpenTargets(store),
    commands: followCommands(),
  };
}
