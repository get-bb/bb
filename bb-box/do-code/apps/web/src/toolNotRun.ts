// do-code: how a tool call that did nothing is marked on its item (`toolNonExecutionKind`), from
// the backend's `ToolPart.notRun`: refused (switched off, waiting for approval, a read-only
// computer), no computer to run on, or not made (no such tool, arguments that do not fit). The
// timeline marks it (threadTimeline.ts); the work log reads it as not run (session-logic.ts).
export const TOOL_NOT_RUN = "not_run";
