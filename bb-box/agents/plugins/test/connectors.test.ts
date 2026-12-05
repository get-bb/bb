import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  Connector,
  ConnectorAppDetail,
  ConnectorOutcome,
} from "../connectors/contract.ts";
import {
  connectorsPlugin,
  connectorToolName,
  OWNER_ONLY,
} from "../connectors/server.ts";
import { APP_HTML, APP_URI, BIG_APP_URI, fakeMcp } from "./fake-mcp.ts";
import type { ThreadState } from "@bb-box/agents-protocol";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

type Fake = Awaited<ReturnType<typeof fakeMcp>>;

const ENV = {
  AGENTS_ALLOW_PRIVATE_HOSTS: "1",
  AGENTS_BASE_URL: "http://agents.test",
};
const TOKEN = "s3cret-token";

describe("connectors", () => {
  let bb: Bb;
  const fakes: Fake[] = [];
  const fake = async (options: Parameters<typeof fakeMcp>[0] = {}) => {
    const made = await fakeMcp(options);
    fakes.push(made);
    return made;
  };

  beforeAll(async () => {
    bb = await deployment(ENV, [connectorsPlugin]);
    await bb.person("maya");
    await bb.person("jon");
  });
  afterAll(async () => {
    await bb.close();
    await Promise.all(fakes.map((made) => made.close()));
  });

  /** A server of its own, with Sawyer and Maya on it. Jon is not. */
  async function fresh(): Promise<void> {
    await bb.close();
    bb = await deployment(ENV, [connectorsPlugin]);
    await bb.person("maya");
  }

  const add = (user: string, body: Record<string, unknown>) =>
    bb.api<ConnectorOutcome>(user, "POST", "/api/v1/connectors", body);
  const list = async (user: string) =>
    (
      await bb.api<{ connectors: Connector[] }>(
        user,
        "GET",
        "/api/v1/connectors",
      )
    ).connectors;
  const remove = (user: string, id: string) =>
    bb.api(user, "DELETE", `/api/v1/connectors/${id}`);

  it("adds a connector with a token, whose tools a thread's agent then calls", async () => {
    const mcp = await fake({ token: TOKEN });
    const { connector, authorizationUrl } = await add("sawyer", {
      name: "Sums",
      url: mcp.url,
      token: TOKEN,
    });
    expect(authorizationUrl).toBeUndefined();
    expect(connector).toMatchObject({
      name: "Sums",
      status: "connected",
      error: null,
    });
    expect(connector.tools.map((tool) => tool.name)).toEqual([
      "add",
      "whoami",
      "always.fails",
    ]);
    expect(await list("sawyer")).toEqual([connector]);
    // Nothing that is listed holds the token.
    expect(JSON.stringify(await list("sawyer"))).not.toContain(TOKEN);

    const thread = await newThread(bb);
    const sum = await callTool(
      bb,
      thread.id,
      connectorToolName("Sums", "add"),
      { a: 2, b: 40 },
    );
    expect(sum.call.name).toBe("sums__add");
    expect(sum.call.status).toBe("done");
    expect(sum.call.output).toContain("42");
    expect(mcp.calls.at(-1)).toMatchObject({
      tool: "add",
      args: { a: 2, b: 40 },
      authorization: `Bearer ${TOKEN}`,
    });
    // The token is the server's: the agent is given the answer and never the token.
    expect(JSON.stringify(sum.state)).not.toContain(TOKEN);

    // A tool that fails says so, in the name the agent was given for it.
    const failed = await callTool(bb, thread.id, "sums__always_fails", {});
    expect(failed.call.status).toBe("error");
    expect(failed.call.output).toContain("It broke.");

    // Another thread has the tool too.
    const other = await newThread(bb);
    const again = await callTool(bb, other.id, "sums__add", { a: 1, b: 2 });
    expect(again.call.status).toBe("done");
    expect(again.call.output).toContain("3");

    // Turned off, its tools are no thread's, and nothing reaches the service.
    const calls = mcp.calls.length;
    const off = await bb.api<Connector>(
      "sawyer",
      "PATCH",
      `/api/v1/connectors/${connector.id}`,
      {
        enabled: false,
      },
    );
    expect(off.enabled).toBe(false);
    const refused = await callTool(bb, thread.id, "sums__add", { a: 1, b: 1 });
    expect(refused.call.status).toBe("error");
    expect(mcp.calls.length).toBe(calls);
    const later = await newThread(bb);
    expect(
      (await callTool(bb, later.id, "sums__add", { a: 1, b: 1 })).call.status,
    ).toBe("error");
    expect(mcp.calls.length).toBe(calls);

    // Turned on again, they are back.
    await bb.api("sawyer", "PATCH", `/api/v1/connectors/${connector.id}`, {
      enabled: true,
    });
    const back = await callTool(bb, later.id, "sums__add", { a: 5, b: 5 });
    expect(back.call.status).toBe("done");
    expect(back.call.output).toContain("10");

    // Removed, the credentials go with it: a connector added again at the same address
    // without the token has nothing to connect with.
    await remove("sawyer", connector.id);
    expect(await list("sawyer")).toEqual([]);
    const gone = await callTool(bb, later.id, "sums__add", { a: 1, b: 1 });
    expect(gone.call.status).toBe("error");
    expect(mcp.calls.length).toBe(calls + 1);
    const bare = await add("sawyer", { name: "Sums", url: mcp.url });
    expect(bare.connector.status).not.toBe("connected");
    expect(bare.connector.tools).toEqual([]);
    expect(
      mcp.calls.every((call) => call.authorization === `Bearer ${TOKEN}`),
    ).toBe(true);
    await remove("sawyer", bare.connector.id);
    expect(
      (
        await bb.request(
          "sawyer",
          "DELETE",
          `/api/v1/connectors/${connector.id}`,
        )
      ).status,
    ).toBe(400);
  });

  it("shows a tool's MCP App: the result says there is one, and its page and tools are the app's", async () => {
    const mcp = await fake({ token: TOKEN, app: true });
    const { connector } = await add("sawyer", {
      name: "Charts",
      url: mcp.url,
      token: TOKEN,
    });
    expect(connector.status).toBe("connected");
    const app = `/api/v1/connectors/${connector.id}/app`;
    const page = (user: string, uri: string) =>
      bb.request(user, "GET", `${app}?uri=${encodeURIComponent(uri)}`);
    const call = (
      user: string,
      tool: string,
      args: Record<string, unknown> = {},
    ) => bb.request(user, "POST", `${app}/call`, { tool, arguments: args });
    const rule = (rules: Record<string, string>) =>
      bb.api("sawyer", "PUT", "/api/v1/approvals/rules", { rules });

    // The result of a tool that declares an app carries what a page needs to be shown it.
    const thread = await newThread(bb);
    const drawn = await callTool(bb, thread.id, "charts__chart", {
      values: [1, 2, 3],
    });
    expect(drawn.call.status).toBe("done");
    expect(drawn.call.output).toContain("A chart of 3 values");
    const detail = (drawn.call.details as { app: ConnectorAppDetail }).app;
    expect(detail).toEqual({
      connectorId: connector.id,
      uri: APP_URI,
      tool: "chart",
      input: { values: [1, 2, 3] },
      result: {
        content: [{ type: "text", text: "A chart of 3 values" }],
        isError: false,
        structuredContent: { points: 3 },
      },
    });
    // A tool without one says nothing of an app.
    const sum = await callTool(bb, thread.id, "charts__add", { a: 1, b: 2 });
    expect(sum.call.details).toBeUndefined();

    // The page is read from the connector, with the server's credentials.
    const read = await page("sawyer", APP_URI);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ html: APP_HTML });
    // Only a ui:// resource, only one that is there, only one of a size to show, and only for
    // a member.
    expect((await page("sawyer", "file:///etc/passwd")).status).toBe(400);
    expect((await page("sawyer", "https://example.com/")).status).toBe(400);
    expect((await page("sawyer", "ui://fake/missing.html")).status).toBe(400);
    expect((await page("sawyer", BIG_APP_URI)).status).toBe(400);
    expect((await page("priya", APP_URI)).status).toBe(401);

    // The app calls the connector's tools, as the person looking at it.
    const calls = mcp.calls.length;
    const called = await call("sawyer", "add", { a: 20, b: 22 });
    expect(called.status).toBe(200);
    expect(await called.json()).toEqual({
      content: [{ type: "text", text: "42" }],
      isError: false,
    });
    expect(mcp.calls.at(-1)).toMatchObject({
      tool: "add",
      authorization: `Bearer ${TOKEN}`,
    });
    // Not a tool the connector does not offer, nor one that is not for apps.
    expect((await call("sawyer", "nonesuch")).status).toBe(400);
    expect((await call("sawyer", "model_only")).status).toBe(400);
    expect((await call("priya", "add", { a: 1, b: 1 })).status).toBe(401);
    expect(mcp.calls.length).toBe(calls + 1);

    // A tool the agent must ask before using is not the app's to use: it has nobody to ask.
    await rule({ "tool:charts__add": "ask" });
    const asked = await call("sawyer", "add", { a: 1, b: 1 });
    expect(asked.status).toBe(403);
    expect(JSON.stringify(await asked.json())).toContain("needs approval");
    await rule({ "tool:charts__add": "deny" });
    const denied = await call("sawyer", "add", { a: 1, b: 1 });
    expect(denied.status).toBe(403);
    expect(JSON.stringify(await denied.json())).toContain("switched off");
    // The rule is the tool's: another tool of the connector is still the app's.
    expect((await call("sawyer", "whoami")).status).toBe(200);
    expect(mcp.calls.length).toBe(calls + 2);
    await rule({ "tool:charts__add": "allow" });
    expect((await call("sawyer", "add", { a: 1, b: 1 })).status).toBe(200);

    // Turned off, neither the page nor the tools are anyone's.
    await bb.api("sawyer", "PATCH", `/api/v1/connectors/${connector.id}`, {
      enabled: false,
    });
    expect((await page("sawyer", APP_URI)).status).toBe(400);
    const off = await call("sawyer", "add", { a: 1, b: 1 });
    expect(await off.json()).toMatchObject({ isError: true });
    expect(mcp.calls.length).toBe(calls + 3);
    await remove("sawyer", connector.id);
  });

  it("reports a wrong token as not connected, with a reason", async () => {
    const mcp = await fake({ token: TOKEN });
    const { connector } = await add("sawyer", {
      name: "Wrong",
      url: mcp.url,
      token: "nope",
    });
    expect(connector.status).toBe("error");
    expect(connector.error).toBeTruthy();
    expect(connector.tools).toEqual([]);
    // Two connectors may not share a name: their tools would.
    const twice = await bb.request("sawyer", "POST", "/api/v1/connectors", {
      name: "wrong",
      url: mcp.url,
    });
    expect(twice.status).toBe(400);
    await remove("sawyer", connector.id);
  });

  it("signs in to a service with OAuth, through the app's callback", async () => {
    const mcp = await fake({ oauth: true });
    await fresh();
    const started = await add("sawyer", { name: "Calendar", url: mcp.url });
    expect(started.connector.status).toBe("needs_auth");
    const authorization = new URL(started.authorizationUrl!);
    // The address the service sends people back to is the app's one callback.
    const redirect = new URL(authorization.searchParams.get("redirect_uri")!);
    expect(redirect.toString()).toBe(
      "http://agents.test/api/v1/connectors/callback",
    );
    const state = authorization.searchParams.get("state")!;
    const callback = (user: string, code: string, with_ = state) =>
      bb.request(
        user,
        "GET",
        `${redirect.pathname}?code=${code}&state=${encodeURIComponent(with_)}`,
      );

    // A state nobody is waiting for, and somebody other than who set out, are both turned away.
    expect((await callback("sawyer", mcp.code, `${state}x`)).status).toBe(400);
    expect((await callback("sawyer", mcp.code, "nowhere")).status).toBe(400);
    expect((await callback("jon", mcp.code)).ok).toBe(false);
    // Not even another member: the return from the service is tied to one person.
    expect((await callback("maya", mcp.code)).status).toBe(403);
    expect((await list("sawyer"))[0]!.status).toBe("needs_auth");

    const finished = await callback("sawyer", mcp.code);
    expect(finished.status).toBe(200);
    const { connector } = (await finished.json()) as ConnectorOutcome;
    expect(connector.status).toBe("connected");
    expect(connector.tools.map((tool) => tool.name)).toContain("whoami");
    // The state was for one sign-in.
    expect((await callback("sawyer", mcp.code)).status).toBe(400);

    // Whoever signed in is who it acts as, for every member.
    const thread = await newThread(bb, "maya");
    const who = await callTool(bb, thread.id, "calendar__whoami", {}, "maya");
    expect(who.call.status).toBe("done");
    expect(mcp.calls.at(-1)?.authorization).toBe("Bearer access-token-1");
    expect(JSON.stringify(who.state)).not.toContain("refresh-1");

    // Connecting again uses the grant that is kept: nobody is asked to sign in twice.
    const again = await bb.api<ConnectorOutcome>(
      "sawyer",
      "POST",
      `/api/v1/connectors/${connector.id}/connect`,
      {},
    );
    expect(again.connector.status).toBe("connected");
    expect(again.authorizationUrl).toBeUndefined();
    await remove("sawyer", connector.id);
  });

  it("lets a member use the connector the owner added, and change none of it by hand", async () => {
    const mcp = await fake({ token: TOKEN });
    await fresh();
    const { connector } = await add("sawyer", {
      name: "Team sums",
      url: mcp.url,
      token: TOKEN,
    });
    expect(connector.status).toBe("connected");
    // It is the server's, not Sawyer's own, and not for someone who is not a member.
    expect((await list("maya")).map((other) => other.name)).toEqual([
      "Team sums",
    ]);
    expect((await bb.request("jon", "GET", "/api/v1/connectors")).status).toBe(
      401,
    );

    const mayas = await newThread(bb, "maya");
    const sum = await callTool(
      bb,
      mayas.id,
      "team_sums__add",
      { a: 20, b: 3 },
      "maya",
    );
    expect(sum.call.status).toBe("done");
    expect(sum.call.output).toContain("23");
    // One set of credentials for everyone: she acts as whoever gave the token.
    expect(mcp.calls.at(-1)?.authorization).toBe(`Bearer ${TOKEN}`);

    // The server's connectors are the owner's to change: she adds, reconnects, switches off
    // and removes none of them, and nothing changes.
    const refused = async (method: string, path: string, body?: object) =>
      (await bb.request("maya", method, `/api/v1/connectors${path}`, body))
        .status;
    expect([
      await refused("POST", "", {
        name: "Maya's sums",
        url: mcp.url,
        token: TOKEN,
      }),
      await refused("POST", `/${connector.id}/connect`, {}),
      await refused("PATCH", `/${connector.id}`, { enabled: false }),
      await refused("DELETE", `/${connector.id}`),
    ]).toEqual([403, 403, 403, 403]);
    expect(await list("sawyer")).toEqual([
      expect.objectContaining({
        name: "Team sums",
        enabled: true,
        status: "connected",
      }),
    ]);
    await remove("sawyer", connector.id);
    expect(await list("sawyer")).toEqual([]);
  });

  it("lets a member's agent list the server's connectors and change none of them, asking her nothing; the owner's agent changes them", async () => {
    const mcp = await fake({ token: TOKEN });
    await fresh();
    const { connector } = await add("sawyer", {
      name: "Team sums",
      url: mcp.url,
      token: TOKEN,
    });
    const before = await list("sawyer");

    const mayas = await newThread(bb, "maya");
    const listed = await callTool(
      bb,
      mayas.id,
      "connectors",
      { action: "list" },
      "maya",
    );
    expect(listed.call.output).toContain("Team sums");
    for (const args of [
      { action: "add", name: "Maya's sums", url: mcp.url },
      {
        action: "add",
        name: "Maya's metrics",
        url: mcp.url,
        needs_token: true,
      },
      { action: "reconnect", name: "Team sums" },
      { action: "disable", name: "Team sums" },
      { action: "remove", name: "Team sums" },
    ]) {
      const done = await callTool(bb, mayas.id, "connectors", args, "maya");
      expect(
        [done.call.status, done.call.output],
        `${args.action} ${args.name}`,
      ).toEqual(["error", OWNER_ONLY]);
      // No form is put in front of her that would be refused when she answers it.
      expect(done.state.requests).toEqual([]);
    }
    expect(await list("sawyer")).toEqual(before);

    // In Sawyer's thread his agent changes them, as before.
    const sawyers = await newThread(bb);
    const off = await callTool(bb, sawyers.id, "connectors", {
      action: "disable",
      name: "Team sums",
    });
    expect(off.call.status, off.call.output).toBe("done");
    expect((await list("sawyer"))[0]).toMatchObject({ enabled: false });
    await remove("sawyer", connector.id);
  });

  const stateOf = (threadId: string, user = "sawyer") =>
    bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`);
  /** The thread once the agent was told how something it asked about a connector went. */
  const told = (threadId: string, times: number, user = "sawyer") =>
    bb.follow(
      user,
      threadId,
      (next) =>
        settled(next) &&
        next.messages
          .flatMap((message) => message.parts)
          .filter(
            (part) =>
              part.type === "row" && part.kind === "connectors.answered",
          ).length >= times,
    );
  const answerAsk = (
    threadId: string,
    requestId: string,
    body: object,
    user = "sawyer",
  ) =>
    bb.request(
      user,
      "POST",
      `/api/v1/connectors/threads/${threadId}/requests/${requestId}`,
      body,
    );

  it("lets the agent add a connector, puts a Sign in button in front of the person, and tells the agent once they signed in", async () => {
    const mcp = await fake({ oauth: true });
    await fresh();
    const thread = await newThread(bb, "sawyer", { private: false });
    const added = await callTool(bb, thread.id, "connectors", {
      action: "add",
      name: "Calendar",
      url: mcp.url,
    });
    expect(added.call.status).toBe("done");
    expect(String(added.call.output)).toContain("Sign in button");
    // The agent is not given the sign-in's address: the button is the person's.
    const [request] = added.state.requests;
    expect(request).toMatchObject({
      plugin: "connectors",
      kind: "sign_in",
      title: "Sign in to Calendar",
      answer: "connectors.answer",
      link: { label: "Sign in to Calendar" },
      actions: [{ id: "decline", label: "Not now" }],
    });
    expect(String(added.call.output)).not.toContain(request!.link!.url);
    expect((await list("sawyer"))[0]!.status).toBe("needs_auth");

    // Asked again, the button opens a fresh sign-in, and there is still one.
    const again = await callTool(bb, thread.id, "connectors", {
      action: "add",
      name: "Calendar",
      url: mcp.url,
    });
    expect(again.state.requests).toHaveLength(1);
    const link = new URL(again.state.requests[0]!.link!.url);
    expect(link.toString()).not.toBe(request!.link!.url);

    // Somebody other than who the thread answers cannot finish it.
    const redirect = new URL(link.searchParams.get("redirect_uri")!);
    const callback = (user: string) =>
      bb.request(
        user,
        "GET",
        `${redirect.pathname}?code=${mcp.code}&state=${encodeURIComponent(link.searchParams.get("state")!)}`,
      );
    expect((await callback("maya")).status).toBe(403);
    expect((await callback("sawyer")).status).toBe(200);

    const after = await told(thread.id, 1);
    expect(after.requests).toEqual([]);
    const history = JSON.stringify(after);
    expect(history).toContain("Connected Calendar");
    // Its tools are the agent's from then on.
    const who = await callTool(bb, thread.id, "calendar__whoami", {});
    expect(who.call.status).toBe("done");
    expect(mcp.calls.at(-1)?.authorization).toBe("Bearer access-token-1");

    // Through the tool it is listed, turned off and removed.
    const listed = await callTool(bb, thread.id, "connectors", {
      action: "list",
    });
    expect(String(listed.call.output)).toContain("Calendar");
    expect(String(listed.call.output)).toContain("connected");
    const off = await callTool(bb, thread.id, "connectors", {
      action: "disable",
      name: "calendar",
    });
    expect(String(off.call.output)).toContain("turned off");
    expect(
      (await callTool(bb, thread.id, "calendar__whoami", {})).call.status,
    ).toBe("error");
    const gone = await callTool(bb, thread.id, "connectors", {
      action: "remove",
      name: "Calendar",
    });
    expect(gone.call.status).toBe("done");
    expect(await list("sawyer")).toEqual([]);
  });

  it("tells the agent when the person chose not to sign in", async () => {
    const mcp = await fake({ oauth: true });
    const thread = await newThread(bb);
    const added = await callTool(bb, thread.id, "connectors", {
      action: "add",
      name: "Mailbox",
      url: mcp.url,
    });
    const request = added.state.requests[0]!;
    // Only a person answers what the agent asked.
    expect(
      (await answerAsk(thread.id, request.id, { action: "decline" }, "jon")).ok,
    ).toBe(false);
    expect(
      (await answerAsk(thread.id, request.id, { action: "decline" })).status,
    ).toBe(200);
    const after = await told(thread.id, 1);
    expect(after.requests).toEqual([]);
    expect(JSON.stringify(after)).toContain("Mailbox not connected");
    expect(
      (await answerAsk(thread.id, request.id, { action: "decline" })).status,
    ).toBe(409);
    // It stays added, waiting for a sign-in.
    const [mailbox] = await list("sawyer");
    expect(mailbox).toMatchObject({ name: "Mailbox", status: "needs_auth" });
    await remove("sawyer", mailbox!.id);
  });

  it("asks the person for a token in a form, and never shows it to the agent", async () => {
    const mcp = await fake({ token: TOKEN });
    const thread = await newThread(bb);
    const asked = await callTool(bb, thread.id, "connectors", {
      action: "add",
      name: "Metrics",
      url: mcp.url,
      needs_token: true,
    });
    expect(String(asked.call.output)).toContain(
      "Asked the person for the access token",
    );
    const request = asked.state.requests[0]!;
    expect(request).toMatchObject({
      plugin: "connectors",
      kind: "secret",
      answer: "connectors.answer",
      data: {
        fields: [{ name: "ACCESS_TOKEN" }],
        file: null,
        machine: null,
        keep: false,
      },
    });
    // Nothing is added until it is given.
    expect(await list("sawyer")).toEqual([]);
    const repeated = await callTool(bb, thread.id, "connectors", {
      action: "add",
      name: "Metrics",
      url: mcp.url,
      needs_token: true,
    });
    expect(String(repeated.call.output)).toContain("already asked");
    expect(repeated.state.requests).toHaveLength(1);

    expect(
      (await answerAsk(thread.id, request.id, { values: { ACCESS_TOKEN: "" } }))
        .status,
    ).toBe(400);
    expect(
      (
        await answerAsk(thread.id, request.id, {
          values: { ACCESS_TOKEN: TOKEN },
        })
      ).status,
    ).toBe(200);
    const after = await told(thread.id, 1);
    expect(after.requests).toEqual([]);
    const [metrics] = await list("sawyer");
    expect(metrics).toMatchObject({ name: "Metrics", status: "connected" });
    const sum = await callTool(bb, thread.id, "metrics__add", { a: 1, b: 2 });
    expect(sum.call.output).toContain("3");
    const everything =
      JSON.stringify(await stateOf(thread.id)) +
      JSON.stringify(
        await bb.api("sawyer", "GET", `/api/v1/threads/${thread.id}/history`),
      );
    expect(everything).not.toContain(TOKEN);
    await remove("sawyer", metrics!.id);
  });

  it("refuses a private address unless the deployment allows them", async () => {
    const strict = await deployment({ AGENTS_BASE_URL: "http://agents.test" }, [
      connectorsPlugin,
    ]);
    try {
      const mcp = await fake();
      for (const url of [
        mcp.url,
        "https://10.0.0.8/mcp",
        "http://example.com/mcp",
        "nonsense",
      ]) {
        const refused = await strict.request(
          "sawyer",
          "POST",
          "/api/v1/connectors",
          {
            name: "Inside",
            url,
          },
        );
        expect(refused.status).toBe(400);
      }
      expect(mcp.requests).toEqual([]);
      expect(
        (
          await strict.api<{ connectors: Connector[] }>(
            "sawyer",
            "GET",
            "/api/v1/connectors",
          )
        ).connectors,
      ).toEqual([]);
    } finally {
      await strict.close();
    }
  });
});
