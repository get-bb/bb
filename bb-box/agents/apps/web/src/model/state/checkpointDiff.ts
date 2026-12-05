import type {
  OrchestrationGetFullThreadDiffResult,
  OrchestrationGetTurnDiffResult,
} from "@bb-box/agents-shared/types";

export type CheckpointDiffResult =
  | OrchestrationGetTurnDiffResult
  | OrchestrationGetFullThreadDiffResult;

export interface CheckpointDiffState {
  readonly data: CheckpointDiffResult | null;
  readonly error: string | null;
  readonly isPending: boolean;
}
