import { useObserve, useService } from "@get-bb/plugin-sdk/next/react";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { slots, defineAppPlugin } from "@get-bb/plugin-sdk/next";
import { createSettingsModel, settingsModel } from "./model.js";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import { Switch } from "@/components/ui/switch";
import { keepAwake } from "./configuration.js";
function KeepAwakeSettings() {
  const model = useService(settingsModel);
  const state = useObserve(model);
  if (!model || !state) return null;
  const { view, saveState, error } = state;
  const { updateConfiguration } = model;

  function selectMode(mode: "all" | "selected"): void {
    updateConfiguration((current) => {
      if (mode === "all") {
        return { ...current, selection: { mode: "all" } };
      }
      const hostIds =
        current.selection.mode === "selected"
          ? current.selection.hostIds
          : current.hosts.map((host) => host.id).slice(0, 256);
      if (hostIds.length === 0) return current;
      return { ...current, selection: { mode: "selected", hostIds } };
    });
  }

  function setHostSelected(hostId: string, selected: boolean): void {
    updateConfiguration((current) => {
      if (current.selection.mode !== "selected") return current;
      const currentHostIds = current.selection.hostIds;
      const hostIds = selected
        ? [...new Set([...currentHostIds, hostId])]
        : currentHostIds.filter((candidate) => candidate !== hostId);
      if (hostIds.length === 0) return current;
      return { ...current, selection: { mode: "selected", hostIds } };
    });
  }

  if (view === null) {
    return (
      <SettingsList>
        <SettingsListMessage tone={error === null ? "muted" : "error"}>
          {error ?? "Loading hosts…"}
        </SettingsListMessage>
      </SettingsList>
    );
  }

  const selectedHostIds =
    view.selection.mode === "selected" ? view.selection.hostIds : [];
  const hasHosts = view.hosts.length > 0;

  return (
    <div className="w-full space-y-5">
      <SettingsList>
        <SettingsListItem
          title="Prevent idle sleep"
          description="Keep selected Macs awake while bb is running. Closing the lid or choosing Sleep still sleeps the Mac."
          control={
            <Switch
              checked={view.enabled}
              size="default"
              aria-label="Keep Awake"
              onCheckedChange={(enabled) => {
                updateConfiguration((current) => ({ ...current, enabled }));
              }}
            />
          }
        />
      </SettingsList>

      {view.enabled ? (
        <RadioGroup
          className="block"
          value={view.selection.mode}
          onValueChange={(mode) => {
            if (mode === "all" || mode === "selected") selectMode(mode);
          }}
        >
          <SettingsList
            title="Hosts"
            description="Choose which Macs to keep awake."
            dividers={false}
          >
            <SettingsListItem
              leading={
                <RadioGroupItem
                  id="keep-awake-all-hosts"
                  value="all"
                  aria-label="All hosts"
                />
              }
              title={
                <label
                  htmlFor="keep-awake-all-hosts"
                  className="cursor-pointer"
                >
                  All hosts
                </label>
              }
              description="Include hosts added in the future. Only macOS and Windows hosts are supported."
            />
            <SettingsListItem
              leading={
                <RadioGroupItem
                  id="keep-awake-selected-hosts"
                  value="selected"
                  aria-label="Specific hosts"
                  disabled={!hasHosts}
                />
              }
              title={
                <label
                  htmlFor="keep-awake-selected-hosts"
                  className={hasHosts ? "cursor-pointer" : "cursor-not-allowed"}
                >
                  Specific hosts
                </label>
              }
              description={
                hasHosts
                  ? "Choose individual Macs below."
                  : "No hosts available."
              }
            >
              {view.selection.mode === "selected"
                ? view.hosts.map((host) => {
                    const selected = selectedHostIds.includes(host.id);
                    return (
                      <SettingsListItem
                        key={host.id}
                        leading={
                          <Checkbox
                            checked={selected}
                            disabled={selected && selectedHostIds.length === 1}
                            aria-label={host.name}
                            onCheckedChange={(checked) => {
                              setHostSelected(host.id, checked === true);
                            }}
                          />
                        }
                        title={host.name}
                        meta={[
                          host.status === "connected" ? "Connected" : "Offline",
                        ]}
                      />
                    );
                  })
                : undefined}
            </SettingsListItem>
          </SettingsList>
        </RadioGroup>
      ) : null}

      <div className="flex min-h-5 justify-end" aria-live="polite">
        {error !== null ? (
          <span className="text-xs text-destructive" role="alert">
            {error}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground" role="status">
            {saveState === "saving" ? "Saving…" : "Saved"}
          </span>
        )}
      </div>
    </div>
  );
}

export default defineAppPlugin({
  inject: { slots },
  remotes: { keepAwake },
  apply(ctx) {
    const service = ctx.remote.keepAwake;
    const model = createSettingsModel(
      ctx.observe(service.getConfiguration),
      service,
    );
    ctx.provide(settingsModel, model);
    ctx.slots.register(settingsSection, {
      id: "configuration",
      component: KeepAwakeSettings,
    });
  },
});
