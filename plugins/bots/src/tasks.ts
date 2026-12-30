import { z } from "zod";

const timestamp = z.int().positive().max(8640000000000000);
const spec = z.strictObject({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(2000),
  code: z.string().trim().min(1).max(16384),
  at: timestamp.optional(),
  everyMinutes: z.int().min(5).max(525600).optional(),
});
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
  code: spec.shape.code,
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
  state: programState,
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
export function publicTask({ state: _, run, ...item }: StoredTask): Task {
  return { ...item, run: run ? { startedAt: run.startedAt } : null };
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
