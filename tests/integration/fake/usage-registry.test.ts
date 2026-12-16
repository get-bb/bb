import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import { UsageSources } from "@bb/plugin-pilots/usage-api";
import registry from "../fixtures/usage-registry.js";
import entry, {
  type Fixture,
  type Source,
} from "../fixtures/usage-participant.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { buildServiceFixture } from "../helpers/service-fixture.js";
import { withHarness } from "../helpers/harness.js";
import { scaleTimeoutMs } from "../helpers/time.js";

it(
  "binds multiple installed contributors to one usage registry and targets exactly one read",
  () =>
    withHarness(async (h) => {
      const { plugins } = createNodeBbSdk({
        baseUrl: h.serverUrl,
        fetch: createIntegrationFetch(h.server.localAuthorization),
      });
      const fixture: Fixture = { readers: [], sources: new Map(), retired: [] };
      vi.stubGlobal("__bbUsageFixture", fixture);
      const root = h.server.config.dataDir;
      const install = async (id: string, owner = false, standby = false) => {
        const dir = await buildServiceFixture(
          root,
          id,
          owner ? "usage-registry" : "usage-participant",
          (owner ? registry : entry).services,
        );
        const result = await plugins.install({ source: "path:" + dir });
        if (standby) {
          expect(result.status).toBe("degraded");
          expect(result.statusDetail).toContain("Standby service provider");
        } else expect(result.status, result.statusDetail ?? id).toBe("running");
      };
      const read = () => fixture.readers.at(-1)!;
      const inventory = (label: string) => ({
        label,
        resources: [
          {
            id: "same",
            providerId: "metered",
            label,
            scope: { kind: "shared" as const },
          },
        ],
      });
      const sample = (observedAt: number) => ({
        observedAt,
        usage: {
          status: "ok" as const,
          accountEmail: null,
          planLabel: null,
          windows: [],
        },
      });
      const alphaList = vi.fn(() => inventory("Alpha"));
      const alphaGet = vi.fn(() => sample(1));
      const blueGet = vi.fn(async () => sample(2));
      const fail = vi.fn(() => {
        throw Error("source offline");
      });
      const blue: Source = {
        inventory: () => inventory("Blue"),
        measurement: blueGet,
      };
      const invalid = vi.fn(() => ({ unexpected: true }) as never);
      fixture.sources.set("meter-blue", blue);
      fixture.sources.set("meter-alpha", {
        inventory: alphaList,
        measurement: alphaGet,
      });
      fixture.sources.set("meter-down", { inventory: fail, measurement: fail });
      fixture.sources.set("meter-half", { inventory: alphaList });
      fixture.sources.set("meter-conflict", {
        inventory: alphaList,
        measurement: alphaGet,
        duplicate: true,
      });
      fixture.sources.set("meter-invalid", {
        inventory: invalid,
        measurement: invalid,
      });
      const input = { resourceId: "same", refresh: true };
      let release!: () => void;
      try {
        await install("usage-directory", true);
        await install("meter-client");
        const client = read();
        expect(await client.list()).toEqual([]);
        for (const name of fixture.sources.keys()) await install(name);
        const listing = await client.list();
        expect(listing).toEqual([
          { pluginId: "meter-alpha", status: "ready" },
          { pluginId: "meter-blue", status: "ready" },
          { pluginId: "meter-conflict", status: "duplicate" },
          { pluginId: "meter-down", status: "ready" },
          { pluginId: "meter-half", status: "incomplete" },
          { pluginId: "meter-invalid", status: "ready" },
        ]);
        expect(alphaList).not.toHaveBeenCalled();
        expect(fail).not.toHaveBeenCalled();
        await expect(client.resources("meter-down")).rejects.toThrow(
          /source offline/,
        );
        expect(fail).toHaveBeenCalledOnce();
        await expect(client.get("meter-down", input)).rejects.toThrow(
          /source offline/,
        );
        expect(fail).toHaveBeenCalledTimes(2);
        expect(blueGet).not.toHaveBeenCalled();
        expect(alphaGet).not.toHaveBeenCalled();
        await expect(client.resources("meter-conflict")).rejects.toThrow(
          /duplicate/,
        );
        await expect(client.get("meter-half", input)).rejects.toThrow(
          /incomplete/,
        );
        await expect(client.resources("meter-invalid")).rejects.toThrow(
          /Invalid service output/,
        );
        await expect(client.get("meter-invalid", input)).rejects.toThrow(
          /Invalid service output/,
        );
        expect(await client.resources("meter-alpha")).toMatchObject(
          inventory("Alpha"),
        );
        expect(alphaList).toHaveBeenCalledOnce();
        const duplicate = inventory("Alpha");
        alphaList.mockReturnValueOnce({
          ...duplicate,
          resources: [...duplicate.resources, ...duplicate.resources],
        });
        await expect(client.resources("meter-alpha")).rejects.toThrow(
          /Duplicate usage resource/,
        );
        expect(await client.resources("meter-blue")).toMatchObject(
          inventory("Blue"),
        );
        expect(await client.get("meter-blue", input)).toMatchObject(sample(2));
        expect(blueGet).toHaveBeenCalledExactlyOnceWith(input);
        expect(alphaGet).not.toHaveBeenCalled();
        await expect(
          client.get("meter-alpha", { ...input, refresh: 3 as never }),
        ).rejects.toThrow(/Invalid service input/);
        expect(alphaGet).not.toHaveBeenCalled();
        const pluginId = "meter-blue";
        blue.reject = true;
        await expect(plugins.reload({ pluginId })).rejects.toThrow(
          /Reject usage contributor/,
        );
        blue.reject = false;
        expect(await client.list()).toEqual(listing);
        expect(await client.get(pluginId, input)).toMatchObject(sample(2));
        fixture.retired.length = 0;
        blueGet.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = () => resolve(sample(3));
            }),
        );
        const pending = client.get(pluginId, input);
        const stale = expect(pending).rejects.toThrow(/no longer active/);
        const timeout = scaleTimeoutMs(5000);
        await vi.waitFor(() => expect(blueGet).toHaveBeenCalledTimes(3), {
          timeout,
        });
        const disable = plugins.disable({ pluginId });
        await vi.waitFor(() => expect(fixture.retired).toContain(pluginId), {
          timeout,
        });
        release();
        await disable;
        await stale;
        await expect(client.get(pluginId, input)).rejects.toThrow(
          /unavailable/,
        );
        expect(alphaGet).not.toHaveBeenCalled();
        expect(await client.get("meter-alpha", input)).toMatchObject(sample(1));
        await plugins.enable({ pluginId });
        expect(await client.list()).toEqual(listing);
        await install("usage-alternate", true, true);
        expect(read()).toBe(client);
        expect(await client.list()).toEqual(listing);
        await plugins.experimental_useServiceProvider({
          contractId: UsageSources.id,
          pluginId: "usage-alternate",
        });
        expect(read()).not.toBe(client);
        await expect(async () => client.list()).rejects.toThrow();
        expect(await read().list()).toEqual(listing);
        expect(await read().get(pluginId, input)).toMatchObject(sample(2));
        expect(blueGet).toHaveBeenCalledTimes(4);
        expect(alphaGet).toHaveBeenCalledOnce();
      } finally {
        release?.();
        vi.unstubAllGlobals();
      }
    }),
  scaleTimeoutMs(60000),
);
