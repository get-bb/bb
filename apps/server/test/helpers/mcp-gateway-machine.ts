import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import hostEntry from "bb-plugin-bb--mcp-gateway/host.js";
import { registerHostRpcResponder } from "./host-rpc.js";
import type { Cleanup } from "./mcp-gateway-agents.js";
import { seedHostSession } from "./seed.js";
import type { TestAppHarness } from "./test-app.js";

export interface GatewayMachine {
  hostId: string;
  calls: { method: string; input: unknown }[];
  started(): unknown[];
}

export async function connectGatewayMachine(
  server: TestAppHarness,
  name: string,
  cleanup: Cleanup,
): Promise<GatewayMachine> {
  const dataDir = await mkdtemp(join(tmpdir(), "bb-mcp-machine-"));
  const { host, session } = seedHostSession(server.deps, { name });
  const harness = experimental_createHostEntryHarness(hostEntry, {
    experimental_paths: { dataDir, tempDir: dataDir },
  });
  const calls: { method: string; input: unknown }[] = [];
  const responder = registerHostRpcResponder(server, {
    hostId: host.id,
    sessionId: session.id,
    handle: async (request) => {
      const command = request.command;
      if (command.type === "plugin.host.cancel") {
        return { ok: true, result: { cancelled: true } };
      }
      if (command.type === "plugin.host.dispose") {
        return { ok: true, result: { disposed: true } } as never;
      }
      if (command.type !== "plugin.host.call") {
        throw new Error(`Unexpected RPC ${command.type}`);
      }
      calls.push({ method: command.method, input: command.input });
      try {
        const output = await harness.experimental_call(
          command.method as never,
          command.input as never,
        );
        return { ok: true, result: { output: output as never } };
      } catch (error) {
        return {
          ok: false,
          errorCode: "plugin_host_handler_failed",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    },
  });
  cleanup(async () => {
    responder.unregister();
    await harness.experimental_dispose();
    await rm(dataDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });
  return {
    hostId: host.id,
    calls,
    started: () =>
      calls
        .filter((call) => call.method === "svc.bb--mcp-gateway.stdio.start")
        .map((call) => call.input),
  };
}
