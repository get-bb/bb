import {
  defineService,
  event,
  local,
  method,
  slot,
  state,
} from "@get-bb/plugin";
import { z } from "zod";
import {
  createTaskInputSchema,
  idSchema,
  taskChangesSchema,
  taskFilterSchema,
  taskSchema,
} from "./shared/task-schemas.js";
import { taskListTags, taskReadTags } from "./shared/tags.js";

export type { Task } from "./shared/task-schemas.js";

export const Tasks = defineService("tasks", {
  get: state({
    description: "One task, or null when it does not exist.",
    id: idSchema,
    output: taskSchema.nullable(),
    tags: ({ output }) => taskReadTags(output),
  }),
  byKey: state({
    description: "One task by its key, such as ABC-12.",
    id: z.string().trim().min(1),
    output: taskSchema.nullable(),
    tags: ({ output }) => taskReadTags(output),
  }),
  list: state({
    description: "Every task that matches the filters.",
    input: taskFilterSchema,
    output: z.array(taskSchema),
    tags: ({ input }) => taskListTags(input),
  }),
  create: method({
    input: createTaskInputSchema,
    output: taskSchema,
  }),
  update: method({
    description:
      "Change a task. Its activity names the plugin that made the change.",
    id: idSchema,
    input: taskChangesSchema,
    output: taskSchema,
  }),
  changed: event(z.object({ id: idSchema, projectId: idSchema })),
});

export const TasksView = defineService(
  "tasks/view",
  {
    detailSection: slot<{ taskId: string }>(),
    rowBadge: slot<{ taskId: string }>(),
    openTask: local<(taskKey: string) => void>(),
  },
  { on: "app" },
);
