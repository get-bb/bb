import { z } from "zod";
import { TASK_SORTS } from "./pagination.js";

export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const;

export const TASK_PRIORITIES = [
  "urgent",
  "high",
  "medium",
  "low",
  "none",
] as const;

export const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const idSchema = z.string().regex(ULID_PATTERN, "must be a ULID");
export const nonBlankStringSchema = z
  .string()
  .trim()
  .min(1, "must not be blank");

const dueDateSchema = z
  .string()
  .regex(ISO_DATE_PATTERN)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return (
      !Number.isNaN(parsed.valueOf()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  }, "must be a valid calendar date in YYYY-MM-DD format");

export const taskStatusSchema = z.enum(TASK_STATUSES);
const taskPrioritySchema = z.enum(TASK_PRIORITIES);
const taskSortSchema = z.enum(TASK_SORTS);

export const taskSchema = z
  .object({
    id: idSchema,
    projectId: idSchema,
    number: z.number().int().positive(),
    key: z.string(),
    title: z.string(),
    description: z.string(),
    status: taskStatusSchema,
    priority: taskPrioritySchema,
    dueDate: dueDateSchema.nullable(),
    parentTaskId: idSchema.nullable(),
    position: z.number(),
    createdAt: z.string(),
    updatedAt: z.string(),
    labelIds: z.array(idSchema),
  })
  .strict();

const taskLabelsSchema = z
  .array(idSchema)
  .max(100)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    "must not contain duplicates",
  );

export const taskChangeFields = z
  .object({
    title: nonBlankStringSchema.optional(),
    description: z.string().optional(),
    status: taskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    dueDate: dueDateSchema.nullable().optional(),
    parentTaskId: idSchema.nullable().optional(),
    labelIds: taskLabelsSchema.optional(),
  })
  .strict();

type TaskChanges = z.infer<typeof taskChangeFields>;
const TASK_CHANGE_KEYS = Object.keys(taskChangeFields.shape) as Array<
  keyof TaskChanges
>;

export const changesSomething = (input: TaskChanges) =>
  TASK_CHANGE_KEYS.some((key) => input[key] !== undefined);

export const NOTHING_CHANGED = {
  message: "at least one task field must be updated",
};

export const taskChangesSchema = taskChangeFields.refine(
  changesSomething,
  NOTHING_CHANGED,
);

export const taskFilterSchema = z
  .object({
    projectId: idSchema.optional(),
    statuses: z.array(taskStatusSchema).optional(),
    priorities: z.array(taskPrioritySchema).optional(),
    labelIds: z.array(idSchema).optional(),
    activeOnly: z.boolean().default(false),
    parentTaskId: idSchema.nullable().optional(),
    search: z.string().optional(),
    sort: taskSortSchema.default("manual"),
  })
  .strict();

export const createTaskInputSchema = z
  .object({
    projectId: idSchema,
    title: nonBlankStringSchema,
    description: z.string().default(""),
    status: taskStatusSchema.default("backlog"),
    priority: taskPrioritySchema.default("none"),
    dueDate: dueDateSchema.nullable().default(null),
    parentTaskId: idSchema.nullable().default(null),
    labelIds: taskLabelsSchema.default([]),
  })
  .strict();

export type Task = z.infer<typeof taskSchema>;
