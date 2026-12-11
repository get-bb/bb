import { SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import type { LoggingLevel } from "@modelcontextprotocol/client";
import { NeedsSignInError } from "../oauth/errors.js";
import { InterruptedByRestartError, ThreadStoppedError } from "./interact.js";

export type CallOutcome =
  | "ok"
  | "error"
  | "failed"
  | "timed_out"
  | "stopped"
  | "task";

export interface ToolCallRecord {
  connectionId: string;
  tool: string;
  threadId: string | null;
  outcome: CallOutcome;
  durationMs: number;
  at: number;
  requestBytes: number;
  resultBytes: number;
}

export type ExposureChoice = "listed" | "on_demand";

export type CatalogListKind = "tools" | "resources" | "prompts";

export function sizeOf(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "");
  } catch {
    return 0;
  }
}

export interface ServerLogRecord {
  connectionId: string;
  level: LoggingLevel;
  logger: string | null;
  text: string;
  at: number;
}

export const MAX_LOG_TEXT = 2_000;
export const MAX_NAME_LENGTH = 200;
export const HIDDEN = "[hidden]";
const MIN_SECRET_LENGTH = 4;
const SCHEME_VALUE = /\b(Bearer|Basic|Token)\s+[\w.~+/=-]+/giu;
const SECRET_FIELD =
  /("?\b(?:authorization|cookie|password|passwd|secret|token|access_token|refresh_token|api[_-]?key|x-api-key)\b"?\s*[:=]\s*"?)([^"\s,;&}]+)/giu;

export function failureOutcome(
  error: unknown,
  signal: AbortSignal,
): CallOutcome | null {
  if (error instanceof NeedsSignInError) return null;
  if (
    error instanceof ThreadStoppedError ||
    error instanceof InterruptedByRestartError ||
    signal.aborted
  ) {
    return "stopped";
  }
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
    return "timed_out";
  }
  return "failed";
}

export function secretsOf(headers: Record<string, string>): string[] {
  return Object.values(headers).flatMap((value) => {
    const trimmed = value.trim();
    const space = trimmed.indexOf(" ");
    return space === -1
      ? [trimmed]
      : [trimmed, trimmed.slice(space + 1).trim()];
  });
}

export function redact(text: string, secrets: readonly string[]): string {
  let hidden = text;
  const known = [...new Set(secrets)]
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);
  for (const secret of known) hidden = hidden.split(secret).join(HIDDEN);
  return hidden
    .replace(SCHEME_VALUE, (_match, scheme: string) => `${scheme} ${HIDDEN}`)
    .replace(SECRET_FIELD, (_match, field: string) => field + HIDDEN);
}

export function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

function render(data: unknown): string {
  if (typeof data === "string") return data;
  try {
    return JSON.stringify(data) ?? String(data);
  } catch {
    return String(data);
  }
}

export function logText(data: unknown, secrets: readonly string[]): string {
  return clip(redact(render(data), secrets), MAX_LOG_TEXT);
}
