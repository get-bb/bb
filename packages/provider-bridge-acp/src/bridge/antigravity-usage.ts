import { execPortableFile } from "@bb/process-utils";
import type { ProviderUsageResult } from "@bb/provider-bridge-protocol";
import { z } from "zod";
import type { AcpMaintenanceContext } from "./provider-maintenance.js";

const usageResponseSchema = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z
        .array(
          z.object({
            name: z.string().min(1),
            buckets: z
              .array(
                z.object({
                  name: z.string().min(1),
                  window: z.string().min(1),
                  remaining_fraction: z.number().min(0).max(1),
                  reset_time: z.iso
                    .datetime({ offset: true })
                    .nullish()
                    .transform((time) =>
                      time && Date.parse(time) > 0 ? time : null,
                    ),
                }),
              )
              .min(1),
          }),
        )
        .min(1),
    }),
  }),
});
const errorOutputSchema = z.object({
  status: z.literal("ERROR"),
  error: z.string().min(1),
});
const failedProcessSchema = z.object({ stdout: z.string() });

function unavailable(message: string): ProviderUsageResult {
  return {
    supported: true,
    usage: { status: "error", accountEmail: null, planLabel: null, message },
  };
}

function parseJson(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
}

export async function readAntigravityUsage(
  context: AcpMaintenanceContext,
): Promise<ProviderUsageResult> {
  let stdout: string;
  try {
    ({ stdout } = await execPortableFile(
      context.command,
      ["-p", "/usage", "--output-format", "json"],
      {
        cwd: process.cwd(),
        env: context.env,
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
      },
    ));
  } catch (error) {
    const failure = errorOutputSchema.safeParse(
      parseJson(failedProcessSchema.safeParse(error).data?.stdout),
    );
    if (failure.success && failure.data.error.startsWith("authentication "))
      return { supported: true, usage: { status: "unauthenticated" } };
    return unavailable(
      failure.success
        ? failure.data.error
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }
  const parsed = usageResponseSchema.safeParse(parseJson(stdout));
  if (!parsed.success)
    return unavailable("Antigravity returned invalid usage information.");
  return {
    supported: true,
    usage: {
      status: "ok",
      accountKey: null,
      accountEmail: null,
      planLabel: null,
      windows: parsed.data.command.data.groups.flatMap((group) =>
        group.buckets.map((bucket) => ({
          label: `${group.name}: ${bucket.name.replace(/\s+remaining$/iu, "")}`,
          model: group.name,
          kind:
            bucket.window === "5h"
              ? ("five-hour" as const)
              : bucket.window === "weekly"
                ? ("weekly" as const)
                : ("custom" as const),
          usedPercent:
            Math.round((1 - bucket.remaining_fraction) * 10_000) / 100,
          resetsAt: bucket.reset_time,
        })),
      ),
    },
  };
}
