import type { ComponentType, ReactNode } from "react";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { TasksAppShell } from "./shell/app-shell.js";
import { useTasksBadge } from "./shell/badge.js";
import { TasksNavigationPanel } from "./shell/navigation-panel.js";
import { requestNewTask } from "./shell/new-task-requests.js";
import { TaskDirectiveCard, TaskEmbedPanel } from "./views/embed/index.js";

export function tasksApp(Frame?: ComponentType<{ children: ReactNode }>) {
  const Page = Frame
    ? function Page(props: Parameters<typeof TasksAppShell>[0]) {
        return (
          <Frame>
            <TasksAppShell {...props} />
          </Frame>
        );
      }
    : TasksAppShell;
  return definePluginApp((app) => {
    app.slots.navPanel({
      id: "tasks",
      title: "Tasks",
      icon: "ListTodo",
      path: "tasks",
      component: Page,
      experimental_useBadge: useTasksBadge,
    });
    app.slots.experimental_tab({
      context: { kind: "nav-panel", panelId: "tasks" },
      availability: "fixed",
      id: "navigation",
      title: "Navigation",
      icon: "ListTodo",
      component: TasksNavigationPanel,
      layout: "flush",
    });
    app.slots.experimental_tab({
      context: { kind: "thread" },
      availability: "action",
      id: "task",
      title: "Task",
      icon: "ListTodo",
      component: TaskEmbedPanel,
    });
    app.slots.messageDirective({ id: "task", component: TaskDirectiveCard });
    app.commands.register({
      id: "new-task",
      title: "New task",
      defaultShortcut: { key: "c" },
      experimental_keyScope: "pluginPage",
      run: requestNewTask,
    });
  });
}
export default tasksApp();
