import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiServices } from "@get-bb/plugin";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import plugin from "./server.js";

const CALLS: Record<string, unknown> = {
  "signIns.start": { provider: "nobody", kind: "key" },
  "signIns.step": { id: "none" },
  "signIns.answer": { id: "none", promptId: "none", value: "code" },
  "signIns.cancel": { id: "none" },
  "signIns.setKey": { provider: "nobody", key: "sk" },
  "signIns.signOut": { provider: "nobody" },
  "signIns.rename": { provider: "nobody", account: "none", label: "Work" },
  "signIns.setDefault": { provider: "nobody", account: "none" },
};

describe("the server entry", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-harness-server-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function start(experiments: string[]) {
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb--harness",
      experiments,
      dataDir: directory,
    });
    const registered: string[] = [];
    const started = await startPlugin(plugin, {
      bb,
      services: [
        fakeService(AiServices, {
          register(declaration) {
            registered.push(declaration.id);
            return { dispose() {} };
          },
        }),
      ],
    });
    return { harness, registered, started };
  }

  it("keeps the sign-in calls under the names that the CLI and README use", async () => {
    const { harness, registered, started } = await start(["bbHarness"]);
    expect(harness.registrations.providerRegistrations).toMatchObject([
      { id: "bb-harness", experimental_placement: "server" },
    ]);
    expect(registered).toEqual(["bb-harness"]);
    expect(await harness.callRpc("signIns.list", null)).toMatchObject({
      holder: "server",
      providers: expect.arrayContaining([
        expect.objectContaining({ id: "anthropic", accounts: [] }),
      ]),
    });
    for (const [method, input] of Object.entries(CALLS)) {
      await expect(harness.callRpc(method, input)).rejects.toMatchObject({
        code: "not_found",
      });
    }
    await started.stop();
  });

  it("registers no provider, AI service or sign-in call while the experiment is off", async () => {
    const { harness, registered, started } = await start([]);
    expect(harness.registrations.providerRegistrations).toEqual([]);
    expect(registered).toEqual([]);
    for (const [method, input] of [
      ["signIns.list", null] as const,
      ...Object.entries(CALLS),
    ]) {
      await expect(harness.callRpc(method, input)).rejects.toThrow(method);
    }
    await started.stop();
  });
});
