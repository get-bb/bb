/**
 * What a backend publishes before the platform routes calls to it (docs/protocol/3-live.md,
 * "Publishing"): held in one queue for that start, in the order it arrived across requests,
 * within a ceiling of events, bytes and requests waiting; published when the start is routed,
 * dropped when it ends first. The `life` fixture is held unrouted while the hold file is there,
 * and writes its token and process id, so a test publishes as that start or ends it.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type ClientRequest, request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Events, openEvents } from "./events.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  type Running,
  tempDir,
  waitUntil,
  withTwo,
} from "./platform.ts";

const hold = join(tempDir("held"), "hold");
const api = "test.bb.life";
let platform: Running;
let ada: Person;
let ws: string;

/** The start running now: its token and process id. */
const current = (): { token: string; pid: number } => {
  const file = join(platform.dataDir, "apps", "life", "start.json");
  return existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { token: "", pid: 0 };
};
/** Waits for a start other than `before` to have begun (and published its "started"). */
const nextStart = async (before: string) => {
  await waitUntil(
    () => current().token !== "" && current().token !== before,
    30_000,
  );
  return current();
};

beforeAll(async () => {
  writeFileSync(hold, "");
  ({
    platform,
    ada,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(fixture("apps", "life")),
    env: { LIFE_HOLD: hold },
  }));
  await nextStart("");
});
afterAll(cleanUp);

/** A publish as `token`, with the body written line by line as the test says. */
const publishing = (token: string, ndjson = true) => {
  let settle!: (answer: { status: number; body: any }) => void;
  const answered = new Promise<{ status: number; body: any }>(
    (resolve) => (settle = resolve),
  );
  const request: ClientRequest = httpRequest(`${platform.url}/bb/publish`, {
    method: "POST",
    agent: false,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": ndjson ? "application/x-ndjson" : "application/json",
    },
  });
  request.on("response", (response) => {
    let text = "";
    response.on("data", (chunk) => (text += chunk));
    response.on("end", () =>
      settle({ status: response.statusCode!, body: JSON.parse(text) }),
    );
  });
  request.on("error", () => settle({ status: 0, body: null }));
  request.flushHeaders();
  return {
    request,
    answered,
    line: (event: unknown) => request.write(`${JSON.stringify(event)}\n`),
  };
};
const said = (n: number | string, pad = "") => ({
  topic: "said",
  event: { type: "started", n, ...(pad === "" ? {} : { pad }) },
});
const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
/** Whether `promise` is settled within `ms`. */
const settledWithin = (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.then(() => true), pause(ms).then(() => false)]);

let frame: Events;
const heard = () =>
  frame.messages
    .filter((message) => message["topic"] === `${api}/said`)
    .map((message) => message["event"]["n"] ?? "started");

test("a bad line after good ones refuses the request at once, and the good ones stay held", async () => {
  const opened = await openEvents(
    platform.port,
    ws,
    await ada.frameToken("life"),
  );
  if (!("connection" in opened)) throw new Error(JSON.stringify(opened));
  frame = opened;
  const subscribed = await frameCall(
    platform.url,
    await ada.frameToken("life"),
    `/api/w/${ws}/subscribe`,
    { connection: frame.connection, topic: `${api}/said` },
  );
  expect(subscribed.status).toBe(200);

  const { token } = current();
  const one = publishing(token);
  one.line(said("g1"));
  one.line(said("g2"));
  one.request.end("not json\n");
  const answer = await one.answered;
  expect(answer.status).toBe(400);
  expect(answer.body.error.name).toBe("InvalidInput");
  expect(heard()).toEqual([]);
});

test("two requests interleaved are published in the order their items arrived", async () => {
  const { token } = current();
  const a = publishing(token);
  const b = publishing(token);
  a.line(said("a1"));
  await pause();
  b.line(said("b1"));
  await pause();
  a.line(said("a2"));
  await pause();
  b.line(said("b2"));
  await pause();
  a.request.end();
  b.request.end();
  // Held: neither is answered before the start is routed.
  expect(await settledWithin(Promise.race([a.answered, b.answered]), 300)).toBe(
    false,
  );

  rmSync(hold);
  expect((await a.answered).status).toBe(200);
  expect((await b.answered).body).toMatchObject({ count: 2 });
  await frame.waitFor(() => heard().length === 7);
  expect(heard()).toEqual(["started", "g1", "g2", "a1", "b1", "a2", "b2"]);
  frame.close();
});

test("a start that ends before it is routed answers what it held with BackendUnavailable", async () => {
  // A new start, held.
  writeFileSync(hold, "");
  const before = current().token;
  await frameCall(
    platform.url,
    await ada.frameToken("life"),
    `/api/w/${ws}/${api}/exit`,
    {},
  );
  const { token, pid } = await nextStart(before);

  const one = publishing(token, false);
  one.request.end(JSON.stringify(said("x")));
  expect(await settledWithin(one.answered, 300)).toBe(false);
  process.kill(pid, "SIGKILL");
  const answer = await one.answered;
  expect(answer.status).toBe(502);
  expect(answer.body.error.name).toBe("BackendUnavailable");
  expect(answer.body.error.message).toMatch(
    /ended before the platform routed calls to it/,
  );
  await nextStart(token);
});

test("an event connection a start opened is ended when that start ends, routed or not", async () => {
  const { token, pid } = current();
  const opened = await openEvents(platform.port, ws, token);
  if (!("connection" in opened)) throw new Error(JSON.stringify(opened));
  process.kill(pid, "SIGKILL");
  await nextStart(token);
  await Promise.race([
    opened.whenEnded,
    pause(5000).then(() => {
      throw new Error("The connection outlived its start.");
    }),
  ]);
  expect(opened.ended()).toBe(true);
});

test("what is held is bounded by count: past it a publish is refused at once, in words", async () => {
  const { token, pid } = current();
  const one = publishing(token);
  // The start's own "started" is held already: 999 more fill the queue.
  for (let n = 1; n <= 1000; n++) one.line(said(n));
  const answer = await one.answered;
  expect(answer.status).toBe(502);
  expect(answer.body.error).toMatchObject({
    name: "BackendUnavailable",
    message:
      "Life's backend is not routed yet, and what it published meanwhile is already as much as is held for it (1000 events or 4 MB).",
  });
  // And so is the next.
  const next = publishing(token, false);
  next.request.end(JSON.stringify(said("more")));
  expect((await next.answered).status).toBe(502);
  process.kill(pid, "SIGKILL");
  await nextStart(token);
});

test("what is held is bounded by bytes", async () => {
  const { token, pid } = current();
  const one = publishing(token);
  // 63 KB an event: the 67th passes 4 MB.
  const pad = "x".repeat(63_000);
  for (let n = 1; n <= 80; n++) one.line(said(n, pad));
  one.request.end();
  const answer = await one.answered;
  expect(answer.status).toBe(502);
  expect(answer.body.error.message).toMatch(/\(1000 events or 4 MB\)/);
  process.kill(pid, "SIGKILL");
  await nextStart(token);
});

test("requests waiting are bounded, and one that closes gives its place back", async () => {
  const { token } = current();
  // The start's own publish of "started" is waiting already: 99 more make 100.
  const waiting = Array.from({ length: 99 }, (_, n) => {
    const one = publishing(token, false);
    one.request.end(JSON.stringify(said(`w${n}`)));
    return one;
  });
  await pause(500);
  const extra = publishing(token, false);
  extra.request.end(JSON.stringify(said("extra")));
  const refused = await extra.answered;
  expect(refused.status).toBe(502);
  expect(refused.body.error.message).toBe(
    "Life's backend is not routed yet, and 100 of its publishes are already waiting for it.",
  );
  for (const one of waiting.slice(0, 10)) one.request.destroy();
  await pause(300);
  const after = publishing(token, false);
  after.request.end(JSON.stringify(said("after")));
  expect(await settledWithin(after.answered, 300)).toBe(false);

  rmSync(hold);
  expect((await after.answered).status).toBe(200);
  for (const one of waiting.slice(10))
    expect((await one.answered).status).toBe(200);
});
