/**
 * A restart loses nothing that was answered, and leaves no reply being written for ever: the
 * platform is stopped while the agent is writing, and started again on the same data directory.
 */
import { afterAll, expect, test } from "vitest";
import { cleanUp, Person, startPlatform, withTwo } from "../../../platform/test/platform.ts";
import type { Message } from "../src/store.ts";
import { agentsApps, Client, echoEnv } from "./helpers.ts";

afterAll(cleanUp);

test("stopped while a reply is being written, started again: everything is there and nothing is left writing", async () => {
  const apps = agentsApps();
  const first = await withTwo({ apps, env: echoEnv });
  await first.platform.waitFor(/\[agents\] ready/);
  const ada = new Client(first.platform, first.ada, first.workspace);

  const thread = await ada.createThread("Interrupted");
  // About 120 pieces 40 ms apart: five seconds of writing.
  const long = `A long message. ${"The agent repeats every word of it. ".repeat(13)}`.trim();
  const sent = await ada.send(thread.id, long);

  let writing: Message | undefined;
  for (let i = 0; i < 200 && writing === undefined; i++) {
    const messages = await ada.messages(thread.id);
    writing = messages.find(
      (m) => m.author.kind === "agent" && m.state === "writing" && m.text.length > 30,
    );
    if (writing === undefined) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(writing).toBeDefined();
  // Sent while the agent is writing: stored and answered 200, not answered by the agent yet.
  const queued = await ada.send(thread.id, "queued behind it");
  await first.platform.stop();

  const second = await startPlatform({ dataDir: first.platform.dataDir, apps, env: echoEnv });
  await second.waitFor(/\[agents\] ready/);
  const person = new Person(second.url);
  expect((await person.signIn("ada@example.com")).status).toBe(200);
  const again = new Client(second, person, first.workspace);

  const header = await again.idle(thread.id, 30_000);
  expect(header).toMatchObject({ id: thread.id, title: "Interrupted", messages: 4, state: "idle" });
  const messages = await again.messages(thread.id);
  expect(messages.map((m) => [m.seq, m.author.kind, m.state])).toEqual([
    [1, "member", "done"],
    [2, "agent", "done"],
    [3, "member", "done"],
    [4, "agent", "done"],
  ]);
  expect(messages[0]!.id).toBe(sent.id);
  expect(messages[1]!.id).toBe(writing!.id);
  expect(messages[1]!.text).toBe(`You said: ${long}`);
  expect(messages[2]!.id).toBe(queued.id);
  expect(messages[3]!.text).toBe("You said: queued behind it");
});
