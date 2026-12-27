import { matchQuery, type QueryClient } from "@tanstack/react-query";
import { setPluginAssetIcons } from "@bb/shared-ui/icon-registry";
import { evictPluginShellSummary } from "@/hooks/cache-owners/plugin-cache-owner";
import { pluginShellSummaryQueryKey } from "@/hooks/queries/query-keys";
import { onSignedOut } from "./access-state";
import { asHttpError } from "@bb/app-kit/http-error";
import { setPluginLogoUrls } from "./plugin-logos";

export function isPluginAccessDenied(error: unknown): boolean {
  const status = asHttpError(error)?.status;
  return status === 401 || status === 403;
}

function evictPluginShellAccess(queryClient: QueryClient): void {
  evictPluginShellSummary({ queryClient });
  setPluginLogoUrls(new Map());
  setPluginAssetIcons(new Map());
}

export function evictPluginShellOnAccessLoss(
  queryClient: QueryClient,
): () => void {
  const summaryFilter = {
    exact: true,
    queryKey: pluginShellSummaryQueryKey(),
  } as const;
  const stopWatchingSummary = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "error") return;
    if (!matchQuery(summaryFilter, event.query)) return;
    if (isPluginAccessDenied(event.action.error)) {
      evictPluginShellAccess(queryClient);
    }
  });
  const stopWatchingAccess = onSignedOut(() =>
    evictPluginShellAccess(queryClient),
  );
  return () => {
    stopWatchingSummary();
    stopWatchingAccess();
  };
}
