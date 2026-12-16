import { Hosts } from "@get-bb/plugin/hosts";
import { installServiceReader } from "../../helpers/service-reader.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const BASE = "http://127.0.0.1:3334";

describe("/plugins/safe-mode", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    harness = await createTestAppHarness();
    const rootDir = join(harness.config.dataDir, "fixtures", "bb-plugin-extra");
    await mkdir(rootDir, { recursive: true });
    await writeFile(
      join(rootDir, "package.json"),
      JSON.stringify({
        name: "bb-plugin-extra",
        version: "0.1.0",
        bb: {
          name: "Extra",
          description: "Safe mode route fixture.",
          branding: { icon: "Zap" },
          server: "./server.ts",
        },
      }),
    );
    await writeFile(
      join(rootDir, "server.ts"),
      "export default function plugin() {}\n",
    );
    await harness.pluginService.installPath(rootDir);
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  async function request(init?: RequestInit): Promise<Response> {
    return harness.app.request(`${BASE}/api/v1/plugins/safe-mode`, init);
  }

  function put(body: unknown): Promise<Response> {
    return request({
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("rejects plugin-attributed and malformed provider choices before changing bindings", async () => {
    const change = (body: unknown, headers: Record<string, string> = {}) =>
      harness.app.request(BASE + "/api/v1/plugins/services/provider", {
        method: "PUT",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const choice = { contractId: "tasks", pluginId: "extra" };
    expect(
      (await change(choice, { "x-bb-plugin-caller": "plugin" })).status,
    ).toBe(403);
    expect((await change({ contractId: "tasks" })).status).toBe(400);
    expect((await change(choice)).status).toBe(422);
    expect(harness.pluginService.getApi("extra")).toBeDefined();
  });

  it("does not turn a Hosts reader into a machine operator or preserve its grant through safe mode", async () => {
    try {
      const { client } = await installServiceReader(
        harness,
        "host-view",
        Hosts,
        (api) => api.list(),
      );
      expect(await client.list()).toBeInstanceOf(Array);
      for (const key of [
        "enrollmentCommand",
        "experimental_getEnrollmentCommand",
        "createJoinCode",
        "experimental_deleteOldServerCopy",
        "declareSharedPorts",
        "ensureSharedPortTunnel",
        "machineEnvironment",
        "sdk",
      ]) {
        expect(Reflect.has(client, key), key).toBe(false);
      }
      expect((await put({ enabled: true })).status).toBe(200);
      expect(() => client.list()).toThrow();
      expect((await put({ enabled: false })).status).toBe(200);
      expect(
        harness.pluginService.list().find((row) => row.id === "host-view")
          ?.status,
      ).toBe("running");
      expect(() => client.list()).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("toggles safe mode and reports the plugins it stopped", async () => {
    await expect((await request()).json()).resolves.toEqual({
      enabled: false,
    });

    const on = await put({ enabled: true });
    expect(on.status).toBe(200);
    await expect(on.json()).resolves.toEqual({ enabled: true, problems: [] });
    await expect((await request()).json()).resolves.toEqual({ enabled: true });
    expect(
      harness.pluginService.list().find((plugin) => plugin.id === "extra"),
    ).toMatchObject({ enabled: true, status: "disabled" });

    await expect((await put({ enabled: false })).json()).resolves.toEqual({
      enabled: false,
      problems: [],
    });
    expect(
      harness.pluginService.list().find((plugin) => plugin.id === "extra"),
    ).toMatchObject({ enabled: true, status: "running" });
  });

  it("rejects a body without a boolean", async () => {
    const response = await put({ enabled: "yes" });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "expected { enabled: boolean }",
    });
  });
});
