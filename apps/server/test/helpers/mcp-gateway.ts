import type { HostDaemonContributedEnvEntry } from "@bb/host-daemon-contract";
import type { DbConnection } from "@bb/db";
import { z } from "zod";
import { startTestServer } from "./test-app.js";

export interface GatewayRestart {
  dataDir: string;
  db: DbConnection;
  port: number;
}

export async function startGatewayServer(
  seedFirstPartyProviders: boolean,
  restart?: GatewayRestart,
) {
  const server = await startTestServer({
    seedFirstPartyProviders,
    ...(restart === undefined
      ? {}
      : {
          restartOn: { dataDir: restart.dataDir, db: restart.db },
          listenPort: restart.port,
        }),
  });
  server.pluginService.bindSdk({ baseUrl: server.baseUrl });
  const base = "/api/v1/plugins/bb--mcp-gateway";
  async function send(
    path: string,
    body: unknown,
    method = "POST",
  ): Promise<unknown> {
    const reply = await fetch(new URL(path, server.baseUrl), {
      method,
      headers: {
        "content-type": "application/json",
        authorization: server.localAuthorization,
      },
      body: JSON.stringify(body),
    });
    if (!reply.ok)
      throw new Error(
        `${method} ${path}: ${reply.status} ${await reply.text()}`,
      );
    return reply.json();
  }
  try {
    await send("/api/v1/settings/experiments", { mcpGateway: true }, "PUT");
    if (restart === undefined) {
      const entry = await server.pluginService.install("builtin:mcp-gateway", {
        kind: "root",
      });
      if (entry.status !== "running")
        throw new Error(entry.statusDetail ?? entry.status);
    } else {
      await server.pluginService.reload();
      const entry = server.pluginService
        .list()
        .find((plugin) => plugin.id === "bb--mcp-gateway");
      if (entry?.status !== "running")
        throw new Error(entry?.statusDetail ?? "the gateway did not start");
    }
    return {
      server,
      cli: (argv: string[]) => send(base + "/cli", { argv }),
      rpc: async (method: string, input: unknown) => {
        const reply = await send(base + "/rpc/" + method, input);
        return z
          .object({ ok: z.literal(true), result: z.unknown() })
          .parse(reply).result;
      },
    };
  } catch (error) {
    await server.close();
    throw error;
  }
}

export function withoutGitSystemConfig(
  entries: readonly HostDaemonContributedEnvEntry[],
) {
  return entries.flatMap((entry) =>
    typeof entry.value === "object" && "gitSystemConfig" in entry.value
      ? []
      : [{ ...entry, value: entry.value }],
  );
}
