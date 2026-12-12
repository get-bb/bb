import { expect, it } from "vitest";
import { defineComponent, testFactory } from "../../next.js";
import { platform, type Platform } from "../../next-system.js";
import { createFakePluginHost } from "../index.js";
it("uses existing platform routes and preserves confirmations and host targets", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "admin" });
  const { sdk } = harness;
  let surface: Platform | undefined;
  await testFactory(
    defineComponent({
      inject: { device: platform },
      apply(ctx) {
        surface = ctx.device;
        expect(ctx).not.toHaveProperty("systemSettings");
      },
    }),
  )(bb);
  if (!surface) throw new Error("missing platform");
  const { updates, cli, mobile } = surface;
  expect(sdk.calls).toHaveLength(0);
  const methods = [
    "appUpdate",
    "applyAppUpdate",
    "acknowledgeAppUpdate",
    "experimental_scheduleAppUpdate",
    "experimental_cancelScheduledAppUpdate",
    "experimental_setAppUpdateAuto",
    "experimental_cliCommand",
    "experimental_installCliCommand",
    "experimental_removeCliCommand",
    "cliSkillsStatus",
    "installCliSkills",
    "mobileAppDownloads",
    "mobileAppReleases",
    "quitStatus",
  ].map((m) => "system." + m);
  for (const name of methods) sdk.stub(name, () => ({}));
  const cancel = new AbortController();
  await updates.status({ force: true, signal: cancel.signal });
  cancel.abort();
  await expect(cli.status({ signal: cancel.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  await updates.apply({ confirmInterruptingThreads: false });
  await updates.acknowledge({ id: "update" });
  await updates.schedule();
  await updates.cancel();
  await updates.setAuto({ enabled: false });
  await cli.status();
  await cli.install();
  await cli.remove();
  const targets = { hostIds: ["h"] };
  await cli.skillsStatus(targets);
  await cli.installSkills(targets);
  mobile.downloads();
  await mobile.releases();
  await surface.quitStatus();
  expect(sdk.calls.map((c) => c.path)).toEqual(methods);
  expect(sdk.calls.map((c) => c.args)).toMatchObject([
    [{ force: true, signal: { aborted: true } }],
    [{ confirmInterruptingThreads: false }],
    [{ id: "update" }],
    [],
    [],
    [{ enabled: false }],
    [{ signal: { aborted: false } }],
    [],
    [],
    [targets],
    [targets],
    [],
    [],
    [],
  ]);
  await harness.dispose();
  await expect(updates.schedule()).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(() => mobile.downloads()).toThrow();
  expect(sdk.calls).toHaveLength(14);
});
