import type { ComponentType, ReactNode } from "react";
import { definePlugin, Outlet } from "@get-bb/plugin/app";
import { appServices } from "./api.js";
import { TasksView } from "@get-bb/tasks-api";
import { tasksApp } from "../../../plugins/tasks/app.js";
import { TaskOutlets } from "../../../plugins/tasks/components/task-outlet.js";

function renderOutlet({
  taskId,
  slot,
}: {
  taskId: string;
  slot: keyof typeof TasksView.members;
}) {
  return <Outlet key={taskId} of={TasksView} slot={slot} props={{ taskId }} />;
}

export function v1App(Root: ComponentType<{ children?: ReactNode }>) {
  return tasksApp(function TasksFrame({ children }) {
    return (
      <Root>
        <TaskOutlets.Provider value={renderOutlet}>
          {children}
        </TaskOutlets.Provider>
      </Root>
    );
  });
}

export default definePlugin({
  ...appServices,
  apply(ctx) {
    ctx.provide(TasksView, {});
  },
});
