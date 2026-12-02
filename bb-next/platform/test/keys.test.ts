/**
 * Who may subscribe to which key, and a backend ending a member's subscription
 * (docs/protocol/3-live.md, "Who may subscribe" and "Ending a subscription"), against a real
 * platform running the keeper fixture.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { askMs } from "../src/http/api.ts";
import { maxSubscriptions } from "../src/live/hub.ts";
import { type Events, isOpen, openEvents } from "./events.ts";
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

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
let adaId: string;
let beaId: string;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  ({
    platform,
    ada,
    bea,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(fixture("apps", "keeper"), fixture("apps", "asker")),
  }));
  await platform.waitFor(/\[keeper\] ready/);
  await platform.waitFor(/\[asker\] ready/);
  tokens["ada"] = await ada.frameToken("keeper");
  tokens["bea"] = await bea.frameToken("keeper");
  adaId = (await ada.call("GET", "/shell/me")).body.me.id;
  beaId = (await bea.call("GET", "/shell/me")).body.me.id;
});
afterAll(cleanUp);
beforeEach(() => keeper("ada", "behave", { delayMs: 0, fail: false }));

const keeper = (who: string, op: string, input: unknown) =>
  frameCall(platform.url, tokens[who], `/api/w/${ws}/test.bb.keeper/${op}`, input);
const events = async (who: string): Promise<Events> => {
  const opened = await openEvents(platform.port, ws, tokens[who]);
  if (!isOpen(opened)) throw new Error(JSON.stringify(opened));
  return opened;
};
const subscribe = (who: string, live: Events, topic: string, from?: string) =>
  frameCall(platform.url, tokens[who], `/api/w/${ws}/subscribe`, {
    connection: live.connection,
    topic: topic.startsWith("test.bb.") ? topic : `test.bb.keeper/${topic}`,
    ...(from === undefined ? {} : { from }),
  });
const unsubscribe = (who: string, live: Events, topic: string) =>
  frameCall(platform.url, tokens[who], `/api/w/${ws}/unsubscribe`, {
    connection: live.connection,
    topic: `test.bb.keeper/${topic}`,
  });
const said = (live: Events, topic: string) =>
  live.messages
    .filter((m) => m["topic"] === `test.bb.keeper/${topic}` && m["event"] !== undefined)
    .map((m) => m["event"]["text"]);
const quietly = () => new Promise((resolve) => setTimeout(resolve, 300));

test("own: a member may subscribe only with their own member id as the key", async () => {
  const live = await events("ada");
  expect((await subscribe("ada", live, `mine/${adaId}`)).status).toBe(200);
  const refused = await subscribe("ada", live, `mine/${beaId}`);
  expect(refused.status).toBe(403);
  expect(refused.body.error.name).toBe("Forbidden");
  // Not even from a position of it: nothing is replayed to someone refused.
  const { position } = (await keeper("bea", "say", { topic: "mine", key: beaId, text: "b1" })).body;
  await keeper("bea", "say", { topic: "mine", key: beaId, text: "b2" });
  const before = (await subscribe("ada", live, `mine/${beaId}`, position)).status;
  expect(before).toBe(403);
  await keeper("ada", "say", { topic: "mine", key: adaId, text: "a1" });
  await live.waitFor(() => said(live, `mine/${adaId}`).includes("a1"));
  expect(said(live, `mine/${beaId}`)).toEqual([]);
  live.close();
});

test("ask: the backend says who may, before anything is subscribed or replayed", async () => {
  await keeper("ada", "allow", { member: adaId, key: "th_1", allowed: true });
  const adaLive = await events("ada");
  const beaLive = await events("bea");
  const first = await subscribe("ada", adaLive, "secret/th_1");
  expect(first.status).toBe(200);
  await keeper("ada", "say", { topic: "secret", key: "th_1", text: "s1" });
  await keeper("ada", "say", { topic: "secret", key: "th_1", text: "s2" });
  // Bea is not let in: not now, and not from a position (no replay either).
  const refused = await subscribe("bea", beaLive, "secret/th_1");
  expect(refused.status).toBe(403);
  expect(refused.body.error.message).toBe("You may not follow this.");
  expect((await subscribe("bea", beaLive, "secret/th_1", first.body.position)).status).toBe(403);
  // Ada, from the same position on another connection, gets the replay.
  const again = await events("ada");
  expect((await subscribe("ada", again, "secret/th_1", first.body.position)).status).toBe(200);
  await again.waitFor(() => said(again, "secret/th_1").length === 2);
  await quietly();
  expect(said(beaLive, "secret/th_1")).toEqual([]);
  for (const live of [adaLive, beaLive, again]) live.close();
});

test("ending: the backend ends one member's subscription at once, as that subscription only", async () => {
  await keeper("ada", "allow", { member: adaId, key: "th_2", allowed: true });
  await keeper("ada", "allow", { member: beaId, key: "th_2", allowed: true });
  const adaLive = await events("ada");
  const beaLive = await events("bea");
  for (const [who, live] of [
    ["ada", adaLive],
    ["bea", beaLive],
  ] as const) {
    expect((await subscribe(who, live, "secret/th_2")).status).toBe(200);
  }
  expect((await subscribe("bea", beaLive, `mine/${beaId}`)).status).toBe(200);
  // Bea's access is taken away: her subscription ends before the answer, and what is published
  // after it reaches only Ada.
  const ended = await keeper("ada", "allow", { member: beaId, key: "th_2", allowed: false });
  expect(ended.body).toEqual({ ended: 1 });
  await beaLive.waitFor((m) => m.some((x) => x["type"] === "ended"));
  expect(beaLive.messages.find((x) => x["type"] === "ended")).toEqual({
    type: "ended",
    topic: "test.bb.keeper/secret/th_2",
    error: { name: "Forbidden", message: "You may no longer read this." },
  });
  await keeper("ada", "say", { topic: "secret", key: "th_2", text: "after" });
  await keeper("bea", "say", { topic: "mine", key: beaId, text: "still mine" });
  await adaLive.waitFor(() => said(adaLive, "secret/th_2").includes("after"));
  await beaLive.waitFor(() => said(beaLive, `mine/${beaId}`).includes("still mine"));
  expect(said(beaLive, "secret/th_2")).toEqual([]);
  // Not signed out: her connection and her other subscription carry on.
  expect(beaLive.ended()).toBe(false);
  expect((await subscribe("bea", beaLive, "secret/th_2")).status).toBe(403);
  // Without `member`, everyone's ends.
  expect((await keeper("ada", "end", { topic: "secret", key: "th_2" })).body).toEqual({
    ended: 1,
  });
  await adaLive.waitFor((m) => m.some((x) => x["type"] === "ended"));
  adaLive.close();
  beaLive.close();
});

test("an end while the backend is being asked wins over its yes", async () => {
  await keeper("ada", "allow", { member: beaId, key: "th_3", allowed: true });
  await keeper("ada", "behave", { delayMs: 1000, fail: false });
  const live = await events("bea");
  const asking = subscribe("bea", live, "secret/th_3");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(
    (await keeper("ada", "end", { topic: "secret", key: "th_3", member: beaId })).body,
  ).toEqual({ ended: 0 });
  const answer = await asking;
  expect(answer.status).toBe(403);
  expect(answer.body.error.message).toBe("Your access to this has ended.");
  await keeper("bea", "say", { topic: "secret", key: "th_3", text: "unseen" });
  await quietly();
  expect(said(live, "secret/th_3")).toEqual([]);
  live.close();
});

test("a yes that comes after the sign-in ended subscribes nobody: expired, or ended as a removal ends it", async () => {
  for (const [key, end] of [
    ["th_6", `update session set expiresAt = ? where id = ?`],
    // Removal ends the sessions first, and closes what is open last (access.ts).
    ["th_7", `delete from session where ? <> '' and id = ?`],
  ] as const) {
    const second = await ada.another("ada@example.com");
    tokens["second"] = await second.frameToken("keeper");
    const sessionId = JSON.parse(
      Buffer.from(tokens["second"].split(".")[1]!, "base64url").toString(),
    )["sid"];
    await keeper("ada", "allow", { member: adaId, key, allowed: true });
    await keeper("ada", "say", { topic: "secret", key, text: "before" });
    const live = await events("second");
    const position = (await subscribe("ada", await events("ada"), `secret/${key}`)).body.position;
    await keeper("ada", "behave", { delayMs: 1000, fail: false });
    const asking = subscribe("second", live, `secret/${key}`, position.replace(/:\d+$/, ":0"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"), { timeout: 5000 });
    db.prepare(end).run(new Date(Date.now() - 1000).toISOString(), sessionId);
    db.close();
    const answer = await asking;
    expect(answer.status, key).toBe(401);
    expect(answer.body.error.name, key).toBe("Unauthenticated");
    await keeper("ada", "behave", { delayMs: 0, fail: false });
    await keeper("ada", "say", { topic: "secret", key, text: "after" });
    await quietly();
    // Neither the replay nor anything after.
    expect(said(live, `secret/${key}`), key).toEqual([]);
    live.close();
  }
});

test("a subscribe waiting on the backend holds its place, and an unsubscribe meanwhile takes it back", async () => {
  const live = await events("ada");
  await keeper("ada", "behave", { delayMs: 1500, fail: false });
  // As many as a connection may hold, all still being asked about.
  const asking = Array.from({ length: maxSubscriptions }, (_, i) =>
    subscribe("ada", live, `secret/many_${i}`),
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  const one = await subscribe("ada", live, "open/k");
  expect(one.status).toBe(400);
  expect(one.body.error.name).toBe("TooManySubscriptions");
  // Every one is refused (the backend allows none of them), and gives its place back.
  for (const answer of await Promise.all(asking)) expect(answer.status).toBe(403);
  expect((await subscribe("ada", live, "open/k")).status).toBe(200);
  // Taken back while being asked: refused, and nothing arrives.
  await keeper("ada", "allow", { member: adaId, key: "th_8", allowed: true });
  await keeper("ada", "behave", { delayMs: 1000, fail: false });
  const pending = subscribe("ada", live, "secret/th_8");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await unsubscribe("ada", live, "secret/th_8")).status).toBe(200);
  const answer = await pending;
  expect(answer.status).toBe(409);
  expect(answer.body.error.name).toBe("Unsubscribed");
  await keeper("ada", "behave", { delayMs: 0, fail: false });
  await keeper("ada", "say", { topic: "secret", key: "th_8", text: "unseen" });
  await quietly();
  expect(said(live, "secret/th_8")).toEqual([]);
  live.close();
}, 20_000);

test("a refusal whose body never ends is read only so far, and answered at once", async () => {
  const live = await events("ada");
  const started = Date.now();
  const answer = await subscribe("ada", live, "test.bb.asker/endless/k");
  expect(answer.status).toBe(403);
  expect(answer.body.error).toMatchObject({
    name: "Forbidden",
    message: "You may not follow this.",
  });
  expect(Date.now() - started).toBeLessThan(askMs / 2);
  live.close();
});

test("a backend that fails or does not answer in time refuses for now, not for good", async () => {
  await keeper("ada", "allow", { member: adaId, key: "th_4", allowed: true });
  const live = await events("ada");
  await keeper("ada", "behave", { delayMs: 0, fail: true });
  const failed = await subscribe("ada", live, "secret/th_4");
  expect(failed.status).toBe(502);
  expect(failed.body.error.name).toBe("BackendFailed");
  await keeper("ada", "behave", { delayMs: askMs + 1000, fail: false });
  const started = Date.now();
  const slow = await subscribe("ada", live, "secret/th_4");
  expect(slow.status).toBe(502);
  expect(slow.body.error.name).toBe("BackendUnavailable");
  expect(Date.now() - started).toBeGreaterThanOrEqual(askMs - 100);
  expect(Date.now() - started).toBeLessThan(askMs + 900);
  live.close();
}, 20_000);

test("ending subscriptions takes the backend's own token, on the loopback address, for its own topics", async () => {
  const revoke = (token: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
    raw(
      platform.port,
      "POST",
      "/bb/revoke",
      {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      JSON.stringify(body),
    );
  const body = { topic: "secret", key: "th_1" };
  expect((await revoke(undefined, body)).status).toBe(401);
  expect((await revoke("nonsense", body)).status).toBe(401);
  // The real token is only in the backend (app-kit took it out of its environment): the check
  // of the address comes first, so a request from elsewhere is refused whatever it carries.
  expect((await revoke("nonsense", body, { host: `localhost:${platform.port}` })).status).toBe(403);
  expect((await revoke("nonsense", body, { "x-forwarded-for": "10.0.0.1" })).status).toBe(403);
});

test("a catalog's keys are any, own or ask, and only on a keyed topic", async () => {
  const { loadApps } = await import("../src/apps.ts");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tempDir } = await import("./platform.ts");
  const refused = (topic: Record<string, unknown>) => {
    const dir = join(tempDir("keys"), "apps");
    mkdirSync(join(dir, "x"), { recursive: true });
    writeFileSync(
      join(dir, "x", "app.json"),
      JSON.stringify({ id: "x", name: "X", backend: { start: "true" }, api: "api.json" }),
    );
    writeFileSync(
      join(dir, "x", "api.json"),
      JSON.stringify({
        name: "test.bb.x",
        permissions: { read: { title: "Read", grantedTo: "member" } },
        topics: {
          t: {
            visibility: "public",
            permission: "read",
            event: {
              oneOf: [{ type: "object", properties: { type: { const: "a" } }, required: ["type"] }],
            },
            ...topic,
          },
        },
      }),
    );
    return loadApps(dir).refused[0];
  };
  expect(refused({ keyed: true, keys: "ask" })).toBeUndefined();
  expect(refused({ keyed: true, keys: "own" })).toBeUndefined();
  expect(refused({ keyed: true, keys: "mine" })).toBe(
    'apps/x/api.json: topics.t.keys must be "any", "own" or "ask".',
  );
  expect(refused({ keyed: false, keys: "own" })).toBe(
    "apps/x/api.json: topics.t.keys is only for a keyed topic.",
  );
  expect(refused({ keyed: false, keys: "any" })).toBe(
    "apps/x/api.json: topics.t.keys is only for a keyed topic.",
  );
  expect(refused({ keyed: true, keys: null })).toBe(
    'apps/x/api.json: topics.t.keys must be "any", "own" or "ask".',
  );
});
