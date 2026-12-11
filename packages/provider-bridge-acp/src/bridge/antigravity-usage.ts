import { execPortableFile } from "@bb/process-utils";
import type { ProviderUsageResult } from "@bb/provider-bridge-protocol";
import { z } from "zod";
import type { AcpMaintenanceContext } from "./provider-maintenance.js";

const resetTimeSchema = z.iso
  .datetime({ offset: true })
  .nullish()
  .transform((time) => (time && Date.parse(time) > 0 ? time : null));

const usageBucketSchema = z
  .object({
    name: z.string().min(1),
    window: z.string().min(1).optional(),
    disabled: z.boolean().optional(),
    remaining_fraction: z.number().min(0).max(1).optional(),
    remaining_amount: z.number().int().nonnegative().optional(),
    reset_time: resetTimeSchema,
  })
  .refine(
    (bucket) =>
      bucket.disabled === true ||
      bucket.remaining_fraction !== undefined ||
      bucket.remaining_amount !== undefined,
  );

const usageResponseSchema = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z
        .array(
          z.object({
            name: z.string().min(1),
            buckets: z.array(usageBucketSchema),
          }),
        )
        .min(1)
        .refine((groups) => groups.some((group) => group.buckets.length > 0)),
    }),
  }),
});
const failedProcessSchema = z.object({ stderr: z.string() });

function unavailable(message: string): ProviderUsageResult {
  return {
    supported: true,
    usage: { status: "error", accountEmail: null, planLabel: null, message },
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function readAntigravityUsage(
  context: AcpMaintenanceContext,
): Promise<ProviderUsageResult> {
  let stdout: string;
  try {
    ({ stdout } = await execPortableFile(context.command, ["usage", "--json"], {
      cwd: process.cwd(),
      env: context.env,
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
    }));
  } catch (error) {
    const stderr = failedProcessSchema.safeParse(error).data?.stderr ?? "";
    if (stderr.includes("Please sign in"))
      return { supported: true, usage: { status: "unauthenticated" } };
    if (stderr.includes('unexpected argument "usage"'))
      return unavailable(
        "Update the Antigravity CLI to 1.5.22 or later to see its quota.",
      );
    return unavailable(
      "Could not read Antigravity quota. Run agy usage for details.",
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
        group.buckets.flatMap((bucket) =>
          bucket.disabled === true || bucket.remaining_fraction === undefined
            ? []
            : [
                {
                  label: `${group.name}: ${bucket.name.replace(/\s+remaining$/iu, "")}`,
                  model: group.name.replace(/\s+models$/iu, ""),
                  kind:
                    bucket.window === "5h"
                      ? ("five-hour" as const)
                      : bucket.window === "weekly"
                        ? ("weekly" as const)
                        : ("custom" as const),
                  usedPercent:
                    Math.round((1 - bucket.remaining_fraction) * 10_000) / 100,
                  resetsAt: bucket.reset_time,
                },
              ],
        ),
      ),
    },
  };
}
