/**
 * Do Code's own: what runs in a workspace's threads. The plugins the deployment comes with
 * are switched on or off for a team by its admins and, in a person's own workspace, for the
 * threads that person starts anywhere (`plugins.list` and `plugins.setEnabled`, once per
 * workspace); then the plugins the workspace installed, its skills and its connectors.
 */
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ListItem } from "@astryxdesign/core/List";
import { Switch } from "@astryxdesign/core/Switch";
import { Undo2Icon } from "~/lib/icons";
import { useState } from "react";

import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import { PluginsConnectors } from "./PluginsConnectors";
import { InstallFromFile, PluginCatalog } from "./PluginsInstall";
import { manifestAdds, manifestMay, type PluginManifest } from "./PluginsManifest";
import { PluginsSkills } from "./PluginsSkills";
import type { DoCodeWorkspaces, WorkspaceSummary } from "./workspaces";

interface BuiltInPlugin {
  readonly manifest: PluginManifest;
  readonly source: "builtin" | "workspace" | "repository";
  /** Whether it runs here, all things considered. */
  readonly enabled: boolean;
  /** A core plugin cannot be switched off. */
  readonly core: boolean;
  readonly default: boolean;
  readonly setting: boolean | null;
}

interface InstalledPlugin {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly installedBy: string;
  readonly installedAt: number;
  readonly hasCode: boolean;
  readonly frames: ReadonlyArray<string>;
  readonly skills: ReadonlyArray<string>;
  readonly hash: string;
}

type PluginList = { readonly plugins: ReadonlyArray<BuiltInPlugin> };

const nameOf = (manifest: PluginManifest) => manifest.name ?? manifest.id;

function BuiltInPlugins({
  workspace,
  state,
}: {
  readonly workspace: WorkspaceSummary;
  readonly state: DoCodeWorkspaces;
}) {
  const personal = state.personal;
  // In a team there are two answers: the team's, and the person's own for the threads they
  // start. In the person's own workspace the two are one.
  const team = workspace.kind === "team" ? workspace : null;
  const forTeam = useApiQuery(team === null ? null : `plugins:${team.id}`, (signal) =>
    api.get<PluginList>("/plugins", { query: { workspaceId: team?.id }, signal }),
  );
  const forYou = useApiQuery(personal === null ? null : `plugins:${personal.id}`, (signal) =>
    api.get<PluginList>("/plugins", { query: { workspaceId: personal?.id }, signal }),
  );
  const [error, setError] = useState<string | null>(null);

  const set = (
    target: typeof forTeam,
    workspaceId: string,
    plugin: BuiltInPlugin,
    /** Null takes the choice back, so that the level above holds again. */
    enabled: boolean | null,
  ) => {
    setError(null);
    api
      .put<PluginList>(`/plugins/${encodeURIComponent(plugin.manifest.id)}/enabled`, {
        workspaceId,
        enabled,
      })
      .then(
        (answer) => target.setData(answer),
        (cause: unknown) => setError(errorMessage(cause)),
      );
  };

  const builtIn = (team === null ? forYou : forTeam).data?.plugins.filter(
    (plugin) => plugin.source === "builtin",
  );
  // A core plugin cannot be switched off: those are named in one line, not given dead switches.
  const shown = builtIn?.filter((plugin) => !plugin.core);
  const alwaysOn = (builtIn ?? []).filter((plugin) => plugin.core);
  const yours = new Map((forYou.data?.plugins ?? []).map((plugin) => [plugin.manifest.id, plugin]));
  const loadError = forTeam.error ?? forYou.error;

  return (
    <SettingsSection title="Built-in plugins">
      <SettingsError>{error ?? loadError?.message}</SettingsError>
      {shown === undefined ? (
        <SettingsEmptyRow>
          {loadError ? "Plugins could not be read." : "Loading plugins"}
        </SettingsEmptyRow>
      ) : (
        <>
          <div className="flex items-center gap-3 px-3 pt-2.5 pb-1 text-xs text-muted-foreground sm:px-4">
            <span className="min-w-0 flex-1">Plugin</span>
            {team === null ? null : (
              <span className="w-32 text-center whitespace-nowrap">For this workspace</span>
            )}
            <span className="w-32 text-center whitespace-nowrap">For you</span>
          </div>
          {shown.map((plugin) => {
            const name = nameOf(plugin.manifest);
            const own = yours.get(plugin.manifest.id);
            return (
              <div
                key={plugin.manifest.id}
                data-plugin={plugin.manifest.id}
                className="flex items-center gap-3 border-t border-border px-3 py-2.5 sm:px-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{name}</p>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {plugin.manifest.description}
                  </p>
                </div>
                {team === null ? null : (
                  <span className="flex w-32 justify-center">
                    <DisabledReason reason={state.adminOnlyReason}>
                      <Switch
                        size="sm"
                        label={`${name} for this workspace`}
                        isLabelHidden
                        value={plugin.enabled}
                        isDisabled={!state.isAdmin}
                        onChange={(enabled) => set(forTeam, team.id, plugin, enabled)}
                      />
                    </DisabledReason>
                  </span>
                )}
                <span className="relative flex w-32 justify-center">
                  {own === undefined || personal === null ? null : (
                    <>
                      <Switch
                        size="sm"
                        label={`${name} for you`}
                        isLabelHidden
                        // With no choice of your own, the workspace's holds for your threads.
                        value={own.setting ?? (team === null ? own.enabled : plugin.enabled)}
                        onChange={(enabled) => set(forYou, personal.id, own, enabled)}
                      />
                      {own.setting === null ? null : (
                        <IconButton
                          size="sm"
                          variant="ghost"
                          className="absolute top-1/2 right-0 -translate-y-1/2"
                          label={`Take back your choice for ${name}`}
                          tooltip={
                            team === null
                              ? "Take back your choice: the plugin's own default holds"
                              : "Take back your choice: the workspace's holds"
                          }
                          icon={<Undo2Icon className="size-3.5" />}
                          onClick={() => set(forYou, personal.id, own, null)}
                        />
                      )}
                    </>
                  )}
                </span>
              </div>
            );
          })}
          {alwaysOn.length === 0 ? null : (
            <p
              data-plugins-always-on
              className="border-t border-border px-3 py-2.5 text-xs leading-relaxed text-muted-foreground sm:px-4"
            >
              <span className="text-foreground">Always on:</span>{" "}
              {alwaysOn.map((plugin) => nameOf(plugin.manifest)).join(", ")}. These are part of Do
              Code and cannot be switched off.
            </p>
          )}
        </>
      )}
    </SettingsSection>
  );
}

function InstalledPlugins({
  workspace,
  state,
}: {
  readonly workspace: WorkspaceSummary;
  readonly state: DoCodeWorkspaces;
}) {
  const workspaceId = workspace.id;
  const installed = useApiQuery(`installed:${workspaceId}`, (signal) =>
    api.get<{ plugins: InstalledPlugin[] }>("/installed", { query: { workspaceId }, signal }),
  );
  const [removing, setRemoving] = useState<InstalledPlugin | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const list = installed.data?.plugins ?? [];
  const who = (userId: string) =>
    workspace.members.find((member) => member.id === userId)?.name ?? "someone no longer here";
  const byId = new Map(list.map((plugin) => [plugin.id, plugin.manifest]));
  const reload = async () => {
    await installed.reload();
  };

  return (
    <>
      <SettingsSection
        title="Installed plugins"
        headerAction={
          <InstallFromFile
            workspaceId={workspaceId}
            installed={byId}
            canInstall={state.isAdmin}
            reason={state.adminOnlyReason}
            onInstalled={reload}
            onError={setFileError}
          />
        }
      >
        <SettingsError>{fileError}</SettingsError>
        {installed.data === undefined ? (
          <SettingsEmptyRow>
            {installed.error ? installed.error.message : "Loading installed plugins"}
          </SettingsEmptyRow>
        ) : list.length === 0 ? (
          <SettingsEmptyRow>
            No plugins installed. Install one from the file `docode plugin pack` writes. An
            installed plugin runs sandboxed and can do only what its manifest states.
          </SettingsEmptyRow>
        ) : (
          <SettingsList>
            {list.map((plugin) => {
              const name = nameOf(plugin.manifest);
              return (
                <ListItem
                  key={plugin.id}
                  data-installed-plugin={plugin.id}
                  align="start"
                  label={
                    <span className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate font-medium">{name}</span>
                      {plugin.manifest.version ? (
                        <span className="text-xs text-muted-foreground">
                          {plugin.manifest.version}
                        </span>
                      ) : null}
                    </span>
                  }
                  description={
                    <span className="flex flex-col gap-0.5">
                      {plugin.manifest.description ? (
                        <span>{plugin.manifest.description}</span>
                      ) : null}
                      <span data-plugin-adds>
                        <span className="text-foreground">Adds:</span>{" "}
                        {manifestAdds(plugin.manifest, plugin)}
                      </span>
                      <span data-plugin-may>
                        <span className="text-foreground">May:</span> {manifestMay(plugin.manifest)}
                      </span>
                      <span>
                        Installed by {who(plugin.installedBy)} on{" "}
                        {new Date(plugin.installedAt).toLocaleDateString(undefined, {
                          year: "numeric",
                          month: "short",
                          day: "numeric",
                        })}
                        {plugin.hasCode ? "" : ". Has no code of its own"}
                      </span>
                    </span>
                  }
                  endContent={
                    <DisabledReason reason={state.adminOnlyReason}>
                      <Button
                        size="sm"
                        variant="ghost"
                        label={`Uninstall ${name}`}
                        isDisabled={!state.isAdmin}
                        onClick={() => setRemoving(plugin)}
                      >
                        Uninstall
                      </Button>
                    </DisabledReason>
                  }
                />
              );
            })}
          </SettingsList>
        )}
        <ConfirmDialog
          open={removing !== null}
          title={`Uninstall ${removing ? nameOf(removing.manifest) : ""}?`}
          description="It stops running in this workspace's threads, and what it added goes with it."
          action="Uninstall"
          onConfirm={async () => {
            if (removing === null) return;
            await api.delete(`/installed/${encodeURIComponent(removing.id)}`, {
              query: { workspaceId },
            });
            await installed.reload();
          }}
          onClose={() => setRemoving(null)}
        />
      </SettingsSection>
      <PluginCatalog
        workspaceId={workspaceId}
        canInstall={state.isAdmin}
        reason={state.adminOnlyReason}
        version={list.map((plugin) => `${plugin.id}@${plugin.hash}`).join(",")}
        onInstalled={reload}
      />
    </>
  );
}

export function PluginsSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) =>
        state.workspace === null ? null : (
          <>
            <SettingsNote>
              {state.workspace.kind === "team"
                ? "The workspace's switch is for every thread here. Your own is for the threads you start, in any workspace, and comes before the workspace's; where you have chosen nothing, the workspace's holds."
                : "These switches are for the threads you start, in any workspace. In a team, your choice comes before the team's."}
            </SettingsNote>
            <BuiltInPlugins
              key={`b:${state.workspace.id}`}
              workspace={state.workspace}
              state={state}
            />
            <InstalledPlugins
              key={`i:${state.workspace.id}`}
              workspace={state.workspace}
              state={state}
            />
            <PluginsSkills key={`s:${state.workspace.id}`} workspace={state.workspace} />
            <PluginsConnectors key={`c:${state.workspace.id}`} workspace={state.workspace} />
          </>
        )
      }
    </DoCodeSettingsPage>
  );
}
