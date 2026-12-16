import { definePlugin } from "@get-bb/plugin/server";
import type { Provider } from "@get-bb/plugin";
import { UsageSources } from "./api.js";
import { withinDeadline } from "../retry/deadline.js";

function group<T extends { readonly pluginId: string }>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const values = groups.get(row.pluginId);
    if (values) values.push(row);
    else groups.set(row.pluginId, [row]);
  }
  return groups;
}
function entries(owner: Provider<typeof UsageSources>) {
  const lists = group(owner.listeners("inventory"));
  const reads = group(owner.listeners("measurement"));
  const sources = new Set([...lists.keys(), ...reads.keys()]);
  return [...sources].sort().map((pluginId) => {
    const inventories = lists.get(pluginId) ?? [];
    const measurements = reads.get(pluginId) ?? [];
    if (inventories.length > 1 || measurements.length > 1)
      return { pluginId, status: "duplicate" as const };
    const [resources] = inventories;
    const [get] = measurements;
    if (!resources || !get) return { pluginId, status: "incomplete" as const };
    return { pluginId, status: "ready" as const, resources, get };
  });
}
function source(owner: Provider<typeof UsageSources>, pluginId: string) {
  const row = entries(owner).find((item) => item.pluginId === pluginId);
  if (row?.status !== "ready")
    throw Error(
      "Usage source " + pluginId + " is " + (row?.status ?? "unavailable"),
    );
  return row;
}
export default definePlugin({
  provides: [UsageSources],
  apply(ctx) {
    const deadline = (caller: AbortSignal) =>
      AbortSignal.any([ctx.signal, caller, AbortSignal.timeout(45000)]);
    const owner: Provider<typeof UsageSources> = ctx.provide(UsageSources, {
      async list() {
        return entries(owner).map(({ pluginId, status }) => ({
          pluginId,
          status,
        }));
      },
      async resources(pluginId) {
        const selected = source(owner, pluginId);
        const result = await withinDeadline(deadline(this.signal), () =>
          selected.resources({}),
        );
        const ids = result.resources.map((row) => row.id);
        if (new Set(ids).size !== ids.length)
          throw Error("Duplicate usage resource in " + pluginId);
        return result;
      },
      async get(pluginId, input) {
        const selected = source(owner, pluginId);
        return withinDeadline(deadline(this.signal), () => selected.get(input));
      },
    });
  },
});
