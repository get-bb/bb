import { useState } from "react";
import { definePlugin, useObserve, useService } from "@get-bb/plugin/app";
import {
  taskKey,
  TasksView,
  type TaskOutletProps,
  type TaskSummary,
} from "@get-bb/tasks-api";
import { is } from "valibot";
import { Links } from "./api.js";

function open(task: TaskSummary) {
  return task.status !== "done" && task.status !== "canceled";
}

function RowBadge({ taskId }: TaskOutletProps) {
  const links = useService(Links);
  const result = useObserve(links.blockers(taskId));
  if (result.status !== "ready") return null;
  const active = result.data.filter(open);
  if (!active.length) return null;
  const names = active.map((item) => item.key + ": " + item.title).join(", ");
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-border px-1.5 py-0.5 text-2xs font-medium text-foreground"
      title={"Blocked by " + names}
    >
      <span className="size-1.5 rounded-full bg-amber-500" aria-hidden="true" />
      Blocked · {active.length}
    </span>
  );
}

function Related({
  task,
  remove,
  disabled,
}: {
  task: TaskSummary;
  remove?: () => void;
  disabled: boolean;
}) {
  const status = task.status.replaceAll("_", " ");
  return (
    <li className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1" title={task.title}>
        <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
          <span className="font-medium tabular-nums">{task.key}</span>
          <span>· {status}</span>
        </div>
        <div
          className={
            open(task)
              ? "truncate"
              : "truncate text-muted-foreground line-through"
          }
        >
          {task.title}
        </div>
      </div>
      {remove ? (
        <button
          type="button"
          aria-label={"Remove blocker " + task.key}
          title={"Remove blocker " + task.key}
          disabled={disabled}
          onClick={remove}
          className="shrink-0 rounded p-1 text-sm text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-50"
        >
          ×
        </button>
      ) : null}
    </li>
  );
}

function DetailSection({ taskId }: TaskOutletProps) {
  const links = useService(Links);
  const incoming = useObserve(links.blockers(taskId));
  const outgoing = useObserve(links.blocks(taskId));
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function edit(blocker?: TaskSummary) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (blocker) {
        await links.unlink(taskId, { blockerId: blocker.id });
      } else {
        const blockerKey = value.trim().toUpperCase();
        if (!is(taskKey, blockerKey)) {
          setNotice("Enter a task key like WEB-1.");
          return;
        }
        const added = await links.link(taskId, { blockerKey });
        if (added) setValue("");
        else setNotice("This blocker is already linked.");
      }
    } catch {
      setNotice(
        blocker
          ? "Could not confirm removal. Check the blocker list."
          : "Could not confirm the link. Check that the task exists and linking it wouldn’t create a cycle.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Dependencies"
      className="mt-3 w-full min-w-0 space-y-1.5 text-xs text-foreground"
    >
      <h3 className="text-2xs font-semibold text-muted-foreground">
        Blocked by
      </h3>
      {incoming.status === "ready" && incoming.data.length ? (
        <ul className="space-y-1.5">
          {incoming.data.map((task) => (
            <Related
              key={task.id}
              task={task}
              disabled={busy}
              remove={() => void edit(task)}
            />
          ))}
        </ul>
      ) : null}
      <form
        className="flex min-w-0 gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) void edit();
        }}
      >
        <input
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          placeholder="Task key"
          aria-label="Blocker task key"
          autoComplete="off"
          disabled={busy}
          required
          className="min-w-0 flex-1 rounded border border-input bg-transparent px-1.5 py-1 text-xs"
        />
        <button
          type="submit"
          disabled={!value.trim() || busy}
          className="rounded border border-border bg-secondary px-2 py-1 font-medium hover:border-input disabled:opacity-50"
        >
          Add
        </button>
      </form>
      {notice ? (
        <p role="alert" className="break-words text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {incoming.status === "error" || outgoing.status === "error" ? (
        <p role="alert">Could not load dependencies.</p>
      ) : null}
      {outgoing.status === "ready" && outgoing.data.length ? (
        <>
          <h3 className="pt-1 text-2xs font-semibold text-muted-foreground">
            Blocks
          </h3>
          <ul className="space-y-1.5">
            {outgoing.data.map((task) => (
              <Related key={task.id} task={task} disabled={busy} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export default definePlugin({
  inject: [TasksView, Links],
  apply(ctx) {
    ctx.tasksView.rowBadge.add({ id: "blocked", component: RowBadge });
    ctx.tasksView.detailSection.add({
      id: "dependencies",
      component: DetailSection,
    });
  },
});
