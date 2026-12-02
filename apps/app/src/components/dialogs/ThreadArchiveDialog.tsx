import { useRef } from "react";
import type { Thread } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { formatChildThreadCount } from "@/lib/child-thread-copy";
import { getUiLocale } from "@/lib/ui-i18n";

export interface ThreadArchiveDialogTarget {
  threads: readonly Thread[];
  childThreadCount: number;
  stopsRunningWork: boolean;
}

export interface ThreadArchiveDialogProps<
  Target extends ThreadArchiveDialogTarget,
> {
  target: Target | null;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onArchive: (target: Target) => void;
}

export function ThreadArchiveDialog<Target extends ThreadArchiveDialogTarget>({
  target,
  pending,
  onOpenChange,
  onArchive,
}: ThreadArchiveDialogProps<Target>) {
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current
            ?.querySelector<HTMLButtonElement>('button[type="submit"]')
            ?.focus();
        }}
      >
        {target ? (
          <ThreadArchiveDialogContent
            target={target}
            pending={pending}
            onOpenChange={onOpenChange}
            onArchive={onArchive}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

interface ThreadArchiveDialogContentProps<
  Target extends ThreadArchiveDialogTarget,
> {
  target: Target;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onArchive: (target: Target) => void;
}

export function ThreadArchiveDialogContent<
  Target extends ThreadArchiveDialogTarget,
>({
  target,
  pending,
  onOpenChange,
  onArchive,
}: ThreadArchiveDialogContentProps<Target>) {
  const { childThreadCount, threads, stopsRunningWork } = target;
  const single = threads.length === 1;

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) {
          onArchive(target);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {getUiLocale() === "ja"
            ? single
              ? "スレッドをアーカイブしますか？"
              : `スレッド${threads.length}件をアーカイブしますか？`
            : single
              ? "Archive thread?"
              : `Archive ${threads.length} threads?`}
        </DialogTitle>
        <DialogDescription>
          {getUiLocale() === "ja" ? (
            <>
              {stopsRunningWork ? "実行中の作業が停止します。" : null}
              {childThreadCount > 0 ? (
                <>
                  {formatChildThreadCount(childThreadCount)}
                  もアーカイブされます。
                </>
              ) : null}
              アーカイブしたスレッドは引き続き利用でき、アーカイブを解除できます。
            </>
          ) : (
            <>
              {stopsRunningWork ? "This will stop current work. " : null}
              {single ? "Its" : "Their"}{" "}
              <span className="font-semibold">
                {formatChildThreadCount(childThreadCount)}
              </span>{" "}
              will be archived too. Archived threads stay available and can be
              unarchived.
            </>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          Archive
        </Button>
      </DialogFooter>
    </form>
  );
}
