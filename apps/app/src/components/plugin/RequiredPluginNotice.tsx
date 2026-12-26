import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@bb/shared-ui/button";
import { cn } from "@bb/shared-ui/lib/utils";
import { invalidatePluginList } from "@/hooks/cache-owners/plugin-cache-owner";
import { setPluginEnabled } from "@/hooks/queries/plugin-settings-queries";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";

async function turnOn(pluginId: string): Promise<void> {
  await setPluginEnabled(fetch, pluginId, true);
}

async function restart(pluginId: string): Promise<void> {
  const { reloadPlugin } =
    await import("@/hooks/queries/plugin-management-queries");
  await reloadPlugin(fetch, pluginId);
}

export function RequiredPluginNotice({
  pluginId,
  part,
  className,
}: {
  pluginId: string;
  part: string;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const plugin = usePluginShellSummary().data?.find(
    (candidate) => candidate.id === pluginId,
  );
  const isOff = plugin?.enabled === false;
  const repair = useMutation({
    meta: { showErrorToast: false },
    mutationFn: () => (isOff ? turnOn(pluginId) : restart(pluginId)),
    onSettled: () => invalidatePluginList({ queryClient }),
  });
  const detail =
    repair.error instanceof Error
      ? repair.error.message
      : isOff
        ? null
        : plugin?.statusDetail;
  return (
    <div
      role="status"
      className={cn(
        "flex flex-col items-start gap-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <span>
        {plugin === undefined
          ? `The ${part} is not installed.`
          : isOff
            ? `The ${part} is turned off.`
            : `The ${part} isn't running.`}
      </span>
      {detail ? (
        <span className="line-clamp-3 text-xs wrap-anywhere">{detail}</span>
      ) : null}
      {plugin === undefined ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={repair.isPending}
          onClick={() => repair.mutate()}
        >
          {isOff ? "Turn on" : "Restart"}
        </Button>
      )}
    </div>
  );
}
