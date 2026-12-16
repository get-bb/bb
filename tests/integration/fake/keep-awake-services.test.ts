import { join } from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";
import { appCatalogSchema } from "@bb/domain/plugin-app-services";
import { getPluginKvValue } from "@bb/db";
import { buildKeepAwake } from "@bb/plugin-pilots/keep-awake";
import { createNodeBbSdk } from "@bb/sdk";
import { it, expect, vi } from "vitest";
import { z } from "zod";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import {
  withHarness,
  startHarnessDaemon,
  type IntegrationHarness,
} from "../helpers/harness.js";
import { createIntegrationFetch } from "../helpers/fetch.js";

const pluginId = "keep-awake-pilot";
const contractId = "keep-awake/configuration";
const outputSchema = z.object({
  enabled: z.boolean(),
  selection: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("all") }),
    z.object({ mode: z.literal("selected"), hostIds: z.array(z.string()) }),
  ]),
  hosts: z.array(z.object({ id: z.string(), status: z.string() })),
});
const selected = (...hostIds: string[]) => ({
  enabled: true,
  selection: { mode: "selected", hostIds },
});
const all = { enabled: true, selection: { mode: "all" } };

async function fixture(harness: IntegrationHarness) {
  const request = createIntegrationFetch(harness.server.localAuthorization);
  const { plugins } = createNodeBbSdk({
    baseUrl: harness.serverUrl,
    fetch: request,
  });
  const root = harness.server.config.dataDir;
  const dir = join(root, "keep-awake");
  const journal = join(root, "holds.log");
  const crash = join(root, "crash-next");
  const powerModule = join(root, "fake-power.ts");
  await writeFile(journal, "");
  await writeFile(
    powerModule,
    String.raw`
    import {appendFileSync,existsSync,unlinkSync} from "node:fs";
    const boot=crypto.randomUUID();
    const record=kind=>appendFileSync(${JSON.stringify(journal)},kind+" "+boot+"\n");
    const crash=${JSON.stringify(crash)};
    export const power={
      pid:process.pid,
      platform:"darwin",
      spawn(command){
       if(command!=="/usr/bin/caffeinate")throw Error("Wrong assertion");
       record("hold");
       if(existsSync(crash)){
         unlinkSync(crash);
         setTimeout(()=>{record("lost");process.exit(19)},250);
       }
       return {once(){return this},kill(){record("release");return true}};
      }
    };
  `,
  );
  const events = async () =>
    (await readFile(journal, "utf8")).trim().split("\n").filter(Boolean);
  const wait = async (count: number) => {
    await vi.waitFor(async () => expect(await events()).toHaveLength(count), {
      timeout: 10000,
    });
    return events();
  };
  const invoke = plugins.experimental_callService;
  return {
    root,
    dir,
    wait,
    events,
    plugins,
    build: (
      target: string,
      server: "services" | "preview" = "services",
      host: "services" | "preview" = "services",
    ) =>
      buildKeepAwake(target, INTEGRATION_APP_VERSION, {
        server,
        host,
        powerModule,
      }),
    install: () => plugins.install({ source: "path:" + dir }),
    async app() {
      const response = await request(
        harness.serverUrl + "/api/v1/plugins/services/apps",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "describe" }),
        },
      );
      expect(response.status).toBe(200);
      return appCatalogSchema
        .parse(await response.json())
        .find((app) => app.pluginId === pluginId);
    },
    async cli(...argv: string[]) {
      const response = await request(
        harness.serverUrl + "/api/v1/plugins/" + pluginId + "/cli",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ argv }),
        },
      );
      expect(response.status).toBe(200);
      return z
        .object({
          exitCode: z.number(),
          stdout: z.string(),
          stderr: z.string(),
        })
        .parse(await response.json());
    },
    loseNext: () => writeFile(crash, ""),
    read: async () =>
      outputSchema.parse(
        await invoke({ contractId, member: "getConfiguration" }),
      ),
    save: async (input: typeof all) =>
      outputSchema.parse(
        await invoke({ contractId, member: "setConfiguration", input }),
      ),
    stored: () =>
      JSON.parse(
        getPluginKvValue(harness.db, pluginId, "configuration") ?? "null",
      ) as unknown,
    preview: (input?: typeof all) =>
      plugins.callRpc({
        pluginId,
        method: input ? "setConfiguration" : "getConfiguration",
        input,
        outputSchema,
      }),
  };
}

it("reconciles the current selection after a worker exit or reconnect and retires each assertion once", async () => {
  await withHarness(async (harness) => {
    const f = await fixture(harness);
    const peer = await startHarnessDaemon(
      join(f.root, "peer"),
      harness.server,
      harness.serverUrl,
    );
    try {
      const a = harness.hostId,
        b = peer.hostId;
      await f.build(f.dir);
      const installed = await f.install();
      expect(installed.status, installed.statusDetail ?? "pilot").toBe(
        "running",
      );
      expect((await f.read()).enabled).toBe(false);
      await expect(f.save(selected())).rejects.toThrow();
      expect(f.stored()).toBeNull();
      await f.loseNext();
      expect((await f.save(selected(a, a))).selection).toEqual(
        selected(a).selection,
      );
      const [initial, lost, recovered] = await f.wait(3);
      expect(lost).toBe(initial.replace("hold ", "lost "));
      expect(recovered).toMatch(/^hold /);
      expect(initial).not.toBe(recovered);
      await f.save(all);
      const other = (await f.wait(4))[3];
      expect(other).toMatch(/^hold /);
      expect(other).not.toBe(recovered);
      await harness.shutdownDaemon();
      await vi.waitFor(
        async () =>
          expect((await f.read()).hosts).toEqual(
            expect.arrayContaining([
              { id: a, status: "disconnected" },
              { id: b, status: "connected" },
            ]),
          ),
        { timeout: 5000 },
      );
      expect((await f.wait(5))[4]).toBe(recovered.replace("hold ", "release "));
      await f.save(selected(b));
      await harness.startDaemon();
      await vi.waitFor(
        async () =>
          expect((await f.read()).hosts).toContainEqual({
            id: a,
            status: "connected",
          }),
        { timeout: 5000 },
      );
      await f.save(selected(a));
      const swap = await f.wait(7);
      expect(swap.slice(5)).toContain(other.replace("hold ", "release "));
      const fresh = swap.slice(5).find((item) => item.startsWith("hold "))!;
      expect(fresh).toBeDefined();
      await harness.restartDaemon();
      const restart = await f.wait(9);
      expect(restart[7]).toBe(fresh.replace("hold ", "release "));
      expect(restart[8]).toMatch(/^hold /);
      expect(restart[8]).not.toBe(fresh);
      await f.plugins.disable({ pluginId });
      expect((await f.wait(10))[9]).toBe(
        restart[8].replace("hold ", "release "),
      );
      expect(f.stored()).toEqual(selected(a));
    } finally {
      await peer.daemon.shutdown("test-done", 0);
    }
  });
});

it("shares CLI output, refusal and configuration writes with the preview across a server change", async () => {
  await withHarness(async (harness) => {
    const f = await fixture(harness);
    await f.build(f.dir, "preview", "preview");
    const initial = await f.install();
    expect(initial.status, initial.statusDetail ?? "preview").toBe("running");
    expect(initial.services).toEqual([
      { name: "desired-state-reconciler", state: "running" },
    ]);
    expect(initial.app.bundle?.compatible).toBe(true);
    expect(await f.app()).toBeUndefined();
    const status = await f.cli("status", "--json");
    const usage = await f.cli("hosts", "--help");
    const invalid = await f.cli("hosts", "all", harness.hostId, "--json");
    expect(invalid.exitCode).not.toBe(0);
    expect(f.stored()).toBeNull();
    const output = await f.cli(
      "hosts",
      harness.hostId,
      harness.hostId,
      "--json",
    );
    expect(output.exitCode).toBe(0);
    const choice = selected(harness.hostId);
    expect(await f.preview()).toMatchObject({ ...choice, enabled: false });
    await f.plugins.disable({ pluginId });
    await rename(f.dir, join(f.root, "original"));
    await f.build(f.dir);
    const upgraded = await f.plugins.enable({ pluginId });
    expect(upgraded.status, upgraded.statusDetail ?? "graph").toBe("running");
    expect(upgraded.services).toEqual(initial.services);
    expect(upgraded.app.bundle?.jsUrl).toContain("bb_services=1");
    const app = await f.app();
    expect(app?.hash).toBe(upgraded.app.bundle?.hash);
    expect(app?.declaration.v1Owner).toBeUndefined();
    expect(
      app?.declaration.serviceManifest.inject.map(
        ({ contract }) => contract.id,
      ),
    ).toEqual(["settings/view", contractId]);
    expect(app?.servers.map(({ contract }) => contract.id)).toEqual([
      contractId,
    ]);
    expect(upgraded.cliCommand).toEqual(initial.cliCommand);
    expect(await f.cli("hosts", "--help")).toEqual(usage);
    expect(await f.cli("hosts", "all", harness.hostId, "--json")).toEqual(
      invalid,
    );
    expect(await f.read()).toMatchObject({ ...choice, enabled: false });
    await f.save({ ...all, enabled: false });
    expect(await f.cli("status", "--json")).toEqual(status);
    expect(
      await f.cli("hosts", harness.hostId, harness.hostId, "--json"),
    ).toEqual(output);
    expect((await f.cli("enable")).stdout).toBe("Keep Awake enabled");
    await f.wait(1);
    expect(await f.read()).toMatchObject(choice);
    expect(f.stored()).toEqual(choice);
    await f.save({ ...choice, enabled: false });
    expect((await f.cli("status")).stdout).toBe(
      "Disabled\nHosts: " + harness.hostId,
    );
    const [hold, release] = await f.wait(2);
    expect(release).toBe(hold.replace("hold ", "release "));
  });
});

it("uses the same KV selection after upgrade and rollback and refuses mixed worker entries", async () => {
  await withHarness(async (harness) => {
    const f = await fixture(harness);
    await f.build(f.dir, "preview", "preview");
    const installed = await f.install();
    expect(installed.status, installed.statusDetail ?? "preview").toBe(
      "running",
    );
    const selection = selected(harness.hostId);
    expect(await f.preview(selection)).toMatchObject(selection);
    await f.wait(1);
    await f.plugins.disable({ pluginId });
    await f.wait(2);
    const original = join(f.root, "original");
    await rename(f.dir, original);
    await f.build(f.dir, "services", "preview");
    const waiting = await f.plugins.enable({ pluginId });
    expect(waiting.context?.state, waiting.statusDetail ?? "unpaired").toBe(
      "waiting",
    );
    expect(waiting.statusDetail).toContain("keep-awake/machine");
    await expect(f.read()).rejects.toThrow();
    await f.plugins.disable({ pluginId });
    await rename(f.dir, join(f.root, "old-host"));
    await f.build(f.dir, "preview", "services");
    await expect(f.plugins.enable({ pluginId })).rejects.toThrow(
      "paired service server",
    );
    await f.plugins.disable({ pluginId });
    expect(await f.events()).toHaveLength(2);
    await rename(f.dir, join(f.root, "old-server"));
    await f.build(f.dir);
    const running = await f.plugins.enable({ pluginId });
    expect(running.status, running.statusDetail ?? "upgrade").toBe("running");
    expect(await f.read()).toMatchObject(selection);
    await f.wait(3);
    const disabled = { ...all, enabled: false };
    await f.save(disabled);
    await f.wait(4);
    await f.plugins.disable({ pluginId });
    await rename(f.dir, join(f.root, "upgrade"));
    await rename(original, f.dir);
    const restored = await f.plugins.enable({ pluginId });
    expect(restored.status, restored.statusDetail ?? "rollback").toBe(
      "running",
    );
    expect(await f.preview()).toMatchObject(disabled);
    expect(f.stored()).toEqual(disabled);
    expect(await f.events()).toHaveLength(4);
  });
});
