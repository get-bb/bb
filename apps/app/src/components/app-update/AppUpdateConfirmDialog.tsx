import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb/shared-ui/confirm-delete-dialog";
import { runningThreadsWarning } from "@/components/app-update/app-update-presentation";

export interface AppUpdateConfirmDialogProps {
  runningThreadCount: number | null;
  threadsResumeAfterRestart: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function AppUpdateConfirmDialog({
  runningThreadCount,
  threadsResumeAfterRestart,
  pending,
  onCancel,
  onConfirm,
}: AppUpdateConfirmDialogProps) {
  return (
    <ConfirmDeleteDialog
      open={runningThreadCount !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <ConfirmDeleteDialogContent
        title="Update bb now?"
        description={runningThreadsWarning(
          runningThreadCount ?? 0,
          threadsResumeAfterRestart,
        )}
        confirmLabel="Update and restart"
        pending={pending}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    </ConfirmDeleteDialog>
  );
}
