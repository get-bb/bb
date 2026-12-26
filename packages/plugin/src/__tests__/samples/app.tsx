import { Shell } from "../../index.js";
import { definePlugin, Outlet, useObserve, useService } from "../../app.js";
import { Links, Tasks, TasksView } from "./tasks-api.js";

function TasksPage() {
  return (
    <Outlet of={TasksView} slot="detailSection" props={{ taskId: "ABC-1" }} />
  );
}
function useOpenCount() {
  const count = useObserve(useService(Tasks).openCount());
  return count.status === "ready"
    ? { count: count.data, label: "open tasks" }
    : null;
}
export const tasks = definePlugin({
  inject: [Shell, Tasks],
  provides: [TasksView],
  apply(ctx) {
    ctx.shell.navPanel.add({
      id: "tasks",
      title: "Tasks",
      icon: "ListTodo",
      path: "tasks",
      component: TasksPage,
      useBadge: useOpenCount,
    });
  },
});

function Blockers({ taskId }: { taskId: string }) {
  const blockers = useObserve(useService(Links).blockers(taskId));
  if (blockers.status !== "ready" || blockers.data.length === 0) return null;
  return <p>Blocked by {blockers.data.join(", ")}</p>;
}
export const dependencies = definePlugin({
  inject: [TasksView, Links],
  apply(ctx) {
    ctx.tasksView.detailSection.add({ id: "blockers", component: Blockers });
    ctx.tasksView.detailSection.add({
      id: "wrong",
      // @ts-expect-error the component must accept the slot's props
      component: ({ id }: { id: number }) => <p>{id}</p>,
    });
  },
});
export const wrong = (
  // @ts-expect-error the slot's props are checked
  <Outlet of={TasksView} slot="rowBadge" props={{ id: "x" }} />
);
