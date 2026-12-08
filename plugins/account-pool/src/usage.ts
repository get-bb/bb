import { z } from "zod";
import {
  EMPTY_FAMILY_WEEKLY,
  modelFamilySchema,
  type AccountQuota,
  type FamilyQuota,
  type FamilyWeekly,
  type LimitWindow,
  type LimitWindowSlot,
  type ModelFamily,
} from "./contracts.js";
import { CLAUDE_WINDOWS, modelFamily, parseReset } from "./quota.js";

const numberValueSchema = z.union([z.number(), z.string()]);

const usageBucketSchema = z
  .object({
    utilization: numberValueSchema.nullish(),
    used_percentage: numberValueSchema.nullish(),
    usedPercentage: numberValueSchema.nullish(),
    resets_at: z.union([z.number(), z.string()]).nullish(),
    reset_at: z.union([z.number(), z.string()]).nullish(),
    resetAt: z.union([z.number(), z.string()]).nullish(),
    status: z.string().nullish(),
  })
  .passthrough();

const usageLimitSchema = z
  .object({
    kind: z.string().nullish(),
    group: z.string().nullish(),
    percent: numberValueSchema.nullish(),
    resets_at: z.union([z.number(), z.string()]).nullish(),
    status: z.string().nullish(),
    scope: z
      .object({
        model: z
          .object({ display_name: z.string().nullish() })
          .passthrough()
          .nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const usagePayloadSchema = z
  .object({
    five_hour: usageBucketSchema.nullish(),
    seven_day: usageBucketSchema.nullish(),
    seven_day_fable: usageBucketSchema.nullish(),
    seven_day_sonnet: usageBucketSchema.nullish(),
    seven_day_opus: usageBucketSchema.nullish(),
    seven_day_haiku: usageBucketSchema.nullish(),
    limits: z.array(usageLimitSchema).optional(),
    extra_usage: z
      .object({
        is_enabled: z.boolean(),
        utilization: z.number().nonnegative().nullish(),
        monthly_limit: z.number().nonnegative().nullish(),
        used_credits: z.number().nonnegative().nullish(),
      })
      .nullish(),
  })
  .passthrough();

type UsageBucket = z.infer<typeof usageBucketSchema>;

function percentage(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 100 : null;
}

function normalizeBucket(bucket: UsageBucket, now: number): FamilyQuota | null {
  const utilization = percentage(
    bucket.used_percentage ??
      bucket.utilization ??
      bucket.usedPercentage ??
      null,
  );
  const resetAt = parseReset(
    bucket.resets_at ?? bucket.reset_at ?? bucket.resetAt ?? null,
  );
  if (utilization === null && resetAt === null && bucket.status == null)
    return null;
  return {
    utilization,
    resetAt,
    status:
      bucket.status ??
      (utilization === null ? null : utilization >= 1 ? "rejected" : "allowed"),
    observedAt: now,
    source: "usage",
  };
}

function stronger(
  current: FamilyQuota | null,
  candidate: FamilyQuota | null,
): FamilyQuota | null {
  if (candidate === null) return current;
  if (current === null) return candidate;
  return (candidate.utilization ?? -1) > (current.utilization ?? -1)
    ? candidate
    : current;
}

function limitBucket(
  percent: string | number | null | undefined,
  reset: string | number | null | undefined,
  status: string | null | undefined,
  now: number,
): FamilyQuota | null {
  return normalizeBucket(
    {
      utilization: percent,
      resets_at: reset,
      status,
    },
    now,
  );
}

function usageWindow(
  slot: LimitWindowSlot,
  bucket: UsageBucket | null | undefined,
  now: number,
): LimitWindow | null {
  const normalized = bucket == null ? null : normalizeBucket(bucket, now);
  return normalized === null
    ? null
    : { slot, windowMinutes: CLAUDE_WINDOWS[slot].minutes, ...normalized };
}

export function quotaFromUsage(
  accountId: string,
  payload: object,
  previous: AccountQuota,
  now: number,
): AccountQuota | null {
  const parsed = usagePayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (
    data.five_hour == null &&
    data.seven_day == null &&
    data.seven_day_fable == null &&
    data.seven_day_sonnet == null &&
    data.seven_day_opus == null &&
    data.seven_day_haiku == null &&
    data.limits === undefined &&
    data.extra_usage === undefined
  )
    return null;
  const familyWeekly: FamilyWeekly =
    data.limits === undefined
      ? { ...previous.familyWeekly }
      : { ...EMPTY_FAMILY_WEEKLY };
  for (const limit of data.limits ?? []) {
    if (
      limit.kind !== "weekly_scoped" &&
      !(limit.group === "weekly" && limit.scope?.model?.display_name != null)
    )
      continue;
    const displayName = limit.scope?.model?.display_name;
    if (displayName == null) continue;
    const family = modelFamily(displayName);
    familyWeekly[family] = stronger(
      familyWeekly[family],
      limitBucket(limit.percent, limit.resets_at, limit.status, now),
    );
  }
  const slots: Array<[ModelFamily, UsageBucket | null | undefined]> = [
    ["fable", data.seven_day_fable],
    ["sonnet", data.seven_day_sonnet],
    ["opus", data.seven_day_opus],
    ["haiku", data.seven_day_haiku],
  ];
  for (const [family, bucket] of slots) {
    if (bucket == null) continue;
    const normalized = normalizeBucket(bucket, now);
    if (normalized !== null) familyWeekly[family] = normalized;
  }
  for (const family of modelFamilySchema.options) {
    const prior = previous.familyWeekly[family];
    if (
      familyWeekly[family] === null &&
      prior?.source === "refusal" &&
      prior.resetAt !== null &&
      prior.resetAt > now
    )
      familyWeekly[family] = prior;
  }
  const limitWindows =
    data.five_hour === undefined && data.seven_day === undefined
      ? previous.limitWindows
      : [
          usageWindow("primary", data.five_hour, now),
          usageWindow("secondary", data.seven_day, now),
        ].filter((window): window is LimitWindow => window !== null);
  return {
    ...previous,
    accountId,
    extraUsage:
      data.extra_usage === undefined
        ? previous.extraUsage
        : data.extra_usage === null
          ? null
          : {
              status:
                data.extra_usage.is_enabled &&
                (data.extra_usage.utilization ?? 0) < 100 &&
                (data.extra_usage.monthly_limit == null ||
                  (data.extra_usage.used_credits ?? 0) <
                    data.extra_usage.monthly_limit)
                  ? "allowed"
                  : "rejected",
              observedAt: now,
              source: "usage",
            },
    familyWeekly,
    limitWindows,
    observedAt: now,
  };
}
