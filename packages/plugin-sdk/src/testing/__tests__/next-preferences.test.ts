import { it, expect } from "vitest";
import {
  testFactory,
  defineComponent,
  preferences,
  type Preferences,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("passes through typed preferences, revisions and conflicts without retrying stale writes", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "sidebar" });
  const { sdk } = harness;
  let prefs: Preferences | undefined;
  await testFactory(
    defineComponent({
      inject: { prefs: preferences },
      apply(ctx) {
        prefs = ctx.prefs;
        expect(ctx).not.toHaveProperty("settings");
      },
    }),
  )(bb);
  if (!prefs) throw new Error("missing preferences");
  const key = "sidebar.sectionOrder";
  sdk.stub("system.uiPreferences.list", async () => ({
    preferences: { [key]: { value: [], revision: 1 } },
  }));
  sdk.stub("system.uiPreferences.set", async () => {
    throw new Error("conflict");
  });
  sdk.stub("system.uiPreferences.reset", async () => ({
    key,
    revision: 3,
    value: [],
  }));
  const saved = (await prefs.list()).preferences[key];
  expect(saved?.revision).toBe(1);
  const edit = { key, value: ["project"], expectedRevision: 1 } as const;
  await expect(prefs.set({ ...edit, value: [...edit.value] })).rejects.toThrow(
    "conflict",
  );
  const result = await prefs.reset({ key });
  expect(result.revision).toBe(3);
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { signal: { aborted: false } },
    edit,
    { key },
  ]);
  await harness.dispose();
  await expect(prefs.reset({ key })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(3);
});
