import { afterEach, describe, expect, it } from "vitest";
import { ANONYMOUS, createTestRig } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

function send(
  current: TestRig,
  method: "POST" | "DELETE",
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return current.gateway.handle(
    new Request("http://gateway.test/mcp", {
      method,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { kind: "aggregate" },
    ANONYMOUS,
  );
}

function messages(text: string): unknown[] {
  return text
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((line) => line !== "")
    .flatMap((line) => {
      const parsed: unknown = JSON.parse(line);
      return Array.isArray(parsed) ? parsed : [parsed];
    });
}

async function open(current: TestRig, version: string) {
  const reply = await send(current, "POST", {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: version,
      capabilities: {},
      clientInfo: { name: "legacy-protocol-test", version: "1.0.0" },
    },
  });
  const sessionId = reply.headers.get("mcp-session-id") ?? "";
  const [answer] = messages(await reply.text());
  const headers = {
    "mcp-session-id": sessionId,
    "mcp-protocol-version": version,
  };
  await send(
    current,
    "POST",
    { jsonrpc: "2.0", method: "notifications/initialized" },
    headers,
  );
  return { answer, headers };
}

describe("a legacy client's session", () => {
  it.each(["2025-06-18", "2025-03-26", "2024-11-05"])(
    "is answered in the client's own version %s",
    async (version) => {
      rig = createTestRig({ servers: { fake: "legacy" } });
      const { answer } = await open(rig, version);
      expect(answer).toMatchObject({ result: { protocolVersion: version } });
    },
  );

  it("is answered in the newest legacy version when it asks for one bb does not serve", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const { answer } = await open(rig, "1999-01-01");
    expect(answer).toMatchObject({
      result: { protocolVersion: "2025-11-25" },
    });
  });

  it("answers ping, and a 2025-03-26 batch as a batch", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const { headers } = await open(rig, "2025-03-26");
    const ping = await send(
      rig,
      "POST",
      { jsonrpc: "2.0", id: 2, method: "ping" },
      headers,
    );
    expect(messages(await ping.text())).toEqual([
      { jsonrpc: "2.0", id: 2, result: {} },
    ]);
    const batch = await send(
      rig,
      "POST",
      [
        { jsonrpc: "2.0", id: 3, method: "ping" },
        { jsonrpc: "2.0", id: 4, method: "tools/list" },
      ],
      headers,
    );
    const answers = messages(await batch.text());
    expect(answers).toEqual(
      expect.arrayContaining([
        { jsonrpc: "2.0", id: 3, result: {} },
        expect.objectContaining({
          id: 4,
          result: expect.objectContaining({ tools: expect.any(Array) }),
        }),
      ]),
    );
  });

  it("ends with DELETE, after which the session is unknown", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const { headers } = await open(rig, "2025-11-25");
    const ended = await send(rig, "DELETE", undefined, headers);
    expect(ended.status).toBe(200);
    const after = await send(
      rig,
      "POST",
      { jsonrpc: "2.0", id: 5, method: "ping" },
      headers,
    );
    expect(after.status).toBe(404);
  });
});
