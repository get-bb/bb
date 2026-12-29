import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SystemAppUpdateResult } from "@bb/server-contract";
import { appToast } from "@/components/ui/app-toast";
import { useAcknowledgeAppUpdate } from "@/hooks/mutations/app-update-mutations";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { useIsMember } from "@/lib/membership";
import { defineSplit } from "@/lib/define-split";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import {
  closeAppUpdateResultDetails,
  getAppUpdateResultDetailsSnapshot,
  openAppUpdateResultDetails,
  subscribeAppUpdateResultDetails,
} from "./app-update-details-store";
import {
  appUpdateRevisionKey,
  describeAppUpdateResult,
  pendingAppUpdateResult,
  restartingActivity,
} from "./app-update-presentation";

type RestartingOverlayProps = {
  onDismiss: () => void;
  patienceMs: number;
  targetRevision: string;
};

const AppUpdateRestartingOverlay = defineSplit<RestartingOverlayProps>({
  id: "app-update-restarting-overlay",
  load: () =>
    import("./AppUpdateHostViews").then(
      (module) => module.AppUpdateRestartingOverlay,
    ),
  loading: () => null,
  tier: "preload",
});

type ResultDialogProps = {
  result: SystemAppUpdateResult | null;
  dismissPending: boolean;
  onClose: () => void;
  onDismiss: (result: SystemAppUpdateResult) => void;
};

const AppUpdateResultDialog = defineSplit<ResultDialogProps>({
  id: "app-update-result-dialog",
  load: () =>
    import("./AppUpdateHostViews").then(
      (module) => module.AppUpdateResultDialog,
    ),
  loading: () => null,
  tier: "preload",
  mountWhen: ({ result }) => result !== null,
  keepMounted: true,
});

const FAILURE_TOAST_DURATION_MS = 60_000;
const RESTART_PATIENCE_MS = 3 * 60 * 1000;

function reloadPage(): void {
  window.location.reload();
}

export function AppUpdateHost({
  onRevisionChanged = reloadPage,
  restartPatienceMs = RESTART_PATIENCE_MS,
}: {
  onRevisionChanged?: () => void;
  restartPatienceMs?: number;
} = {}) {
  const status = useAppUpdateStatus();
  const acknowledge = useAcknowledgeAppUpdate();
  const announcedResultIds = useRef(new Set<string>());
  const loadedRevision = useRef<string | null>(null);
  const reloading = useRef(false);
  const [dismissedRestart, setDismissedRestart] = useState<string | null>(null);
  const detailsResult = useSyncExternalStore(
    subscribeAppUpdateResultDetails,
    getAppUpdateResultDetailsSnapshot,
  );
  const isMember = useIsMember();
  const pendingResult = isMember ? null : pendingAppUpdateResult(status.data);
  const restart = restartingActivity(status.data);
  const revision =
    status.data === undefined ? null : appUpdateRevisionKey(status.data);
  const acknowledgeResult = acknowledge.mutate;

  useEffect(() => {
    if (revision === null) return;
    if (loadedRevision.current === null) {
      loadedRevision.current = revision;
      return;
    }
    if (loadedRevision.current !== revision && !reloading.current) {
      reloading.current = true;
      onRevisionChanged();
    }
  }, [onRevisionChanged, revision]);

  useEffect(() => {
    if (pendingResult === null || reloading.current) return;
    if (announcedResultIds.current.has(pendingResult.id)) return;
    announcedResultIds.current.add(pendingResult.id);
    const presentation = describeAppUpdateResult(pendingResult);
    if (presentation.tone === "success") {
      appToast.success(presentation.title);
      acknowledgeResult({ id: pendingResult.id });
      return;
    }
    appToast.error(presentation.title, {
      ...(presentation.description === null
        ? {}
        : { description: presentation.description }),
      action: {
        label: "Details",
        onClick: () => openAppUpdateResultDetails(pendingResult),
      },
      duration: FAILURE_TOAST_DURATION_MS,
    });
  }, [acknowledgeResult, pendingResult]);

  return (
    <>
      {restart === null || dismissedRestart === restart.startedAt ? null : (
        <AppUpdateRestartingOverlay
          key={restart.startedAt}
          patienceMs={restartPatienceMs}
          targetRevision={restart.targetRevision}
          onDismiss={() => setDismissedRestart(restart.startedAt)}
        />
      )}
      <AppUpdateResultDialog
        result={detailsResult}
        dismissPending={acknowledge.isPending}
        onClose={closeAppUpdateResultDetails}
        onDismiss={(result) => {
          acknowledgeResult(
            { id: result.id },
            {
              onError: (error) => {
                appToast.error("Couldn't dismiss the update result", {
                  description: getMutationErrorMessage({
                    error,
                    fallbackMessage: "Try again.",
                  }),
                });
              },
              onSuccess: closeAppUpdateResultDetails,
            },
          );
        }}
      />
    </>
  );
}
