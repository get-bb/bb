/**
 * A collaborator taken out of a private thread, through a real platform: Bea follows Ada's
 * private thread as its collaborator, Ada removes her, and Bea's subscription to its topic ends,
 * she hears nothing published after, and `threads.state` no longer answers her (the backend's
 * `endFollowing`, which ends a subscription with the platform's `Live.revoke`). And someone who
 * joins the workspace while the backend runs is one Do Code knows at once (`followJoins`).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  cleanUp,
  Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { API, Client, doCodeApps, echoEnv, requestId, settled, type View } from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "bbn-do-code-revoke-"));
/**
 * While this file is there, the backend's revokes are answered late, or refused, as it says
 * (`DOCODE_REVOKE_FAULT`); each one asked adds a line to `<file>.tries`.
 */
const fault = join(folder, "revoke");
const tries = () =>
  existsSync(`${fault}.tries`) ? readFileSync(`${fault}.tries`, "utf8").split("\n").length - 1 : 0;

let platform: Running;
let ws: string;
let ada: Client;
let bea: Client;
let people: { ada: Person; bea: Person };

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({
    apps: doCodeApps(),
    env: { ...echoEnv, DOCODE_REVOKE_FAULT: fault },
  }));
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
  rmSync(folder, { recursive: true, force: true });
});

/** Whether a reply that says this is in the thread. */
const replied = (text: string) => (state: Parameters<typeof settled>[0]) =>
  settled(state) && JSON.stringify(state.messages).includes(`You said: ${text}`);

test("a collaborator taken out of a private thread stops hearing it, and may not read it", async () => {
  const thread = await ada.ok("threads.create", {
    private: true,
    requestId: requestId(),
  });
  expect(thread).toMatchObject({ private: true });
  const { id: beaId } = await bea.ok("users.current", {});
  // Private: Bea may not read it until Ada adds her. (An app's refusal comes as 422, by name.)
  const before = await bea.call("threads.state", { threadId: thread.id });
  expect([before.status, before.body.error?.name]).toEqual([422, "NotFound"]);
  await ada.ok("threads.addCollaborator", { threadId: thread.id, userId: beaId });
  const [mine, theirs] = await Promise.all([ada.follow(thread.id), bea.follow(thread.id)]);
  await ada.ok("threads.send", { threadId: thread.id, text: "before", requestId: requestId() });
  await mine.until(replied("before"));
  await theirs.until(replied("before"));

  await ada.ok("threads.removeCollaborator", { threadId: thread.id, userId: beaId });
  // Her subscription to the thread's topic ends, with the backend's reason.
  const topic = `${API}/thread/${thread.id}`;
  await theirs.events.waitFor((messages) =>
    messages.some((message) => message["type"] === "ended" && message["topic"] === topic),
  );
  expect(
    theirs.events.messages.find(
      (message) => message["type"] === "ended" && message["topic"] === topic,
    ),
  ).toMatchObject({ error: { name: "Forbidden" } });
  /** The thread's items Bea's connection carried (the `ended` frame has its topic, no event). */
  const heard = () =>
    theirs.events.messages.filter(
      (message) => message["topic"] === topic && message["event"] !== undefined,
    ).length;
  const heardBefore = heard();

  // What is said after reaches Ada, and not Bea.
  await ada.ok("threads.send", { threadId: thread.id, text: "after", requestId: requestId() });
  await mine.until(replied("after"));
  expect(heard()).toBe(heardBefore);
  expect(JSON.stringify(theirs.events.messages)).not.toContain("You said: after");

  // She may not read it, nor subscribe to it again.
  const read = await bea.call("threads.state", { threadId: thread.id });
  expect([read.status, read.body.error?.name]).toEqual([422, "NotFound"]);
  expect((await bea.subscribe(theirs.events, `thread/${thread.id}`)).status).toBe(403);
  // Her connection itself carries on: only the thread's subscription ended.
  expect(theirs.events.ended()).toBe(false);
});

/** Ada's private thread, Bea its collaborator, both following it, and a first reply seen. */
async function together(): Promise<{ threadId: string; beaId: string; mine: View; theirs: View }> {
  const thread = await ada.ok("threads.create", {
    private: true,
    requestId: requestId(),
  });
  const { id: beaId } = await bea.ok("users.current", {});
  await ada.ok("threads.addCollaborator", { threadId: thread.id, userId: beaId });
  const [mine, theirs] = await Promise.all([ada.follow(thread.id), bea.follow(thread.id)]);
  await ada.ok("threads.send", { threadId: thread.id, text: "before", requestId: requestId() });
  await mine.until(replied("before"));
  await theirs.until(replied("before"));
  return { threadId: thread.id, beaId, mine, theirs };
}

/** Ada's reply to this has been written, as `threads.state` says, whatever her page has heard. */
const answered = (threadId: string, text: string) =>
  waitUntil(async () => {
    const { status, body } = await ada.call("threads.state", { threadId });
    return status === 200 && replied(text)(body);
  }, 60_000);

/** Bea's subscription to the thread's topic has ended. */
const ended = (theirs: View) =>
  theirs.events.waitFor(
    (messages) =>
      messages.some(
        (message) =>
          message["type"] === "ended" && message["topic"] === `${API}/thread/${theirs.threadId}`,
      ),
    60_000,
  );

test("what the thread says while the platform is slow to end a removed collaborator's subscription never reaches her", async () => {
  const { threadId, beaId, mine, theirs } = await together();
  writeFileSync(fault, "late");
  try {
    const removing = ada.ok("threads.removeCollaborator", { threadId, userId: beaId });
    // The removal is written and its revoke asked for; the platform has not answered it.
    await waitUntil(() => tries() > 0, 60_000);
    await ada.ok("threads.send", { threadId, text: "harbourmaster", requestId: requestId() });
    await answered(threadId, "harbourmaster");
    rmSync(fault);
    await removing;
  } finally {
    rmSync(fault, { force: true });
    rmSync(`${fault}.tries`, { force: true });
  }
  await ended(theirs);
  await mine.until(replied("harbourmaster"));
  expect(JSON.stringify(theirs.events.messages)).not.toContain("harbourmaster");
});

test("a platform that refuses to end a removed collaborator's subscription for a while carries nothing more to her, and everything to the owner after", async () => {
  const { threadId, beaId, mine, theirs } = await together();
  writeFileSync(fault, "refuse");
  try {
    await ada.ok("threads.removeCollaborator", { threadId, userId: beaId });
    await ada.ok("threads.send", { threadId, text: "lighthouse", requestId: requestId() });
    await answered(threadId, "lighthouse");
    // Refused more often than a few tries would ask: it is asked again, without end.
    await waitUntil(() => tries() > 4, 60_000);
    expect(JSON.stringify(theirs.events.messages)).not.toContain("lighthouse");
    rmSync(fault);
  } finally {
    rmSync(fault, { force: true });
    rmSync(`${fault}.tries`, { force: true });
  }
  await ended(theirs);
  await mine.until(replied("lighthouse"), 60_000);
  expect(JSON.stringify(theirs.events.messages)).not.toContain("lighthouse");
});

test("someone who joins while the backend runs can be asked into a private thread before they do anything", async () => {
  const thread = await ada.ok("threads.create", { private: true, requestId: requestId() });
  const { body: invitation } = await people.ada.call("POST", "/shell/invitations");
  const cy = new Person(platform.url);
  expect((await cy.signUp("Cy", "cy@example.com", { invitation: invitation.token })).status).toBe(
    200,
  );
  const cyId = (await cy.call("GET", "/shell/me")).body.me.id as string;
  // Word of her joining reaches the backend from the platform, in a moment; until then she is
  // nobody it knows. She has called nothing here.
  await waitUntil(
    async () =>
      (await ada.call("threads.addCollaborator", { threadId: thread.id, userId: cyId })).status ===
      200,
    30_000,
  );
  const read = await new Client(platform, cy, ws).ok("threads.state", { threadId: thread.id });
  expect(read).toHaveProperty("messages");
});
