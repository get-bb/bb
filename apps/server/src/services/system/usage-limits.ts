import { environments, events } from "@bb/db";
import { providerRateLimitStateSchema } from "@bb/domain";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { createAsyncTtlMemo, type AsyncTtlMemo } from "@bb/async-cache";
import type {
  ProviderUsage,
  ProviderUsageResponse,
  HostDaemonOnlineRpcResult,
} from "@bb/host-daemon-contract";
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

const usageIdentitySchema = z.object({
  accountKey: z.string().min(1).nullish(),
});
const rateLimitsDataSchema = z.object({
  rateLimits: providerRateLimitStateSchema,
});

function withTurnUsage(
  deps: AppDeps,
  hostId: string,
  usage: ProviderUsage,
): ProviderUsage {
  if (usage.status !== "error") return usage;
  const { accountKey } = usageIdentitySchema.parse(usage);
  if (!accountKey) return usage;
  const row = deps.db
    .select({ data: events.data, observedAt: events.createdAt })
    .from(events)
    .innerJoin(environments, eq(environments.id, events.environmentId))
    .where(
      and(
        eq(environments.hostId, hostId),
        eq(events.type, "provider/rateLimits/updated"),
        sql`json_extract(${events.data}, '$.rateLimits.providerId') = 'claude-code'`,
        sql`json_extract(${events.data}, '$.rateLimits.accountKey') = ${accountKey}`,
        sql`EXISTS (SELECT 1 FROM json_each(${events.data}, '$.rateLimits.windows') WHERE json_type(value, '$.usedPercent') IN ('integer', 'real'))`,
      ),
    )
    .orderBy(desc(events.createdAt), desc(events.sequence))
    .limit(1)
    .get();
  if (!row) return usage;
  let raw: unknown;
  try {
    raw = JSON.parse(row.data);
  } catch {
    return usage;
  }
  const parsed = rateLimitsDataSchema.safeParse(raw);
  if (!parsed.success) return usage;
  const windows = parsed.data.rateLimits.windows.flatMap((window) =>
    window.usedPercent === undefined
      ? []
      : [
          {
            label: window.label ?? window.providerKey ?? "Usage limit",
            kind:
              window.providerKey === "five_hour"
                ? "five-hour"
                : window.providerKey?.startsWith("seven_day")
                  ? "weekly"
                  : "custom",
            ...(window.providerKey === "seven_day_opus"
              ? { model: "opus" }
              : window.providerKey === "seven_day_sonnet"
                ? { model: "sonnet" }
                : {}),
            usedPercent: window.usedPercent,
            resetsAt:
              window.resetsAtMs === null
                ? null
                : new Date(window.resetsAtMs).toISOString(),
          },
        ],
  );
  if (windows.length === 0) return usage;
  return {
    status: "ok",
    accountEmail: usage.accountEmail,
    planLabel: usage.planLabel,
    accountKey,
    observedAt: row.observedAt,
    refreshError: usage.message,
    windows,
  };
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
              provider.id === "claude-code"
                ? withTurnUsage(deps, hostId, result.usage)
                : result.usage,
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
