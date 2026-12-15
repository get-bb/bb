#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { parse, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CreateMessageRequestSchema,
  ListRootsRequestSchema,
  ResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const workspaceControlFile = resolve("mcp-control");
process.chdir(parse(workspaceControlFile).root);

const capabilities = z
  .record(z.string(), z.unknown())
  .parse(JSON.parse(process.env.BB_FAKE_AGENT_CAPABILITIES ?? "{}"));
const client = new Client(
  { name: "fake-agent", version: "1" },
  { capabilities },
);
if (capabilities.sampling !== undefined) {
  client.setRequestHandler(CreateMessageRequestSchema, async () => ({
    role: "assistant",
    content: { type: "text", text: "Hello from the fake agent" },
    model: "fake-agent-model",
  }));
}
if (capabilities.roots !== undefined) {
  client.setRequestHandler(ListRootsRequestSchema, async () => ({
    roots: [{ uri: "file:///fake-agent/root", name: "root" }],
  }));
}
const notifications = [];
client.fallbackNotificationHandler = async (notification) => {
  notifications.push(notification);
};
const Request = z.object({
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}
async function control(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/notifications") {
    res.end(JSON.stringify(notifications));
    return;
  }
  if (url.pathname === "/server") {
    res.end(
      JSON.stringify({
        session: client.transport.sessionId ?? null,
        capabilities: client.getServerCapabilities() ?? null,
        version: client.getServerVersion() ?? null,
        instructions: client.getInstructions() ?? null,
      }),
    );
    return;
  }
  if (url.pathname !== "/request" || req.method !== "POST") {
    res.writeHead(404).end();
    return;
  }
  const request = Request.parse(await body(req));
  const reply = await client
    .request(request, ResultSchema.passthrough())
    .then((result) => ({ result }))
    .catch((error) => ({
      error: { message: error.message, code: error.code ?? null },
    }));
  res.end(JSON.stringify(reply));
}
const server = createServer((req, res) => {
  control(req, res).catch((error) => res.writeHead(500).end(String(error)));
});
function expandEnv(value) {
  let expanded = "";
  let at = 0;
  for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu)) {
    expanded +=
      value.slice(at, match.index) + (process.env[match[1]] ?? match[0]);
    at = match.index + match[0].length;
  }
  return expanded + value.slice(at);
}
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
      requestInit: {
        headers: Object.fromEntries(
          Object.entries(bb.headers).map(([name, value]) => [
            name,
            expandEnv(value),
          ]),
        ),
      },
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (init.method === "GET" && response.ok) listening.resolve();
        return response;
      },
    }),
  );
  await listening.promise;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  writeFileSync(workspaceControlFile, String(server.address().port));
}

for await (const line of createInterface({ input: process.stdin })) {
  const parsed = z
    .object({
      type: z.literal("control_request"),
      request_id: z.string(),
      request: z.union([
        z.object({ subtype: z.literal("interrupt") }),
        z.object({ subtype: z.string(), mcpServers: z.unknown() }),
      ]),
    })
    .safeParse(JSON.parse(line));
  if (!parsed.success) continue;
  const message = parsed.data;
  const interrupted = message.request.subtype === "interrupt";
  process.stdout.write(
    JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: interrupted
          ? {}
          : { commands: [], mcp_servers_applied: true, mcpServers: [] },
      },
    }) + "\n",
  );
  if (interrupted) {
    process.stdout.write(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 1,
        result: "",
      }) + "\n",
    );
  } else if (message.request.subtype === "initialize") {
    await connect(message.request.mcpServers);
  }
}
server.closeAllConnections();
server.close();
await client.close();
