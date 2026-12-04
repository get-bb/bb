/**
 * One backend calling another, and following its topics (docs/protocol/2-calls.md, "One
 * backend calling another"; docs/protocol/3-live.md, "Following a topic from a backend"). The
 * `client` fixture calls the `servant` fixture with app-kit's `call` and `follow`, as Do Code
 * will call Machines; the tests drive the client through its own operations.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { maxCallsInFlight } from "../src/http/api.ts";
import { openEvents } from "./events.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  Person,
  raw,
  type Running,
  waitUntil,
  withTwo,
} from "./platform.ts";

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
let adaId: string;
let beaId: string;

beforeAll(async () => {
  ({
    platform,
    ada,
    bea,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(fixture("apps", "servant"), fixture("apps", "client")),
  }));
  await platform.waitFor(/\[servant\] ready on/);
  await platform.waitFor(/\[client\] ready on/);
  adaId = (await ada.call("GET", "/shell/me")).body.me.id;
  beaId = (await bea.call("GET", "/shell/me")).body.me.id;
});
afterAll(cleanUp);

/** Calls one of the client's operations from Ada's (or Bea's) frame of the client. */
const client = async (op: string, input: unknown, who: Person = ada) => {
  const answer = await frameCall(
    platform.url,
    await who.frameToken("client"),
    `/api/w/${ws}/test.bb.client/${op}`,
    input,
  );
  if (answer.status !== 200)
    throw new Error(`${op}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};
/** What the servant answered the client's call, or the error the client got. */
const relay = async (
  op: string,
  as: string,
  member?: string,
  input: object = {},
) => {
  const { output, error } = await client("relay", {
    op,
    input,
    as,
    ...(member === undefined ? {} : { member }),
  });
  return output === undefined ? { error } : { output: JSON.parse(output) };
};

test("a backend calls another for a member: the callee sees the member, via app, and the app;", async () => {
  // For a member it names, and for the caller it serves (Bea calls the client, it calls on).
  expect(await relay("whoami", "member", beaId)).toEqual({
    output: {
      id: beaId,
      name: "Bea",
      role: "member",
      app: "client",
      via: "app",
    },
  });
  const { output } = await relay("whoami", "caller", undefined);
  expect(output).toEqual({
    id: adaId,
    name: "Ada",
    role: "owner",
    app: "client",
    via: "app",
  });
  // The owner's permission is the named member's: Ada has it, Bea has not.
  expect((await relay("admin", "member", adaId)).output).toMatchObject({
    id: adaId,
  });
  expect(await relay("admin", "member", beaId)).toEqual({
    error: {
      name: "Forbidden",
      message: 'Bea does not have "Run the servant".',
      status: 403,
    },
  });
});

test.runIf(process.env.BB_BOX_EXTENDED === "1")(
  "what one call costs",
  async () => {
    // What one call costs: a backend's, against a page's call of the same operation.
    const backend = await client("cost", { n: 300 });
    const token = await ada.frameToken("client");
    const times: number[] = [];
    for (let i = 0; i < 300; i++) {
      const started = performance.now();
      await frameCall(
        platform.url,
        token,
        `/api/w/${ws}/test.bb.servant/whoami`,
        {},
      );
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    const page = { median: times[150]!, p95: times[285]! };
    const ms = (n: number) => `${n.toFixed(2)} ms`;
    console.log(
      `One backend-to-backend call (client to servant, through the platform, 300 in a row): ` +
        `median ${ms(backend.median)}, p95 ${ms(backend.p95)}. A page's call of the same, from ` +
        `the test: median ${ms(page.median)}, p95 ${ms(page.p95)}.`,
    );
    expect(backend.median).toBeGreaterThan(0);
  },
);

test("a backend calls with no member: no sub, and only what is granted to apps", async () => {
  expect(await relay("whoami", "none")).toEqual({
    output: { app: "client", via: "app" },
  });
  // `people` is granted to members only: a call with no member does not hold it.
  expect(await relay("people", "none")).toEqual({
    error: {
      name: "Forbidden",
      message:
        'Client calls with no member, and "Talk to the servant" is not granted to apps.',
      status: 403,
    },
  });
  expect((await relay("people", "member", beaId)).output).toMatchObject({
    id: beaId,
  });
  // Private is private, whoever the call is for.
  for (const as of ["none", "caller"]) {
    expect((await relay("secret", as)).error).toMatchObject({
      name: "Forbidden",
      status: 403,
    });
  }
  // A member who is not here.
  expect(await relay("whoami", "member", "mem_nobody")).toEqual({
    error: {
      name: "UnknownMember",
      message: "There is no member mem_nobody in this workspace.",
      status: 404,
    },
  });
});

test("the callee tells a page's call from a backend's", async () => {
  const page = await frameCall(
    platform.url,
    await bea.frameToken("client"),
    `/api/w/${ws}/test.bb.servant/whoami`,
    {},
  );
  expect(page.body).toEqual({
    id: beaId,
    name: "Bea",
    role: "member",
    app: "client",
    via: "browser",
  });
  expect((await relay("whoami", "member", beaId)).output.via).toBe("app");
});

test("a backend's token is taken only on the loopback address, and follows topics as itself", async () => {
  expect(await client("probe", { what: "host" })).toEqual({
    status: 403,
    name: "Forbidden",
  });
  expect(await client("probe", { what: "forwarded" })).toEqual({
    status: 403,
    name: "Forbidden",
  });
  // BB-Member on the event connection or a subscription is refused by its presence, whoever it
  // names, a member who is not here included.
  for (const what of ["events-member", "subscribe-member"]) {
    for (const member of [adaId, "mem_nobody", "not a member id", ""]) {
      expect(
        await client("probe", { what, member }),
        `${what} ${member}`,
      ).toEqual({
        status: 400,
        name: "InvalidInput",
      });
    }
  } // A call's BB-Member, present but empty, is refused: never read as a call by the app itself.
  expect(await client("probe", { what: "call-member", member: "" })).toEqual({
    status: 400,
    name: "InvalidInput",
  });
  // And app-kit does not send one.
  expect(await relay("whoami", "member", "")).toEqual({
    error: {
      name: "InvalidInput",
      message: "A call's member is empty: give a member's id, or leave it out.",
      status: 400,
    },
  });
});

test("no small cap on calls between backends: 200 held at once answer together", async () => {
  // Counted by the callee, not timed: each is held until all 200 could have arrived.
  const { peak, failed } = await client("together", { n: 200, ms: 3000 });
  expect(failed).toBe(0);
  expect(peak).toBe(200);
});

test("a backend follows another's topic as itself, as the callee says, and hears when it started again", async () => {
  // The servant says yes only to keys of the app asking.
  expect(await client("follow", { topic: "jobs", key: "client.s1" })).toEqual(
    {},
  );
  expect(await client("follow", { topic: "jobs", key: "other.s1" })).toEqual({
    error: {
      name: "Forbidden",
      message: "You may not follow this.",
      status: 403,
    },
  });
  // A topic whose permission apps do not hold.
  expect((await client("follow", { topic: "news" })).error).toMatchObject({
    name: "Forbidden",
    status: 403,
  });
  await relay("poke", "none", undefined, { key: "client.s1" });
  await waitUntil(async () => (await client("heard", {})).events.length === 1);
  expect((await client("heard", {})).events).toEqual([{ type: "poked", n: 1 }]);

  // The servant ends, and the platform starts it again: the follower is told both, and reads
  // again (`onGone`) once it is back as a new start.
  await relay("exit", "none");
  await waitUntil(async () => (await client("heard", {})).states.length === 3);
  const after = await client("heard", {});
  expect(after.states).toEqual(["running", "stopped", "running"]);
  expect(after.gone).toBe(1);
  // And it goes on hearing what the new start publishes.
  await waitUntil(
    async () =>
      (await relay("poke", "none", undefined, { key: "client.s1" })).output !==
      undefined,
  );
  await waitUntil(async () => (await client("heard", {})).events.length === 2);
  expect((await client("heard", {})).events[1]).toEqual({
    type: "poked",
    n: 1,
  });
});

test("a position from before the callee started again is still good: what was missed is replayed, once", async () => {
  // The platform holds the events, not the backend: a new start of it forgets nothing of them.
  const token = await ada.frameToken("client");
  const topic = "test.bb.servant/news";
  const first = await openEvents(platform.port, ws, token);
  if (!("connection" in first)) throw new Error(JSON.stringify(first));
  const news = (connection: typeof first) =>
    connection.messages.filter((message) => message["topic"] === topic);
  const subscribe = (connection: string, from?: string) =>
    frameCall(platform.url, token, `/api/w/${ws}/subscribe`, {
      connection,
      topic,
      ...(from === undefined ? {} : { from }),
    });
  expect((await subscribe(first.connection)).status).toBe(200);
  await waitUntil(
    async () => (await relay("say", "none")).output !== undefined,
  );
  await first.waitFor(() => news(first).length === 1);
  const before = news(first)[0]!["position"] as string;
  first.close();

  // The servant starts again, and says something while nobody follows.
  const starts = platform.output().split("[servant] ready on").length;
  await relay("exit", "none");
  await waitUntil(
    () => platform.output().split("[servant] ready on").length > starts,
    30_000,
  );
  await waitUntil(
    async () => (await relay("say", "none")).output !== undefined,
  );

  const second = await openEvents(platform.port, ws, token);
  if (!("connection" in second)) throw new Error(JSON.stringify(second));
  expect((await subscribe(second.connection, before)).status).toBe(200);
  await second.waitFor(() => news(second).length === 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(news(second).map((message) => message["event"])).toEqual([
    { type: "said", n: 1 },
  ]);
  expect(news(second)[0]!["position"]).not.toBe(before);
  second.close();
});

test("a backend is refused a member's own key, and a replay of a topic it may not follow", async () => {
  const { token } = await client("token", {});
  const subscribe = (connection: string, topic: string, from?: string) =>
    raw(
      platform.port,
      "POST",
      `/api/w/${ws}/subscribe`,
      { authorization: `Bearer ${token}`, "content-type": "application/json" },
      JSON.stringify({
        connection,
        topic,
        ...(from === undefined ? {} : { from }),
      }),
    );
  const events = await openEvents(platform.port, ws, token);
  if (!("connection" in events)) throw new Error(JSON.stringify(events));
  const heardOn = (topic: string) =>
    events.messages.filter((message) => message["topic"] === topic);

  // `own`: a member's key is that member's, and a backend as itself is no member.
  const ownKey = `test.bb.servant/mine/${adaId}`;
  const own = await subscribe(events.connection, ownKey);
  expect(own.status).toBe(403);
  expect(own.body.error.name).toBe("Forbidden");
  // While Ada's own frame may.
  const frameToken = await ada.frameToken("client");
  const adaEvents = await openEvents(platform.port, ws, frameToken);
  if (!("connection" in adaEvents)) throw new Error(JSON.stringify(adaEvents));
  const adaOwn = await frameCall(
    platform.url,
    frameToken,
    `/api/w/${ws}/subscribe`,
    {
      connection: adaEvents.connection,
      topic: ownKey,
    },
  );
  expect(adaOwn.status).toBe(200);
  adaEvents.close();

  // A replay: two events on a key the servant refuses the client, and the first's position.
  const poke = async (key: string) =>
    (await relay("poke", "none", undefined, { key })).output.position as string;
  const theirs = "test.bb.servant/jobs/other.r1";
  const from = await poke("other.r1");
  await poke("other.r1");
  const refused = await subscribe(events.connection, theirs, from);
  expect(refused.status).toBe(403);
  expect(refused.body.error.name).toBe("Forbidden");
  // The same on a key of its own is replayed, so nothing came of the refused one.
  const mine = "test.bb.servant/jobs/client.r1";
  const mineFrom = await poke("client.r1");
  await poke("client.r1");
  expect((await subscribe(events.connection, mine, mineFrom)).status).toBe(200);
  await events.waitFor(() => heardOn(mine).length === 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(heardOn(theirs)).toEqual([]);
  expect(heardOn(ownKey)).toEqual([]);
  events.close();
});

test("a backend's refusals speak of a backend: a token not given, and one start's event connections", async () => {
  const { token } = await client("token", {});
  // Up to 20 for this start, its own follows included; then the refusal.
  const held = [];
  let refused: unknown;
  while (refused === undefined && held.length <= 20) {
    const events = await openEvents(platform.port, ws, token);
    if ("connection" in events) held.push(events);
    else refused = events;
  }
  expect(refused).toEqual({
    status: 429,
    body: {
      error: {
        name: "TooManyConnections",
        message:
          "This start of the backend already holds as many event connections as it may.",
        from: "platform",
      },
    },
  });
  for (const events of held) events.close();
  // A token no backend of this platform holds (one of a start that ended, say).
  expect(await openEvents(platform.port, ws, "x".repeat(43))).toEqual({
    status: 401,
    body: {
      error: {
        name: "Unauthenticated",
        message:
          "The token is missing, expired, or not one this platform gave (a backend's ends with its start).",
        from: "platform",
      },
    },
  });
});

test("a call for a named member removed while its body was still arriving is refused, and later ones", async () => {
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const cy = new Person(platform.url);
  expect(
    (await cy.signUp("Cy", "cy@example.com", { invitation: invitation.token }))
      .status,
  ).toBe(200);
  const cyId = (await cy.call("GET", "/shell/me")).body.me.id as string;
  expect((await relay("whoami", "member", cyId)).output).toMatchObject({
    id: cyId,
  });
  // The platform has the call's head, and so knows Cy, before Cy is removed.
  await client("slowStart", { member: cyId });
  expect((await ada.call("DELETE", `/shell/members/${cyId}`)).status).toBe(200);
  expect(await client("slowEnd", {})).toEqual({
    status: 404,
    name: "UnknownMember",
    message: "Cy is no longer in this workspace.",
  });
  expect((await relay("whoami", "member", cyId)).error).toMatchObject({
    name: "UnknownMember",
    status: 404,
  });
});

test("a loop of calls between two backends stops at a start's ceiling of calls in flight, and both carry on", async () => {
  // The client calls the servant, which calls the client, and so on, each waiting.
  const { depth, ended } = await client("bounce", { depth: 0 });
  expect(ended).toBe("TooManyCalls");
  // 2,000 in flight from one of the two: about twice that deep in all.
  expect(depth).toBeGreaterThanOrEqual(2 * maxCallsInFlight - 1);
  expect(depth).toBeLessThanOrEqual(2 * maxCallsInFlight + 1);
  // Every call of the loop has been answered: both answer other calls, as before.
  expect((await relay("whoami", "none")).output).toMatchObject({
    app: "client",
    via: "app",
  });
  const servant = await frameCall(
    platform.url,
    await ada.frameToken("client"),
    `/api/w/${ws}/test.bb.servant/whoami`,
    {},
  );
  expect(servant.status).toBe(200);
}, 120_000);

test("a call for a member who was removed is refused", async () => {
  expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(
    200,
  );
  expect(await relay("whoami", "member", beaId)).toEqual({
    error: {
      name: "UnknownMember",
      message: `There is no member ${beaId} in this workspace.`,
      status: 404,
    },
  });
});

test("the platform stops at once with a backend's follow open and a backend's call held", async () => {
  // The client follows the servant's topic as itself, and holds a call the servant keeps 30 s.
  expect(await client("follow", { topic: "jobs", key: "client.stop" })).toEqual(
    {},
  );
  const held = client("relay", {
    op: "wait",
    input: { ms: 30_000 },
    as: "none",
  }).catch(() => "cut");
  await platform.waitFor(/servant: long call is held/);
  const started = Date.now();
  await platform.stop();
  // Preserve the precise two-second performance contract after merge. Under desktop
  // contention the correctness contract is that the in-flight call is cut, never served.
  if (process.env.BB_BOX_EXTENDED === "1")
    expect(Date.now() - started).toBeLessThan(2000);
  expect(await held).toBe("cut");
});
