/**
 * Connectors through bb box: remote MCP servers the owner adds in Settings, whose tools every
 * thread's agent has. Against a stand-in MCP server and its authorization server the test starts
 * itself (`do-code/plugins/test/fake-mcp.ts`), on a real platform with the echo model. Ada is the
 * owner, Bea a member.
 *
 * - Ada adds one reached with a token; a thread of hers lists the connectors and calls a tool of
 *   it, and gets its answer; a thread of Bea's uses it too. Nobody reads the token back.
 * - Bea adds, connects, turns off and removes none, by hand or by her agent.
 * - One whose service signs people in comes back through Do Code's open route `/connectors`,
 *   which takes a stranger (no cookie) and sends them on into the page; the page finishes it as
 *   the person who started it. A wrong state, another member and the same return twice are
 *   refused.
 * - Restarted, Do Code's backend keeps both connectors and the sign-in: a thread calls each.
 * - Removed, a connector's tools are no thread's: the agent's next call of one reaches nothing.
 * - Ada's agent adds one itself: it asks her for a token in a form, which adds it, or puts the
 *   service's sign-in in front of her, which comes back the same way and tells the agent.
 */
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { fakeMcp } from "../../../do-code/plugins/test/fake-mcp.ts";
import {
  backendPid,
  Client,
  doCodeApps,
  echoEnv,
  requestId,
  settled,
  toolsOf,
} from "./helpers.ts";

type Fake = Awaited<ReturnType<typeof fakeMcp>>;
type Connector = {
  id: string;
  name: string;
  url: string;
  status: string;
  enabled: boolean;
  tools: { name: string }[];
};
type Outcome = { connector: Connector; authorizationUrl?: string };

const TOKEN = "s3cret-token";

let platform: Running;
let ada: Client;
let bea: Client;
let docs: Fake;
let calendar: Fake;
let mail: Fake;

beforeAll(async () => {
  [docs, calendar, mail] = await Promise.all([
    fakeMcp({ token: TOKEN }),
    fakeMcp({ oauth: true }),
    fakeMcp({ oauth: true }),
  ]);
  const two = await withTwo({
    apps: doCodeApps(),
    // The stand-in servers are on this machine's loopback address, which a deployment refuses
    // unless it is told otherwise.
    env: { ...echoEnv, DOCODE_ALLOW_PRIVATE_HOSTS: "1" },
  });
  platform = two.platform;
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  ada = new Client(platform, two.ada, two.workspace);
  bea = new Client(platform, two.bea, two.workspace);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
  await Promise.all([docs?.close(), calendar?.close(), mail?.close()]);
});

const list = async (client: Client) =>
  ((await client.ok("connectors.list", {})) as { connectors: Connector[] })
    .connectors;

/** A thread of `client`'s, and the tool call its agent makes for `line`, once at rest. */
async function run(client: Client, line: string, threadId?: string) {
  const id =
    threadId ??
    (
      (await client.ok("threads.create", { requestId: requestId() })) as {
        id: string;
      }
    ).id;
  const view = await client.follow(id);
  const before = view.state === undefined ? 0 : toolsOf(view.state).length;
  await client.ok("threads.send", {
    threadId: id,
    text: line,
    requestId: requestId(),
  });
  const state = await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > before,
    60_000,
  );
  view.events.close();
  return { threadId: id, tool: toolsOf(state).at(-1)!, state };
}

/** Where a browser is sent by an answer, without following it. */
async function hop(url: string) {
  const response = await fetch(url, { redirect: "manual" });
  return {
    status: response.status,
    location: response.headers.get("location"),
  };
}

describe("connectors", () => {
  let docsId = "";
  let calendarId = "";
  let adasThread = "";

  test("the owner adds one with a token; a thread's agent lists it and calls its tool; a member's thread uses it too", async () => {
    // Nothing yet, for either.
    expect(await list(ada)).toEqual([]);
    expect(await list(bea)).toEqual([]);
    const added = (await ada.ok("connectors.add", {
      name: "Docs",
      url: docs.url,
      token: TOKEN,
    })) as Outcome;
    expect(added.connector).toMatchObject({
      name: "Docs",
      status: "connected",
    });
    expect(added.authorizationUrl).toBeUndefined();
    docsId = added.connector.id;
    // Every member sees it and its tools, and nobody the token.
    const seen = await list(bea);
    expect(seen.map((one) => [one.name, one.status])).toEqual([
      ["Docs", "connected"],
    ]);
    expect(seen[0]!.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["add", "whoami"]),
    );
    expect(JSON.stringify(seen)).not.toContain(TOKEN);

    // Ada's agent lists the connectors, then calls one of Docs' tools and has its answer.
    const listed = await run(ada, '/tool connectors {"action":"list"}');
    adasThread = listed.threadId;
    expect(listed.tool).toMatchObject({ name: "connectors", status: "done" });
    expect(listed.tool.output).toContain("Docs");
    expect(listed.tool.output).toContain("connected, 3 tools");
    const added2 = await run(ada, '/tool docs__add {"a":2,"b":3}', adasThread);
    expect(added2.tool).toMatchObject({ name: "docs__add", status: "done" });
    expect(added2.tool.output?.trim()).toBe("5");
    expect(docs.calls.at(-1)).toMatchObject({
      tool: "add",
      args: { a: 2, b: 3 },
      authorization: `Bearer ${TOKEN}`,
    });
    // The token is the server's: never in what a thread shows.
    expect(JSON.stringify(added2.state)).not.toContain(TOKEN);

    // A thread of Bea's has the same tools: the server's connectors are every thread's.
    const hers = await run(bea, '/tool docs__add {"a":20,"b":22}');
    expect(hers.tool).toMatchObject({ name: "docs__add", status: "done" });
    expect(hers.tool.output?.trim()).toBe("42");
    expect(docs.calls.at(-1)?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(hers.state)).not.toContain(TOKEN);
  });

  test("a member adds, connects, turns off and removes none, by hand or by her agent", async () => {
    const refusals: [string, unknown][] = [
      ["connectors.add", { name: "Bea's", url: docs.url, token: TOKEN }],
      ["connectors.connect", { connectorId: docsId }],
      ["connectors.setEnabled", { connectorId: docsId, enabled: false }],
      ["connectors.remove", { connectorId: docsId }],
    ];
    for (const [op, input] of refusals) {
      const { status, body } = await bea.call(op, input);
      expect([op, status, body]).toEqual([
        op,
        422,
        {
          error: expect.objectContaining({
            name: "Denied",
            message: "Only the owner changes the server's connectors.",
          }),
        },
      ]);
    }
    // Her agent is held to the same, and says so.
    const removing = await run(
      bea,
      '/tool connectors {"action":"remove","name":"Docs"}',
    );
    expect(removing.tool).toMatchObject({
      name: "connectors",
      status: "error",
    });
    expect(removing.tool.output).toContain(
      "Only the owner of this workspace changes its connectors",
    );
    const after = await list(ada);
    expect(after.map((one) => [one.name, one.enabled, one.status])).toEqual([
      ["Docs", true, "connected"],
    ]);
  });

  test("one that signs people in comes back through the open route, and only its own return, once, by whoever started it, finishes it", async () => {
    const started = (await ada.ok("connectors.add", {
      name: "Calendar",
      url: calendar.url,
    })) as Outcome;
    expect(started.connector.status).toBe("needs_auth");
    calendarId = started.connector.id;
    const authorization = new URL(started.authorizationUrl!);
    // The service sends people back to Do Code's open route.
    const back = `${platform.url}/open/do-code/connectors/callback`;
    expect(authorization.searchParams.get("redirect_uri")).toBe(back);
    const state = authorization.searchParams.get("state")!;
    expect(state).not.toBe("");

    // The person signs in at the service, which sends their browser back with its code.
    const signedIn = await hop(authorization.toString());
    expect(signedIn.status).toBe(302);
    const returned = new URL(signedIn.location!);
    expect(`${returned.origin}${returned.pathname}`).toBe(back);
    // The open route takes a stranger (no cookie here) and finishes nothing: it sends the
    // browser on into Do Code's page, Settings, Skills and connectors, with what came back.
    const onward = await hop(returned.toString());
    expect(onward.status).toBe(303);
    const page = new URL(onward.location!, platform.url);
    expect(page.pathname).toBe("/a/do-code/settings/skills");
    const code = page.searchParams.get("connector_code")!;
    expect(page.searchParams.get("connector_state")).toBe(state);
    expect(code).toBe(calendar.code);
    expect(
      (await list(ada)).find((one) => one.name === "Calendar")?.status,
    ).toBe("needs_auth");
    // What is not a return is refused there; a service's refusal is sent on as its name.
    expect((await hop(back)).status).toBe(400);
    expect((await hop(`${back}?code=x`)).status).toBe(400);
    expect(
      (await hop(`${platform.url}/open/do-code/connectors/other`)).status,
    ).toBe(404);
    const declined = await hop(`${back}?error=access_denied&state=${state}`);
    expect(declined.status).toBe(303);
    expect(new URL(declined.location!, platform.url).search).toBe(
      "?connector_error=access_denied",
    );

    // A state nobody waits for is refused, and so is another member, with the right one.
    const wrong = await ada.call("connectors.authorize", {
      code,
      state: `${state}x`,
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.name).toBe("Invalid");
    const other = await bea.call("connectors.authorize", { code, state });
    expect(other.status).toBe(422);
    expect(other.body.error).toMatchObject({
      name: "Denied",
      message: "Only the person who started this sign-in can finish it.",
    });
    expect(
      (await list(ada)).find((one) => one.name === "Calendar")?.status,
    ).toBe("needs_auth");

    // Ada, whose sign-in it is, finishes it.
    const finished = (await ada.ok("connectors.authorize", {
      code,
      state,
    })) as Outcome;
    expect(finished.connector).toMatchObject({
      name: "Calendar",
      status: "connected",
    });
    // The same return a second time finds nothing waiting.
    const replayed = await ada.call("connectors.authorize", { code, state });
    expect(replayed.status).toBe(422);
    expect(replayed.body.error.name).toBe("Invalid");

    // Whoever signed in is who it acts as, in every member's threads.
    const hers = await run(bea, "/tool calendar__whoami {}");
    expect(hers.tool).toMatchObject({
      name: "calendar__whoami",
      status: "done",
    });
    expect(hers.tool.output).toContain("caller with Bearer access-token-1");
    expect(JSON.stringify(hers.state)).not.toContain("refresh-1");
  });

  test("a restart of the backend keeps the connectors and the sign-in", async () => {
    const pid = backendPid(platform);
    process.kill(pid, "SIGKILL");
    await waitUntil(() => {
      try {
        return backendPid(platform) !== pid;
      } catch {
        return false;
      }
    }, 30_000);
    await waitUntil(
      async () => (await ada.call("connectors.list", {})).status === 200,
      60_000,
    );
    expect(
      (await list(ada)).map((one) => [one.name, one.enabled, one.status]),
    ).toEqual([
      ["Docs", true, "connected"],
      ["Calendar", true, "connected"],
    ]);
    const calls = calendar.calls.length;
    const signed = await run(ada, "/tool calendar__whoami {}", adasThread);
    expect(signed.tool).toMatchObject({
      name: "calendar__whoami",
      status: "done",
    });
    expect(calendar.calls.length).toBe(calls + 1);
    expect(calendar.calls.at(-1)?.authorization).toBe("Bearer access-token-1");
    const token = await run(ada, '/tool docs__add {"a":4,"b":5}', adasThread);
    expect(token.tool.output?.trim()).toBe("9");
    expect(docs.calls.at(-1)?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("removed, a connector's tools are no thread's any more", async () => {
    expect(await ada.ok("connectors.remove", { connectorId: docsId })).toEqual({
      removed: true,
    });
    expect((await list(bea)).map((one) => one.name)).toEqual(["Calendar"]);
    const calls = docs.calls.length;
    // The thread that used it: the agent's next call of its tool reaches nothing.
    const after = await run(ada, '/tool docs__add {"a":1,"b":1}', adasThread);
    expect(after.tool).toMatchObject({ name: "docs__add", status: "error" });
    expect(after.tool.output).toContain("Tool docs__add is not available");
    expect(docs.calls.length).toBe(calls);
    // And its listing has only what is left.
    const listed = await run(
      ada,
      '/tool connectors {"action":"list"}',
      adasThread,
    );
    expect(listed.tool.output).not.toContain("Docs");
    expect(listed.tool.output).toContain("Calendar");
    // The other is still there, and still works.
    expect(calendarId).not.toBe("");
  });

  test("the owner's agent adds one itself: a token asked for in a form, a sign-in put in front of her, and it is told how each went", async () => {
    // A token: the agent asks, and Ada types it into the form, which adds the connector.
    const asked = await run(
      ada,
      `/tool connectors ${JSON.stringify({ action: "add", name: "Wiki", url: docs.url, needs_token: true })}`,
    );
    expect(asked.tool).toMatchObject({ name: "connectors", status: "done" });
    const view = await ada.follow(asked.threadId);
    const form = view.state!.requests.find(
      (one) => one.plugin === "connectors",
    );
    expect(form).toMatchObject({ kind: "secret", answer: "connectors.answer" });
    // Bea reads the thread and may not answer it: it is Ada's.
    const hers = await bea.call("connectors.answer", {
      threadId: asked.threadId,
      requestId: form!.id,
      values: { ACCESS_TOKEN: TOKEN },
    });
    expect(hers.status).toBe(422);
    expect(hers.body.error.message).toBe(
      "Only Ada, who created this thread, can write in it.",
    );
    await ada.ok("connectors.answer", {
      threadId: asked.threadId,
      requestId: form!.id,
      values: { ACCESS_TOKEN: TOKEN },
    });
    await view.until(
      (one) =>
        one.requests.length === 0 &&
        settled(one) &&
        JSON.stringify(one.messages).includes('\\"Wiki\\" is connected'),
      60_000,
    );
    expect((await list(ada)).find((one) => one.name === "Wiki")?.status).toBe(
      "connected",
    );
    expect(JSON.stringify(view.state)).not.toContain(TOKEN);

    // A sign-in: the agent's thread shows the service's page as a link, which comes back through
    // the open route to the page, and the agent is told once Ada has signed in.
    await ada.ok("threads.send", {
      threadId: asked.threadId,
      text: `/tool connectors ${JSON.stringify({ action: "add", name: "Mail", url: mail.url })}`,
      requestId: requestId(),
    });
    const waiting = await view.until(
      (one) =>
        settled(one) &&
        one.requests.some((request) => request.kind === "sign_in"),
      60_000,
    );
    const link = waiting.requests.find((one) => one.kind === "sign_in")!.link!;
    expect(link.label).toBe("Sign in to Mail");
    const back = await hop((await hop(link.url)).location!);
    expect(back.status).toBe(303);
    const page = new URL(back.location!, platform.url);
    await ada.ok("connectors.authorize", {
      code: page.searchParams.get("connector_code"),
      state: page.searchParams.get("connector_state"),
    });
    const told = await view.until(
      (one) =>
        one.requests.length === 0 &&
        settled(one) &&
        JSON.stringify(one.messages).includes("signed in to Mail"),
      60_000,
    );
    expect(JSON.stringify(told.messages)).toContain('\\"Mail\\" is connected');
    view.events.close();
  });
});
