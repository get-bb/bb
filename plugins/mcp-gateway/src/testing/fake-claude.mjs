#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const client = new Client({ name: "fake-claude", version: "1" });
let revision = 0;
let changed = Promise.withResolvers();
client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
  revision++;
  changed.resolve();
  changed = Promise.withResolvers();
});
async function inspect(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/revision") {
    res.end(JSON.stringify(revision));
    return;
  }
  if (url.pathname !== "/inspect") {
    res.writeHead(404).end();
    return;
  }
  const after = z.coerce
    .number()
    .int()
    .parse(url.searchParams.get("after") ?? -1);
  while (revision <= after) await changed.promise;
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  const call = await client
    .callTool({ name: "notes__echo", arguments: { text: "from Claude" } })
    .catch((error) => ({ error: error.message }));
  res.end(
    JSON.stringify({
      session: client.transport.sessionId,
      revision,
      names,
      call,
    }),
  );
}
const control = createServer((req, res) => {
  inspect(req, res).catch((error) => res.writeHead(500).end(String(error)));
});
async function connect(config) {
  const { bb } = z
    .object({
      bb: z.object({
        type: z.literal("http"),
        url: z.string(),
        headers: z.record(z.string(), z.string()),
      }),
    })
    .parse(config);
  const listening = Promise.withResolvers();
  await client.connect(
    new StreamableHTTPClientTransport(new URL(bb.url), {
      requestInit: { headers: bb.headers },
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (init.method === "GET" && response.ok) listening.resolve();
        return response;
      },
    }),
  );
  await listening.promise;
  control.listen(0, "127.0.0.1");
  await once(control, "listening");
  writeFileSync("mcp-control", String(control.address().port));
}

for await (const line of createInterface({ input: process.stdin })) {
  const parsed = z
    .object({
      type: z.literal("control_request"),
      request_id: z.string(),
      request: z.object({ subtype: z.string(), mcpServers: z.unknown() }),
    })
    .safeParse(JSON.parse(line));
  if (!parsed.success) continue;
  const message = parsed.data;
  process.stdout.write(
    JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: { commands: [], mcp_servers_applied: true, mcpServers: [] },
      },
    }) + "\n",
  );
  if (message.request.subtype === "initialize") {
    await connect(message.request.mcpServers);
  }
}
control.closeAllConnections();
control.close();
await client.close();
