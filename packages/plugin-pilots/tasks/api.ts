import { Tasks, TasksView } from "@get-bb/tasks-api";

export const serverServices = { provides: [Tasks] } as const;
export const appServices = { provides: [TasksView] } as const;
