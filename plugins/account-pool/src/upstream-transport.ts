import { EnvHttpProxyAgent } from "undici";

const CONNECT_ATTEMPT_TIMEOUT_MS = 3_000;

export function createUpstreamTransport() {
  const dispatcher = new EnvHttpProxyAgent({
    allowH2: false,
    connect: {
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: CONNECT_ATTEMPT_TIMEOUT_MS,
    },
  });
  const upstreamFetch: typeof fetch = (input, init) => {
    const options = { ...init, dispatcher };
    return fetch(input, options);
  };
  return {
    fetch: upstreamFetch,
    destroy: () => dispatcher.destroy(),
  };
}

const TRANSPORT_CODES = new Set([
  "ERR_HTTP2_INVALID_SESSION",
  "ERR_HTTP2_GOAWAY_SESSION",
  "UND_ERR_DESTROYED",
  "UND_ERR_CLOSED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

const HOST_UNREACHABLE_CODES = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

const MAX_AGGREGATE_ERRORS_INSPECTED = 8;

function findTransportErrorCode(error: unknown, depth: number): string | null {
  if (depth >= 6 || !(error instanceof Error)) return null;
  if (
    "code" in error &&
    typeof error.code === "string" &&
    TRANSPORT_CODES.has(error.code)
  ) {
    return error.code;
  }
  const fromCause = findTransportErrorCode(error.cause, depth + 1);
  if (fromCause !== null) return fromCause;
  if (error instanceof AggregateError) {
    const limit = Math.min(error.errors.length, MAX_AGGREGATE_ERRORS_INSPECTED);
    for (let index = 0; index < limit; index++) {
      const fromInner = findTransportErrorCode(error.errors[index], depth + 1);
      if (fromInner !== null) return fromInner;
    }
  }
  return null;
}

export function transportErrorCode(error: unknown): string {
  return findTransportErrorCode(error, 0) ?? "unclassified transport error";
}

export function isHostUnreachableTransportError(error: unknown): boolean {
  return HOST_UNREACHABLE_CODES.has(transportErrorCode(error));
}
