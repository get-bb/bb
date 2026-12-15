import { useState } from "react";
import {
  definePlugin,
  useMutation,
  useObserve,
  useService,
} from "@get-bb/plugin/app";
import { Tasks, TasksView } from "bb-plugin-tasks/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { TaskDependencies, type LinkedTask } from "./contract.js";

const NONE: Record<string, string[]> = {};

function TaskLinks({
  label,
  tasks,
  onRemove,
}: {
  label: string;
  tasks: readonly LinkedTask[];
  onRemove(task: LinkedTask): void;
}) {
  const { openTask } = useService(TasksView);
  if (tasks.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {tasks.map((task) => (
        <span
          key={task.id}
          className="flex items-center gap-0.5 rounded-md border border-border pl-2 text-xs"
        >
          <button
            type="button"
            title={task.title}
            className={`cursor-pointer tabular-nums hover:underline${task.status === "done" ? " line-through" : ""}`}
            onClick={() => openTask(task.key)}
          >
            {task.key}
          </button>
          <Button
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label={`Remove link to ${task.key}`}
            onClick={() => onRemove(task)}
          >
            <Icon name="X" className="size-3" />
          </Button>
        </span>
      ))}
    </div>
  );
}

function Dependencies({ taskId }: { taskId: string }) {
  const dependencies = useService(TaskDependencies);
  const tasks = useService(Tasks);
  const links = useObserve(dependencies.links(taskId));
  const add = useMutation(dependencies.add);
  const remove = useMutation(dependencies.remove, {
    optimistic(predict, id, { blockerId }) {
      predict(dependencies.links(id), ({ blockedBy, blocks }) => ({
        blockedBy: blockedBy.filter((task) => task.id !== blockerId),
        blocks,
      }));
    },
  });
  const [key, setKey] = useState("");
  const [missing, setMissing] = useState<string | null>(null);
  const { blockedBy, blocks } = ("data" in links ? links.data : undefined) ?? {
    blockedBy: [],
    blocks: [],
  };
  const problem =
    missing ??
    (add.error ?? remove.error)?.message ??
    (links.status === "error" ? links.error.message : null);

  async function submit() {
    const blocker = await tasks.byKey(key.trim().toUpperCase());
    if (blocker === null) {
      setMissing(`There is no task ${key.trim()}`);
      return;
    }
    await add.run(taskId, { blockerId: blocker.id });
    setKey("");
  }
  return (
    <section aria-label="Dependencies" className="mt-6 flex flex-col gap-2">
      <TaskLinks
        label="Blocked by"
        tasks={blockedBy}
        onRemove={(task) =>
          void remove.run(taskId, { blockerId: task.id }).catch(() => {})
        }
      />
      <TaskLinks
        label="Blocks"
        tasks={blocks}
        onRemove={(task) =>
          void remove.run(task.id, { blockerId: taskId }).catch(() => {})
        }
      />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setMissing(null);
          submit().catch((error: unknown) => {
            setMissing(error instanceof Error ? error.message : String(error));
          });
        }}
      >
        <Input
          aria-label="Blocked by task"
          placeholder="Blocked by… (task key)"
          className="h-7 w-48 text-xs"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </form>
      {problem !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

function BlockedBadge({ taskId }: { taskId: string }) {
  const blocked = useObserve(useService(TaskDependencies).blocked());
  const keys = (("data" in blocked ? blocked.data : undefined) ?? NONE)[taskId];
  if (keys === undefined) return null;
  return (
    <span
      title={`Blocked by ${keys.join(", ")}`}
      className="flex shrink-0 items-center gap-0.5 rounded-md border border-border px-1.5 text-2xs text-muted-foreground"
    >
      <Icon name="Lock" className="size-3" />
      Blocked
    </span>
  );
}

export default definePlugin({
  inject: [TaskDependencies, Tasks, TasksView],
  apply({ tasksView }) {
    tasksView.detailSection.add({
      id: "dependencies",
      component: Dependencies,
    });
    tasksView.rowBadge.add({ id: "blocked", component: BlockedBadge });
  },
});
