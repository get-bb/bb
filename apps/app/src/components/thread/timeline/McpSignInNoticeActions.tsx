import { Button } from "@bb/shared-ui/button";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useThread } from "@/hooks/queries/thread-queries";
import { useIsMember } from "@/lib/membership";

export function McpSignInNoticeActions({
  server,
  threadId,
}: {
  server: string;
  threadId: string;
}) {
  const providerId = useThread(threadId).data?.providerId;
  const muted = useSystemConfig().data?.generalSettings.mutedMcpSignIns;
  const updateSettings = useUpdateGeneralSettings();
  const isMember = useIsMember();
  if (providerId === undefined || muted === undefined || isMember) return null;

  const isMuted = muted.some(
    (entry) => entry.providerId === providerId && entry.server === server,
  );
  return (
    <div className="flex flex-wrap items-center gap-2 py-1 pl-7 pr-2">
      {isMuted ? (
        <span className="text-xs text-muted-foreground">
          Muted from now on. Undo in Settings → Providers.
        </span>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() =>
            updateSettings.mutate({
              mutedMcpSignIns: [...muted, { providerId, server }],
            })
          }
        >
          Don't remind me again
        </Button>
      )}
    </div>
  );
}
