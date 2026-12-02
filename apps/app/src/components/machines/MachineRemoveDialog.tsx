import type { Host } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { ConfirmDeleteDialog } from "@bb/shared-ui/confirm-delete-dialog";
import { useRemoveHost } from "@/hooks/mutations/host-mutations";
import { canForceRemoveMachine } from "@/components/machines/machine-status";
import { useMachineThreadPreview } from "@/hooks/queries/thread-queries";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { getUiLocale } from "@/lib/ui-i18n";

const MACHINE_THREAD_PREVIEW_LIMIT = 5;

export function serverMachineRemoveDisabledReason(
  serverMoveEnabled: boolean,
): string {
  if (getUiLocale() === "ja") {
    return serverMoveEnabled
      ? "サーバーマシンは削除できません。先にサーバーを別のマシンへ移動してください。"
      : "サーバーマシンは削除できません。";
  }
  return serverMoveEnabled
    ? "The server machine can't be removed. Move the server to another machine first."
    : "The server machine can't be removed.";
}

export function machineRemovalConsequences(host: Host): string {
  const ja = getUiLocale() === "ja";
  if (host.type === "ephemeral") {
    return ja
      ? "コンピュートと保存済みスナップショットが削除されます。環境は読み取り専用の履歴として残ります。"
      : "The compute and its saved snapshots are deleted. Its environments remain as read-only history.";
  }
  if (host.machineProviderId !== null) {
    return ja
      ? "プロバイダーが所有するリソースをクリーンアップします。環境は読み取り専用の履歴として残ります。"
      : "The provider cleans up resources it owns. Its environments remain as read-only history.";
  }
  return ja
    ? "プロジェクトのチェックアウトはディスク上に残りますが、環境は読み取り専用の履歴になり、再ペアリングするまで新しい作業を実行できません。"
    : "Project checkouts stay on its disk, but its environments become read-only history and it cannot run new work until paired again.";
}

function MachineThreadPreviewList({ hostId }: { hostId: string }) {
  const preview = useMachineThreadPreview({
    hostId,
    limit: MACHINE_THREAD_PREVIEW_LIMIT,
  });
  if (preview.data === undefined || preview.data.total === 0) return null;
  const { threads, total } = preview.data;
  const hiddenCount = total - threads.length;
  const summary =
    getUiLocale() === "ja"
      ? `このマシンの未アーカイブスレッド${total}件：`
      : total === 1
        ? "1 unarchived thread on this machine:"
        : `${total} unarchived threads on this machine:`;
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <p>{summary}</p>
      <ul className="list-disc space-y-0.5 pl-5 text-foreground marker:text-subtle-foreground">
        {threads.map((thread) => (
          <li key={thread.id}>
            <span className="block truncate">
              {getThreadDisplayTitle(thread)}
            </span>
          </li>
        ))}
      </ul>
      {hiddenCount > 0 ? (
        <p>
          {getUiLocale() === "ja" ? (
            `他${hiddenCount}件`
          ) : (
            <>and {hiddenCount} more</>
          )}
        </p>
      ) : null}
    </div>
  );
}

export function MachineRemoveDialog({
  target,
  onOpenChange,
  onRemoved,
}: {
  target: Host | null;
  onOpenChange: (open: boolean) => void;
  onRemoved?: (host: Host) => void;
}) {
  const removeHost = useRemoveHost();
  const force = target !== null && canForceRemoveMachine(target);

  return (
    <ConfirmDeleteDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !removeHost.isPending) {
          removeHost.reset();
          onOpenChange(false);
        }
      }}
    >
      {target === null ? null : (
        <>
          <DialogHeader>
            <DialogTitle>
              {getUiLocale() === "ja" ? (
                <>{target.name}を削除しますか？</>
              ) : (
                <>Remove {target.name}?</>
              )}
            </DialogTitle>
            <DialogDescription>
              {force ? (
                getUiLocale() === "ja" ? (
                  <>
                    クリーンアップに失敗し、{target.name}
                    は接続されていません。今削除すると、マシン上の環境のクリーンアップがスキップされます。ディスク上に残ったファイルとワークツリーは削除されず、環境は読み取り専用の履歴になります。マシンプロバイダーの削除は引き続き実行されます。マシンが消失したか、今後戻らない場合にのみ使用してください。
                  </>
                ) : (
                  <>
                    Cleanup failed and {target.name} is not connected. Removing
                    it now skips environment cleanup on the machine: files and
                    worktrees left on its disk are not deleted, and its
                    environments become read-only history. The machine
                    provider's removal still runs. Use this only if the machine
                    is gone or will not come back.
                  </>
                )
              ) : getUiLocale() === "ja" ? (
                <>
                  {target.name}のこのサーバーへのアクセスを取り消します。
                  {machineRemovalConsequences(target)}
                </>
              ) : (
                <>
                  This revokes {target.name}'s access to this server.{" "}
                  {machineRemovalConsequences(target)}
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <MachineThreadPreviewList hostId={target.id} />
          {removeHost.isError ? (
            <p className="text-sm text-destructive" role="alert">
              {getMutationErrorMessage({
                error: removeHost.error,
                fallbackMessage:
                  getUiLocale() === "ja"
                    ? `${target.name}を削除できませんでした。`
                    : `Couldn't remove ${target.name}.`,
              })}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="destructive"
              disabled={removeHost.isPending}
              onClick={() =>
                removeHost.mutate(
                  { hostId: target.id, force },
                  {
                    onSuccess: () => {
                      onOpenChange(false);
                      onRemoved?.(target);
                    },
                  },
                )
              }
            >
              {getUiLocale() === "ja"
                ? force
                  ? "強制削除"
                  : "マシンを削除"
                : force
                  ? "Remove anyway"
                  : "Remove machine"}
            </Button>
          </DialogFooter>
        </>
      )}
    </ConfirmDeleteDialog>
  );
}
