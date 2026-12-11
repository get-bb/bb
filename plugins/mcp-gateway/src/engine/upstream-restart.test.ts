import type { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { createTestRig, firstText } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { View } from "./gateway.js";
import { exposedUri } from "./names.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const aggregate: View = { kind: "aggregate" };
const GREETING = "fixture://greeting";

function updates(client: Client): string[] {
  const seen: string[] = [];
  client.setNotificationHandler(
    "notifications/resources/updated",
    (notification) => {
      seen.push(notification.params.uri);
    },
  );
  return seen;
}

async function subscribe(
  client: Client,
  era: "modern" | "legacy",
  uri: string,
): Promise<void> {
  if (era === "legacy") await client.subscribeResource({ uri });
  else await client.listen({ resourceSubscriptions: [uri] });
}

function initializes(current: TestRig): number {
  return (current.servers.fake?.received ?? []).filter(
    (request) => request.rpcMethod === "initialize",
  ).length;
}

describe("a server that restarts", () => {
  describe.each(ERAS)("%s server", (serverEra) => {
    it.each(ERAS)(
      "keeps answering a %s client's calls once, without running any twice",
      async (clientEra) => {
        rig = createTestRig({ servers: { fake: serverEra } });
        const server = rig.servers.fake;
        if (server === undefined) throw new Error("no server");
        const client = await rig.connect({ era: clientEra, view: aggregate });
        const before = await client.callTool({
          name: "fake__echo",
          arguments: { text: "before" },
        });
        expect(firstText(before)).toBe(`echo(${serverEra}): before`);
        await server.restart();
        const after = await client.callTool({
          name: "fake__echo",
          arguments: { text: "after" },
        });
        expect(after.isError ?? false).toBe(false);
        expect(firstText(after)).toBe(`echo(${serverEra}): after`);
        const counted = await client.callTool({
          name: "fake__slow_count",
          arguments: { steps: 1, delayMs: 0 },
        });
        expect(firstText(counted)).toBe("counted to 1");
        expect(server.started).toEqual(["slow_count"]);
        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toContain("fake__echo");
      },
    );

    it.each(ERAS)(
      "keeps telling a %s client about the resource it watches",
      async (clientEra) => {
        rig = createTestRig({
          servers: { fake: serverEra },
          subscriptions: ["fake"],
        });
        const server = rig.servers.fake;
        if (server === undefined) throw new Error("no server");
        const client = await rig.connect({ era: clientEra, view: aggregate });
        const seen = updates(client);
        const uri = exposedUri("fake", GREETING);
        await subscribe(client, clientEra, uri);
        server.updateResource(GREETING);
        await expect.poll(() => seen).toEqual([uri]);
        await server.restart();
        await client.callTool({
          name: "fake__echo",
          arguments: { text: "wake" },
        });
        await expect
          .poll(() => {
            server.updateResource(GREETING);
            return seen.length;
          })
          .toBeGreaterThan(1);
        expect(new Set(seen)).toEqual(new Set([uri]));
      },
    );
  });

  it.each(ERAS)(
    "ends a call that a %s server was running when it restarted, and never runs it again",
    async (serverEra) => {
      rig = createTestRig({ servers: { fake: serverEra } });
      const server = rig.servers.fake;
      if (server === undefined) throw new Error("no server");
      const client = await rig.connect({ era: "modern", view: aggregate });
      const started = Date.now();
      const call = client
        .callTool({
          name: "fake__slow_count",
          arguments: { steps: 20, delayMs: 50 },
        })
        .then(
          (result) => (result.isError === true ? "error" : firstText(result)),
          () => "error",
        );
      await expect.poll(() => server.started).toEqual(["slow_count"]);
      await server.restart();
      expect(await call).toBe("error");
      expect(Date.now() - started).toBeLessThan(5_000);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(server.started).toEqual(["slow_count"]);
      const after = await client.callTool({
        name: "fake__echo",
        arguments: { text: "after" },
      });
      expect(firstText(after)).toBe(`echo(${serverEra}): after`);
    },
  );

  it("ends a call a resumable legacy server was running when it restarted, once bb cannot resume its reply", async () => {
    rig = createTestRig({ servers: { fake: "legacy" }, resumable: ["fake"] });
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const client = await rig.connect({ era: "modern", view: aggregate });
    const call = client
      .callTool({
        name: "fake__slow_count",
        arguments: { steps: 20, delayMs: 50 },
      })
      .then(
        (result) => (result.isError === true ? firstText(result) : "answered"),
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      );
    await expect.poll(() => server.started).toEqual(["slow_count"]);
    await server.restart();
    expect(await call).toMatch(/forgot bb's session before it answered/u);
    expect(server.started).toEqual(["slow_count"]);
  });

  it("answers in plain words, without looping, when a legacy server forgets every session", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const client = await rig.connect({ era: "modern", view: aggregate });
    await client.callTool({ name: "fake__echo", arguments: { text: "one" } });
    const opened = initializes(rig);
    server.forgetSessions(true);
    const refused = await client
      .callTool({ name: "fake__echo", arguments: { text: "two" } })
      .then(
        (result) => (result.isError === true ? firstText(result) : "answered"),
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      );
    expect(refused).toMatch(/fake.*forgot|forgot.*fake/iu);
    expect(refused).not.toMatch(/POSTing|Session not found/u);
    expect(initializes(rig) - opened).toBeLessThanOrEqual(1);
    server.forgetSessions(false);
    const back = await client.callTool({
      name: "fake__echo",
      arguments: { text: "three" },
    });
    expect(firstText(back)).toBe("echo(legacy): three");
  });
});
