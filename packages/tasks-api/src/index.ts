import { defineService, event, method, slot, state } from "@get-bb/plugin";
import * as v from "valibot";

const identifier = v.pipe(v.string(), v.regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/));
export const taskId = identifier;
export const projectId = identifier;
export const taskKey = v.pipe(
  v.string(),
  v.regex(/^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]*$/),
);
export const taskStatus = v.picklist([
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
]);
export const taskPriority = v.picklist([
  "urgent",
  "high",
  "medium",
  "low",
  "none",
]);

export const taskSummary = v.object({
  id: taskId,
  projectId,
  key: taskKey,
  title: v.string(),
  status: taskStatus,
  priority: taskPriority,
  parentTaskId: v.nullable(taskId),
});
const projectSummary = v.object({
  id: projectId,
  name: v.string(),
  prefix: v.pipe(v.string(), v.regex(/^[A-Z][A-Z0-9]{0,9}$/)),
});
const cursor = v.pipe(v.string(), v.nonEmpty());
const filters = v.strictObject({
  statuses: v.optional(v.pipe(v.array(taskStatus), v.maxLength(6))),
  priorities: v.optional(v.pipe(v.array(taskPriority), v.maxLength(5))),
  search: v.optional(v.string()),
  sort: v.optional(v.picklist(["manual", "priority", "due"])),
  parentTaskId: v.optional(v.nullable(taskId)),
  limit: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500)),
  ),
  cursor: v.optional(cursor),
});
const page = v.strictObject({
  tasks: v.array(taskSummary),
  nextCursor: v.nullable(cursor),
});
const change = v.variant("kind", [
  v.strictObject({
    id: taskId,
    projectId,
    kind: v.picklist(["created", "updated", "deleted"]),
  }),
  v.strictObject({
    id: taskId,
    projectId,
    kind: v.literal("moved"),
    previousProjectId: projectId,
  }),
]);

export type TaskSummary = v.InferOutput<typeof taskSummary>;
export type ProjectSummary = v.InferOutput<typeof projectSummary>;
export type TaskFilters = v.InferInput<typeof filters>;
export type TaskPage = v.InferOutput<typeof page>;
export type TaskChange = v.InferOutput<typeof change>;

export const Tasks = defineService("tasks", {
  get: state({ user: true, id: taskId, output: v.nullable(taskSummary) }),
  getByKey: method({
    user: true,
    id: taskKey,
    output: v.nullable(taskSummary),
  }),
  list: state({ user: true, id: projectId, input: filters, output: page }),
  projects: state({ user: true, output: v.array(projectSummary) }),
  openCount: state({
    user: true,
    output: v.pipe(v.number(), v.integer(), v.minValue(0)),
  }),
  changed: event(change),
});

export interface TaskOutletProps {
  taskId: string;
}
export const TasksView = defineService(
  "tasks/view",
  {
    detailSection: slot<TaskOutletProps>(),
    rowBadge: slot<TaskOutletProps>(),
  },
  { on: "app" },
);
