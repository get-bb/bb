import { describe, expect, it } from "vitest";
import { getExperiments } from "@bb/db";
import {
  defaultAppSettings,
  defaultExperiments,
  earlyAdopterExperiments,
  graduatedExperiments,
  reportedExperimentsSchema,
} from "@bb/domain";
import { systemConfigResponseSchema } from "@bb/server-contract";
import { readJson } from "../helpers/json.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";

function putExperiments(harness: TestAppHarness, body: object) {
  return harness.app.request("/api/v1/settings/experiments", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function putGeneralSettings(harness: TestAppHarness, body: object) {
  return harness.app.request("/api/v1/settings/general", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function configExperiments(harness: TestAppHarness) {
  const response = await harness.app.request("/api/v1/system/config");
  const { mcpGateway, reasoningSlider, ...experiments } =
    systemConfigResponseSchema.parse(await readJson(response)).experiments;
  expect({ mcpGateway, reasoningSlider }).toEqual(graduatedExperiments);
  return experiments;
}

describe("experiments settings", () => {
  it("persists every experiment a PUT sets and serves it in /system/config", async () => {
    await withTestHarness(async (harness) => {
      const allOn = Object.fromEntries(
        Object.keys(defaultExperiments).map((key) => [key, true]),
      );
      const put = await putExperiments(harness, allOn);
      expect(put.status).toBe(200);
      expect(reportedExperimentsSchema.parse(await readJson(put))).toEqual({
        ...allOn,
        ...graduatedExperiments,
      });
      expect(getExperiments(harness.db)).toEqual(allOn);
      expect(await configExperiments(harness)).toEqual(allOn);
    });
  });

  it("changes only the experiments a PUT names", async () => {
    await withTestHarness(async (harness) => {
      await putExperiments(harness, { serverMove: true });
      const put = await putExperiments(harness, { serverRoutes: true });
      expect(put.status).toBe(200);
      expect(reportedExperimentsSchema.parse(await readJson(put))).toEqual({
        ...defaultExperiments,
        ...graduatedExperiments,
        serverMove: true,
        serverRoutes: true,
      });
      expect(
        harness.db.$client
          .prepare<[], { key: string }>(
            "SELECT key FROM system_experiments ORDER BY key",
          )
          .all()
          .map((row) => row.key),
      ).toEqual(["serverMove", "serverRoutes"]);
    });
  });

  it.each([
    ["an unknown experiment", { futureExperiment: true }],
    ["a graduated experiment", { mcpGateway: false }],
    ["a non-boolean value", { serverMove: "yes" }],
  ])("rejects %s", async (_label, body) => {
    await withTestHarness(async (harness) => {
      const response = await putExperiments(harness, body);
      expect(response.status).toBe(400);
      expect(getExperiments(harness.db)).toEqual(defaultExperiments);
    });
  });

  it("reports a graduated experiment as on whatever an older server stored for it", async () => {
    await withTestHarness(async (harness) => {
      harness.db.$client
        .prepare(
          "INSERT INTO system_experiments (key, value, updated_at) VALUES ('mcpGateway', 0, 1)",
        )
        .run();
      expect(await configExperiments(harness)).toEqual(defaultExperiments);
    });
  });

  it("serves the early adopter defaults while the setting is on and keeps experiments the user set", async () => {
    await withTestHarness(async (harness) => {
      await putExperiments(harness, {
        compactExpiredCache: false,
        pluginUpdates: false,
      });
      expect(
        (
          await putGeneralSettings(harness, {
            ...defaultAppSettings,
            earlyAdopter: true,
          })
        ).status,
      ).toBe(200);
      expect(await configExperiments(harness)).toEqual({
        ...earlyAdopterExperiments,
        compactExpiredCache: false,
        pluginUpdates: false,
      });

      harness.db.$client.prepare("DELETE FROM system_experiments").run();
      expect(await configExperiments(harness)).toEqual(earlyAdopterExperiments);
      expect(await configExperiments(harness)).toMatchObject({
        pluginUpdates: true,
        sidebarPagination: true,
        bots: true,
        dots: true,
        grokBot: true,
      });

      const optOuts = { sidebarPagination: false, bots: false, dots: false };
      expect((await putExperiments(harness, optOuts)).status).toBe(200);
      expect(await configExperiments(harness)).toMatchObject(optOuts);
      harness.db.$client.prepare("DELETE FROM system_experiments").run();

      const { earlyAdopter: omitted, ...legacy } = defaultAppSettings;
      expect(omitted).toBe(false);
      expect((await putGeneralSettings(harness, legacy)).status).toBe(200);
      expect(await configExperiments(harness)).toEqual(earlyAdopterExperiments);

      await putGeneralSettings(harness, {
        ...defaultAppSettings,
        earlyAdopter: false,
      });
      expect(await configExperiments(harness)).toEqual(defaultExperiments);
      expect(await configExperiments(harness)).toMatchObject({
        sidebarPagination: false,
        bots: false,
        dots: false,
      });
      expect(
        (await putExperiments(harness, { sidebarPagination: true })).status,
      ).toBe(200);
      expect((await configExperiments(harness)).sidebarPagination).toBe(true);
    });
  });
});
