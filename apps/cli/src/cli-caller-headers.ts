import {
  CALLER_THREAD_HEADER_NAME,
  CALLER_THREAD_TOKEN_HEADER_NAME,
  CLI_REQUEST_HEADER_NAME,
  THREAD_TOKEN_ENV_NAME,
} from "@bb/config/app-surface";
import { resolveContextThreadId } from "./context-env.js";

export function setCliCallerHeaders(headers: Headers): void {
  headers.set(CLI_REQUEST_HEADER_NAME, "1");
  const callerThreadId = resolveContextThreadId();
  if (callerThreadId !== undefined) {
    headers.set(CALLER_THREAD_HEADER_NAME, callerThreadId);
    const threadToken = process.env[THREAD_TOKEN_ENV_NAME];
    if (threadToken) {
      headers.set(CALLER_THREAD_TOKEN_HEADER_NAME, threadToken);
    }
  }
}
