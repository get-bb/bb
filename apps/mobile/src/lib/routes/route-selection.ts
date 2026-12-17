import { serverRouteKindSchema, type ServerRouteKind } from "@bb/domain";
import { z } from "zod";
import type { ServerProfile } from "../profiles/profile";
import { MOBILE_APP_SURFACE_HEADER } from "../sdk/app-surface";

export const SERVER_ROUTE_PROBE_TIMEOUT_MS = 2_000;
export const SERVER_ROUTE_HEAD_START_MS = 500;

export const mobileServerRouteSchema = z
  .object({
    url: z.string().url(),
    kind: serverRouteKindSchema,
    providerId: z.string().min(1).nullable(),
    displayName: z.string().min(1),
  })
  .strict();

export type MobileServerRoute = z.infer<typeof mobileServerRouteSchema>;

export function serverRouteKey(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
}

export function anchorRouteForProfile(
  profile: Pick<ServerProfile, "mode" | "serverUrl">,
): MobileServerRoute {
  return profile.mode === "connect"
    ? {
        url: profile.serverUrl,
        kind: "relay",
        providerId: "connect",
        displayName: "bb connect",
      }
    : {
        url: profile.serverUrl,
        kind: "custom",
        providerId: null,
        displayName: "Direct",
      };
}

export function isConnectAnchorRoute(
  profile: Pick<ServerProfile, "mode" | "serverUrl">,
  routeUrl: string,
): boolean {
  return (
    profile.mode === "connect" &&
    serverRouteKey(routeUrl) === serverRouteKey(profile.serverUrl)
  );
}

export function orderServerRoutes<TRoute extends { url: string }>(
  learned: readonly TRoute[],
  anchors: readonly TRoute[],
): TRoute[] {
  const keys = new Set<string>();
  const ordered: TRoute[] = [];
  for (const route of [...learned, ...anchors]) {
    let key: string;
    try {
      key = serverRouteKey(route.url);
    } catch {
      continue;
    }
    if (keys.has(key)) continue;
    keys.add(key);
    ordered.push(route);
  }
  return ordered;
}

export type ServerRouteProbeResult =
  | { kind: "answered"; serverId: string | null }
  | { kind: "different-server"; serverId: string | null }
  | { kind: "unreachable"; reason: string };

export interface ProbeServerRouteArgs {
  url: string;
  headers?: Record<string, string>;
  expectedServerId: string | null;
  fetchFn: typeof fetch;
  signal: AbortSignal;
  timeoutMs?: number;
}

const healthResponseSchema = z
  .object({ ok: z.literal(true), serverId: z.string().min(1).optional() })
  .passthrough();

export function createScopedAbortSignal(
  parent: AbortSignal,
  timeoutMs: number,
): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(parent.reason);
  };
  if (parent.aborted) {
    controller.abort(parent.reason);
    return { signal: controller.signal, dispose: () => {} };
  }
  parent.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new Error("Timed out"));
  }, timeoutMs);
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent.removeEventListener("abort", onParentAbort);
    },
  };
}

function errorReason(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return "did not answer within 2 seconds";
    }
    return error.message;
  }
  return String(error);
}

function sameOriginIfPresent(
  responseUrl: string | undefined,
  expectedOrigin: string,
): boolean {
  if (!responseUrl) return true;
  try {
    return new URL(responseUrl).origin === expectedOrigin;
  } catch {
    return false;
  }
}

export async function probeServerRoute(
  args: ProbeServerRouteArgs,
): Promise<ServerRouteProbeResult> {
  const base = args.url.replace(/\/+$/u, "");
  let targetUrl: URL;
  try {
    targetUrl = new URL(`${base}/health`);
  } catch {
    return { kind: "unreachable", reason: "invalid route URL" };
  }
  const scoped = createScopedAbortSignal(
    args.signal,
    args.timeoutMs ?? SERVER_ROUTE_PROBE_TIMEOUT_MS,
  );
  try {
    const response = await args.fetchFn(targetUrl.toString(), {
      method: "GET",
      headers: {
        [MOBILE_APP_SURFACE_HEADER.name]: MOBILE_APP_SURFACE_HEADER.value,
        ...args.headers,
      },
      signal: scoped.signal,
    });
    if (!sameOriginIfPresent(response.url, targetUrl.origin)) {
      return { kind: "unreachable", reason: "/health redirected away" };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return {
        kind: "unreachable",
        reason: `/health returned HTTP ${response.status}`,
      };
    }
    const health = healthResponseSchema.safeParse(await response.json());
    if (!health.success) {
      return { kind: "unreachable", reason: "/health is not a bb server" };
    }
    const serverId = health.data.serverId ?? null;
    if (args.expectedServerId !== null && serverId !== args.expectedServerId) {
      return { kind: "different-server", serverId };
    }
    return { kind: "answered", serverId };
  } catch (error) {
    return { kind: "unreachable", reason: errorReason(error) };
  } finally {
    scoped.dispose();
  }
}

export function selectServerRoute<TRoute>(
  candidates: readonly TRoute[],
  probe: (candidate: TRoute, signal: AbortSignal) => Promise<boolean>,
  headStartMs: number = SERVER_ROUTE_HEAD_START_MS,
): Promise<TRoute | null> {
  if (candidates.length === 0) return Promise.resolve(null);
  const controller = new AbortController();
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const failed = candidates.map(() => false);
    let settled = false;
    let best: { rank: number; timer: ReturnType<typeof setTimeout> } | null =
      null;
    const finish = (winner: TRoute | null) => {
      if (settled) return;
      settled = true;
      if (best !== null) clearTimeout(best.timer);
      controller.abort();
      resolve(winner);
    };
    const betterRanksFailed = (rank: number) =>
      failed.slice(0, rank).every(Boolean);
    const settleIfDecided = () => {
      if (failed.every(Boolean)) {
        finish(null);
        return;
      }
      if (best !== null && betterRanksFailed(best.rank)) {
        finish(candidates[best.rank] ?? null);
      }
    };
    candidates.forEach((candidate, rank) => {
      void probe(candidate, controller.signal)
        .catch(() => false)
        .then((answered) => {
          if (settled) return;
          if (!answered) {
            failed[rank] = true;
            settleIfDecided();
            return;
          }
          const wait = rank * headStartMs - (Date.now() - startedAt);
          if (wait <= 0 || betterRanksFailed(rank)) {
            finish(candidate);
            return;
          }
          if (best !== null && best.rank < rank) return;
          if (best !== null) clearTimeout(best.timer);
          best = { rank, timer: setTimeout(() => finish(candidate), wait) };
        });
    });
  });
}

export function routeKindLabel(kind: ServerRouteKind): string {
  switch (kind) {
    case "local-network":
      return "Local network";
    case "private-overlay":
      return "Private network";
    case "relay":
      return "bb connect";
    case "custom":
      return "Direct";
  }
}
