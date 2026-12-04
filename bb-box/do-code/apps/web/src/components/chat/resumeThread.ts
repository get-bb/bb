/**
 * Resume, as the composer's button does it.
 *
 * Stop holds what waits: the run is interrupted and every queued message shows held. Resumed,
 * such a thread lets its queue go, and nothing more: the first held message starts a run, which
 * reads all that came before it, the interrupted reply too, and the rest follow in their turn.
 * Only a run stopped with nothing waiting is asked to go on, in words the person is shown
 * sending. Before, a held queue got both: "Continue where you left off." as the person's words,
 * then the held messages, four messages for three.
 */
export const CONTINUE_WORDS = "Continue where you left off.";

export interface ResumableState {
  /** A run that was interrupted (or stopped by a usage limit) and may go on. */
  readonly resumableRunId: string | null;
  /** Queued messages held by a Stop. */
  readonly hasHeldQueuedRuns: boolean;
}

export type ResumeHow = "letQueueGo" | "continueRun";

/** How a thread in this state is resumed, or null when there is nothing to resume. */
export function howToResume(state: ResumableState): ResumeHow | null {
  if (state.hasHeldQueuedRuns) return "letQueueGo";
  return state.resumableRunId === null ? null : "continueRun";
}

export function resumeThread<Result>(
  how: ResumeHow,
  steps: {
    /** `threads.queueResume`: the held messages go, the first now, as a run. */
    readonly letQueueGo: () => Promise<Result>;
    /** A message, in the person's name, asking the interrupted run to go on. */
    readonly continueRun: (text: string) => Promise<Result>;
  },
): Promise<Result> {
  return how === "letQueueGo"
    ? steps.letQueueGo()
    : steps.continueRun(CONTINUE_WORDS);
}
