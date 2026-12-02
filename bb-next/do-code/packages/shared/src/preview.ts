import * as Schema from "effect/Schema";

import { isLocalLoopbackHost } from "./hostClassification.ts";

export function previewPdfAssetUrl(rawUrl: string, httpBaseUrl: string | null): string | null {
  if (httpBaseUrl === null) return null;
  try {
    const url = new URL(rawUrl);
    const baseUrl = new URL(httpBaseUrl);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      !url.pathname.startsWith("/api/assets/") ||
      !/\.pdf$/i.test(url.pathname)
    ) {
      return null;
    }
    if (
      url.origin !== baseUrl.origin &&
      !isLocalLoopbackHost(url.hostname) &&
      url.hostname !== "0.0.0.0"
    ) {
      return url.href;
    }
    // The browser may run on the host's loopback address. Fetch signed bytes
    // through this client's environment connection, including remote routes.
    return new URL(`${url.pathname}${url.search}${url.hash}`, baseUrl).href;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

export function isLoopbackHost(host: string): boolean {
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host === "[::1]") return true;
  return false;
}

export class PreviewUrlNormalizationError extends Schema.TaggedError<PreviewUrlNormalizationError>()(
  "PreviewUrlNormalizationError",
  {
    inputLength: Schema.Number,
    reason: Schema.Literals(["empty", "parse", "unsupported-protocol"]),
    protocol: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const protocol = this.protocol === undefined ? "" : `: ${this.protocol}`;
    return `Invalid preview URL (${this.reason}${protocol}; input length ${this.inputLength}).`;
  }
}
