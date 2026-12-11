import { useEffect, useRef } from "react";
import { appToast } from "@/components/ui/app-toast";
import { useLiveFileOpenTargets } from "@/hooks/useLiveFileOpenTargets";
import { resolveLiveFilePath } from "@/hooks/useResolvedLiveFileTarget";
import type { AppFileExternalOpenIntent } from "@/lib/app-navigation-host";
import { getExperimentalFileLocationStart } from "@/lib/live-file-navigation";

export function AppFileExternalNavigationDispatcher({
  intent,
  onSettled,
}: {
  intent: AppFileExternalOpenIntent;
  onSettled: () => void;
}) {
  const didSettleRef = useRef(false);
  const {
    isLoading: areLocalTargetsLoading,
    openPathInPreferredFileTarget,
    root,
  } = useLiveFileOpenTargets(intent.target);

  useEffect(() => {
    if (
      didSettleRef.current ||
      root.status === "loading" ||
      areLocalTargetsLoading
    ) {
      return;
    }
    didSettleRef.current = true;
    onSettled();
    if (root.status === "unavailable") {
      appToast.error("Failed to open file externally", {
        description: "The file target is not available on its declared host.",
      });
      return;
    }
    const location = getExperimentalFileLocationStart(intent.location);
    const { openFilePreview } = intent;
    void openPathInPreferredFileTarget({
      columnNumber: location.columnNumber,
      lineNumber: location.lineNumber,
      openFilePreview: () =>
        openFilePreview?.({
          target: intent.target,
          location: intent.location,
        }) ?? false,
      path: resolveLiveFilePath(root, intent.target.path),
    });
  }, [
    intent,
    areLocalTargetsLoading,
    openPathInPreferredFileTarget,
    onSettled,
    root,
  ]);

  return null;
}
