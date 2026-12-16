import { definePlugin } from "@get-bb/plugin/server";
import { UsageSources } from "@bb/plugin-pilots/usage-api";
import type { ServiceClient, Listeners } from "@get-bb/plugin";

export type Reader = ServiceClient<typeof UsageSources>;
type Hooks = Listeners<typeof UsageSources>;
export type Source = {
  inventory: Hooks["usage/sources/inventory"];
  measurement?: Hooks["usage/sources/measurement"];
  duplicate?: boolean;
  reject?: boolean;
};
export type Fixture = {
  retired: string[];
  sources: Map<string, Source>;
  readers: Reader[];
};
export default definePlugin({
  inject: [UsageSources],
  apply(ctx) {
    const fixture = Reflect.get(globalThis, "__bbUsageFixture") as Fixture;
    ctx.signal.addEventListener(
      "abort",
      () => fixture.retired.push(ctx.pluginId),
      { once: true },
    );
    const source = fixture.sources.get(ctx.pluginId);
    if (!source) {
      ctx.effect(() => {
        fixture.readers.push(ctx.usageSources);
      });
      return;
    }
    ctx.on("usage/sources/inventory", source.inventory);
    if (source.duplicate) ctx.on("usage/sources/inventory", source.inventory);
    if (source.measurement)
      ctx.on("usage/sources/measurement", source.measurement);
    if (source.reject) throw Error("Reject usage contributor");
  },
});
