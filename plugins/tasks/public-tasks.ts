import type { Implementation } from "@get-bb/plugin";
import type { registerHandlers } from "./api";
import type { Tasks } from "./contract";
import type { TaskMutationResult } from "./shared/contract";

function taskOf(result: TaskMutationResult) {
  if (!result.ok) throw new Error(result.error.message);
  return result.task;
}

export function publicTasks(
  handlers: ReturnType<typeof registerHandlers>,
): Omit<Implementation<typeof Tasks>, "canEdit"> {
  return {
    get: (taskId) => handlers.getTask({ taskId }).task,
    byKey: (taskKey) => handlers.getTaskByKey({ taskKey }).task,
    list: (filter) => handlers.listAllTasks(filter).tasks,
    projects: () =>
      handlers
        .listProjects({})
        .projects.map(({ id, name, prefix, color, linkedBbProjectId }) => ({
          id,
          name,
          prefix,
          color,
          linkedBbProjectId,
        })),
    labels: (projectId) =>
      handlers
        .listLabels({ projectId })
        .labels.map(({ id, name, color }) => ({ id, name, color })),
    create: (task) => taskOf(handlers.createTask(task)),
    update: (taskId, changes, { plugin }) =>
      taskOf(
        handlers.updateTask({
          ...changes,
          taskId,
          authorName: plugin === "bb" ? "You" : plugin,
        }),
      ),
  };
}
