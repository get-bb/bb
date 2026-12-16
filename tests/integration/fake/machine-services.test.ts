import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { WorkerPaths } from "@get-bb/plugin/host";
import { Hosts } from "@get-bb/plugin/hosts";
import { describeServices } from "@get-bb/plugin";
import {
  buildPluginServer,
  buildPluginHost,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { createNodeBbSdk } from "@bb/sdk";
import { it, expect, vi } from "vitest";
import { z } from "zod";
import { Machine, Meter } from "../fixtures/machine-service/api.js";
import { withHarness, startHarnessDaemon } from "../helpers/harness.js";
import { createIntegrationFetch } from "../helpers/fetch.js";

async function buildMeter(root: string, id: string, standby = false) {
  const dir = await mkdtemp(join(import.meta.dirname, "../.meter-build-"));
  try {
    await bundleMeter(dir, join(root, "meter.log"), id, standby);
    const target = join(root, "bb-plugin-" + id);
    await mkdir(target);
    await copyFile(join(dir, "package.json"), join(target, "package.json"));
    await cp(join(dir, "dist"), join(target, "dist"), { recursive: true });
    return "path:" + target;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function bundleMeter(
  dir: string,
  journal: string,
  id: string,
  standby: boolean,
) {
  const config = {
    name: "bb-plugin-" + id,
    type: "module",
    version: "4.0.0",
    bb: {
      name: id,
      description: "Exercises injected worker services",
      branding: { icon: "Zap" },
      server: "./server.ts",
      host: "./host.ts",
    },
  };
  const writePackage = () =>
    writeFile(join(dir, "package.json"), JSON.stringify(config));
  await writePackage();
  for (const file of ["api.ts", "server.ts", "host.ts"])
    await copyFile(
      join(import.meta.dirname, "../fixtures/machine-service", file),
      join(dir, file),
    );
  await writeFile(
    join(dir, "journal.ts"),
    "export const journal=" + JSON.stringify(journal) + ";",
  );
  if (standby)
    await writeFile(
      join(dir, "server.ts"),
      'import {definePlugin} from "@get-bb/plugin/server";export default definePlugin({apply(){}});',
    );
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected a local toolchain");
    },
  });
  await buildPluginServer(dir, "0.9.0", toolchain, {
    serviceManifest: describeServices(
      standby ? {} : { inject: [Machine, Hosts], provides: [Meter] },
    ),
  });
  await buildPluginHost(dir, "0.9.0", toolchain, {
    serviceManifest: describeServices({
      inject: [WorkerPaths],
      provides: [Machine],
    }),
  });
  config.bb.server = "./dist/server.js";
  config.bb.host = "./dist/host.js";
  await writePackage();
}

const status = z.object({
  progress: z.array(z.object({ hostId: z.string(), job: z.string() })),
  exits: z.array(z.string()),
  connected: z.array(z.string()),
  reconnected: z.array(z.string()),
  instance: z.string(),
  snapshot: z.object({
    marker: z.string(),
    bootId: z.string(),
    owner: z.string(),
    caller: z.string(),
    writes: z.array(z.string()),
    aborted: z.number(),
  }),
});

it("uses only the selected worker on the addressed machine and recovers without replay", async () => {
  await withHarness(async (harness) => {
    const root = harness.server.config.dataDir;
    const stop = vi.fn();
    let sendChange: (() => void) | undefined;
    const peer = await startHarnessDaemon(
      join(root, "peer"),
      harness.server,
      harness.serverUrl,
      {
        watchWorkspace() {
          return () => {};
        },
        watchThreadStorage() {
          return () => {};
        },
        watchPathRoot(args) {
          expect(args.ignoredPaths).toEqual(["out"]);
          sendChange = () =>
            args.onChange([
              { path: join(args.rootPath, "notes"), type: "create" },
            ]);
          queueMicrotask(args.onReady);
          return stop;
        },
      },
    );
    try {
      const { plugins } = createNodeBbSdk({
        baseUrl: harness.serverUrl,
        fetch: createIntegrationFetch(harness.server.localAuthorization),
      });
      const row = await plugins.install({
        source: await buildMeter(root, "policy"),
      });
      expect(row.status, row.statusDetail ?? "policy").toBe("running");
      expect(row.context?.provides).toEqual(["meter", "meter/machine"]);
      const call = plugins.experimental_callService;
      const inspect = async (id: string) =>
        status.parse(
          await call({ contractId: "meter", member: "inspect", id }),
        );
      const run = (id: string, job: string, mode: string) =>
        call({ contractId: "meter", member: "run", id, input: { job, mode } });
      const a = harness.hostId,
        b = peer.hostId;
      expect(a).not.toBe(b);
      const before = await inspect(a);
      const other = await inspect(b);
      expect(before.snapshot).toMatchObject({
        owner: "policy",
        caller: "policy",
        writes: [],
      });
      expect(before.snapshot.marker).toBe(before.snapshot.bootId);
      expect(other.snapshot.marker).toBe(other.snapshot.bootId);
      expect(before.instance).toBe(other.instance);
      expect(before.snapshot.bootId).not.toBe(other.snapshot.bootId);
      expect(before.progress).toEqual([]);
      await expect(
        call({ contractId: "meter/machine", member: "snapshot", id: a }),
      ).rejects.toThrow();
      expect(before.connected).toEqual(expect.arrayContaining([a, b]));
      expect(before.exits).toEqual([]);
      const pending = run(a, "first", "wait");
      await vi.waitFor(
        async () =>
          expect((await inspect(a)).snapshot.writes).toEqual(["first"]),
        { timeout: 5000 },
      );
      expect(
        await call({ contractId: "meter", member: "cancel", id: "first" }),
      ).toBeNull();
      expect(await pending).toBe("cancelled");
      await vi.waitFor(
        async () =>
          expect((await inspect(b)).progress).toEqual([
            { hostId: a, job: "first" },
          ]),
        { timeout: 5000 },
      );
      expect(await run(a, "second", "timeout")).toBe("timeout:" + a);
      expect((await inspect(a)).snapshot).toMatchObject({
        bootId: before.snapshot.bootId,
        aborted: 2,
      });
      expect(await run(a, "third", "exit")).toBe("worker_exit:" + a);
      const recovered = await inspect(a);
      expect(other.exits).toEqual([]);
      expect(recovered.instance).toBe(before.instance);
      expect(recovered.snapshot.bootId).not.toBe(before.snapshot.bootId);
      expect(recovered.snapshot.marker).toBe(before.snapshot.marker);
      expect(recovered.snapshot.writes).toEqual([]);
      await vi.waitFor(
        async () => expect((await inspect(b)).exits).toEqual([a]),
        { timeout: 5000 },
      );
      expect((await inspect(b)).snapshot).toEqual(other.snapshot);
      await harness.shutdownDaemon();
      await vi.waitFor(
        () => expect(harness.hub.getDaemonSessionIdForHost(a)).toBeNull(),
        { timeout: 5000 },
      );
      expect(await run(a, "offline", "finish")).toBe("offline:" + a);
      const online = await inspect(b);
      expect(online.snapshot).toEqual(other.snapshot);
      expect(online.connected).toContain(b);
      expect(online.connected).not.toContain(a);
      expect(online.exits).toEqual([a]);
      await harness.startDaemon();
      await vi.waitFor(
        () => expect(harness.hub.getDaemonSessionIdForHost(a)).not.toBeNull(),
        { timeout: 5000 },
      );
      const fresh = await inspect(a);
      expect(fresh.connected).toEqual(expect.arrayContaining([a, b]));
      expect(fresh.reconnected).toContain(a);
      expect(fresh.exits).toEqual([a]);
      expect(fresh.instance).toBe(before.instance);
      expect(fresh.snapshot.bootId).not.toBe(recovered.snapshot.bootId);
      expect(fresh.snapshot.marker).toBe(before.snapshot.marker);
      expect(fresh.snapshot.writes).toEqual([]);
      expect(await run(b, "notes", "watch")).toBe("watching");
      sendChange!();
      await vi.waitFor(
        async () =>
          expect(
            (await inspect(a)).progress.filter((item) => item.hostId === b),
          ).toEqual([{ hostId: b, job: "notes:changed" }]),
        { timeout: 5000 },
      );
      expect(stop).not.toHaveBeenCalled();
      const spare = await plugins.install({
        source: await buildMeter(root, "spare", true),
      });
      expect(spare.context?.state).toBe("waiting");
      const retiring = expect(run(a, "retiring", "wait")).rejects.toThrow();
      await vi.waitFor(
        async () =>
          expect((await inspect(a)).snapshot.writes).toEqual(["retiring"]),
        { timeout: 5000 },
      );
      await plugins.experimental_useServiceProvider({
        contractId: "meter/machine",
        pluginId: "spare",
      });
      await retiring;
      const changed = await inspect(a);
      expect(changed.snapshot).toMatchObject({
        owner: "spare",
        caller: "policy",
      });
      expect(changed.snapshot.marker).toBe(changed.snapshot.bootId);
      expect(changed.snapshot.marker).not.toBe(before.snapshot.marker);
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce(), {
        timeout: 5000,
      });
      expect(changed.progress).toEqual([]);
      expect(changed.exits).toEqual([]);
      expect(changed.instance).not.toBe(before.instance);
      expect(await run(b, "fourth", "finish")).toBe("fourth");
      expect((await inspect(b)).snapshot.writes).toEqual(["fourth"]);
      expect((await inspect(a)).snapshot.writes).toEqual([]);
      await vi.waitFor(
        async () =>
          expect((await inspect(a)).progress).toEqual([
            { hostId: b, job: "fourth" },
          ]),
        { timeout: 5000 },
      );
      expect(await run(b, "replacement", "exit")).toBe("worker_exit:" + b);
      await vi.waitFor(
        async () => expect((await inspect(a)).exits).toEqual([b]),
        { timeout: 5000 },
      );
      const journal = (await readFile(join(root, "meter.log"), "utf8"))
        .trim()
        .split("\n");
      expect(journal.filter((row) => row.startsWith("write "))).toEqual([
        "write first",
        "write second",
        "write third",
        "write retiring",
        "write fourth",
        "write replacement",
      ]);
      expect(
        journal.filter((row) => row === "retired " + other.snapshot.bootId),
      ).toHaveLength(1);
    } finally {
      await peer.daemon.shutdown("test-done", 0);
    }
  });
});
