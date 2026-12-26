import { WorkspaceError, type GitCommandResult } from "./git.js";
import { createTerminalOutputLineReader } from "./terminal-output.js";

export interface ProvisioningTranscriptEntry {
  type: "step" | "output";
  key: string;
  text: string;
  startedAt?: number;
  status?: "started" | "completed" | "failed";
  metadata?: Record<string, unknown>;
}

export type ProgressCallback = (entry: ProvisioningTranscriptEntry) => void;

export interface EmitStepArgs {
  onProgress: ProgressCallback | undefined;
  key: string;
  text: string;
  status: "started" | "completed" | "failed";
  startedAt?: number;
  metadata?: ProvisioningTranscriptEntry["metadata"];
}

export function emitStep(args: EmitStepArgs): void {
  args.onProgress?.({
    type: "step",
    key: args.key,
    text: args.text,
    status: args.status,
    startedAt: args.startedAt ?? Date.now(),
    ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
  });
}

export function emitOutput(
  onProgress: ProgressCallback | undefined,
  key: string,
  text: string,
): void {
  onProgress?.({ type: "output", key, text, startedAt: Date.now() });
}

export function emitCwd(args: {
  onProgress: ProgressCallback | undefined;
  keySuffix: string;
  cwd: string;
}): void {
  emitStep({
    onProgress: args.onProgress,
    key: `workspace-${args.keySuffix}`,
    text: `Using folder: ${args.cwd}`,
    status: "completed",
  });
}

export function createTranscriptOutput(
  onProgress: ProgressCallback | undefined,
  key: string,
) {
  let index = 0;
  function emit(lines: string[]): void {
    for (const line of lines) {
      index += 1;
      emitOutput(onProgress, `${key}-output-${index}`, line);
    }
  }
  function channel() {
    const reader = createTerminalOutputLineReader();
    return {
      push: (text: string) => emit(reader.push(text)),
      flush: () => emit(reader.flush()),
    };
  }
  return { stdout: channel(), stderr: channel() };
}

export function emitGitOutput(
  onProgress: ProgressCallback | undefined,
  key: string,
  result: GitCommandResult,
): void {
  const output = createTranscriptOutput(onProgress, key);
  for (const name of ["stdout", "stderr"] as const) {
    output[name].push(result[name]);
    output[name].flush();
  }
}

export function createProvisionCancelledError(cause?: unknown): WorkspaceError {
  return new WorkspaceError(
    "provision_cancelled",
    "Environment setup was cancelled",
    { cause },
  );
}

export function throwIfProvisionAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw createProvisionCancelledError(signal.reason);
  }
}

export function isProvisionAbortError(error: unknown): boolean {
  return (
    error instanceof WorkspaceError && error.code === "provision_cancelled"
  );
}
