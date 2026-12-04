/**
 * Do Code's own: the tasks the workspace's agents run later or repeatedly (`plugins/schedules`).
 * An agent makes one with its `schedule` tool; here they are listed, paused, run and deleted.
 * The list is the server's: a schedule is shown to those who may read the thread that asked.
 */
import { useState } from "react";
import { ListItem } from "@astryxdesign/core/List";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { Switch } from "@astryxdesign/core/Switch";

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
import type { DoCodeMe } from "./me";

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
  /** The person it was asked for: a member changes her own, and only the owner the rest. */
  readonly createdBy: string | null;
}

const OUTCOMES: Readonly<Record<string, string>> = {
  delivered: "reported",
  silent: "had nothing to say",
  failed: "failed",
  skipped: "was skipped",
  "check-failed": "could not be checked",
};

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/**
 * A schedule that runs once: "30m" (from when it was made) or a timestamp, as against "every 2h"
 * or five cron fields (`parseSchedule` in `plugins/schedules/time.ts`; only ones it read are kept).
 */
const runsOnce = (schedule: string) =>
  !/^every\s/i.test(schedule.trim()) &&
  schedule.trim().split(/\s+/).length !== 5;

/** Its time came and nothing was started: its check found nothing, or could not be run. */
const NOT_RUN = new Set(["skipped", "check-failed"]);

/**
 * One line under a schedule's name, in sentences: when it runs, when it next does, and how the
 * last went ("Runs every 2h. Next Dec 4, 2026, 7:29 AM. Not run yet."). A one-time schedule that
 * has had its time is spent, not paused: "Ran once, Dec 4, 2026, 7:36 AM, and reported."
 */
// do-code: the lines under a row on Do Code's Settings pages are words and sentences, with no
// "·" between their parts (no "·" separators in bb box).
export function scheduleLine(schedule: Schedule): string {
  const once = runsOnce(schedule.schedule);
  const outcome = (last: { readonly outcome: string }) =>
    OUTCOMES[last.outcome] ?? last.outcome;
  if (
    once &&
    !schedule.running &&
    !schedule.enabled &&
    schedule.nextRunAt === null &&
    schedule.lastRun !== null
  ) {
    const last = schedule.lastRun;
    return `${NOT_RUN.has(last.outcome) ? "Was due once" : "Ran once"}, ${when(last.at)}, and ${outcome(last)}.`;
  }
  const parts = [once ? "Runs once" : `Runs ${schedule.schedule}`];
  if (schedule.running) parts.push("Running now");
  else if (!schedule.enabled) parts.push("Paused");
  else if (schedule.nextRunAt !== null)
    parts.push(`Next ${when(schedule.nextRunAt)}`);
  if (schedule.lastRun !== null) {
    parts.push(
      `Last run ${when(schedule.lastRun.at)} ${outcome(schedule.lastRun)}`,
    );
  } else {
    parts.push("Not run yet");
  }
  return `${parts.join(". ")}.`;
}

export function SchedulesSettings() {
  return (
    <DoCodeSettingsPage
      scope="workspace"
      yours="The schedules of your own threads are yours to change."
    >
      {(state) => <SchedulesPage state={state} />}
    </DoCodeSettingsPage>
  );
}

function SchedulesPage({ state }: { readonly state: DoCodeMe }) {
  const list = useApiQuery("schedules", (signal) =>
    api.get<{ schedules: Schedule[] }>("/schedules", { signal }),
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
  /** Why a schedule's controls are disabled: someone else's, to a member. */
  const reasonFor = (schedule: Schedule) =>
    schedule.createdBy !== null && schedule.createdBy === state.me?.id
      ? null
      : state.ownerOnlyReason;
  return (
    <>
      <SettingsNote>
        Tasks the workspace's agents run later or repeatedly. Ask an agent to
        schedule something and it appears here; each run reports into the thread
        that asked.
      </SettingsNote>
      <SettingsSection title="Schedules" hideTitle>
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
                    <DisabledReason reason={reasonFor(schedule)}>
                      <Switch
                        size="sm"
                        label={`${schedule.title}: runs on schedule`}
                        isLabelHidden
                        value={schedule.enabled}
                        isDisabled={
                          busy !== null || reasonFor(schedule) !== null
                        }
                        onChange={(checked) =>
                          void act(schedule.id, () =>
                            api.patch(path(schedule.id), { enabled: checked }),
                          )
                        }
                      />
                    </DisabledReason>
                    <DisabledReason reason={reasonFor(schedule)}>
                      <MoreMenu
                        size="sm"
                        label={`More actions for ${schedule.title}`}
                        alignment="end"
                        isDisabled={
                          busy !== null || reasonFor(schedule) !== null
                        }
                        items={[
                          {
                            label: schedule.running ? "Running" : "Run now",
                            isDisabled: schedule.running,
                            onClick: () =>
                              void act(schedule.id, () =>
                                api.post(`${path(schedule.id)}/run`, {}),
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
                    </DisabledReason>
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
          await api.delete(path(deleting.id));
          await list.reload();
        }}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}
