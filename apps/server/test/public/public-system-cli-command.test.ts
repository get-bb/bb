import { describe, expect, it, vi } from "vitest";
import type { SystemCliCommandStatus } from "@bb/server-contract";
import type { CliCommandService } from "../../src/services/system/cli-command.js";
import { readJson } from "../helpers/json.js";
import { CliChecks, CliCommand } from "@get-bb/plugin/cli-maintenance";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const API = "/api/v1/system/cli-command";
function machineHeaders(harness: TestAppHarness): Record<string, string> {
  return {
    "x-bb-gate-auth": "machine",
    "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
  };
}

function recordingService(): {
  calls: string[];
  service: CliCommandService;
} {
  const calls: string[] = [];
  const status = (installed: boolean): SystemCliCommandStatus => ({
    installedPath: installed ? "/home/me/.local/bin/bb" : null,
    onPath: installed,
    shadowedBy: null,
    supported: true,
  });
  return {
    calls,
    service: {
      getStatus: () => {
        calls.push("status");
        return Promise.resolve(status(false));
      },
      install: () => {
        calls.push("install");
        return Promise.resolve(status(true));
      },
      remove: () => {
        calls.push("remove");
        return Promise.resolve(status(false));
      },
    },
  };
}

it("keeps PATH changes on a separate local service with no caller-selected executable", async () => {
  const { service, calls } = recordingService();
  const server = await startTestServer({ cliCommandService: service });
  try {
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: read } = await installServiceReader(
      server,
      "cli-reader",
      CliChecks,
      (c) => c.command(),
    );
    const { client, refused } = await installServiceReader(
      server,
      "command-install",
      CliCommand,
      (c) => c.install(),
    );
    expect(refused).toContain("active plugin");
    expect(read).not.toHaveProperty("install");
    expect(client).not.toHaveProperty("skills");
    await expect(
      Reflect.apply(client.install, null, [{ path: "other" }]),
    ).rejects.toThrow();
    await expect(read.command(AbortSignal.abort())).rejects.toThrow();
    expect(calls).toEqual([]);
    const legacy = server.pluginService.getApi("cli-reader")!.sdk.system;
    expect(await read.command()).toEqual(
      await legacy.experimental_cliCommand(),
    );
    expect(await client.install()).toMatchObject({
      onPath: true,
      installedPath: "/home/me/.local/bin/bb",
    });
    expect(await client.remove()).toMatchObject({
      onPath: false,
      installedPath: null,
    });
    expect(calls).toEqual(["status", "status", "install", "remove"]);
    await server.pluginService.setEnabled("command-install", false);
    expect(() => client.install()).toThrow();
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("/api/v1/system/cli-command", () => {
  it("reports the bb command as unavailable when bb runs without the launcher", () =>
    withTestHarness(async (harness) => {
      const response = await harness.app.request(API);

      expect(response.status).toBe(200);
      expect(await readJson(response)).toEqual({
        installedPath: null,
        onPath: false,
        shadowedBy: null,
        supported: false,
      });

      const install = await harness.app.request(`${API}/install`, {
        method: "POST",
      });
      expect(install.status).toBe(409);
      expect(await readJson(install)).toMatchObject({
        code: "cli_command_unsupported",
      });
    }));

  it("does not let machine credentials change the server computer's PATH", () => {
    const { calls, service } = recordingService();
    return withTestHarness({ cliCommandService: service }, async (harness) => {
      for (const action of ["install", "remove"]) {
        const response = await harness.app.request(`${API}/${action}`, {
          headers: machineHeaders(harness),
          method: "POST",
        });
        expect(response.status).toBe(403);
      }
      expect(calls).toEqual([]);
    });
  });
});
