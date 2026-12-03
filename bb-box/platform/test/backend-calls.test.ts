/**
 * One backend calling another, and following its topics (docs/protocol/2-calls.md, "One
 * backend calling another"; docs/protocol/3-live.md, "Following a topic from a backend"). The
 * `client` fixture calls the `servant` fixture with app-kit's `call` and `follow`, as Do Code
 * will call Machines; the tests drive the client through its own operations.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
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
  if (answer.status !== 200) throw new Error(`${op}: ${JSON.stringify(answer.body)}`);
  return answer.body;
};
/** What the servant answered the client's call, or the error the client got. */
const relay = async (op: string, as: string, member?: string, input: object = {}) => {
  const { output, error } = await client("relay", {
    op,
    input,
    as,
    ...(member === undefined ? {} : { member }),
  });
  return output === undefined ? { error } : { output: JSON.parse(output) };
};

test("a backend calls another for a member: the callee sees the member, via app, and the app; and what one call costs", async () => {
  // For a member it names, and for the caller it serves (Bea calls the client, it calls on).
  expect(await relay("whoami", "member", beaId)).toEqual({
    output: { id: beaId, name: "Bea", role: "member", app: "client", via: "app" },
  });
  const { output } = await relay("whoami", "caller", undefined);
  expect(output).toEqual({ id: adaId, name: "Ada", role: "owner", app: "client", via: "app" });
  // The owner's permission is the named member's: Ada has it, Bea has not.
  expect((await relay("admin", "member", adaId)).output).toMatchObject({ id: adaId });
  expect(await relay("admin", "member", beaId)).toEqual({
    error: { name: "Forbidden", message: 'Bea does not have "Run the servant".', status: 403 },
  });

  // What one call costs: a backend's, against a page's call of the same operation.
  const backend = await client("cost", { n: 300 });
  const token = await ada.frameToken("client");
  const times: number[] = [];
  for (let i = 0; i < 300; i++) {
    const started = performance.now();
    await frameCall(platform.url, token, `/api/w/${ws}/test.bb.servant/whoami`, {});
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
});

test("a backend calls with no member: no sub, and only what is granted to apps", async () => {
  expect(await relay("whoami", "none")).toEqual({ output: { app: "client", via: "app" } });
  // `people` is granted to members only: a call with no member does not hold it.
  expect(await relay("people", "none")).toEqual({
    error: {
      name: "Forbidden",
      message: 'Client calls with no member, and "Talk to the servant" is not granted to apps.',
      status: 403,
    },
  });
  expect((await relay("people", "member", beaId)).output).toMatchObject({ id: beaId });
  // Private is private, whoever the call is for.
  for (const as of ["none", "caller"]) {
    expect((await relay("secret", as)).error).toMatchObject({ name: "Forbidden", status: 403 });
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
  expect(await client("probe", { what: "host" })).toEqual({ status: 403, name: "Forbidden" });
  expect(await client("probe", { what: "forwarded" })).toEqual({ status: 403, name: "Forbidden" });
  expect(await client("probe", { what: "events-member", member: adaId })).toEqual({
    status: 400,
    name: "InvalidInput",
  });
});

test("no small cap on calls between backends: 200 held at once answer together", async () => {
  const { elapsed, failed } = await client("together", { n: 200, ms: 2000 });
  console.log(`200 calls held 2 s each, made at once: all answered in ${Math.round(elapsed)} ms.`);
  expect(failed).toBe(0);
  expect(elapsed).toBeGreaterThanOrEqual(2000);
  expect(elapsed).toBeLessThan(8000);
});

test("a backend follows another's topic as itself, as the callee says, and hears when it started again", async () => {
  // The servant says yes only to keys of the app asking.
  expect(await client("follow", { topic: "jobs", key: "client.s1" })).toEqual({});
  expect(await client("follow", { topic: "jobs", key: "other.s1" })).toEqual({
    error: { name: "Forbidden", message: "You may not follow this.", status: 403 },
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
    async () => (await relay("poke", "none", undefined, { key: "client.s1" })).output !== undefined,
  );
  await waitUntil(async () => (await client("heard", {})).events.length === 2);
  expect((await client("heard", {})).events[1]).toEqual({ type: "poked", n: 1 });
});

test("a call for a member who was removed is refused", async () => {
  expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(200);
  expect(await relay("whoami", "member", beaId)).toEqual({
    error: {
      name: "UnknownMember",
      message: `There is no member ${beaId} in this workspace.`,
      status: 404,
    },
  });
});
