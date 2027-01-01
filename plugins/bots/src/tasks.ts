import { z } from "zod";

const timestamp = z.int().positive().max(8640000000000000);
const spec = z.strictObject({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(2000),
  code: z.string().trim().min(1).max(65536),
  at: timestamp.optional(),
  everyMinutes: z.int().min(5).max(525600).optional(),
});
export const checks = z
  .array(
    z.strictObject({
      fixtures: z.string().max(65536).optional(),
      state: z.string().max(65536).optional(),
      expect: z.enum(["silent", "wake", "complete", "final wake"]),
    }),
  )
  .min(1)
  .max(20);
export const preview = z.strictObject({ code: spec.shape.code, checks });
export const previewResult = z.array(z.string());
const key = z.strictObject({
  id: z.string().min(1).max(100),
  revision: z.int().positive(),
});
export const command = z.discriminatedUnion("action", [
  spec.extend({ action: z.literal("create") }),
  spec.extend({ ...key.shape, action: z.literal("edit") }),
  key.extend({
    action: z.enum(["pause", "resume", "run", "complete", "cancel"]),
  }),
]);
export type Command = z.infer<typeof command>;
export const programState = z
  .record(z.string(), z.json())
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 65536,
    "Task state exceeds 64 KiB of JSON.",
  );
export const decision = z.strictObject({
  message: z.string().trim().min(1).max(8000).optional(),
  complete: z.boolean(),
});
export type Decision = z.infer<typeof decision>;
export const task = key.extend({
  title: spec.shape.title,
  description: spec.shape.description,
  everyMinutes: spec.shape.everyMinutes,
  nextAt: timestamp,
  status: z.enum(["active", "paused", "blocked", "completed", "cancelled"]),
  history: z.array(
    z.strictObject({
      at: timestamp,
      text: z.string(),
      result: z.literal(true).optional(),
    }),
  ),
  run: z.strictObject({ startedAt: timestamp }).nullable(),
});
export type Task = z.infer<typeof task>;
export const storedTask = task.extend({
  by: z.string().optional(),
  code: spec.shape.code,
  state: programState,
  failing: z
    .strictObject({ since: timestamp, count: z.int().positive() })
    .optional(),
  retryAt: timestamp.optional(),
  undelivered: decision.optional(),
  run: z
    .strictObject({
      id: z.string(),
      startedAt: timestamp,
      afterSeq: z.int().nonnegative(),
      phase: z.enum(["executing", "prepared", "sending"]),
      wake: decision.optional(),
    })
    .nullable(),
});
export type StoredTask = z.infer<typeof storedTask>;
export const retrying = "Will retry: ";
function activityText(text: string) {
  if (text.startsWith(retrying)) return "Check failed. It will try again.";
  if (text.startsWith("Program stopped:"))
    return "Check failed. Ask the Bot to review this task.";
  if (text === "Program completed") return "Task completed";
  if (text === "No wake requested") return "No update needed";
  if (text === "Wake finished") return "Check completed";
  return text;
}
export function publicTask({
  code: _code,
  state: _state,
  by: _by,
  failing: _failing,
  undelivered: _undelivered,
  retryAt,
  run,
  history,
  ...item
}: StoredTask): Task {
  return {
    ...item,
    nextAt: retryAt ?? item.nextAt,
    history: history.map((entry) => ({
      ...entry,
      text: activityText(entry.text),
    })),
    run: run ? { startedAt: run.startedAt } : null,
  };
}

export function finished(t: Task) {
  return t.status === "completed" || t.status === "cancelled";
}
export function cadence(minutes?: number) {
  if (!minutes) return "Once";
  if (minutes === 1440) return "Daily";
  if (minutes === 60) return "Hourly";
  if (minutes % 1440 === 0) return "Every " + minutes / 1440 + " days";
  if (minutes % 60 === 0) return "Every " + minutes / 60 + " hours";
  return "Every " + minutes + " min";
}
