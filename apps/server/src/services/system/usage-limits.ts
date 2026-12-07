import { createAsyncTtlMemo, type AsyncTtlMemo } from "@bb/async-cache";
import { getLatestStoredHostAccountRateLimitsEvent } from "@bb/db";
import {
  providerRateLimitStateSchema,
  type ProviderRateLimitWindow,
} from "@bb/domain";
import type {
  ProviderUsage,
  ProviderUsageResponse,
  HostDaemonOnlineRpcResult,
} from "@bb/host-daemon-contract";
import type { ProviderUsageWindow } from "@bb/provider-bridge-protocol";
import type { SystemUsageLimitsQuery } from "@bb/server-contract";
import type { AppDeps } from "../../types.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { callHostRetryableOnlineRpc } from "../hosts/online-rpc.js";
import {
  assertUsableHostId,
  requirePrimaryHostId,
} from "../hosts/primary-host.js";
import { listSystemProviderInfos } from "./execution-options.js";
import { resolveBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import { mapProviderMaintenanceRequests } from "./provider-maintenance-concurrency.js";

type UsageResult = HostDaemonOnlineRpcResult<"provider.usage">;
const usageCaches = new WeakMap<object, AsyncTtlMemo<string, UsageResult>>();

function mapTurnWindowKind(
  providerKey: string | null,
): ProviderUsageWindow["kind"] {
  if (providerKey === "five_hour") {
    return "five-hour";
  }
  if (
    providerKey === "daily" ||
    providerKey === "one_day" ||
    providerKey === "twenty_four_hour"
  ) {
    return "daily";
  }
  if (providerKey?.startsWith("seven_day") || providerKey === "weekly") {
    return "weekly";
  }
  return "custom";
}

function mapTurnWindowModel(providerKey: string | null): string | undefined {
  if (!providerKey?.startsWith("seven_day_")) {
    return undefined;
  }
  const suffix = providerKey.slice("seven_day_".length);
  return suffix === "overage_included" || suffix.length === 0
    ? undefined
    : suffix;
}

function mapTurnWindow(
  window: ProviderRateLimitWindow,
): ProviderUsageWindow | null {
  if (
    typeof window.usedPercent !== "number" ||
    !Number.isFinite(window.usedPercent)
  ) {
    return null;
  }
  const model = mapTurnWindowModel(window.providerKey);
  return {
    kind: mapTurnWindowKind(window.providerKey),
    label: window.label ?? window.providerKey ?? "Usage limit",
    usedPercent: window.usedPercent,
    resetsAt:
      window.resetsAtMs === null
        ? null
        : new Date(window.resetsAtMs).toISOString(),
    ...(model ? { model } : {}),
  };
}

function withTurnUsage(
  deps: AppDeps,
  hostId: string,
  providerId: string,
  usage: ProviderUsage,
): ProviderUsage {
  if (usage.status !== "error" || !usage.accountKey) {
    return usage;
  }
  const row = getLatestStoredHostAccountRateLimitsEvent(deps.db, {
    hostId,
    providerId,
    accountKey: usage.accountKey,
  });
  if (!row) {
    return usage;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(row.data);
  } catch {
    return usage;
  }
  const rateLimitsValue =
    typeof raw === "object" && raw !== null && "rateLimits" in raw
      ? raw.rateLimits
      : raw;
  const parsed = providerRateLimitStateSchema.safeParse(rateLimitsValue);
  if (!parsed.success) {
    return usage;
  }
  const windows = parsed.data.windows
    .map(mapTurnWindow)
    .filter((window): window is ProviderUsageWindow => window !== null);
  if (windows.length === 0) {
    return usage;
  }
  return {
    status: "ok",
    accountEmail: usage.accountEmail ?? null,
    planLabel: usage.planLabel ?? null,
    accountKey: usage.accountKey,
    observedAt: row.createdAt,
    refreshError: usage.message,
    windows,
  };
}

function providerUsageCache(deps: AppDeps) {
  let cache = usageCaches.get(deps.db);
  if (!cache) {
    cache = createAsyncTtlMemo<string, UsageResult>({
      maxEntries: 1_024,
      ttlMs: (result) =>
        result.supported && result.usage.status === "error" ? 0 : 10_000,
    });
    usageCaches.set(deps.db, cache);
    const hostCache = cache;
    deps.hub.onChangedMessage((message) => {
      if (
        message.entity === "host" &&
        message.changes.some(
          (change) =>
            change === "host-connected" || change === "host-disconnected",
        )
      ) {
        hostCache.invalidateWhere((key) => key.startsWith(`${message.id} `));
      }
    });
  }
  return cache;
}

export async function getProviderUsageLimits(
  deps: AppDeps,
  query: SystemUsageLimitsQuery,
): Promise<ProviderUsageResponse> {
  const hostId = query.hostId ?? requirePrimaryHostId(deps);
  assertUsableHostId(deps, { hostId });
  const providers = await listSystemProviderInfos(deps, {
    hostId,
    capability: "usage",
    onlyProviderId: query.providerId,
  });
  const entries = await mapProviderMaintenanceRequests(
    providers,
    async (provider): Promise<[string, ProviderUsage] | null> => {
      if (!provider.maintenance.usage) return null;
      const bridgeLaunch = resolveBridgeLaunchForProviderId(deps, provider.id);
      if (bridgeLaunch === null) return null;
      try {
        const result = await providerUsageCache(deps).run(
          `${hostId} ${provider.id} ${deps.providerRegistry.getRegistrationRevision()} ${JSON.stringify(bridgeLaunch)}`,
          () =>
            callHostRetryableOnlineRpc(deps, {
              hostId,
              timeoutMs: COMMAND_TIMEOUT_MS,
              command: {
                type: "provider.usage",
                providerId: provider.id,
                bridgeLaunch,
              },
            }),
          { refresh: query.refresh === "true" },
        );
        return result.supported
          ? [
              provider.id,
              withTurnUsage(deps, hostId, provider.id, result.usage),
            ]
          : null;
      } catch {
        return [
          provider.id,
          {
            status: "error",
            message: "Provider usage could not be loaded.",
            planLabel: null,
            accountEmail: null,
          },
        ];
      }
    },
  );
  return Object.fromEntries(
    entries.filter((entry): entry is [string, ProviderUsage] => entry !== null),
  );
}
