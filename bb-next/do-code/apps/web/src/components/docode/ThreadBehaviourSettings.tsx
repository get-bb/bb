/**
 * Do Code's own: what a workspace has chosen for all its threads (`workspaces.settings`):
 * when a thread settles by itself. The rows are worded as the app's own auto-settle rows in
 * General are, since they are the same settings kept by the workspace instead of the device.
 */
import { useState } from "react";

import { NumberInput } from "@astryxdesign/core/NumberInput";
import { Switch } from "@astryxdesign/core/Switch";

import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "./DoCodeSettingsPage";
import type { DoCodeWorkspaces } from "./workspaces";

/** `WorkspaceSettings` in `packages/protocol/src/thread.ts`. */
interface WorkspaceSettings {
  /** A thread nobody has written in for this many days settles by itself. Null: never. */
  readonly autoSettleAfterDays: number | null;
  /** Settle a thread when its pull request is merged. */
  readonly autoSettleOnMerge: boolean;
}

/** What the switch turns on: the server's own default (`DEFAULT_WORKSPACE_SETTINGS`). */
const DEFAULT_DAYS = 3;
const MIN_DAYS = 1;
const MAX_DAYS = 365;

export function ThreadBehaviourSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) => <ThreadBehaviourPage state={state} key={state.workspace?.id} />}
    </DoCodeSettingsPage>
  );
}

function ThreadBehaviourPage({ state }: { readonly state: DoCodeWorkspaces }) {
  const { workspace, isAdmin, adminOnlyReason } = state;
  const path = `/workspaces/${workspace?.id ?? ""}/settings`;
  const settings = useApiQuery(
    workspace === null ? null : `thread-behaviour:${workspace.id}`,
    (signal) => api.get<WorkspaceSettings>(path, { signal }),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (change: Partial<WorkspaceSettings>) => {
    setSaving(true);
    setError(null);
    try {
      settings.setData(await api.patch<WorkspaceSettings>(path, change));
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  const value = settings.data;
  return (
    <>
      <SettingsNote>
        A settled thread is done with: it leaves the active list in the sidebar, and any new
        activity un-settles it automatically. These apply to every thread of this workspace.
      </SettingsNote>
      <SettingsSection title="Settling">
        {value === undefined ? (
          settings.error === null ? (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          ) : (
            <SettingsError>{settings.error.message}</SettingsError>
          )
        ) : (
          <>
            <SettingsRow
              title="Auto-settle merged threads"
              description="Settle a thread when its pull request merges."
              control={
                <DisabledReason reason={adminOnlyReason}>
                  <Switch
                    size="sm"
                    label="Auto-settle merged threads"
                    isLabelHidden
                    value={value.autoSettleOnMerge}
                    isDisabled={!isAdmin || saving}
                    onChange={(checked) => void save({ autoSettleOnMerge: checked })}
                  />
                </DisabledReason>
              }
            />
            <SettingsRow
              title="Auto-settle inactive threads"
              description="Threads with no activity for this long settle automatically."
              control={
                <DisabledReason reason={adminOnlyReason}>
                  <Switch
                    size="sm"
                    label="Auto-settle inactive threads"
                    isLabelHidden
                    value={value.autoSettleAfterDays !== null}
                    isDisabled={!isAdmin || saving}
                    onChange={(checked) =>
                      void save({ autoSettleAfterDays: checked ? DEFAULT_DAYS : null })
                    }
                  />
                </DisabledReason>
              }
            />
            {value.autoSettleAfterDays !== null ? (
              <SettingsRow
                title="Days before auto-settle"
                description="Any new activity un-settles a thread automatically."
                control={
                  <DisabledReason reason={adminOnlyReason}>
                    <DaysInput
                      value={value.autoSettleAfterDays}
                      disabled={!isAdmin}
                      onCommit={(days) => void save({ autoSettleAfterDays: days })}
                    />
                  </DisabledReason>
                }
              />
            ) : null}
            <SettingsError>{error}</SettingsError>
          </>
        )}
      </SettingsSection>
    </>
  );
}

/**
 * A whole number of days. It is saved when the field is left or Enter is pressed, since a
 * save is a request to the server; a value that is not a whole number from 1 to 365 goes
 * back to what is saved (Astryx's `NumberInput` commits only a valid draft).
 */
function DaysInput({
  value,
  disabled,
  onCommit,
}: {
  readonly value: number;
  readonly disabled: boolean;
  readonly onCommit: (days: number) => void;
}) {
  return (
    <NumberInput
      size="sm"
      label="Days of inactivity before auto-settle"
      isLabelHidden
      isIntegerOnly
      isWheelEnabled={false}
      min={MIN_DAYS}
      max={MAX_DAYS}
      value={value}
      isDisabled={disabled}
      onChange={(days) => {
        if (days !== value) onCommit(days);
      }}
    />
  );
}
