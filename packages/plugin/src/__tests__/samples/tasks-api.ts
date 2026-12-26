import { z } from "zod";
import { defineService, event, method, slot, state } from "../../index.js";

export const Task = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  done: z.boolean(),
});
export const NewTask = Task.pick({ projectId: true, title: true });

export const Tasks = defineService("tasks", {
  get: state({ id: z.string(), output: Task.nullable() }),
  openCount: state({ output: z.number() }),
  create: method({ input: NewTask, output: Task }),
  changed: event(z.object({ id: z.string() })),
});
export const TasksView = defineService(
  "tasks/view",
  {
    detailSection: slot<{ taskId: string }>(),
    rowBadge: slot<{ taskId: string }>(),
  },
  { on: "app" },
);
export const Awake = defineService(
  "keep-awake/machine",
  {
    setEnabled: method({
      input: z.object({ enabled: z.boolean() }),
      output: z.object({ supported: z.boolean() }),
    }),
    changed: event(z.object({ enabled: z.boolean() })),
  },
  { on: "host" },
);
export const Links = defineService("task-dependencies", {
  blockers: state({ id: z.string(), output: z.array(z.string()) }),
});
