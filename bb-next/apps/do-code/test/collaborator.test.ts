/**
 * A collaborator taken out of a private thread, through a real platform: Bea follows Ada's
 * private thread as its collaborator, Ada removes her, and Bea's subscription to its topic ends,
 * she hears nothing published after, and `threads.state` no longer answers her (the backend's
 * `endFollowing`, which ends a subscription with the platform's `Live.revoke`).
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { cleanUp, type Person, type Running, withTwo } from "../../../platform/test/platform.ts";
import { API, Client, doCodeApps, echoEnv, requestId, settled } from "./helpers.ts";

let platform: Running;
let ws: string;
let ada: Client;
let bea: Client;

beforeAll(async () => {
  let people: { ada: Person; bea: Person };
  ({ platform, workspace: ws, ...people } = await withTwo({ apps: doCodeApps(), env: echoEnv }));
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** Whether a reply that says this is in the thread. */
const replied = (text: string) => (state: Parameters<typeof settled>[0]) =>
  settled(state) && JSON.stringify(state.messages).includes(`You said: ${text}`);

test("a collaborator taken out of a private thread stops hearing it, and may not read it", async () => {
  const thread = await ada.ok("threads.create", {
    workspaceId: ws,
    private: true,
    requestId: requestId(),
  });
  expect(thread).toMatchObject({ workspaceId: ws, private: true });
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
