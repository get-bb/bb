/**
 * Do Code's own: what the server has chosen for all its threads (`server.settings`): when a
 * thread settles by itself. The rows are worded as the app's own auto-settle rows in General
 * are, since they are the same settings kept for everyone instead of the device. Only the
 * owner changes them.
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
import type { DoCodeMe } from "./me";

/** `ServerSettings` in `packages/protocol/src/thread.ts`. */
interface ServerSettings {
  /** A thread nobody has written in for this many days settles by itself. Null: never. */
  readonly autoSettleAfterDays: number | null;
  /** Settle a thread when its pull request is merged. */
  readonly autoSettleOnMerge: boolean;
}

/** What the switch turns on: the server's own default (`DEFAULT_SERVER_SETTINGS`). */
const DEFAULT_DAYS = 3;
const MIN_DAYS = 1;
const MAX_DAYS = 365;

export function ThreadBehaviourSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) => <ThreadBehaviourPage state={state} />}
    </DoCodeSettingsPage>
  );
}

const PATH = "/server/settings";

function ThreadBehaviourPage({ state }: { readonly state: DoCodeMe }) {
  const { isOwner, ownerOnlyReason } = state;
  const settings = useApiQuery("thread-behaviour", (signal) =>
    api.get<ServerSettings>(PATH, { signal }),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (change: Partial<ServerSettings>) => {
    setSaving(true);
    setError(null);
    try {
      settings.setData(await api.patch<ServerSettings>(PATH, change));
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  const value = settings.data;
  return (
    <>
      <SettingsNote>
        A settled thread is done with: it leaves the active list in the sidebar,
        and any new activity un-settles it automatically. These apply to every
        thread here.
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
                <DisabledReason reason={ownerOnlyReason}>
                  <Switch
                    size="sm"
                    label="Auto-settle merged threads"
                    isLabelHidden
                    value={value.autoSettleOnMerge}
                    isDisabled={!isOwner || saving}
                    onChange={(checked) =>
                      void save({ autoSettleOnMerge: checked })
                    }
                  />
                </DisabledReason>
              }
            />
            <SettingsRow
              title="Auto-settle inactive threads"
              description="Threads with no activity for this long settle automatically."
              control={
                <DisabledReason reason={ownerOnlyReason}>
                  <Switch
                    size="sm"
                    label="Auto-settle inactive threads"
                    isLabelHidden
                    value={value.autoSettleAfterDays !== null}
                    isDisabled={!isOwner || saving}
                    onChange={(checked) =>
                      void save({
                        autoSettleAfterDays: checked ? DEFAULT_DAYS : null,
                      })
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
                  <DisabledReason reason={ownerOnlyReason}>
                    <DaysInput
                      value={value.autoSettleAfterDays}
                      disabled={!isOwner}
                      onCommit={(days) =>
                        void save({ autoSettleAfterDays: days })
                      }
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
