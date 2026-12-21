import { Context } from "cordis";
import { definePlugin, testFactory } from "@get-bb/plugin-sdk/next";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";

type Select = () => Promise<boolean | null | undefined>;
declare module "cordis" {
  interface Events {
    "local/decision": Select;
  }
}
declare module "@get-bb/plugin-sdk/next" {
  interface Events {
    "local/decision": Select;
  }
}
interface Bus {
  on(name: "local/decision", fn: Select): () => void;
  once(name: "local/decision", fn: Select): () => void;
  serial(name: "local/decision"): Promise<boolean | null | undefined>;
}

async function trace(bus: Bus) {
  const calls: string[] = [];
  const event = "local/decision";
  bus.once(event, async () => {
    calls.push("first");
    await Promise.resolve();
    detach();
    bus.on(event, async () => {
      calls.push("late");
      return true;
    });
    return null;
  });
  const detach = bus.on(event, async () => {
    calls.push("removed");
    return true;
  });
  bus.on(event, async () => {
    calls.push("wait");
    return undefined;
  });
  const unbind = bus.on(event, async () => {
    calls.push("reject");
    return false;
  });
  bus.on(event, async () => {
    calls.push("after");
    return null;
  });
  const first = await bus.serial(event);
  unbind();
  const second = await bus.serial(event);
  return { calls, first, second };
}

it("matches Cordis serial order, nullish continuation, false bail, once and withdrawal", async () => {
  const root = new Context();
  const host = createFakePluginHost();
  try {
    const reference = await trace(root);
    expect(reference).toEqual({
      calls: ["first", "wait", "reject", "wait", "after", "late"],
      first: false,
      second: true,
    });
    await testFactory(
      definePlugin({
        async apply(ctx) {
          expect(await trace(ctx)).toEqual(reference);
        },
      }),
    )(host.bb);
  } finally {
    await host.harness.dispose();
    await root.fiber.dispose();
  }
});
