import { defineService, method, state } from "@get-bb/plugin";
import { taskId, taskKey, taskSummary } from "@get-bb/tasks-api";
import * as v from "valibot";

const related = {
  user: true,
  id: taskId,
  output: v.array(taskSummary),
} as const;
const blocker = v.strictObject({ blockerId: taskId });

export const Links = defineService("task-dependencies", {
  blockers: state(related),
  blocks: state(related),
  link: method({
    user: true,
    id: taskId,
    input: v.union([blocker, v.strictObject({ blockerKey: taskKey })]),
    output: v.boolean(),
  }),
  unlink: method({
    user: true,
    id: taskId,
    input: blocker,
    output: v.boolean(),
  }),
});
