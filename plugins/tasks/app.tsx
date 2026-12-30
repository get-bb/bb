import {
  Device,
  Ui,
  Composer,
  Workspace,
  Navigate,
  Shell,
  ThreadsView,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { TasksView } from "./contract.js";
import { TasksUi } from "./shared/contract.js";
import { TasksAppShell } from "./shell/app-shell.js";
import { useTasksBadge } from "./shell/badge.js";
import { TasksNavigationPanel } from "./shell/navigation-panel.js";
import { tasksRouteToSubPath } from "./shell/routes.js";
import { requestNewTask } from "./shell/new-task-requests.js";
import { TaskDirectiveCard, TaskEmbedPanel } from "./views/embed/index.js";

export default definePlugin({
  inject: [
    Device,
    Ui,
    Composer,
    Workspace,
    Navigate,
    Shell,
    ThreadsView,
    TasksUi,
  ],
  provides: [TasksView],
  apply({ navigate, provide, shell, threadsView }) {
    provide(TasksView, {
      openTask: (taskKey) =>
        navigate.toPluginPanel("tasks", {
          subPath: tasksRouteToSubPath({ kind: "task", taskKey }),
        }),
    });
    shell.navPanel.add({
      id: "tasks",
      title: "Tasks",
      icon: "ListTodo",
      path: "tasks",
      component: TasksAppShell,
      useBadge: useTasksBadge,
    });
    shell.tab.add({
      context: { kind: "nav-panel", panelId: "tasks" },
      availability: "fixed",
      id: "navigation",
      title: "Navigation",
      icon: "ListTodo",
      component: TasksNavigationPanel,
      layout: "flush",
    });
    shell.tab.add({
      context: { kind: "thread" },
      availability: "action",
      id: "task",
      title: "Task",
      icon: "ListTodo",
      component: TaskEmbedPanel,
    });
    shell.command.add({
      id: "new-task",
      title: "New task",
      defaultShortcut: { key: "c" },
      keyScope: "pluginPage",
      run: () => requestNewTask(() => navigate.toPluginPanel("tasks")),
    });
    threadsView.messageDirective.add({
      id: "task",
      component: TaskDirectiveCard,
    });
  },
});
