import {
  ProtocolErrorCode,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ANONYMOUS,
  collectGarbage,
  createTestRig,
  modernRequest,
} from "../testing/harness.js";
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
const oneConnection: View = { kind: "connection", slug: "fake" };

const VIEWS = [
  {
    label: "aggregate",
    view: aggregate,
    uri: (uri: string) => exposedUri("fake", uri),
    logger: "fake/steps",
  },
  {
    label: "one connection",
    view: oneConnection,
    uri: (uri: string) => uri,
    logger: "steps",
  },
] as const;

const pageSchema = z.object({
  nextCursor: z.string().optional(),
});
const namedSchema = z.array(z.object({ name: z.string() }));
const uriSchema = z.array(z.object({ uri: z.string() }));
const templateSchema = z.array(z.object({ uriTemplate: z.string() }));

const LISTS = [
  {
    method: "tools/list",
    key: "tools",
    ids: (items: unknown) => namedSchema.parse(items).map((item) => item.name),
  },
  {
    method: "resources/list",
    key: "resources",
    ids: (items: unknown) => uriSchema.parse(items).map((item) => item.uri),
  },
  {
    method: "resources/templates/list",
    key: "resourceTemplates",
    ids: (items: unknown) =>
      templateSchema.parse(items).map((item) => item.uriTemplate),
  },
  {
    method: "prompts/list",
    key: "prompts",
    ids: (items: unknown) => namedSchema.parse(items).map((item) => item.name),
  },
] as const;

async function walk(
  current: TestRig,
  view: View,
  list: (typeof LISTS)[number],
): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    const reply = await modernRequest(current.gateway, {
      view,
      principal: ANONYMOUS,
      method: list.method,
      params: cursor === undefined ? {} : { cursor },
    });
    expect(reply.error).toBeUndefined();
    pages += 1;
    ids.push(...list.ids(reply.result?.[list.key]));
    cursor = pageSchema.parse(reply.result).nextCursor;
    if (cursor === undefined) return { ids, pages };
    expect(pages).toBeLessThan(100);
  }
}

describe("pagination", () => {
  it("pages each aggregate list, and a client that follows the cursors gets everything", async () => {
    const servers = { fake: "modern", other: "legacy" } as const;
    rig = createTestRig({ servers });
    const whole: Record<string, string[]> = {};
    for (const list of LISTS) {
      const { ids, pages } = await walk(rig, aggregate, list);
      expect(pages).toBe(1);
      whole[list.method] = ids;
    }
    await rig.close();
    rig = createTestRig({
      servers,
      gateway: { toolsPageSize: 3, listPageSize: 1 },
    });
    for (const list of LISTS) {
      const expected = whole[list.method] ?? [];
      const { ids, pages } = await walk(rig, aggregate, list);
      expect(ids).toEqual(expected);
      expect(new Set(ids).size).toBe(ids.length);
      expect(pages).toBe(
        Math.max(
          1,
          Math.ceil(expected.length / (list.method === "tools/list" ? 3 : 1)),
        ),
      );
    }
    expect(whole["tools/list"]?.length).toBeGreaterThan(3);

    for (const era of ERAS) {
      const client = await rig.connect({ era, view: aggregate });
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(
        whole["tools/list"],
      );
      expect(
        (await client.listResources()).resources.map((item) => item.uri),
      ).toEqual(whole["resources/list"]);
      expect(
        (await client.listResourceTemplates()).resourceTemplates.map(
          (item) => item.uriTemplate,
        ),
      ).toEqual(whole["resources/templates/list"]);
      expect(
        (await client.listPrompts()).prompts.map((item) => item.name),
      ).toEqual(whole["prompts/list"]);
    }
  });

  it("refuses a cursor bb did not make, or made for another list", async () => {
    rig = createTestRig({
      servers: { fake: "modern" },
      gateway: { toolsPageSize: 1, listPageSize: 1 },
    });
    const first = await modernRequest(rig.gateway, {
      view: aggregate,
      principal: ANONYMOUS,
      method: "tools/list",
      params: {},
    });
    const cursor = pageSchema.parse(first.result).nextCursor;
    expect(cursor).toBeDefined();
    for (const [method, bad] of [
      ["tools/list", "next"],
      ["tools/list", cursor + "x"],
      ["tools/list", "999." + (cursor ?? "").split(".")[1]],
      ["prompts/list", cursor],
      ["resources/list", ""],
    ] as const) {
      const reply = await modernRequest(rig.gateway, {
        view: aggregate,
        principal: ANONYMOUS,
        method,
        params: { cursor: bad },
      });
      expect(reply.error?.code).toBe(ProtocolErrorCode.InvalidParams);
    }
    const legacy = await rig.connect({ era: "legacy", view: aggregate });
    await expect(legacy.listPrompts({ cursor: "next" })).rejects.toMatchObject({
      code: ProtocolErrorCode.InvalidParams,
    });
  });

  it.each(ERAS)(
    "reads every page of a %s server that pages its lists",
    async (server) => {
      rig = createTestRig({
        servers: { fake: server, plain: server },
        pageSize: { fake: 2 },
      });
      const tools = (await walk(rig, aggregate, LISTS[0])).ids;
      const fake = tools.filter((name) => name.startsWith("fake__"));
      const plain = tools.filter((name) => name.startsWith("plain__"));
      expect(fake.map((name) => name.slice(6))).toEqual(
        plain.map((name) => name.slice(7)),
      );
      expect(fake.length).toBeGreaterThan(2);
      const cursors = rig.servers.fake?.received.filter(
        (request) =>
          request.rpcMethod === "tools/list" &&
          JSON.stringify(request.body).includes('"cursor"'),
      );
      expect(cursors?.length).toBeGreaterThan(0);

      const whole = await walk(rig, oneConnection, LISTS[0]);
      expect(whole.ids).toEqual(fake.map((name) => name.slice(6)));
      const page = await modernRequest(rig.gateway, {
        view: oneConnection,
        principal: ANONYMOUS,
        method: "tools/list",
        params: { cursor: "2" },
      });
      expect(LISTS[0].ids(page.result?.tools)).toEqual(whole.ids.slice(2, 4));
      expect(pageSchema.parse(page.result).nextCursor).toBe("4");
    },
  );

  it("pages a list extension such as skills/list", async () => {
    rig = createTestRig({
      servers: { fake: "modern", other: "modern" },
      skills: ["fake", "other"],
      gateway: { listPageSize: 1 },
    });
    const uris: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const reply = await modernRequest(rig.gateway, {
        view: aggregate,
        principal: ANONYMOUS,
        method: "skills/list",
        params: cursor === undefined ? {} : { cursor },
      });
      expect(reply.error).toBeUndefined();
      pages += 1;
      uris.push(
        ...z
          .object({ skills: uriSchema })
          .parse(reply.result)
          .skills.map((skill) => skill.uri),
      );
      cursor = pageSchema.parse(reply.result).nextCursor;
    } while (cursor !== undefined && pages < 20);
    expect(pages).toBe(uris.length);
    expect(uris.length).toBe(4);
    expect(new Set(uris).size).toBe(4);
  });
});

const GREETING = "fixture://greeting";

async function subscribe(
  client: Client,
  era: "modern" | "legacy",
  uri: string,
): Promise<() => Promise<void>> {
  if (era === "legacy") {
    await client.subscribeResource({ uri });
    return async () => {
      await client.unsubscribeResource({ uri });
    };
  }
  const subscription = await client.listen({ resourceSubscriptions: [uri] });
  return async () => {
    await subscription.close();
  };
}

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

describe("resource subscriptions", () => {
  describe.each(VIEWS)("$label view", ({ view, uri }) => {
    describe.each(ERAS)("%s client", (clientEra) => {
      it.each(ERAS)(
        "is told when a %s server's resource changes, until it stops listening",
        async (serverEra) => {
          rig = createTestRig({
            servers: { fake: serverEra },
            subscriptions: ["fake"],
          });
          const server = rig.servers.fake;
          if (server === undefined) throw new Error("no server");
          const client = await rig.connect({ era: clientEra, view });
          const seen = updates(client);
          const stop = await subscribe(client, clientEra, uri(GREETING));
          if (serverEra === "legacy") {
            expect(server.subscriptions.subscribed).toEqual([GREETING]);
          } else {
            expect(
              server.received.some(
                (request) =>
                  request.rpcMethod === "subscriptions/listen" &&
                  JSON.stringify(request.body).includes(GREETING),
              ),
            ).toBe(true);
          }
          server.updateResource("fixture://elsewhere");
          server.updateResource(GREETING);
          await expect.poll(() => seen).toEqual([uri(GREETING)]);
          await stop();
          if (serverEra === "legacy") {
            await expect
              .poll(() => server.subscriptions.unsubscribed)
              .toEqual([GREETING]);
          } else {
            await expect
              .poll(
                () =>
                  server.received.filter(
                    (request) =>
                      request.rpcMethod === "subscriptions/listen" &&
                      JSON.stringify(request.body).includes(GREETING),
                  ).length,
              )
              .toBe(1);
          }
          server.updateResource(GREETING);
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(seen).toEqual([uri(GREETING)]);
        },
      );
    });
  });

  it("holds one subscription upstream for every client watching the same resource", async () => {
    rig = createTestRig({
      servers: { fake: "legacy" },
      subscriptions: ["fake"],
    });
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const first = await rig.connect({ era: "legacy", view: aggregate });
    const second = await rig.connect({ era: "modern", view: aggregate });
    const third = await rig.connect({ era: "legacy", view: oneConnection });
    const seen = [updates(first), updates(second), updates(third)];
    const stops = [
      await subscribe(first, "legacy", exposedUri("fake", GREETING)),
      await subscribe(second, "modern", exposedUri("fake", GREETING)),
      await subscribe(third, "legacy", GREETING),
    ];
    expect(server.subscriptions.subscribed).toEqual([GREETING]);
    server.updateResource(GREETING);
    await expect
      .poll(() => seen)
      .toEqual([
        [exposedUri("fake", GREETING)],
        [exposedUri("fake", GREETING)],
        [GREETING],
      ]);
    await stops[0]?.();
    await stops[1]?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.subscriptions.unsubscribed).toEqual([]);
    await stops[2]?.();
    await expect
      .poll(() => server.subscriptions.unsubscribed)
      .toEqual([GREETING]);
  });

  it("answers a subscribe to a legacy server only once that server can send the change", async () => {
    rig = createTestRig({
      servers: { fake: "legacy" },
      subscriptions: ["fake"],
      standaloneStreamDelayMs: 300,
    });
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const client = await rig.connect({ era: "modern", view: aggregate });
    const seen = updates(client);
    await subscribe(client, "modern", exposedUri("fake", GREETING));
    server.updateResource(GREETING);
    await expect.poll(() => seen).toEqual([exposedUri("fake", GREETING)]);
  });

  it("lets go upstream when a modern client stops listening, also after a garbage collection", async () => {
    rig = createTestRig({
      servers: { fake: "legacy" },
      subscriptions: ["fake"],
    });
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const client = await rig.connect({ era: "modern", view: aggregate });
    const stop = await subscribe(
      client,
      "modern",
      exposedUri("fake", GREETING),
    );
    expect(server.subscriptions.subscribed).toEqual([GREETING]);
    await collectGarbage();
    await stop();
    await expect
      .poll(() => server.subscriptions.unsubscribed)
      .toEqual([GREETING]);
  });

  it("lets go upstream when a legacy client ends its session", async () => {
    rig = createTestRig({
      servers: { fake: "legacy" },
      subscriptions: ["fake"],
    });
    const server = rig.servers.fake;
    if (server === undefined) throw new Error("no server");
    const client = await rig.connect({ era: "legacy", view: aggregate });
    await subscribe(client, "legacy", exposedUri("fake", GREETING));
    expect(server.subscriptions.subscribed).toEqual([GREETING]);
    const { transport } = client;
    if (!(transport instanceof StreamableHTTPClientTransport))
      throw new Error("not an HTTP client");
    await transport.terminateSession();
    await expect
      .poll(() => server.subscriptions.unsubscribed)
      .toEqual([GREETING]);
  });

  it("refuses an address bb cannot reach, and a server that offers no subscriptions", async () => {
    rig = createTestRig({ servers: { fake: "legacy", plain: "legacy" } });
    const client = await rig.connect({ era: "legacy", view: aggregate });
    await expect(
      client.subscribeResource({ uri: "nowhere+fixture://greeting" }),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
    await expect(
      client.subscribeResource({ uri: exposedUri("plain", GREETING) }),
    ).rejects.toMatchObject({ code: ProtocolErrorCode.MethodNotFound });
    const connection = await rig.connect({
      era: "legacy",
      view: oneConnection,
    });
    expect(connection.getServerCapabilities()?.resources?.subscribe).toBe(
      undefined,
    );
  });
});

const messageSchema = z.object({
  method: z.literal("notifications/message"),
  params: z.object({
    level: z.string(),
    logger: z.string().optional(),
    data: z.unknown(),
  }),
});

describe("log messages", () => {
  describe.each(VIEWS)("$label view", ({ view, logger }) => {
    it.each(ERAS)(
      "pass a %s server's messages to a legacy client at the level it set",
      async (serverEra) => {
        rig = createTestRig({
          servers: { fake: serverEra },
          logging: ["fake"],
        });
        const client = await rig.connect({ era: "legacy", view });
        expect(client.getServerCapabilities()?.logging).toEqual({});
        const seen: unknown[] = [];
        client.setNotificationHandler("notifications/message", (message) => {
          seen.push(message.params);
        });
        await client.setLoggingLevel("info");
        await client.callTool({
          name: view.kind === "aggregate" ? "fake__log_steps" : "log_steps",
          arguments: {},
        });
        await expect
          .poll(() => seen)
          .toEqual([
            { level: "info", logger, data: "step at info" },
            { level: "warning", logger, data: "step at warning" },
          ]);
      },
    );

    it.each(ERAS)(
      "pass a %s server's messages to a modern client only for a request that asked",
      async (serverEra) => {
        rig = createTestRig({
          servers: { fake: serverEra },
          logging: ["fake"],
        });
        const name =
          view.kind === "aggregate" ? "fake__log_steps" : "log_steps";
        const quiet = await modernRequest(rig.gateway, {
          view,
          principal: ANONYMOUS,
          method: "tools/call",
          params: { name, arguments: {} },
        });
        expect(quiet.error).toBeUndefined();
        expect(quiet.messages).toEqual([]);
        const asked = await modernRequest(rig.gateway, {
          view,
          principal: ANONYMOUS,
          method: "tools/call",
          params: { name, arguments: {} },
          logLevel: "warning",
        });
        expect(asked.error).toBeUndefined();
        expect(
          asked.messages.map((message) => messageSchema.parse(message).params),
        ).toEqual([{ level: "warning", logger, data: "step at warning" }]);
      },
    );
  });
});
