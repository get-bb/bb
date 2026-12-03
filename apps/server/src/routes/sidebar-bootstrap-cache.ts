import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { listLatestClosedSessionsForHosts } from "@bb/db";
import type { SidebarBootstrapResponse } from "@bb/server-contract";
import { rankAcceptedAssetEncodings } from "../asset-content-encoding.js";
import { HOST_RECONNECT_GRACE_MS } from "../constants.js";
import { isHostDisconnectHidden } from "../services/hosts/host-disconnect-display.js";
import type { AppDeps } from "../types.js";

interface CachedSidebarBootstrap {
  checkedAt: number;
  expiresAt: number;
  hostSessions: ReadonlyMap<string, string | null>;
  providerRevision: number;
  databaseRevision: string;
  snapshot: SidebarBootstrapSnapshot;
}

interface SidebarBootstrapSnapshot {
  json: string;
  etag: string;
  getGzip(): Uint8Array<ArrayBuffer>;
}

const GZIP_ENCODING = [{ encoding: "gzip" }];

export function createSidebarBootstrapCache(
  deps: Pick<AppDeps, "db" | "hub" | "providerRegistry">,
  build: (now: number) => SidebarBootstrapResponse,
) {
  const sqlite = deps.db.$client;
  const databaseRevision = sqlite
    .prepare<[], string>(
      "SELECT total_changes() || ':' || data_version || ':' || (SELECT schema_version FROM pragma_schema_version) FROM pragma_data_version",
    )
    .pluck();
  const readSnapshot = sqlite.transaction((now: number) => {
    const response = build(now);
    const hostSessions = new Map<string, string | null>();
    for (const project of [response.personalProject, ...response.projects]) {
      for (const thread of project.threads) {
        const hostId = thread.environmentHostId;
        if (
          thread.status === "active" &&
          hostId !== null &&
          !hostSessions.has(hostId)
        ) {
          hostSessions.set(hostId, deps.hub.getDaemonSessionIdForHost(hostId));
        }
      }
    }

    let expiresAt = Infinity;
    for (const session of listLatestClosedSessionsForHosts(deps.db, {
      hostIds: [...hostSessions.keys()],
    })) {
      if (session.closedAt !== null && isHostDisconnectHidden(session, now)) {
        expiresAt = Math.min(
          expiresAt,
          session.closedAt + HOST_RECONNECT_GRACE_MS,
        );
      }
    }
    return { response, hostSessions, expiresAt };
  });

  let cached: CachedSidebarBootstrap | undefined;
  return () => {
    const now = Date.now();
    const revision = databaseRevision.get();
    const providerRevision = deps.providerRegistry.getRegistrationRevision();
    const inTransaction = sqlite.inTransaction;

    if (
      !inTransaction &&
      cached !== undefined &&
      cached.databaseRevision === revision &&
      cached.providerRevision === providerRevision &&
      cached.checkedAt <= now &&
      now < cached.expiresAt &&
      [...cached.hostSessions].every(
        ([hostId, sessionId]) =>
          deps.hub.getDaemonSessionIdForHost(hostId) === sessionId,
      )
    ) {
      return cached.snapshot;
    }

    const { response, hostSessions, expiresAt } = readSnapshot(now);
    const json = JSON.stringify(response);
    const etag = `W/"${createHash("sha256").update(json).digest("hex")}"`;
    let gzip: Uint8Array<ArrayBuffer> | undefined;
    const snapshot: SidebarBootstrapSnapshot = {
      json,
      etag,
      getGzip: () => (gzip ??= gzipSync(Buffer.from(json, "utf8"))),
    };
    if (!inTransaction && revision !== undefined) {
      cached = {
        checkedAt: now,
        expiresAt,
        databaseRevision: revision,
        providerRevision,
        hostSessions,
        snapshot,
      };
    }
    return snapshot;
  };
}

export function acceptsGzipEncoding(header: string | undefined): boolean {
  return rankAcceptedAssetEncodings(header, GZIP_ENCODING).length > 0;
}

export function sidebarETagMatches(
  header: string | undefined,
  etag: string,
): boolean {
  if (header === undefined) return false;
  if (header.trim() === "*") return true;
  const tags = /[\t ]*(?:(?:W\/)?("[\x21\x23-\x7e\x80-\xff]*")[\t ]*)?(?:,|$)/y;
  const currentOpaqueTag = etag.slice(2);
  let matched = false;
  while (tags.lastIndex < header.length) {
    const token = tags.exec(header);
    if (token === null) return false;
    matched ||= token[1] === currentOpaqueTag;
  }
  return matched;
}
