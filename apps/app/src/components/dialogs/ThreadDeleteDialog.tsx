import type { Thread } from "@bb/domain";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb/shared-ui/confirm-delete-dialog";
import { formatChildThreadCount } from "@/lib/child-thread-copy";
import { getUiLocale } from "@/lib/ui-i18n";

export interface ThreadDeleteDialogTarget {
  threads: readonly Thread[];
  childThreadCount?: number;
}

export interface ThreadDeleteDialogProps<
  Target extends ThreadDeleteDialogTarget,
> {
  target: Target | null;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: (target: Target) => void;
}

export function ThreadDeleteDialog<Target extends ThreadDeleteDialogTarget>({
  target,
  pending,
  onOpenChange,
  onDelete,
}: ThreadDeleteDialogProps<Target>) {
  return (
    <ConfirmDeleteDialog open={target !== null} onOpenChange={onOpenChange}>
      {target ? (
        <ThreadDeleteDialogContent
          target={target}
          pending={pending}
          onOpenChange={onOpenChange}
          onDelete={onDelete}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );
}

interface ThreadDeleteDialogContentProps<
  Target extends ThreadDeleteDialogTarget,
> {
  target: Target;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: (target: Target) => void;
}

export function ThreadDeleteDialogContent<
  Target extends ThreadDeleteDialogTarget,
>({
  target,
  pending,
  onOpenChange,
  onDelete,
}: ThreadDeleteDialogContentProps<Target>) {
  const single = target.threads.length === 1;
  const label = single ? "thread" : `${target.threads.length} threads`;

  return (
    <ConfirmDeleteDialogContent
      title={
        getUiLocale() === "ja"
          ? single
            ? "スレッドを削除しますか？"
            : `スレッド${target.threads.length}件を削除しますか？`
          : `Delete ${label}?`
      }
      description={
        getUiLocale() === "ja" ? (
          <>
            {target.childThreadCount ? (
              <>
                {formatChildThreadCount(target.childThreadCount)}
                も削除されます。
              </>
            ) : null}
            この操作は元に戻せません。
          </>
        ) : (
          <>
            {target.childThreadCount ? (
              <>
                {single ? "Its" : "Their"}{" "}
                <span className="font-semibold">
                  {formatChildThreadCount(target.childThreadCount)}
                </span>{" "}
                will be deleted too.{" "}
              </>
            ) : null}
            This action cannot be undone.
          </>
        )
      }
      confirmLabel={
        getUiLocale() === "ja"
          ? single
            ? "スレッドを削除"
            : `スレッド${target.threads.length}件を削除`
          : `Delete ${label}`
      }
      pending={pending}
      onConfirm={() => onDelete(target)}
      onCancel={() => onOpenChange(false)}
    />
  );
}
