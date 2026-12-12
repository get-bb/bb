import { it, expect } from "vitest";
import { testFactory, defineComponent } from "../../next.js";
import {
  machineEnvironment,
  type MachineEnvironment,
} from "../../next-system.js";
import { createFakePluginHost } from "../index.js";
it("retains masked values on replacement and preserves server validation failures", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "environment-owner",
  });
  const { sdk } = harness;
  let env: MachineEnvironment | undefined;
  await testFactory(
    defineComponent({
      inject: { env: machineEnvironment },
      apply(ctx) {
        env = ctx.env;
        expect(ctx).not.toHaveProperty("platform");
      },
    }),
  )(bb);
  if (!env) throw new Error("missing machine environment");
  const variable = { name: "BB_TEST_COLOR", value: null, note: null };
  const snapshot = { variables: [{ ...variable, secret: true }] };
  for (const method of [
    "machineEnvironment",
    "setMachineEnvironmentVariable",
    "replaceMachineEnvironment",
  ])
    sdk.stub("system." + method, async () => snapshot);
  sdk.stub("system.deleteMachineEnvironmentVariable", async () => {
    throw new Error("refused");
  });
  expect(await env.list()).toEqual(snapshot);
  const edit = { ...variable, value: "blue" };
  expect(await env.set(edit)).toEqual(snapshot);
  await env.replace({ variables: [variable] });
  await expect(env.remove({ name: variable.name })).rejects.toThrow("refused");
  expect(sdk.calls.map((c) => c.args)).toEqual([
    [],
    [edit],
    [{ variables: [variable] }],
    [{ name: variable.name }],
  ]);
  await harness.dispose();
  await expect(env.list()).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(4);
});
