/**
 * A backend's life, told to those who depend on it (docs/protocol/3-live.md, "A backend's
 * state"): what a backend publishes before the platform routes calls to it is held until it
 * does; a frame is told, on its event connection, where each backend it may call stands, when it
 * stops and when it is back, as a new start. The `life` fixture publishes as it starts, and holds
 * its health answer back while the test's hold file is there.
 */
import { rmSync, writeFileSync } from "node:fs";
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

const hold = join(tempDir("life"), "hold");
const api = "test.bb.life";
let platform: Running;
let ada: Person;
let ws: string;

beforeAll(async () => {
  writeFileSync(hold, "");
  ({
    platform,
    ada,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(fixture("apps", "life"), fixture("apps", "other")),
    env: { LIFE_HOLD: hold },
  }));
});
afterAll(cleanUp);

const events = async (app: string) => {
  const opened = await openEvents(platform.port, ws, await ada.frameToken(app));
  if (!("connection" in opened)) throw new Error(JSON.stringify(opened));
  return opened;
};
/** What the connection was told of the backend, in order. */
const word = (connection: Events) =>
  connection.messages.filter((message) => message["type"] === "backend");
const said = (connection: Events) =>
  connection.messages.filter((message) => message["topic"] === `${api}/said`);
/** The platform's output from this line on. */
const after = (line: string) => {
  const output = platform.output();
  return output.slice(output.lastIndexOf(line));
};

let start = "";

test("a publish made before the platform routes calls to the backend waits until it does", async () => {
  const frame = await events("life");
  // Told at once: the backend is not routed yet.
  expect(word(frame)).toEqual([{ type: "backend", api, state: "stopped" }]);
  const subscribed = await frameCall(
    platform.url,
    await ada.frameToken("life"),
    `/api/w/${ws}/subscribe`,
    {
      connection: frame.connection,
      topic: `${api}/said`,
    },
  );
  expect(subscribed.status).toBe(200);
  await platform.waitFor(/\[life\] life: publishing/);
  // Held while the health check fails: no answer, and nothing delivered.
  expect(platform.output()).not.toMatch(/\[life\] ready/);
  expect(platform.output()).not.toMatch(/\[life\] life: published/);
  expect(said(frame)).toEqual([]);

  rmSync(hold);
  await platform.waitFor(/\[life\] life: published 200/);
  // Answered only after the platform routes calls to it.
  expect(after("[life] ready on")).toMatch(/\[life\] life: published 200/);
  await frame.waitFor(() => said(frame).length === 1);
  // The frame heard it was running before it heard what it published.
  const running = frame.messages.findIndex(
    (message) =>
      message["type"] === "backend" && message["state"] === "running",
  );
  expect(running).toBeGreaterThan(0);
  expect(running).toBeLessThan(frame.messages.indexOf(said(frame)[0]!));
  start = word(frame)[1]!["start"];
  expect(start).toMatch(/\S/);
  frame.close();
});

test("a frame is told when a backend it uses stops and when it is back, as a new start; others are not", async () => {
  const frame = await events("life");
  const elsewhere = await events("other");
  expect(word(frame)).toEqual([
    { type: "backend", api, state: "running", start },
  ]);

  // It stops, and stays unrouted while the hold file is there.
  writeFileSync(hold, "");
  const before = platform.output().length;
  await frameCall(
    platform.url,
    await ada.frameToken("life"),
    `/api/w/${ws}/${api}/exit`,
    {},
  );
  await frame.waitFor(() => word(frame).length === 2);
  expect(word(frame)[1]).toEqual({ type: "backend", api, state: "stopped" });
  await waitUntil(() =>
    /\[life\] life: publishing/.test(platform.output().slice(before)),
  );

  // A connection opened meanwhile is told it is stopped.
  const late = await events("life");
  expect(word(late)).toEqual([{ type: "backend", api, state: "stopped" }]);

  rmSync(hold);
  await frame.waitFor(() => word(frame).length === 3);
  const back = word(frame)[2]!;
  expect(back).toMatchObject({ type: "backend", api, state: "running" });
  expect(back["start"]).not.toBe(start);
  await late.waitFor(() => word(late).length === 2);
  expect(word(late)[1]).toEqual(back);

  // A frame of an app that does not use the API heard nothing of it.
  expect(word(elsewhere)).toEqual([]);
  for (const connection of [frame, elsewhere, late]) connection.close();
});
