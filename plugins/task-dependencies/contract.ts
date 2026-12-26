import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

const linkedTaskSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.string(),
});
export type LinkedTask = z.infer<typeof linkedTaskSchema>;
const blockerSchema = z.object({ blockerId: z.string() });

export const TaskDependencies = defineService("bb--task-dependencies", {
  links: state({
    description: "The tasks that block a task, and the tasks that it blocks.",
    id: z.string(),
    output: z.object({
      blockedBy: z.array(linkedTaskSchema),
      blocks: z.array(linkedTaskSchema),
    }),
  }),
  blocked: state({
    description:
      "Every task with an open blocker, by task id, with the keys of its blockers.",
    output: z.record(z.string(), z.array(z.string())),
  }),
  add: method({
    description: "Mark a task as blocked by another task.",
    id: z.string(),
    input: blockerSchema,
    output: z.null(),
  }),
  remove: method({
    id: z.string(),
    input: blockerSchema,
    output: z.null(),
  }),
});
