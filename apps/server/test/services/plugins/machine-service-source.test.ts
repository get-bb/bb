import {
  defineService,
  describeServices,
  method,
  type ServiceClient,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { readServiceEntry, ServiceGraph } from "@bb/plugin-runtime";
import { expect, it, vi } from "vitest";
import * as v from "valibot";
import {
  readMachineServices,
  withMachineServices,
} from "../../../src/services/plugins/machine-service-source.js";
import { serverServiceSource } from "../../../src/services/plugins/server-service-artifact.js";
import { PluginHostArtifactRegistry } from "../../../src/services/plugins/plugin-host-artifact-registry.js";
import type { PluginServiceDeps } from "../../../src/services/plugins/plugin-service-internal.js";

const Machine = defineService(
  "sample/machine",
  {
    write: method({
      id: v.picklist(["key"]),
      input: v.boolean(),
      output: v.string(),
    }),
  },
  { on: "host" },
);
const manifest = describeServices({ provides: [Machine] });
const metadata = { artifactFormatVersion: 1, serviceManifest: manifest };
const hub: PluginServiceDeps["hub"] = {
  getDaemonSessionIdForHost: () => "session",
  notifyPluginChanged() {},
  onWatchedTargets: () => () => {},
  notifyPluginSignal: () => 0,
  notifySystem() {},
};

it("does not infer offers from historical workers and validates explicit machine metadata", () => {
  expect(
    readMachineServices({ artifactFormatVersion: 1 }, "old"),
  ).toBeUndefined();
  expect(() =>
    readMachineServices(
      { ...metadata, serviceApiVersion: "services.2" },
      "owner",
    ),
  ).toThrow("Unsupported host service API");
  expect(() =>
    readMachineServices({ ...metadata, v1Owner: true }, "owner"),
  ).toThrow("v1Owner");
  expect(() =>
    readMachineServices({ serviceApiVersion: "services.1" }, "owner"),
  ).toThrow("serviceManifest");
  expect(
    readMachineServices(
      { ...metadata, serviceApiVersion: "services.1" },
      "owner",
    ),
  ).toEqual(manifest);
  const read = (id: string) =>
    readMachineServices(
      {
        ...metadata,
        serviceManifest: {
          ...manifest,
          provides: [{ ...manifest.provides[0], id }],
        },
      },
      "owner",
    );
  expect(() => read("threads/machine")).toThrow("Reserved");
  const invalid = structuredClone(manifest);
  invalid.provides[0]!.members.exited = {
    kind: "event",
    schema: { input: { type: "string" } },
  };
  expect(() =>
    readMachineServices({ ...metadata, serviceManifest: invalid }, "owner"),
  ).toThrow("exit declaration");
  invalid.provides[0]!.members.changed = invalid.provides[0]!.members.exited;
  expect(() =>
    readMachineServices({ ...metadata, serviceManifest: invalid }, "owner"),
  ).toThrow("machine methods");
  expect(() => read("signal")).toThrow("Reserved");
  expect(() =>
    readMachineServices({ ...metadata, artifactFormatVersion: 2 }, "owner"),
  ).toThrow();
});

it("waits for a missing contract, refuses a draft command, checks both boundaries and retires captured methods", async () => {
  const graph = new ServiceGraph((_id, error) => {
    throw error;
  });
  const artifacts = new PluginHostArtifactRegistry();
  const worker = readMachineServices(metadata, "owner")!;
  const callPluginHost = vi.fn(async () => "ok");
  const load = vi.fn();
  let saved: ServiceClient<typeof Machine, "server">["write"] | undefined;
  const reader = definePlugin({
    inject: [Machine],
    async apply(ctx) {
      load();
      await expect(
        ctx.sampleMachine.write("host", "key", true),
      ).rejects.toThrow("active plugin");
      saved = ctx.sampleMachine.write;
    },
  });
  await graph.install(
    serverServiceSource(
      readServiceEntry(reader.services, {
        runtime: "server",
        pluginId: "reader",
        coreNames: new Set(),
      }),
      async () => reader,
    ),
  );
  expect(graph.pending("reader")).toContain("Missing service");
  expect(load).not.toHaveBeenCalled();
  const source = await withMachineServices(
    {
      pluginId: "owner",
      manifest: describeServices({}),
      apply() {},
    },
    worker,
    artifacts,
    { callPluginHost, hub },
  );
  artifacts.set("owner", {
    generation: "one",
    digest: "test",
    path: "ignored",
    byteLength: 0,
    machineServices: worker,
  });
  await graph.install(source);
  expect(load).toHaveBeenCalledOnce();
  const write = saved!;
  await expect(write("", "key", true)).rejects.toThrow("host ID");
  await expect(write("host", "key", true, { timeoutMs: 0 })).rejects.toThrow();
  await expect(
    write("host", "key", true, { signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  await expect(
    Reflect.apply(write, null, ["host", "key", "yes"]),
  ).rejects.toThrow("Invalid service input");
  await expect(
    Reflect.apply(write, null, ["host", "key", true, { pluginId: "other" }]),
  ).rejects.toThrow();
  expect(callPluginHost).not.toHaveBeenCalled();
  expect(await write("host", "key", true)).toBe("ok");
  expect(callPluginHost).toHaveBeenCalledWith(
    expect.objectContaining({
      pluginId: "owner",
      hostId: "host",
      sessionId: "session",
      method: "service/sample/machine/write",
      input: expect.objectContaining({
        ownerId: "owner",
        pluginId: "reader",
        args: ["key", true],
      }),
    }),
  );
  callPluginHost.mockResolvedValueOnce(JSON.parse("42"));
  await expect(write("host", "key", true)).rejects.toThrow(
    "Invalid service output",
  );
  await graph.remove("owner");
  await expect(write("host", "key", true)).rejects.toThrow();
  expect(callPluginHost).toHaveBeenCalledTimes(2);
  await graph.stop();
});
