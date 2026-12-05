import type {
  ComposerThreadDraftState,
  DraftThreadEnvMode,
} from "../composerDraftStore";
import type { ModelChoice } from "../models";

type ComposerModelState = Pick<
  ComposerThreadDraftState,
  "model" | "modelExplicit"
>;

interface NewThreadHandler {
  (options?: {
    branch?: string | null;
    worktreePath?: string | null;
    envMode?: DraftThreadEnvMode;
    startFromOrigin?: boolean;
  }): Promise<unknown>;
}

export interface ChatThreadActionContext {
  /** Whether the server's one workspace is known yet. */
  readonly hasProject: boolean;
  readonly handleNewThread: NewThreadHandler;
}

export function resolveNewDraftStartFromOrigin(input: {
  envMode: DraftThreadEnvMode;
  newWorktreesStartFromOrigin: boolean;
}): boolean {
  return input.envMode === "worktree" && input.newWorktreesStartFromOrigin;
}

export function resolveNewThreadModelOverride(input: {
  readonly projectDefaultSelection: ModelChoice | null;
  readonly carrySelection: ModelChoice | null;
  readonly carrySourceDraftId: string | null;
  readonly destinationDraftId: string;
}): ModelChoice | null {
  return (
    input.projectDefaultSelection ??
    (input.carrySourceDraftId === input.destinationDraftId
      ? null
      : input.carrySelection)
  );
}

export function hasExplicitComposerModel(
  draft: ComposerModelState | null | undefined,
): boolean {
  return draft?.modelExplicit === true && draft.model !== null;
}

/** A new thread goes in the server's one workspace, once it is known. */
export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  if (!context.hasProject) {
    return false;
  }

  await context.handleNewThread();
  return true;
}
