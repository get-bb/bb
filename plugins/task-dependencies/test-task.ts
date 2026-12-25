import type { Task } from "bb-plugin-tasks/contract";

export const makeTask = (number: number): Task => ({
  id: `01HZZZZZZZZZZZZZZZZZZZZZT${number}`,
  projectId: "01HZZZZZZZZZZZZZZZZZZZZZP1",
  number,
  key: `ABC-${number}`,
  title: `Task ${number}`,
  description: "",
  status: "todo",
  priority: "none",
  dueDate: null,
  parentTaskId: null,
  position: number,
  createdAt: "2026-07-15T00:00:00.000Z",
  updatedAt: "2026-07-15T00:00:00.000Z",
  labelIds: [],
});
