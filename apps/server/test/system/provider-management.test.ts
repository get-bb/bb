import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { appSettingsUpdateSchema, defaultAppSettings } from "@bb/domain";
import { getDisabledProviderIds } from "@bb/db";
import { systemProviderCatalogEntrySchema } from "@bb/server-contract";
import { requireBridgeLaunchForProviderId } from "../../src/services/system/provider-bridge-launch.js";
import { listSystemProviderInfos } from "../../src/services/system/execution-options.js";
import { resolveCreateThreadExecutionDefaults } from "../../src/services/threads/thread-default-policy.js";
import { ProviderDirectory } from "@get-bb/plugin/providers";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { readJson } from "../helpers/json.js";

async function readCatalog(response: Response) {
  expect(response.status).toBe(200);
  return systemProviderCatalogEntrySchema
    .array()
    .parse(await readJson(response));
}

function setProviderEnabled(
  harness: TestAppHarness,
  id: string,
  enabled: boolean,
) {
  return harness.app.request(`/api/v1/system/providers/${id}/enabled`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
}

async function visibleProviderIds(harness: TestAppHarness) {
  return (await listSystemProviderInfos(harness.deps)).map(
    (provider) => provider.id,
  );
}

it("keeps the installed catalog read-only while V1 can also enable a disabled plugin", async () => {
  const server = await startTestServer({ seedFirstPartyProviders: false });
  try {
    await server.pluginService.install("builtin:provider-acp", {
      kind: "root",
    });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const target = "acp-grok";
    const sibling = "acp-opencode";
    const { client: read } = await installServiceReader(
      server,
      "catalog-reader",
      ProviderDirectory,
      (c) => c.catalog(),
    );
    expect(read).not.toHaveProperty("setEnabled");
    const legacy = server.pluginService.getApi("catalog-reader")!.sdk.providers;
    expect(await read.catalog()).toEqual(await legacy.catalog());
    const off = await legacy.setEnabled({ providerId: target, enabled: false });
    expect(off).toEqual(await read.catalog());
    expect(off.find((p) => p.id === target)).toMatchObject({
      enabled: false,
      pluginEnabled: true,
    });
    expect((await read.list()).map((p) => p.id)).not.toContain(target);
    expect(() => requireBridgeLaunchForProviderId(server.deps, target)).toThrow(
      /disabled/,
    );
    await legacy.setEnabled({ providerId: sibling, enabled: false });
    await server.pluginService.setEnabled("provider-acp", false);
    expect((await read.catalog()).find((p) => p.id === target)).toMatchObject({
      pluginEnabled: false,
    });
    const on = await legacy.setEnabled({ providerId: target, enabled: true });
    expect(on).toEqual(await read.catalog());
    expect(on.find((p) => p.id === target)).toMatchObject({
      enabled: true,
      pluginEnabled: true,
    });
    expect(on.find((p) => p.id === sibling)).toMatchObject({
      enabled: false,
      pluginEnabled: true,
    });
    expect(getDisabledProviderIds(server.db)).toEqual([sibling]);
    expect((await read.list()).map((p) => p.id)).toContain(target);
    await server.pluginService.setEnabled("catalog-reader", false);
    expect(() => read.catalog()).toThrow();
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("provider management", () => {
  it("lists every registered provider's info in picker order, including providers no host has installed", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await harness.pluginService.install("builtin:provider-acp", {
          kind: "root",
        });
        const order = ["acp-opencode", "acp-grok"];
        const saved = await harness.app.request("/api/v1/settings/general", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...defaultAppSettings, providerOrder: order }),
        });
        expect(saved.status).toBe(200);
        expect(await visibleProviderIds(harness)).not.toContain("acp-opencode");
        expect(await visibleProviderIds(harness)).toContain("acp-grok");

        const catalog = await readCatalog(
          await harness.app.request("/api/v1/system/providers/catalog"),
        );
        const registered = harness.deps.providerRegistry
          .list()
          .map((entry) => entry.info.id);
        expect(registered.slice(0, 2)).toEqual(order);
        expect(
          catalog.flatMap((entry) =>
            entry.info === null ? [] : [entry.info.id],
          ),
        ).toEqual(registered);
        expect(
          catalog.find((entry) => entry.id === "acp-grok")?.info,
        ).toMatchObject({ id: "acp-grok", displayName: "Grok Build" });
      },
    );
  });

  it("keeps a disabled provider discoverable, blocks launches, and preserves its siblings across plugin disable and enable", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await harness.pluginService.install("builtin:provider-acp", {
          kind: "root",
        });
        const disabled = await readCatalog(
          await setProviderEnabled(harness, "acp-grok", false),
        );
        expect(
          disabled.find((provider) => provider.id === "acp-grok")?.enabled,
        ).toBe(false);
        expect(getDisabledProviderIds(harness.db)).toEqual(["acp-grok"]);
        expect(await visibleProviderIds(harness)).not.toContain("acp-grok");
        expect(() =>
          requireBridgeLaunchForProviderId(harness.deps, "acp-grok"),
        ).toThrow('Provider "acp-grok" is disabled');
        expect(() =>
          resolveCreateThreadExecutionDefaults(harness.deps.providerRegistry, {
            requestedProviderId: "acp-grok",
            storedDefaults: null,
          }),
        ).toThrow('Provider "acp-grok" is disabled');

        await readCatalog(
          await setProviderEnabled(harness, "acp-opencode", false),
        );
        await harness.pluginService.setEnabled("provider-acp", false);
        const catalog = await readCatalog(
          await harness.app.request("/api/v1/system/providers/catalog"),
        );
        expect(
          catalog.find((provider) => provider.id === "acp-opencode"),
        ).toMatchObject({ enabled: false, pluginEnabled: false });
        const enabled = await readCatalog(
          await setProviderEnabled(harness, "acp-grok", true),
        );
        expect(
          enabled.find((provider) => provider.id === "acp-grok"),
        ).toMatchObject({ enabled: true, pluginEnabled: true });
        expect(
          enabled.find((provider) => provider.id === "acp-opencode")?.enabled,
        ).toBe(false);
        expect(await visibleProviderIds(harness)).toContain("acp-grok");
      },
    );
  });

  it("restores automatic discovery when a disabled installed-only provider is enabled again", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await harness.pluginService.install("builtin:provider-acp", {
          kind: "root",
        });
        await readCatalog(
          await setProviderEnabled(harness, "acp-opencode", false),
        );
        await readCatalog(
          await setProviderEnabled(harness, "acp-opencode", true),
        );
        expect(getDisabledProviderIds(harness.db)).toEqual([]);
        expect(await visibleProviderIds(harness)).not.toContain("acp-opencode");
      },
    );
  });

  it("falls back to the next enabled provider when a project's last-used provider is disabled", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await harness.pluginService.install("builtin:provider-acp", {
          kind: "root",
        });
        await readCatalog(
          await setProviderEnabled(harness, "acp-opencode", false),
        );
        const resolved = resolveCreateThreadExecutionDefaults(
          harness.deps.providerRegistry,
          {
            requestedProviderId: undefined,
            storedDefaults: {
              providerId: "acp-opencode",
              model: "default",
              serviceTier: "default",
              reasoningLevel: "medium",
              permissionMode: "auto",
            },
          },
        );
        expect(resolved.providerId).not.toBe("acp-opencode");
      },
    );
  });

  it("forgets a plugin's disabled providers when the plugin is uninstalled", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await harness.pluginService.install("builtin:provider-acp", {
          kind: "root",
        });
        await readCatalog(
          await setProviderEnabled(harness, "acp-opencode", false),
        );
        await harness.pluginService.setEnabled("provider-acp", false);
        expect(await harness.pluginService.remove("provider-acp")).toBe(true);
        expect(getDisabledProviderIds(harness.db)).toEqual([]);
      },
    );
  });

  it("discovers Claude while its plugin is off and keeps a disable through stale general settings writes", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        await harness.pluginService.install("builtin:provider-claude-code", {
          kind: "root",
        });
        const config = await harness.app.request("/api/v1/system/config");
        const staleSettings = z
          .object({ generalSettings: appSettingsUpdateSchema })
          .parse(await readJson(config)).generalSettings;
        await harness.pluginService.setEnabled("provider-claude-code", false);
        const catalog = await readCatalog(
          await harness.app.request("/api/v1/system/providers/catalog"),
        );
        expect(
          catalog.find((provider) => provider.id === "claude-code"),
        ).toMatchObject({ displayName: "Claude Code", pluginEnabled: false });
        await readCatalog(
          await setProviderEnabled(harness, "claude-code", false),
        );
        const putGeneralSettings = (body: object) =>
          harness.app.request("/api/v1/settings/general", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
        expect((await putGeneralSettings(staleSettings)).status).toBe(200);
        expect(
          (
            await putGeneralSettings({
              ...staleSettings,
              disabledProviderIds: [],
            })
          ).status,
        ).toBe(400);
        expect(getDisabledProviderIds(harness.db)).toEqual(["claude-code"]);
      },
    );
  });
});
