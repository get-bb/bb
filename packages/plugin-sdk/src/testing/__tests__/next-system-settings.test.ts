import { it, expect } from "vitest";
import { testFactory, defineComponent, system } from "../../next.js";
import { systemSettings, type SystemSettings } from "../../next-system.js";
import { createFakePluginHost } from "../index.js";
it("requires explicit settings injection and forwards whole settings, overrides and experiment patches", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "settings-owner" });
  const { sdk } = harness;
  const settings = { terminalCopyOnSelect: false, confirmDesktopQuit: true };
  sdk.stub("system.config", async () => ({ generalSettings: settings }));
  for (const method of [
    "updateGeneralSettings",
    "updateKeyboardSettings",
    "updateExperiments",
    "reloadConfig",
  ])
    sdk.stub("system." + method, async () => ({}));
  let retained: SystemSettings | undefined;
  await testFactory(
    defineComponent({
      inject: { system, edit: systemSettings },
      async apply(ctx) {
        retained = ctx.edit;
        expect(ctx).not.toHaveProperty("settings");
        expect(ctx.system).not.toHaveProperty("reload");
        expect(ctx).not.toHaveProperty("legacy");
        const { generalSettings } = await ctx.system.config();
        await ctx.edit.updateGeneral({
          ...generalSettings,
          terminalCopyOnSelect: true,
        });
        await ctx.edit.replaceKeyboard([]);
        await ctx.edit.updateExperiments({ sidebarPagination: false });
        await ctx.edit.reload();
      },
    }),
  )(bb);
  expect(sdk.callsTo("system.updateGeneralSettings")).toEqual([
    [{ ...settings, terminalCopyOnSelect: true }],
  ]);
  expect(sdk.callsTo("system.updateKeyboardSettings")).toEqual([[[]]]);
  expect(sdk.callsTo("system.updateExperiments")).toEqual([
    [{ sidebarPagination: false }],
  ]);
  expect(sdk.callsTo("system.reloadConfig")).toEqual([[]]);
  await harness.dispose();
  await expect(retained?.reload()).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(5);
});
