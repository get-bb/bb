import type { Thread } from "../../types";

/**
 * Whether a send is still preparing its workspace for this route, and whether that holds the
 * composer. The server has no worktree setup stream, so this reads the run's status and the
 * send that is starting. Do Code prepares no workspace for a run, so there is no failed
 * preparation to retry.
 */
export function useWorktreeSetup(input: {
  readonly activityRun: Thread["latestRun"] | null;
  readonly localPreparing: boolean;
  // A send that the server queues behind the setup run is not held here.
  readonly sendQueuesBehindSetup: boolean;
}) {
  const { activityRun, localPreparing, sendQueuesBehindSetup } = input;
  const isPreparingWorktree =
    localPreparing || activityRun?.status === "preparing";
  const blocksSend = !sendQueuesBehindSetup && isPreparingWorktree;

  return {
    isPreparingWorktree,
    blocksSend,
  };
}
