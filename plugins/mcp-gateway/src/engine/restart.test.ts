import { afterEach, describe, expect, it } from "vitest";
import { createTestRig, firstText, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";
import type { View } from "./gateway.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const ALICE: Principal = {
  tokenId: "alice",
  threadId: null,
  projectId: null,
  hostId: null,
};
const RESTART_WORDING = /interrupted by a restart of bb/u;
const VIEWS: { label: string; view: View; name: string; uri: string }[] = [
  {
    label: "aggregate",
    view: { kind: "aggregate" },
    name: "fake__ask_color",
    uri: "fake+fixture://greeting",
  },
  {
    label: "one-connection",
    view: { kind: "connection", slug: "fake" },
    name: "ask_color",
    uri: "fixture://greeting",
  },
];

function legacyPost(
  current: TestRig,
  body: unknown,
  sessionId?: string,
): Promise<Response> {
  return current.gateway.handle(
    new Request("http://gateway.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
      },
      body: JSON.stringify(body),
    }),
    { kind: "aggregate" },
    ALICE,
  );
}

async function legacySession(current: TestRig): Promise<string> {
  const reply = await legacyPost(current, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: { elicitation: { form: {} } },
      clientInfo: { name: "restart-test", version: "1.0.0" },
    },
  });
  const sessionId = reply.headers.get("mcp-session-id");
  await reply.text();
  if (sessionId === null) throw new Error("no session");
  await legacyPost(
    current,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    sessionId,
  );
  return sessionId;
}

async function readToEnd(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return text;
    text += decoder.decode(chunk.value);
  }
}

describe("a restart of bb", () => {
  describe.each(VIEWS)("$label view", ({ view, name, uri }) => {
    it("ends a call parked on a legacy server: the retry says so in bb's words, and a new call asks again", async () => {
      rig = createTestRig({ servers: { fake: "legacy" } });
      const first = await modernRequest(rig.gateway, {
        view,
        principal: ALICE,
        method: "tools/call",
        params: { name, arguments: {} },
      });
      expect(first.result?.resultType).toBe("input_required");
      const callsBefore = rig.servers.fake?.received.filter(
        (request) => request.rpcMethod === "tools/call",
      ).length;
      rig.restart();
      const retried = await modernRequest(rig.gateway, {
        view,
        principal: ALICE,
        method: "tools/call",
        params: {
          name,
          arguments: {},
          requestState: String(first.result?.requestState),
          inputResponses: {
            question: { action: "accept", content: { color: "teal" } },
          },
        },
      });
      expect(retried.result?.isError).toBe(true);
      expect(JSON.stringify(retried.result?.content)).toMatch(RESTART_WORDING);
      expect(
        rig.servers.fake?.received.filter(
          (request) => request.rpcMethod === "tools/call",
        ).length,
      ).toBe(callsBefore);
      const again = await modernRequest(rig.gateway, {
        view,
        principal: ALICE,
        method: "tools/call",
        params: { name, arguments: {} },
      });
      expect(again.result?.resultType).toBe("input_required");
    });

    it.each(ERAS)(
      "ends a modern client's resource subscription and lets go of the %s server's, and listening again subscribes anew",
      async (serverEra) => {
        rig = createTestRig({
          servers: { fake: serverEra },
          subscriptions: ["fake"],
        });
        const server = rig.servers.fake;
        if (server === undefined) throw new Error("no server");
        const before = await rig.connect({ era: "modern", view });
        const seenBefore: string[] = [];
        before.setNotificationHandler(
          "notifications/resources/updated",
          (notification) => {
            seenBefore.push(notification.params.uri);
          },
        );
        await before.listen({ resourceSubscriptions: [uri] });
        await expect
          .poll(() =>
            serverEra === "legacy"
              ? server.subscriptions.subscribed.length
              : server.openListens(),
          )
          .toBeGreaterThan(0);
        rig.restart();
        if (serverEra === "legacy") {
          await expect.poll(() => server.heldSubscriptions()).toBe(0);
        } else {
          await expect.poll(() => server.openListens()).toBe(0);
        }
        const after = await rig.connect({ era: "modern", view });
        const seenAfter: string[] = [];
        after.setNotificationHandler(
          "notifications/resources/updated",
          (notification) => {
            seenAfter.push(notification.params.uri);
          },
        );
        await after.listen({ resourceSubscriptions: [uri] });
        if (serverEra === "legacy") {
          expect(server.subscriptions.subscribed).toEqual([
            "fixture://greeting",
            "fixture://greeting",
          ]);
        }
        server.updateResource("fixture://greeting");
        await expect.poll(() => seenAfter).toEqual([uri]);
        expect(seenBefore).toEqual([]);
      },
    );
  });

  it("ends each of its sessions on a legacy server with DELETE", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const result = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: ALICE,
      method: "tools/call",
      params: { name: "fake__echo", arguments: { text: "hi" } },
    });
    expect(result.result?.isError).not.toBe(true);
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const opened = server.received.filter(
      (request) => request.rpcMethod === "initialize",
    ).length;
    expect(opened).toBeGreaterThan(0);
    rig.restart();
    await expect
      .poll(
        () =>
          new Set(
            server.received
              .filter((request) => request.method === "DELETE")
              .map((request) => request.headers["mcp-session-id"]),
          ).size,
      )
      .toBe(opened);
  });

  it("refuses a requestState whose time ran out as not valid, not as a restart", async () => {
    let clock = 1_000_000;
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: { parkTtlMs: 1_000, now: () => clock },
    });
    const ask = { name: "fake__ask_color", arguments: {} };
    const first = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: ALICE,
      method: "tools/call",
      params: ask,
    });
    clock += 5_000;
    rig.restart();
    const late = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: ALICE,
      method: "tools/call",
      params: {
        ...ask,
        requestState: String(first.result?.requestState),
        inputResponses: {
          question: { action: "accept", content: { color: "teal" } },
        },
      },
    });
    expect(late.error?.code).toBe(-32602);
    expect(late.error?.message).toMatch(/requestState is not valid/u);
  });

  it("re-creates a legacy client's session after a restart, with what the client declared, and tells it the lists changed", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    let changed = 0;
    const asked: unknown[] = [];
    const client = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
      principal: ALICE,
      answer: (params) => {
        asked.push(params);
        return { action: "accept", content: { color: "teal" } };
      },
      onToolsChanged: () => {
        changed += 1;
      },
    });
    expect(
      firstText(
        await client.callTool({ name: "fake__echo", arguments: { text: "a" } }),
      ),
    ).toBe("echo(legacy): a");
    expect(rig.legacySessions.size()).toBe(1);

    rig.restart();
    expect(
      firstText(
        await client.callTool({ name: "fake__echo", arguments: { text: "b" } }),
      ),
    ).toBe("echo(legacy): b");
    expect(
      firstText(
        await client.callTool({ name: "fake__ask_color", arguments: {} }),
      ),
    ).toBe("colour(legacy): teal");
    expect(asked).toHaveLength(1);
    expect(
      rig.events.filter((entry) => entry.event === "legacy-session-recreated"),
    ).toHaveLength(1);
    await expect.poll(() => changed, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(rig.legacySessions.hashes().join(" ")).not.toContain(
      client.transport?.sessionId ?? "none",
    );
  });

  it("re-creates a legacy client's session once when its stream and a call arrive together after a restart, so later list changes reach that stream", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const current = rig;
    const sessionId = await legacySession(current);
    current.restart();
    const [stream, call] = await Promise.all([
      current.gateway.handle(
        new Request("http://gateway.test/mcp", {
          method: "GET",
          headers: {
            accept: "text/event-stream",
            "mcp-protocol-version": "2025-11-25",
            "mcp-session-id": sessionId,
          },
        }),
        { kind: "aggregate" },
        ALICE,
      ),
      legacyPost(
        current,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "fake__echo", arguments: { text: "together" } },
        },
        sessionId,
      ),
    ]);
    expect(stream.status).toBe(200);
    expect(await call.text()).toContain("echo(legacy): together");
    expect(
      current.events.filter(
        (entry) => entry.event === "legacy-session-recreated",
      ),
    ).toHaveLength(1);
    if (stream.body === null) throw new Error("no stream");
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    const changes = (): number =>
      seen.split("notifications/tools/list_changed").length - 1;
    while (changes() < 1) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("the stream ended");
      seen += decoder.decode(chunk.value);
    }
    current.add("more", "legacy");
    const later = (async () => {
      while (changes() < 2) {
        const chunk = await reader.read();
        if (chunk.done) return false;
        seen += decoder.decode(chunk.value);
      }
      return true;
    })();
    const timeout = new Promise<false>((resolve) =>
      setTimeout(() => resolve(false), 2_000),
    );
    expect(await Promise.race([later, timeout])).toBe(true);
    await reader.cancel();
  });

  it("never re-creates the session of a revoked token after a restart", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const current = rig;
    const revoked = await legacySession(current);
    const other = { ...ALICE, tokenId: "bob" };
    const kept = await current.gateway.handle(
      new Request("http://gateway.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "bob", version: "1" },
          },
        }),
      }),
      { kind: "aggregate" },
      other,
    );
    await kept.text();
    expect(current.legacySessions.size()).toBe(2);
    expect(await current.gateway.endToken(ALICE.tokenId)).toBeGreaterThan(0);
    expect(current.legacySessions.size()).toBe(1);
    current.restart();
    const gone = await legacyPost(
      current,
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      revoked,
    );
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({ error: { code: -32001 } });
    expect(
      current.events.filter(
        (entry) => entry.event === "legacy-session-recreated",
      ),
    ).toHaveLength(0);
  });

  it("never re-creates a session that was closed, belongs to another token or view, or was idle too long", async () => {
    let at = 1_800_000_000_000;
    rig = createTestRig({
      servers: { fake: "legacy" },
      gateway: { now: () => at },
    });
    const current = rig;
    const listWith = (
      sessionId: string,
      principal = ALICE,
      view: View = { kind: "aggregate" },
    ) =>
      current.gateway.handle(
        new Request("http://gateway.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-11-25",
            "mcp-session-id": sessionId,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 9,
            method: "tools/list",
            params: {},
          }),
        }),
        view,
        principal,
      );
    const closed = await legacySession(current);
    const deleted = await current.gateway.handle(
      new Request("http://gateway.test/mcp", {
        method: "DELETE",
        headers: {
          "mcp-protocol-version": "2025-11-25",
          "mcp-session-id": closed,
        },
      }),
      { kind: "aggregate" },
      ALICE,
    );
    expect(deleted.status).toBe(200);
    const kept = await legacySession(current);
    const idle = await legacySession(current);
    current.restart();

    const gone = await listWith(closed);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toMatchObject({ error: { code: -32001 } });
    expect(
      (await listWith(kept, { ...ALICE, tokenId: "mallory" })).status,
    ).toBe(404);
    expect(
      (await listWith(kept, ALICE, { kind: "connection", slug: "fake" }))
        .status,
    ).toBe(404);
    const back = await listWith(kept);
    expect(back.status).toBe(200);
    await back.text();

    at += 31 * 60_000;
    current.restart();
    expect((await listWith(idle)).status).toBe(404);
    expect(
      rig.events.filter((entry) => entry.event === "legacy-session-recreated"),
    ).toHaveLength(1);
  });

  it("answers a legacy client's call that waits for its answer in bb's words before its stream closes, and tells the server the call was cancelled", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const sessionId = await legacySession(rig);
    const call = await legacyPost(
      rig,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "fake__ask_color", arguments: {} },
      },
      sessionId,
    );
    if (call.body === null) throw new Error("no stream");
    const reader = call.body.getReader();
    let seen = "";
    const decoder = new TextDecoder();
    while (!seen.includes("elicitation/create")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("the stream ended before the question");
      seen += decoder.decode(chunk.value);
    }
    reader.releaseLock();
    rig.restart();
    const rest = await readToEnd(call.body);
    const answer = rest
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line): unknown => JSON.parse(line.slice(5)))
      .find(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "id" in message &&
          message.id === 2,
      );
    expect(answer).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(answer)).toMatch(RESTART_WORDING);
    await expect
      .poll(
        () =>
          rig?.servers.fake?.received.filter(
            (request) => request.rpcMethod === "notifications/cancelled",
          ).length,
      )
      .toBe(1);
  });
});
