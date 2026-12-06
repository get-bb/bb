/**
 * Makes a long thread for Ada on a running platform (the restyle preview): thirty messages, each
 * a few lines, with the echo model's replies, read. Prints its id. For filmstrips of opening a
 * long thread (platform/test/switch-filmstrip.ts --long): not a test.
 *
 *   node --experimental-transform-types test/seed-long-thread.ts <url>
 */
import { Person } from "../../../platform/test/platform.ts";
import { Client, requestId, settled } from "./helpers.ts";

const url = process.argv[2];
if (url === undefined) {
  console.log("usage: seed-long-thread.ts <url>");
  process.exit(2);
}
const ada = new Person(url);
const signedIn = await ada.signIn("ada@example.com");
if (signedIn.status !== 200) throw new Error(`sign-in: ${signedIn.status}`);
const workspace = (await ada.call("GET", "/shell/me")).body.workspace.id;
const client = new Client({ url } as never, ada, workspace);
const paragraph =
  "This is a long paragraph about the release build, the shell, the sidebar and the composer, written so that the thread is long enough to scroll through several screens of messages. ".repeat(
    4,
  );
const made = (await client.ok("threads.create", {
  text: `Long thread: the whole history. ${paragraph}`,
  requestId: requestId(),
})) as { id: string };
const answered = async () => {
  for (let tries = 0; tries < 600; tries++) {
    const state = await client.ok("threads.state", { threadId: made.id });
    if (settled(state as never)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("the thread never settled");
};
await answered();
for (let n = 1; n < 30; n++) {
  await client.ok("threads.send", {
    threadId: made.id,
    text: `Message ${n}. ${paragraph}`,
    requestId: requestId(),
  });
  await answered();
}
await client.ok("threads.update", {
  threadId: made.id,
  title: "A long thread",
});
await client.ok("threads.markRead", { threadId: made.id });
console.log(made.id);
