import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { SystemAppUpdateResult } from "@bb/server-contract";
import { terminalOutputToPlainText } from "@bb/text-utils";
import { useAndroidBack } from "@bb/shared-ui/hooks/use-android-back";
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
import { CopyButton } from "@/components/ui/copy-button";
import { describeAppUpdateResult } from "./app-update-presentation";

export function AppUpdateRestartingOverlay({
  onDismiss,
  patienceMs,
  targetRevision,
}: {
  onDismiss: () => void;
  patienceMs: number;
  targetRevision: string;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const [overdue, setOverdue] = useState(false);
  useAndroidBack(true, () => {
    if (overdue) onDismiss();
  });
  useEffect(() => {
    layerRef.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => setOverdue(true), patienceMs);
    return () => clearTimeout(timer);
  }, [patienceMs]);
  return (
    <div
      ref={layerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      tabIndex={-1}
      data-app-update-overlay
      className="fixed inset-0 z-60 flex items-center justify-center overflow-y-auto bg-surface-scrim p-4 outline-none"
    >
      <div className="grid w-full max-w-md grid-cols-[auto_minmax(0,1fr)] items-start gap-3 rounded-lg border border-border bg-background p-6 shadow-lg">
        <ActivityMotion
          motion="spin"
          icon="Loading"
          className="mt-0.5 text-muted-foreground"
          iconClassName="size-4"
          aria-hidden
        />
        <div className="space-y-3">
          <div className="space-y-1.5">
            <h2
              id={titleId}
              className="text-base leading-tight font-semibold tracking-tight text-foreground"
            >
              Updating bb to {targetRevision}
            </h2>
            <p id={descriptionId} className="text-sm text-muted-foreground">
              {overdue
                ? "bb hasn't come back yet. A source rebuild can take a few minutes; if it doesn't return, check the terminal running bb."
                : "bb is restarting into the new version. This page reconnects on its own when it is back."}
            </p>
          </div>
          {overdue ? (
            <div className="flex justify-end">
              <Button type="button" variant="outline" onClick={onDismiss}>
                Dismiss
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function AppUpdateResultDialog({
  result,
  dismissPending,
  onClose,
  onDismiss,
}: {
  result: SystemAppUpdateResult | null;
  dismissPending: boolean;
  onClose: () => void;
  onDismiss: (result: SystemAppUpdateResult) => void;
}) {
  const [lastShownResult, setLastShownResult] =
    useState<SystemAppUpdateResult | null>(result);
  if (result !== null && result !== lastShownResult) {
    setLastShownResult(result);
  }
  const current = result ?? lastShownResult;
  const presentation =
    current === null ? null : describeAppUpdateResult(current);
  const log = terminalOutputToPlainText(current?.logTail.join("\n") ?? "");
  const logRef = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const element = logRef.current;
    if (element !== null) element.scrollTop = element.scrollHeight;
  }, [log, result]);
  return (
    <Dialog
      open={result !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        {current === null || presentation === null ? null : (
          <>
            <DialogHeader>
              <DialogTitle>{presentation.title}</DialogTitle>
              <DialogDescription>
                {presentation.description ??
                  "bb kept running the version it had before."}
              </DialogDescription>
            </DialogHeader>
            {log === "" ? null : (
              <div className="relative overflow-hidden rounded-md border bg-background">
                <CopyButton
                  text={log}
                  label="Copy update log"
                  successMessage="Update log copied"
                  className="absolute right-2 top-2 z-10 opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                  iconClassName="size-3"
                />
                <pre
                  ref={logRef}
                  className="max-h-80 min-h-32 overflow-auto p-3 pr-12 text-xs whitespace-pre-wrap break-words text-foreground"
                >
                  {log}
                </pre>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Close
              </Button>
              {current.acknowledged ? null : (
                <Button
                  type="button"
                  disabled={dismissPending}
                  onClick={() => onDismiss(current)}
                >
                  Dismiss
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
