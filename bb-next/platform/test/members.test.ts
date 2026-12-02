/**
 * A backend learning the members (docs/protocol/2-calls.md, "A backend calling the platform"):
 * the list, and removals from a cursor, including those made while it was not following and
 * across a restart of the platform; against a real platform running the roster fixture.
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  Person,
  raw,
  type Running,
  startPlatform,
  waitUntil,
  withTwo,
} from "./platform.ts";

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
const apps = () => appsDir(fixture("apps", "roster"));

beforeAll(async () => {
  ({ platform, ada, bea, workspace: ws } = await withTwo({ apps: apps() }));
  await platform.waitFor(/\[roster\] ready/);
});
afterAll(cleanUp);

const roster = async (op: string, input: unknown = {}, on = platform, who = ada) =>
  (
    await frameCall(
      on.url,
      await who.frameToken("roster"),
      `/api/w/${ws}/test.bb.roster/${op}`,
      input,
    )
  ).body;
const idOf = async (person: Person) => (await person.call("GET", "/shell/me")).body.me.id as string;
const join = async () => {
  const { body } = await ada.call("POST", "/shell/invitations");
  const person = new Person(platform.url);
  await person.signUp("Cy", "cy@example.com", { invitation: body.token });
  return person;
};

test("a backend lists the members: id, name, email and role", async () => {
  expect((await roster("members")).members).toEqual([
    { id: await idOf(ada), name: "Ada", email: "ada@example.com", role: "owner" },
    { id: await idOf(bea), name: "Bea", email: "bea@example.com", role: "member" },
  ]);
});

test("a removal reaches a following backend at once; one made while it was not following, when it follows again", async () => {
  await roster("follow", { after: "0" });
  const beaId = await idOf(bea);
  const removedAt = Date.now();
  expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(200);
  await waitUntil(async () => (await roster("seen")).removed.includes(beaId), 30_000);
  // At once, not when the backend's wait of 25 s would have ended without word of it.
  expect(Date.now() - removedAt).toBeLessThan(12_500);
  // Not following (a backend that is down, say): a removal meanwhile is still learned after.
  await roster("follow", { stop: true });
  const cy = await join();
  const cyId = await idOf(cy);
  expect((await ada.call("DELETE", `/shell/members/${cyId}`)).status).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await roster("seen")).removed).toEqual([beaId]);
  await roster("follow", {});
  await waitUntil(async () => (await roster("seen")).removed.includes(cyId), 30_000);
  // Each once: the cursor it kept moved past Bea.
  expect((await roster("seen")).removed).toEqual([beaId, cyId]);
  await roster("follow", { stop: true });
  expect((await roster("members")).members.map((m: { name: string }) => m.name)).toEqual(["Ada"]);
});

test("removals are kept across a restart of the platform", async () => {
  const before = (await roster("seen")).removed;
  expect(before).toHaveLength(2);
  await platform.stop();
  const again = await startPlatform({ dataDir: platform.dataDir, apps: apps() });
  await again.waitFor(/\[roster\] ready/);
  const signedIn = new Person(again.url);
  await signedIn.signIn("ada@example.com");
  await roster("follow", { after: "0" }, again, signedIn);
  await waitUntil(async () => (await roster("seen", {}, again, signedIn)).removed.length === 2);
  expect((await roster("seen", {}, again, signedIn)).removed).toEqual(before);
  await roster("follow", { stop: true }, again, signedIn);
  platform = again;
  ada = signedIn;
});

test("only a backend, on the loopback address, with its own token, may ask", async () => {
  for (const path of ["/bb/members", "/bb/members/removed?after=0"]) {
    expect((await raw(platform.port, "GET", path, {})).status, path).toBe(401);
    expect(
      (await raw(platform.port, "GET", path, { authorization: "Bearer nonsense" })).status,
      path,
    ).toBe(401);
    expect(
      (await raw(platform.port, "GET", path, { host: `localhost:${platform.port}` })).status,
      path,
    ).toBe(403);
    expect((await raw(platform.port, "POST", path, {}, "{}")).status, path).toBe(403);
  }
});
