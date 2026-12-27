import { Cli, Storage } from "@get-bb/plugin";
import {
  CliError,
  cliCommand,
  defineCli,
  definePlugin,
} from "@get-bb/plugin/server";
import { Tasks, type Task } from "bb-plugin-tasks/contract";
import { TaskDependencies, type LinkedTask } from "./contract.js";
import { createLinks } from "./links.js";

const CLOSED = new Set(["done", "canceled"]);
const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;
const linked = ({ id, key, title, status }: Task): LinkedTask => ({
  id,
  key,
  title,
  status,
});

export default definePlugin({
  inject: [Cli, Storage, Tasks],
  provides: [TaskDependencies],
  apply(ctx) {
    const links = createLinks(ctx.storage.sqlite());
    const existing = async (ids: readonly string[]) =>
      (await Promise.all(ids.map((id) => ctx.tasks.get(id)))).filter(
        (task) => task !== null,
      );

    async function read(taskId: string) {
      const [blockedBy, blocks] = await Promise.all([
        existing(links.blockersOf(taskId)),
        existing(links.blockedBy(taskId)),
      ]);
      return { blockedBy: blockedBy.map(linked), blocks: blocks.map(linked) };
    }
    async function blocked() {
      const all = links.all();
      const blockers = new Map(
        (await existing([...new Set(all.map((link) => link.blockerId))]))
          .filter((task) => !CLOSED.has(task.status))
          .map((task) => [task.id, task.key]),
      );
      const result: Record<string, string[]> = {};
      for (const { taskId, blockerId } of all) {
        const key = blockers.get(blockerId);
        if (key !== undefined) (result[taskId] ??= []).push(key);
      }
      return result;
    }
    function refresh(ids: readonly string[]) {
      for (const id of new Set(ids)) provided.refresh("links", id);
      provided.refresh("blocked");
    }
    async function add(taskId: string, blockerId: string) {
      if (taskId === blockerId) throw new Error("A task cannot block itself");
      if ((await existing([taskId, blockerId])).length < 2)
        throw new Error("Both tasks must exist");
      if (links.dependsOn(blockerId, taskId))
        throw new Error("These tasks would block each other");
      links.add(taskId, blockerId);
      refresh([taskId, blockerId]);
      return null;
    }
    function remove(taskId: string, blockerId: string) {
      links.remove(taskId, blockerId);
      refresh([taskId, blockerId]);
      return null;
    }

    const provided = ctx.provide(TaskDependencies, {
      links: read,
      blocked,
      add: (taskId, { blockerId }) => add(taskId, blockerId),
      remove: (taskId, { blockerId }) => remove(taskId, blockerId),
    });

    ctx.on("tasks/changed", async ({ id }) => {
      const related = [...links.blockersOf(id), ...links.blockedBy(id)];
      if (related.length === 0) return;
      if ((await ctx.tasks.get(id)) === null) links.forget(id);
      refresh([id, ...related]);
    });

    async function byKey(key: string) {
      const task = await ctx.tasks.byKey(key);
      if (task === null)
        throw new CliError(`Task not found: ${key}`, { code: "not_found" });
      return task;
    }
    async function report(task: Task, json: boolean) {
      const state = await read(task.id);
      const list = (tasks: readonly LinkedTask[]) =>
        tasks.map(({ key, title }) => `  ${key}  ${title}`).join("\n") ||
        "  none";
      return {
        exitCode: 0,
        stdout: json
          ? JSON.stringify({ task: task.key, ...state })
          : `${task.key} is blocked by:\n${list(state.blockedBy)}\n${task.key} blocks:\n${list(state.blocks)}`,
      };
    }
    const positionals = [
      {
        name: "task-key",
        description: "The task that is blocked",
        required: true,
      },
      {
        name: "blocker-key",
        description: "The task that has to finish first",
        required: true,
      },
    ] as const;
    ctx.cli.register(
      defineCli({
        name: "task-dependencies",
        summary: "Say which tasks block which",
        commands: {
          show: cliCommand({
            summary: "Show what blocks a task and what it blocks",
            positionals: [
              {
                name: "task-key",
                description: "A task key, such as ABC-12",
                required: true,
              },
            ],
            options: { json: JSON_OPTION },
            run: async ({ positionals, options }) =>
              report(await byKey(positionals["task-key"]), options.json),
          }),
          add: cliCommand({
            summary: "Mark a task as blocked by another task",
            positionals,
            options: { json: JSON_OPTION },
            async run({ positionals, options }) {
              const task = await byKey(positionals["task-key"]);
              const blocker = await byKey(positionals["blocker-key"]);
              await add(task.id, blocker.id);
              return report(task, options.json);
            },
          }),
          remove: cliCommand({
            summary: "Remove a blocker from a task",
            positionals,
            options: { json: JSON_OPTION },
            async run({ positionals, options }) {
              const task = await byKey(positionals["task-key"]);
              const blocker = await byKey(positionals["blocker-key"]);
              remove(task.id, blocker.id);
              return report(task, options.json);
            },
          }),
        },
      }),
    );
  },
});
