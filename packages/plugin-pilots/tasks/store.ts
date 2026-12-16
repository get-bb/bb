import type { TaskChange } from "@get-bb/tasks-api";
import type { TasksApiStore } from "../../../plugins/tasks/api/index.js";
import type { Task, TasksStore } from "../../../plugins/tasks/db/index.js";

export type Change =
  | { kind: "projects" }
  | { kind: "task"; event: TaskChange; count: boolean };

function open(task: Task) {
  return task.status !== "done" && task.status !== "canceled";
}

export function watchTasks(
  store: TasksApiStore,
  committed: (changes: Change[]) => void,
): TasksApiStore {
  const { tasks } = store;
  let pending: Change[] | undefined;
  function send(changes: Change[]) {
    if (!pending) committed(changes);
    else for (const change of changes) pending.push(change);
  }
  function transaction<T>(operation: () => T): T {
    const parent = pending;
    const changes: Change[] = [];
    pending = changes;
    let result: T;
    try {
      result = store.transaction(operation);
    } finally {
      pending = parent;
    }
    if (changes.length) send(changes);
    return result;
  }
  const update = ({ id, projectId }: Task, count = false): Change => ({
    kind: "task",
    event: { id, projectId, kind: "updated" },
    count,
  });
  const deleted = (task: Task): Change => ({
    kind: "task",
    event: { id: task.id, projectId: task.projectId, kind: "deleted" },
    count: open(task),
  });
  const tracked: TasksStore = {
    ...tasks,
    createProject(input) {
      const project = tasks.createProject(input);
      send([{ kind: "projects" }]);
      return project;
    },
    updateProject(id, input) {
      const prior = tasks.getProject(id);
      const project = tasks.updateProject(id, input);
      const changes: Change[] = [];
      if (prior?.name !== project.name || prior.prefix !== project.prefix)
        changes.push({ kind: "projects" });
      if (prior?.prefix !== project.prefix) {
        for (const task of tasks.listTasks({ projectId: id }))
          changes.push(update(task));
      }
      if (changes.length) send(changes);
      return project;
    },
    deleteProject(id) {
      const removed = tasks.listTasks({ projectId: id });
      const result = tasks.deleteProject(id);
      if (result) send([{ kind: "projects" }, ...removed.map(deleted)]);
      return result;
    },
    createTask(input) {
      const task = tasks.createTask(input);
      send([
        {
          kind: "task",
          event: { id: task.id, projectId: task.projectId, kind: "created" },
          count: open(task),
        },
      ]);
      return task;
    },
    updateTask(id, input) {
      const prior = tasks.getTask(id);
      const task = tasks.updateTask(id, input);
      send([update(task, !!prior && open(prior) !== open(task))]);
      return task;
    },
    updatePosition(id, input) {
      const prior = tasks.getTask(id);
      const task = tasks.updatePosition(id, input);
      send([update(task, !!prior && open(prior) !== open(task))]);
      return task;
    },
    moveTaskToProject(id, projectId) {
      const prior = tasks.getTask(id);
      const result = tasks.moveTaskToProject(id, projectId);
      if (prior && result.moved.length) {
        for (const { task } of result.moved)
          send([
            {
              kind: "task",
              event: {
                id: task.id,
                projectId: task.projectId,
                kind: "moved",
                previousProjectId: prior.projectId,
              },
              count: false,
            },
          ]);
      }
      return result;
    },
    deleteTask(id) {
      const task = tasks.getTask(id);
      const children = task ? tasks.listSubtasks(id) : [];
      const result = tasks.deleteTask(id);
      if (result && task)
        send([deleted(task), ...children.map((child) => update(child))]);
      return result;
    },
  };
  return { ...store, transaction, tasks: tracked };
}
