import { definePlugin } from "@get-bb/plugin/server";
import type { RefreshPath } from "@get-bb/plugin";
import { StorageKv } from "@get-bb/plugin/storage";
import { Tasks, taskId } from "@get-bb/tasks-api";
import * as v from "valibot";
import { Links } from "./api.js";

const key = "dependencies.v1";
const stored = v.array(v.strictObject({ taskId, blockerId: taskId }));
type Edge = v.InferOutput<typeof stored>[number];

function reaches(edges: Edge[], from: string, target: string) {
  const pending = [from];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of edges)
      if (edge.taskId === id) pending.push(edge.blockerId);
  }
  return false;
}

export default definePlugin({
  inject: [Tasks, StorageKv],
  provides: [Links],
  apply(ctx) {
    let pending = Promise.resolve();
    let current: Edge[] | undefined;
    function enqueue<T>(run: () => Promise<T>) {
      const job = pending.then(() => {
        ctx.signal.throwIfAborted();
        return run();
      });
      pending = job.then(
        () => {},
        () => {},
      );
      return job;
    }
    async function load() {
      if (current) return current;
      const data = await ctx.storageKv.get(key);
      return data === undefined ? [] : v.parse(stored, data);
    }
    function refresh(edges: Edge[], id?: string) {
      const paths = new Set<RefreshPath<typeof Links>>();
      for (const { taskId, blockerId } of edges) {
        if (!id || blockerId === id) paths.add(`blockers/${taskId}`);
        if (!id || taskId === id) paths.add(`blocks/${blockerId}`);
      }
      for (const path of paths) owner.refresh(path);
    }
    async function save(edges: Edge[], changed: Edge[]) {
      await ctx.storageKv.set(key, edges);
      current = edges;
      refresh(changed);
    }
    async function reconcile(changedId?: string) {
      const edges = await load();
      current = edges;
      const ids = new Set(
        edges.flatMap((edge) => [edge.taskId, edge.blockerId]),
      );
      if (changedId && !ids.has(changedId)) return;
      const missing = new Set<string>();
      for (const id of changedId ? [changedId] : ids) {
        if ((await ctx.tasks.get(id)) === null) missing.add(id);
      }
      if (!missing.size) {
        if (changedId) refresh(edges, changedId);
        return;
      }
      const kept: Edge[] = [],
        removed: Edge[] = [];
      for (const edge of edges) {
        if (missing.has(edge.taskId) || missing.has(edge.blockerId))
          removed.push(edge);
        else kept.push(edge);
      }
      await save(kept, removed);
    }
    async function related(id: string, side: keyof Edge) {
      await pending;
      const edges = await load();
      const ids = edges
        .filter((edge) => edge[side] === id)
        .map((edge) => (side === "taskId" ? edge.blockerId : edge.taskId));
      const tasks = await Promise.all(ids.map((other) => ctx.tasks.get(other)));
      return tasks.filter((task) => task !== null);
    }
    const owner = ctx.provide(Links, {
      blockers: (id) => related(id, "taskId"),
      blocks: (id) => related(id, "blockerId"),
      link(id, input) {
        return enqueue(async () => {
          const edges = await load();
          const blocker =
            "blockerId" in input
              ? await ctx.tasks.get(input.blockerId)
              : await ctx.tasks.getByKey(input.blockerKey);
          if (!blocker || !(await ctx.tasks.get(id)))
            throw Error("Both tasks must exist");
          if (
            edges.some(
              (edge) => edge.taskId === id && edge.blockerId === blocker.id,
            )
          )
            return false;
          if (reaches(edges, blocker.id, id))
            throw Error("A dependency cannot form a cycle");
          const edge = { taskId: id, blockerId: blocker.id };
          this.signal.throwIfAborted();
          await save([...edges, edge], [edge]);
          return true;
        });
      },
      unlink(id, { blockerId }) {
        return enqueue(async () => {
          const edges = await load();
          const kept = edges.filter(
            (edge) => edge.taskId !== id || edge.blockerId !== blockerId,
          );
          if (kept.length === edges.length) return false;
          this.signal.throwIfAborted();
          await save(kept, [{ taskId: id, blockerId }]);
          return true;
        });
      },
    });
    const check = (id?: string) =>
      enqueue(() => reconcile(id)).catch((error: unknown) => {
        if (!ctx.signal.aborted)
          ctx.log.warn("Could not reconcile dependencies: " + String(error));
      });
    ctx.on("tasks/changed", ({ id }) => check(id));
    ctx.effect(() => {
      void check();
    });
  },
});
