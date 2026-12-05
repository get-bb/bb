import { availableScratchWorkspaceRoot } from "~/model/operations/projects";
import type { EnvironmentProject } from "~/model/state/shell";

import { stackedThreadToast, toastManager } from "~/toasts";
import { waitForProject } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useNewThreadHandler } from "./useHandleNewThread";

function reportScratchFailure(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

export function useScratchProject() {
  const environment = useEnvironment();
  const handleNewThread = useNewThreadHandler();

  const scratchWorkspaceRootFor = (): string | null => {
    return availableScratchWorkspaceRoot(environment?.connection.phase);
  };

  /** Whether a thread without a project can start, given whether the server is known. */
  const canStartScratch = (serverKnown: boolean): boolean =>
    (serverKnown || environment !== null) && scratchWorkspaceRootFor() !== null;

  const openScratchProject = async (
    failureTitle = "Could not start without a project",
  ): Promise<EnvironmentProject | null> => {
    try {
      return await waitForProject();
    } catch (error) {
      reportScratchFailure(failureTitle, error);
      return null;
    }
  };

  const startScratchThread = async () => {
    const project = await openScratchProject();
    if (project) {
      await handleNewThread().catch((error: unknown) =>
        reportScratchFailure("Could not start without a project", error),
      );
    }
  };

  return {
    scratchWorkspaceRootFor,
    canStartScratch,
    openScratchProject,
    startScratchThread,
  };
}
