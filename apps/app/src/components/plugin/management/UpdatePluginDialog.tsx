import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PluginApplyUpdateRequest } from "@bb/server-contract";
import { UPDATE_ACTION_ICON } from "@bb/domain/update-state";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { usePluginNotificationAction } from "@/components/plugin/PluginNotificationDescription";
import { appToast } from "@/components/ui/app-toast";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import { applyPluginUpdateJob } from "@/hooks/cache-owners/plugin-cache-owner";
import { startPluginUpdate } from "@/hooks/queries/plugin-update-job-queries";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import { reviewableRangeUpgrade } from "./plugin-status";
import {
  DetailsDisclosure,
  formatAbsoluteDate,
  KeyValueGrid,
  RollbackNote,
  SUCCESS_TEXT_STYLE,
} from "./plugin-ui";

interface UpdatePluginDialogProps {
  plugin: PluginListItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function UpdatePluginDialog({
  plugin,
  open,
  onOpenChange,
}: UpdatePluginDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open ? (
          <UpdatePluginDialogContent
            plugin={plugin}
            onOpenChange={onOpenChange}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function UpdatePluginDialogContent({
  plugin,
  onOpenChange,
}: {
  plugin: PluginListItem;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const notificationAction = usePluginNotificationAction();
  const name = plugin.name ?? plugin.id;
  const state = plugin.updateState;
  const update = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (request: PluginApplyUpdateRequest) =>
      startPluginUpdate(plugin.id, request),
    onSuccess: (job) => {
      applyPluginUpdateJob({ queryClient, job });
      onOpenChange(false);
    },
    onError: (error) => {
      appToast.error("Plugin update failed", {
        description: `${plugin.name ?? plugin.id} — ${pluginAdminErrorMessage(error)}`,
        action: notificationAction(plugin.id, "installed"),
      });
    },
  });

  const fromLine = `Currently ${plugin.version}`;
  const failure = state.lastFailure;
  const rangeUpgrade = reviewableRangeUpgrade(plugin);

  if (failure !== null && rangeUpgrade === null) {
    const retryVersion = state.availableLabel;
    return (
      <>
        <DialogHeader>
          <DialogTitle>Update failed</DialogTitle>
          <DialogDescription>
            {failure.at === null
              ? "The update couldn’t be completed."
              : `Failed on ${formatAbsoluteDate(failure.at)}.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-start gap-2 text-sm">
            <Icon
              name="CircleX"
              className="mt-0.5 size-4 shrink-0 text-destructive"
              aria-hidden
            />
            <span>
              bb couldn&rsquo;t activate {failure.label}. It restored{" "}
              {plugin.version} and its data.
            </span>
          </div>
          {failure.detail.length > 0 ? (
            <DetailsDisclosure
              key="failure-details"
              summary="Technical details"
              defaultExpanded
            >
              <p className="break-words font-mono text-foreground">
                {failure.detail}
              </p>
            </DetailsDisclosure>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {retryVersion === null
              ? `The restored version can keep running. Try again when a compatible update becomes available.`
              : `A compatible update to ${retryVersion} is still available. Retry when you’re ready.`}
          </p>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Close
          </Button>
          {retryVersion === null ? null : (
            <Button
              type="button"
              disabled={update.isPending}
              aria-busy={update.isPending}
              aria-label={`Retry update to ${retryVersion}`}
              onClick={() => update.mutate({})}
            >
              {update.isPending ? (
                <ActivityMotion motion="spin" icon="Spinner" />
              ) : null}
              Retry update
            </Button>
          )}
        </DialogFooter>
      </>
    );
  }

  if (state.availableLabel !== null) {
    const candidate = state.availableLabel;
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            Update {name} to {candidate}?
          </DialogTitle>
          <DialogDescription>{fromLine}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium" style={SUCCESS_TEXT_STYLE}>
              ✓
            </span>
            <span>Compatible with your bb and plugin SDK</span>
          </div>
          <DetailsDisclosure summary="Details — source, versions">
            <KeyValueGrid
              entries={[
                { key: "Source", value: plugin.sourceDisplay },
                { key: "Current", value: plugin.version },
                { key: "Candidate", value: candidate },
              ]}
            />
          </DetailsDisclosure>
          <RollbackNote fromVersion={plugin.version} toVersion={candidate} />
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={update.isPending}
            onClick={() => onOpenChange(false)}
          >
            Not now
          </Button>
          <Button
            type="button"
            disabled={update.isPending}
            aria-busy={update.isPending}
            onClick={() => update.mutate({})}
          >
            {update.isPending ? (
              <ActivityMotion motion="spin" icon="Spinner" />
            ) : (
              <Icon name={UPDATE_ACTION_ICON} aria-hidden />
            )}
            Update
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (rangeUpgrade !== null) {
    const candidate = rangeUpgrade.candidate.label;
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            Update {name} to {candidate}?
          </DialogTitle>
          <DialogDescription>
            {fromLine}. {candidate} is outside the version range{" "}
            {rangeUpgrade.currentRange} that {name} follows, so updating changes
            it to {rangeUpgrade.range}.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {rangeUpgrade.breaking ? (
            <div className="flex items-start gap-2 text-sm">
              <Icon
                name="AlertTriangle"
                className="mt-0.5 size-4 shrink-0 text-warning"
                aria-hidden
              />
              <span>
                {candidate} may include breaking changes. Check its release
                notes before updating.
              </span>
            </div>
          ) : null}
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium" style={SUCCESS_TEXT_STYLE}>
              ✓
            </span>
            <span>Compatible with your bb and plugin SDK</span>
          </div>
          <DetailsDisclosure summary="Details — source, versions, range">
            <KeyValueGrid
              entries={[
                { key: "Source", value: plugin.sourceDisplay },
                { key: "Current", value: plugin.version },
                { key: "Candidate", value: candidate },
                { key: "Current range", value: rangeUpgrade.currentRange },
                {
                  key: "New range",
                  value:
                    rangeUpgrade.basis === "catalog"
                      ? `${rangeUpgrade.range} (listed by the marketplace)`
                      : rangeUpgrade.range,
                },
              ]}
            />
          </DetailsDisclosure>
          <RollbackNote fromVersion={plugin.version} toVersion={candidate} />
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={update.isPending}
            onClick={() => onOpenChange(false)}
          >
            Not now
          </Button>
          <Button
            type="button"
            disabled={update.isPending}
            aria-busy={update.isPending}
            onClick={() =>
              update.mutate({
                range: rangeUpgrade.range,
                expectedVersion: rangeUpgrade.candidate.version,
              })
            }
          >
            {update.isPending ? (
              <ActivityMotion motion="spin" icon="Spinner" />
            ) : (
              <Icon name={UPDATE_ACTION_ICON} aria-hidden />
            )}
            Update to {candidate}
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (state.blockedLabel !== null) {
    const blocked = state.blockedLabel;
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            Update {name} to {blocked}?
          </DialogTitle>
          <DialogDescription>{fromLine}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm">
            <Icon
              name="AlertTriangle"
              className="size-4 shrink-0 text-warning"
              aria-hidden
            />
            <span>{blocked} isn&rsquo;t compatible with this bb</span>
          </div>
          <DetailsDisclosure summary="Details" defaultExpanded>
            <div className="space-y-1.5">
              {state.blockedReasons.length > 0 ? (
                <ul className="space-y-1">
                  {state.blockedReasons.map((reason) => (
                    <li key={reason} className="text-foreground">
                      {reason}
                    </li>
                  ))}
                </ul>
              ) : null}
              <KeyValueGrid
                entries={[
                  {
                    key: "Newest compatible",
                    value: `${plugin.version} — already installed`,
                  },
                ]}
              />
            </div>
          </DetailsDisclosure>
          <p className="text-xs text-subtle-foreground">
            Keep using {plugin.version} and check again when a compatible plugin
            version is available.
          </p>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Close
          </Button>
          <Button type="button" disabled>
            <Icon name={UPDATE_ACTION_ICON} aria-hidden />
            Update
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{name} is up to date</DialogTitle>
        <DialogDescription>{fromLine}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() => onOpenChange(false)}
        >
          Close
        </Button>
      </DialogFooter>
    </>
  );
}
