import { useState } from "react";
import { runningThreadCountFromError } from "@/components/app-update/app-update-presentation";
import type { AppUpdateConfirmDialogProps } from "@/components/app-update/AppUpdateConfirmDialog";
import { useApplyAppUpdate } from "@/hooks/mutations/app-update-mutations";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";

export interface StartAppUpdate {
  start: () => void;
  pending: boolean;
  confirm: AppUpdateConfirmDialogProps;
}

export function useStartAppUpdate(): StartAppUpdate {
  const appUpdate = useAppUpdateStatus().data;
  const applyAppUpdate = useApplyAppUpdate();
  const threadsResumeAfterRestart =
    useSystemConfig().data?.generalSettings.resumeThreadsAfterRestart === true;
  const [confirmingThreads, setConfirmingThreads] = useState<number | null>(
    null,
  );

  function start(): void {
    const runningThreadCount = appUpdate?.runningThreadCount ?? 0;
    if (runningThreadCount > 0) {
      setConfirmingThreads(runningThreadCount);
      return;
    }
    applyAppUpdate.mutate(
      { confirmInterruptingThreads: false },
      {
        onError: (error) => {
          const count = runningThreadCountFromError(error);
          if (count !== null) setConfirmingThreads(count);
        },
      },
    );
  }

  return {
    start,
    pending: applyAppUpdate.isPending,
    confirm: {
      runningThreadCount: confirmingThreads,
      threadsResumeAfterRestart,
      pending: applyAppUpdate.isPending,
      onCancel: () => setConfirmingThreads(null),
      onConfirm: () => {
        applyAppUpdate.mutate(
          { confirmInterruptingThreads: true },
          { onSettled: () => setConfirmingThreads(null) },
        );
      },
    },
  };
}
