/**
 * The box's own MCP server (docs/protocol/2-calls.md, "Over MCP"): `POST /mcp`, taking a token
 * that acts as a person, with three tools made from the catalog. Tested with two real clients,
 * the official SDK's and pi-mcp's (the one Do Code's threads use), and always against what the
 * HTTP API answers the same token: `GET /api/w/<ws>/apis`, the catalog route, and a call.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { appArchive } from "./archives.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  raw,
  type Running,
  withTwo,
} from "./platform.ts";

const open: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const client of open.splice(0)) await client.close().catch(() => {});
  await cleanUp();
});

const start = async () => {
  const two = await withTwo({
    apps: appsDir(fixture("apps", "minter"), fixture("apps", "everywhere")),
  });
  await two.platform.waitFor(/\[minter\] ready on/);
  await two.platform.waitFor(/\[everywhere\] ready on/);
  return two;
};

/** A token that acts as `person`, asked for by `app`'s backend. */
const tokenFor = async (
  platform: Running,
  person: Person,
  workspace: string,
  app = "minter",
  label = "thread th_1",
) => {
  const asked = await frameCall(
    platform.url,
    await person.frameToken(app),
    `/api/w/${workspace}/test.bb.${app}/token`,
    { label },
  );
  if (asked.status !== 200) throw new Error(JSON.stringify(asked.body));
  return asked.body.token as string;
};

/** The HTTP API with the same token. */
const http = async (
  platform: Running,
  token: string | undefined,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const response = await fetch(platform.url + path, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined
      ? {}
      : {
          body:
            body instanceof Uint8Array
              ? (body as Uint8Array<ArrayBuffer>)
              : JSON.stringify(body),
        }),
  });
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON.
  }
  return { status: response.status, body: parsed, headers: response.headers };
};

const call = (
  platform: Running,
  token: string,
  workspace: string,
  api: string,
  operation: string,
  input: unknown = {},
) =>
  http(
    platform,
    token,
    "POST",
    `/api/w/${workspace}/${api}/${operation}`,
    input,
  );

/** The official SDK's client, connected with `token`. */
const sdkClient = async (platform: Running, token: string) => {
  const client = new Client({ name: "bb-box-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${platform.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  open.push(client);
  return client;
};

/** pi-mcp's client, as Do Code's connectors open one. */
const piClient = async (platform: Running, token: string) => {
  const client = new McpClient({ name: "bb-box-test", version: "1" });
  await client.connect(
    new StreamableHttpTransport({
      url: `${platform.url}/mcp`,
      headers: { authorization: `Bearer ${token}` },
      openGetStream: false,
    }),
  );
  open.push(client);
  return client;
};

type Tooling = {
  callTool: (...args: any[]) => Promise<any>;
};
const tool = async (
  client: Client | McpClient,
  name: string,
  args: Record<string, unknown> = {},
) => {
  const result =
    client instanceof Client
      ? await client.callTool({ name, arguments: args })
      : await (client as unknown as Tooling).callTool(name, args);
  return result as {
    content: Array<{ type: string; text: string }>;
    structuredContent: any;
    isError?: boolean;
  };
};

/** What `list_apis` should say, made from what `GET /apis` says to the same token. */
const shortOf = (apis: any, origin: string) => ({
  workspace: apis.workspace,
  caller: apis.caller,
  apis: apis.apis.map((api: any) => ({
    name: api.name,
    app: api.app,
    appName: api.appName,
    ...(api.description === undefined ? {} : { description: api.description }),
    operations: api.operations.map((op: any) => ({
      name: op.name,
      kind: op.kind,
      ...(op.description === undefined ? {} : { description: op.description }),
      holds: op.holds,
      ...(op.refusal === undefined ? {} : { refusal: op.refusal }),
    })),
    ...(api.topics.length === 0
      ? {}
      : {
          topics: api.topics.map((topic: any) => ({
            name: topic.name,
            ...(topic.description === undefined
              ? {}
              : { description: topic.description }),
            keyed: topic.keyed,
            holds: topic.holds,
            ...(topic.refusal === undefined ? {} : { refusal: topic.refusal }),
          })),
        }),
    ...(api.raw.length === 0
      ? {}
      : {
          raw: api.raw.map((route: any) => ({
            prefix: route.prefix,
            ...(route.description === undefined
              ? {}
              : { description: route.description }),
            holds: route.holds,
            ...(route.refusal === undefined ? {} : { refusal: route.refusal }),
            url: origin + route.path,
          })),
        }),
  })),
});

/** `list_apis` without its closing sentence about HTTP. */
const listed = async (client: Client | McpClient) => {
  const { structuredContent, isError } = await tool(client, "list_apis");
  expect(isError).toBeFalsy();
  const { overHttp, ...rest } = structuredContent;
  expect(overHttp).toContain("Authorization: Bearer");
  return rest;
};

describe("the MCP server", () => {
  test("the SDK's client lists the tools and the APIs, describes one, and calls a query and a mutation of an app and of app.bb.box", async () => {
    const { platform, ada, workspace } = await start();
    const token = await tokenFor(platform, ada, workspace);
    const client = await sdkClient(platform, token);
    expect(client.getServerVersion()?.name).toBe("bb-box");
    expect(client.getInstructions()).toContain("app.bb.box/guide");
    const { tools } = await client.listTools();
    expect(tools.map((one) => one.name)).toEqual([
      "list_apis",
      "describe_api",
      "call_operation",
    ]);
    for (const one of tools)
      expect(one.description!.length).toBeGreaterThan(200);

    // The list is what GET /apis says, made short.
    const apis = await http(platform, token, "GET", `/api/w/${workspace}/apis`);
    expect(await listed(client)).toEqual(shortOf(apis.body, platform.url));

    // Addresses are on the box's public address, whatever name the client came by.
    const byOtherName = await raw(
      platform.port,
      "POST",
      "/mcp",
      {
        host: `localhost:${platform.port}`,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_apis", arguments: {} },
      }),
    );
    const minterListed = byOtherName.body.result.structuredContent.apis.find(
      (api: { name: string }) => api.name === "test.bb.minter",
    );
    expect(minterListed.raw[0].url).toBe(
      `${platform.url}/api/w/${workspace}/raw/minter/echo`,
    );

    // One API in full: the catalog as the catalog route gives this token, and who holds what.
    const catalog = (
      await http(
        platform,
        token,
        "GET",
        `/api/w/${workspace}/catalog/test.bb.minter`,
      )
    ).body;
    const whole = (
      await tool(client, "describe_api", { api: "test.bb.minter" })
    ).structuredContent;
    expect(whole).toMatchObject({
      name: "test.bb.minter",
      app: "minter",
      appName: "Minter",
      description: catalog.description,
      permissions: catalog.permissions,
    });
    expect(Object.keys(whole.operations).sort()).toEqual(["reset", "whoami"]);
    expect(whole.operations.whoami).toMatchObject({
      ...catalog.operations.whoami,
      holds: true,
    });
    expect(Object.keys(whole.topics)).toEqual(["ticks"]);
    expect(whole.raw).toEqual([
      {
        ...catalog.raw[0],
        holds: true,
        url: `${platform.url}/api/w/${workspace}/raw/minter/echo`,
      },
    ]);
    // One operation: its schemas, its permission, its refusals.
    const one = (
      await tool(client, "describe_api", {
        api: "test.bb.minter",
        operation: "whoami",
      })
    ).structuredContent;
    expect(one).toMatchObject({
      api: "test.bb.minter",
      operation: "whoami",
      kind: "query",
      description: catalog.operations.whoami.description,
      input: catalog.operations.whoami.input,
      output: catalog.operations.whoami.output,
      permission: { name: "use", title: "Use it", holds: true },
    });
    expect(one.refusals.map((refusal: any) => refusal.name)).toContain(
      "Forbidden",
    );

    // Calls: the answer as HTTP gives it, as structured content and as text.
    for (const [api, operation] of [
      ["test.bb.minter", "whoami"],
      ["test.bb.minter", "reset"],
      ["app.bb.box", "apps.list"],
    ] as const) {
      const viaHttp = await call(platform, token, workspace, api, operation);
      expect(viaHttp.status).toBe(200);
      const viaMcp = await tool(client, "call_operation", {
        api,
        operation,
        input: {},
      });
      expect(viaMcp.isError).toBeFalsy();
      expect(viaMcp.structuredContent).toEqual(viaHttp.body);
      expect(JSON.parse(viaMcp.content[0]!.text)).toEqual(viaHttp.body);
    }
    // Said to the backend as an agent's call, through the app that asked for the token.
    const whoami = await tool(client, "call_operation", {
      api: "test.bb.minter",
      operation: "whoami",
    });
    expect(whoami.structuredContent).toMatchObject({
      name: "Ada",
      via: "agent",
      app: "minter",
    });
    expect(
      (
        await tool(client, "call_operation", {
          api: "test.bb.minter",
          operation: "reset",
        })
      ).structuredContent,
    ).toEqual({ reset: true });
  });

  test("pi-mcp's client, as Do Code's threads use it: a member is refused a permission she lacks with the sentence, as a tool error", async () => {
    const { platform, bea, workspace } = await start();
    const token = await tokenFor(platform, bea, workspace, "everywhere");
    const client = await piClient(platform, token);
    expect(client.protocolVersion).toBe("2025-11-25");
    expect(client.instructions).toContain("app.bb.box/guide");
    expect((await client.listTools()).map((one) => one.name)).toEqual([
      "list_apis",
      "describe_api",
      "call_operation",
    ]);
    const apis = await http(platform, token, "GET", `/api/w/${workspace}/apis`);
    expect(await listed(client)).toEqual(shortOf(apis.body, platform.url));

    const guide = await tool(client, "call_operation", {
      api: "app.bb.box",
      operation: "guide",
    });
    expect(guide.isError).toBeFalsy();
    // The guide says where the MCP server is.
    expect(guide.structuredContent.guide).toContain(`${platform.url}/mcp`);

    const viaHttp = await call(
      platform,
      token,
      workspace,
      "test.bb.minter",
      "reset",
    );
    expect(viaHttp.status).toBe(403);
    const refused = await tool(client, "call_operation", {
      api: "test.bb.minter",
      operation: "reset",
    });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toEqual(viaHttp.body);
    expect(refused.content[0]!.text).toBe(
      'Forbidden: Only the owner has "Run it", and Bea is not the owner.',
    );
    // And she still reaches what she holds.
    expect(
      (
        await tool(client, "call_operation", {
          api: "test.bb.minter",
          operation: "whoami",
        })
      ).structuredContent,
    ).toMatchObject({ name: "Bea", role: "member", app: "everywhere" });
  });

  test("an owner's and a member's token each see what GET /apis gives them", async () => {
    const { platform, ada, bea, workspace } = await start();
    for (const person of [ada, bea]) {
      for (const app of ["minter", "everywhere"]) {
        const token = await tokenFor(platform, person, workspace, app);
        const apis = await http(
          platform,
          token,
          "GET",
          `/api/w/${workspace}/apis`,
        );
        expect(await listed(await sdkClient(platform, token))).toEqual(
          shortOf(apis.body, platform.url),
        );
      }
    }
  });

  test("a private operation, an unknown API and a bad input answer as HTTP does", async () => {
    const { platform, ada, workspace } = await start();
    const token = await tokenFor(platform, ada, workspace);
    const client = await sdkClient(platform, token);
    const cases: Array<[string, string, unknown, number]> = [
      ["test.bb.minter", "token", { label: "x" }, 403],
      ["test.bb.nothing", "hello", {}, 404],
      ["test.bb.minter", "nothing", {}, 404],
      ["app.bb.box", "apps.makeLive", { app: 1, version: "one" }, 400],
      ["test.bb.everywhere", "whoami", {}, 403],
    ];
    for (const [api, operation, input, status] of cases) {
      const viaHttp = await call(
        platform,
        token,
        workspace,
        api,
        operation,
        input,
      );
      expect(viaHttp.status).toBe(status);
      const viaMcp = await tool(client, "call_operation", {
        api,
        operation,
        input,
      });
      expect(viaMcp.isError).toBe(true);
      expect(viaMcp.structuredContent).toEqual(viaHttp.body);
      expect(viaMcp.content[0]!.text).toBe(
        `${viaHttp.body.error.name}: ${viaHttp.body.error.message}`,
      );
    }
    // Describing: an unknown API as the catalog route says it; a private operation as a call.
    const catalog = await http(
      platform,
      token,
      "GET",
      `/api/w/${workspace}/catalog/test.bb.nothing`,
    );
    expect(catalog.status).toBe(404);
    expect(
      (await tool(client, "describe_api", { api: "test.bb.nothing" }))
        .structuredContent,
    ).toEqual(catalog.body);
    const privateOne = await tool(client, "describe_api", {
      api: "test.bb.minter",
      operation: "token",
    });
    expect(privateOne.isError).toBe(true);
    expect(privateOne.structuredContent.error.message).toBe(
      "test.bb.minter/token is private to Minter: a token reaches only what is public.",
    );
    // An input written out as a string of JSON, as a model sometimes sends it, is the object
    // inside; a string that is not JSON of an object is refused as any other wrong input.
    const asString = await tool(client, "call_operation", {
      api: "app.bb.box",
      operation: "apps.makeLive",
      input: JSON.stringify({ app: "nothing-here", version: 1 }),
    });
    const asObject = await tool(client, "call_operation", {
      api: "app.bb.box",
      operation: "apps.makeLive",
      input: { app: "nothing-here", version: 1 },
    });
    expect(asObject.structuredContent.error.name).not.toBe("InvalidInput");
    expect(asString.structuredContent).toEqual(asObject.structuredContent);
    for (const input of ["hello", '"hello"', "12", "null"]) {
      const refused = await tool(client, "call_operation", {
        api: "app.bb.box",
        operation: "apps.makeLive",
        input,
      });
      expect(refused.structuredContent.error).toMatchObject({
        name: "InvalidInput",
        message: "The input must be an object.",
      });
    }
    // And the tool says an object is meant, so that it is seldom needed.
    const { tools: listed } = await client.listTools();
    expect(
      (
        listed.find((one) => one.name === "call_operation")!.inputSchema
          .properties as { input: { type: string } }
      ).input.type,
    ).toBe("object");
    // A tool's own input that is not right, as a tool error the model can read.
    const missing = await tool(client, "call_operation", { api: "app.bb.box" });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent.error.name).toBe("InvalidInput");
    // A tool that is not there is the protocol's error.
    await expect(tool(client, "delete_everything")).rejects.toThrow(
      /no tool delete_everything/,
    );
  });

  test("refuses no token, an ended token, a frame's and a backend's, and any method but POST", async () => {
    const { platform, ada, workspace } = await start();
    const initialize = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "curl", version: "1" },
      },
    };
    const post = (token: string | undefined, body: unknown = initialize) =>
      http(platform, token, "POST", "/mcp", body, {
        accept: "application/json, text/event-stream",
      });

    const none = await post(undefined);
    expect(none.status).toBe(401);
    // Where an MCP client finds how to sign in (mcp-oauth.test.ts has the rest).
    const metadata = `resource_metadata="${platform.url}/.well-known/oauth-protected-resource/mcp"`;
    expect(none.headers.get("www-authenticate")).toBe(`Bearer ${metadata}`);
    expect(none.body.error.name).toBe("Unauthenticated");
    await expect(sdkClient(platform, "not-a-token")).rejects.toThrow(
      /Unauthenticated/,
    );

    const frame = await post(await ada.frameToken("minter"));
    expect(frame.status).toBe(401);
    expect(frame.body.error.message).toBe(
      "A frame's token is not taken here: send a token that acts as a person, which an app's backend asks for (POST /bb/token), or one made in Settings, Tokens.",
    );

    // The minter backend's own BB_APP_TOKEN, from the environment it was started with.
    const port = (
      await platform.waitFor(/\[minter\] ready on 127\.0\.0\.1:(\d+)/)
    )[1];
    const appToken = readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name))
      .map((pid) => {
        try {
          return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        } catch {
          return [];
        }
      })
      .find(
        (env) => env.includes(`PORT=${port}`) && env.includes("BB_APP=minter"),
      )!
      .find((entry) => entry.startsWith("BB_APP_TOKEN="))!
      .slice("BB_APP_TOKEN=".length);
    const backend = await post(appToken);
    expect(backend.status).toBe(401);
    expect(backend.body.error.message).toBe(
      "A backend's own token is not taken here: send a token that acts as a person, which the backend asks for (POST /bb/token).",
    );

    // A token that ends is refused at its next request, to a client already connected.
    const token = await tokenFor(platform, ada, workspace);
    const client = await sdkClient(platform, token);
    await listed(client);
    const ok = await post(token);
    expect(ok.status).toBe(200);
    expect(ok.body.result.protocolVersion).toBe("2025-06-18");
    const revoked = await frameCall(
      platform.url,
      await ada.frameToken("minter"),
      `/api/w/${workspace}/test.bb.minter/revoke`,
      { label: "thread th_1" },
    );
    expect(revoked.body).toEqual({ revoked: 1 });
    await expect(tool(client, "list_apis")).rejects.toThrow(
      /This token has ended/,
    );
    const ended = await post(token);
    expect(ended.status).toBe(401);
    expect(ended.headers.get("www-authenticate")).toBe(
      `Bearer ${metadata}, error="invalid_token", error_description="This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone."`,
    );
    expect(ended.body.error.message).toBe(
      "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.",
    );

    // No stream, no session: GET and DELETE are 405; a notification is taken with 202.
    const fresh = await tokenFor(platform, ada, workspace, "minter", "th_2");
    for (const method of ["GET", "DELETE"]) {
      const answer = await http(platform, fresh, method, "/mcp");
      expect(answer.status).toBe(405);
      expect(answer.headers.get("allow")).toBe("POST");
    }
    const told = await post(fresh, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(told.status).toBe(202);
    // An unknown version is answered with the newest this server speaks.
    const newer = await post(fresh, {
      ...initialize,
      params: { ...initialize.params, protocolVersion: "2099-01-01" },
    });
    expect(newer.body.result.protocolVersion).toBe("2025-11-25");
  });

  test("an app installed while a client is connected is there at its next list, and a removed one is gone", async () => {
    const { platform, ada, workspace } = await start();
    const token = await tokenFor(platform, ada, workspace, "everywhere");
    const client = await sdkClient(platform, token);
    const names = async () =>
      (await listed(client)).apis.map((api: { name: string }) => api.name);
    expect(await names()).not.toContain("test.bb.late");

    const installed = await http(
      platform,
      token,
      "POST",
      `/api/w/${workspace}/raw/box/install`,
      appArchive({
        id: "late",
        api: { name: "test.bb.late", operations: ["hello"] },
      }),
      { "content-type": "application/gzip" },
    );
    expect(installed.status).toBe(200);
    expect(await names()).toContain("test.bb.late");
    const hello = await tool(client, "call_operation", {
      api: "test.bb.late",
      operation: "hello",
    });
    expect(hello.structuredContent).toEqual({
      version: "1",
      operation: "hello",
    });

    const removed = await tool(client, "call_operation", {
      api: "app.bb.box",
      operation: "apps.remove",
      input: { app: "late", with: [] },
    });
    expect(removed.isError).toBeFalsy();
    expect(await names()).not.toContain("test.bb.late");
    const gone = await tool(client, "call_operation", {
      api: "test.bb.late",
      operation: "hello",
    });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]!.text).toBe(
      "UnknownOperation: No app here serves test.bb.late/hello.",
    );
  });

  test("for every operation of the fixtures, MCP and HTTP agree on what each caller may use", async () => {
    const { platform, ada, bea, workspace } = await start();
    // Every operation there is, as each serving app's own frame reads its catalog.
    const every: Array<[string, string]> = [];
    for (const [app, api] of [
      ["minter", "test.bb.minter"],
      ["everywhere", "test.bb.everywhere"],
      ["box", "app.bb.box"],
    ] as const) {
      const frame = await ada.frameToken(app === "box" ? "minter" : app);
      const catalog = (
        await http(platform, frame, "GET", `/api/w/${workspace}/catalog/${api}`)
      ).body;
      for (const operation of Object.keys(catalog.operations))
        every.push([api, operation]);
    }
    expect(every.length).toBeGreaterThan(12);
    let compared = 0;
    for (const person of [ada, bea]) {
      for (const app of ["minter", "everywhere"]) {
        const token = await tokenFor(platform, person, workspace, app);
        const client = await sdkClient(platform, token);
        const apis = (
          await http(platform, token, "GET", `/api/w/${workspace}/apis`)
        ).body;
        for (const [api, operation] of every) {
          const fromList = apis.apis
            .find((one: any) => one.name === api)
            ?.operations.find((op: any) => op.name === operation);
          const described = await tool(client, "describe_api", {
            api,
            operation,
          });
          if (described.isError) {
            // Not described to this caller: a private operation, refused as a call would be.
            expect(fromList).toBeUndefined();
            const viaHttp = await call(
              platform,
              token,
              workspace,
              api,
              operation,
            );
            expect(viaHttp.status).toBe(403);
            expect(described.structuredContent).toEqual(viaHttp.body);
            const viaMcp = await tool(client, "call_operation", {
              api,
              operation,
            });
            expect(viaMcp.structuredContent).toEqual(viaHttp.body);
            compared += 1;
            continue;
          }
          const { holds, refusal } = described.structuredContent;
          if (fromList !== undefined) {
            expect({ holds, refusal }).toEqual({
              holds: fromList.holds,
              refusal: fromList.refusal,
            });
          } else {
            // An API this caller's app does not use: described, and not held.
            expect(holds).toBe(false);
            expect(refusal).toMatch(/does not list .* among the APIs it uses/);
          }
          if (!holds) {
            // Refused before anything runs, so both ways can be tried: the same refusal.
            const viaHttp = await call(
              platform,
              token,
              workspace,
              api,
              operation,
            );
            expect(viaHttp.status).toBe(403);
            expect(viaHttp.body.error.message).toBe(refusal);
            const viaMcp = await tool(client, "call_operation", {
              api,
              operation,
            });
            expect(viaMcp.isError).toBe(true);
            expect(viaMcp.structuredContent).toEqual(viaHttp.body);
          }
          compared += 1;
        }
      }
    }
    expect(compared).toBe(every.length * 4);
  });
});
