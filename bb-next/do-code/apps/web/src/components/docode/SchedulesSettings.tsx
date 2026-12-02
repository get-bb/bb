/**
 * Do Code's own: the tasks a workspace's agents run later or repeatedly (`plugins/schedules`).
 * An agent makes one with its `schedule` tool; here they are listed, paused, run and deleted.
 * The list is the server's: a schedule is shown to those who may read the thread that asked.
 */
import { useState } from "react";
import { ListItem } from "@astryxdesign/core/List";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Switch } from "@astryxdesign/core/Switch";

import { api, errorMessage, useApiQuery } from "./api";
import {
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./DoCodeSettingsPage";
import { ConfirmDialog } from "./PluginsConfirmDialog";
import type { DoCodeWorkspaces } from "./workspaces";

/** `ScheduleSummary` in `plugins/schedules/contract.ts`: what this page reads of it. */
interface Schedule {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly enabled: boolean;
  readonly nextRunAt: number | null;
  readonly running: boolean;
  readonly lastRun: { readonly at: number; readonly outcome: string } | null;
  readonly runCount: number;
  /** The place it reports into, where it was made in a session on one. */
  readonly place?: { readonly kind: "channel" | "direct"; readonly name: string } | null;
}

const OUTCOMES: Readonly<Record<string, string>> = {
  delivered: "reported",
  silent: "had nothing to say",
  failed: "failed",
  skipped: "was skipped",
  "check-failed": "could not be checked",
};

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** One line under a schedule's name: when it runs, when it next does, and how the last went. */
export function scheduleLine(schedule: Schedule): string {
  const place = schedule.place ?? null;
  const parts = [
    ...(place === null ? [] : [place.kind === "direct" ? "Direct message" : `# ${place.name}`]),
    schedule.schedule,
  ];
  if (schedule.running) parts.push("running now");
  else if (!schedule.enabled) parts.push("paused");
  else if (schedule.nextRunAt !== null) parts.push(`next ${when(schedule.nextRunAt)}`);
  if (schedule.lastRun !== null) {
    parts.push(
      `last run ${when(schedule.lastRun.at)} ${OUTCOMES[schedule.lastRun.outcome] ?? schedule.lastRun.outcome}`,
    );
  } else {
    parts.push("not run yet");
  }
  return parts.join(" · ");
}

export function SchedulesSettings() {
  return (
    <DoCodeSettingsPage scope="workspace">
      {(state) => <SchedulesPage state={state} key={state.workspace?.id} />}
    </DoCodeSettingsPage>
  );
}

function SchedulesPage({ state }: { readonly state: DoCodeWorkspaces }) {
  const { workspace } = state;
  const workspaceId = workspace?.id ?? "";
  const list = useApiQuery(workspace === null ? null : `schedules:${workspace.id}`, (signal) =>
    api.get<{ schedules: Schedule[] }>("/schedules", { query: { workspaceId }, signal }),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const act = async (id: string, action: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    await list.reload();
    setBusy(null);
  };
  const path = (id: string) => `/schedules/${encodeURIComponent(id)}`;
  const schedules = list.data?.schedules;
  return (
    <>
      <SettingsNote>
        Tasks this workspace's agents run later or repeatedly. Ask an agent to schedule something
        and it appears here; each run reports into the thread that asked.
      </SettingsNote>
      <SettingsSection title="Schedules">
        {schedules === undefined ? (
          list.error === null ? (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          ) : (
            <SettingsError>{list.error.message}</SettingsError>
          )
        ) : schedules.length === 0 ? (
          <SettingsEmptyRow>No schedules yet.</SettingsEmptyRow>
        ) : (
          <SettingsList>
            {schedules.map((schedule) => (
              <ListItem
                key={schedule.id}
                data-docode-schedule={schedule.id}
                label={schedule.title}
                description={scheduleLine(schedule)}
                endContent={
                  <span className="flex items-center gap-2">
                    <Switch
                      size="sm"
                      label={`${schedule.title}: runs on schedule`}
                      isLabelHidden
                      value={schedule.enabled}
                      isDisabled={busy !== null}
                      onChange={(checked) =>
                        void act(schedule.id, () =>
                          api.patch(path(schedule.id), { workspaceId, enabled: checked }),
                        )
                      }
                    />
                    <MoreMenu
                      size="sm"
                      label={`More actions for ${schedule.title}`}
                      alignment="end"
                      isDisabled={busy !== null}
                      items={[
                        {
                          label: schedule.running ? "Running" : "Run now",
                          isDisabled: schedule.running,
                          onClick: () =>
                            void act(schedule.id, () =>
                              api.post(`${path(schedule.id)}/run`, { workspaceId }),
                            ),
                        },
                        { type: "divider" },
                        {
                          label: "Delete",
                          variant: "destructive",
                          onClick: () => setDeleting(schedule),
                        },
                      ]}
                    />
                  </span>
                }
              />
            ))}
          </SettingsList>
        )}
        <SettingsError>{error}</SettingsError>
      </SettingsSection>
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deleting?.title ?? "this schedule"}?`}
        description="It does not run again. The thread that asked for it keeps what earlier runs reported."
        action="Delete"
        onConfirm={async () => {
          if (deleting === null) return;
          await api.delete(path(deleting.id), { query: { workspaceId } });
          await list.reload();
        }}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}
