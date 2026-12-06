import { z } from "zod";
import { startTestServer } from "./test-app.js";

export async function startGatewayServer(seedFirstPartyProviders: boolean) {
  const server = await startTestServer({ seedFirstPartyProviders });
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
    const entry = await server.pluginService.install("builtin:mcp-gateway", {
      kind: "root",
    });
    if (entry.status !== "running")
      throw new Error(entry.statusDetail ?? entry.status);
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
