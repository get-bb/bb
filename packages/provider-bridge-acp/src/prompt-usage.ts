import type { ThreadEventTokenUsageBreakdown } from "@bb/domain";
import { z } from "zod";

const tokenCountSchema = z.number().int().nonnegative();

export const acpPromptUsageSchema = z
  .object({
    totalTokens: tokenCountSchema,
    inputTokens: tokenCountSchema,
    outputTokens: tokenCountSchema,
    thoughtTokens: tokenCountSchema.nullish(),
    cachedReadTokens: tokenCountSchema.nullish(),
    cachedWriteTokens: tokenCountSchema.nullish(),
  })
  .passthrough();
export type AcpPromptUsage = z.infer<typeof acpPromptUsageSchema>;

export interface AcpPromptTokenUsage {
  last: ThreadEventTokenUsageBreakdown;
  total: ThreadEventTokenUsageBreakdown;
}

export function promptUsageFromResult(
  result: unknown,
): AcpPromptUsage | undefined {
  if (typeof result !== "object" || result === null || !("usage" in result)) {
    return undefined;
  }
  const parsed = acpPromptUsageSchema.safeParse(result.usage);
  return parsed.success ? parsed.data : undefined;
}

export type AcpPromptUsageCacheConvention = "infer" | "beside";

function inputIncludesCache(
  usage: AcpPromptUsage,
  cached: number,
  convention: AcpPromptUsageCacheConvention,
): boolean {
  if (cached === 0 || convention === "beside") {
    return false;
  }
  const exclusiveTotal = usage.inputTokens + cached + usage.outputTokens;
  if (
    usage.totalTokens === exclusiveTotal ||
    usage.totalTokens === exclusiveTotal + (usage.thoughtTokens ?? 0)
  ) {
    return false;
  }
  return usage.inputTokens >= cached;
}

function thoughtOutsideOutput(
  usage: AcpPromptUsage,
  cached: number,
  includesCache: boolean,
): boolean {
  const thought = usage.thoughtTokens ?? 0;
  if (thought === 0) {
    return false;
  }
  const withoutCache = usage.inputTokens + usage.outputTokens;
  const withCache = withoutCache + (includesCache ? 0 : cached);
  if (usage.totalTokens === withCache) {
    return false;
  }
  return (
    usage.totalTokens === withCache + thought ||
    usage.totalTokens === withoutCache + thought
  );
}

export function breakdownFromPromptUsage(
  usage: AcpPromptUsage,
  convention: AcpPromptUsageCacheConvention = "infer",
): ThreadEventTokenUsageBreakdown {
  const cacheRead = usage.cachedReadTokens ?? 0;
  const cacheWrite = usage.cachedWriteTokens ?? 0;
  const cached = cacheRead + cacheWrite;
  const includesCache = inputIncludesCache(usage, cached, convention);
  const uncached = includesCache
    ? Math.max(0, usage.inputTokens - cached)
    : usage.inputTokens;
  const thought = usage.thoughtTokens ?? 0;
  const output =
    usage.outputTokens +
    (thoughtOutsideOutput(usage, cached, includesCache) ? thought : 0);
  return {
    totalTokens: Math.max(usage.totalTokens, uncached + cached + output),
    inputTokens: uncached,
    cachedInputTokens: cached,
    cacheReadInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    outputTokens: output,
    reasoningOutputTokens: thought,
  };
}

const BREAKDOWN_FIELDS = [
  "totalTokens",
  "inputTokens",
  "cachedInputTokens",
  "cacheReadInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
] as const;

export interface AcpPromptUsageState {
  total: ThreadEventTokenUsageBreakdown;
  reportsSessionTotals: boolean;
}

function sameBreakdown(
  a: ThreadEventTokenUsageBreakdown,
  b: ThreadEventTokenUsageBreakdown,
): boolean {
  return BREAKDOWN_FIELDS.every((field) => (a[field] ?? 0) === (b[field] ?? 0));
}

function covers(
  report: ThreadEventTokenUsageBreakdown,
  total: ThreadEventTokenUsageBreakdown,
): boolean {
  return BREAKDOWN_FIELDS.every(
    (field) => (report[field] ?? 0) >= (total[field] ?? 0),
  );
}

function combine(
  a: ThreadEventTokenUsageBreakdown,
  b: ThreadEventTokenUsageBreakdown,
  sign: 1 | -1,
): ThreadEventTokenUsageBreakdown {
  const result = { ...a };
  for (const field of BREAKDOWN_FIELDS) {
    result[field] = (a[field] ?? 0) + sign * (b[field] ?? 0);
  }
  return result;
}

export function nextPromptTokenUsage(
  previous: AcpPromptUsageState | null,
  usage: AcpPromptUsage,
  convention: AcpPromptUsageCacheConvention = "infer",
): { usage: AcpPromptTokenUsage | undefined; state: AcpPromptUsageState } {
  const report = breakdownFromPromptUsage(usage, convention);
  if (previous === null) {
    return {
      usage: { last: report, total: report },
      state: { total: report, reportsSessionTotals: false },
    };
  }
  if (sameBreakdown(report, previous.total)) {
    return {
      usage: undefined,
      state: { total: previous.total, reportsSessionTotals: true },
    };
  }
  if (previous.reportsSessionTotals && covers(report, previous.total)) {
    return {
      usage: { last: combine(report, previous.total, -1), total: report },
      state: { total: report, reportsSessionTotals: true },
    };
  }
  const total = combine(previous.total, report, 1);
  return {
    usage: { last: report, total },
    state: { total, reportsSessionTotals: false },
  };
}
