/**
 * The backend killed while the agent is writing a reply, and started again by the platform: the
 * reply is finished, once, and whoever follows the thread sees it finished.
 */
import { afterAll, expect, test } from "vitest";
import { cleanUp, waitUntil, withTwo } from "../../../platform/test/platform.ts";
import { backendPid, Client, doCodeApps, echoEnv, requestId, settled } from "./helpers.ts";

afterAll(cleanUp);

test("a backend killed in the middle of a reply finishes the reply once after the platform starts it again", async () => {
  // Slowly enough that the reply is being written when the backend is killed: about five seconds.
  const {
    platform,
    ada: person,
    workspace,
  } = await withTwo({
    apps: doCodeApps(),
    env: { ...echoEnv, DOCODE_ECHO_TOKENS_PER_SECOND: "80" },
  });
  await platform.waitFor(/\[do-code\] ready/);
  const ada = new Client(platform, person, workspace);
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const text = `Please repeat this. ${"Every word of it comes back. ".repeat(14)}`.trim();
  await ada.ok("threads.send", { threadId: thread.id, text, requestId: requestId() });

  // Part of the reply has been written, and is still being written.
  await view.until((state) => {
    const last = state.messages.at(-1);
    const written = last?.role === "assistant" ? JSON.stringify(last.parts).length : 0;
    return state.busy && written > 200;
  });
  const pid = backendPid(platform);
  process.kill(pid, "SIGKILL");
  await waitUntil(() => {
    try {
      return backendPid(platform) !== pid;
    } catch {
      return false;
    }
  }, 30_000);

  // The page's connection carries on; what the new backend publishes says to read again.
  const state = await view.until(settled, 60_000);
  const replies = state.messages.filter((message) => message.role === "assistant");
  expect(replies).toHaveLength(1);
  const said = replies[0]!.parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
  expect(said.join("")).toContain(`You said: ${text}`);
  // Read afresh, it is the same: one reply, whole.
  const read = await ada.ok("threads.state", { threadId: thread.id });
  const again = read.messages.filter((message: { role: string }) => message.role === "assistant");
  expect(again).toHaveLength(1);
  expect(JSON.stringify(again[0].parts)).toContain(`You said: ${text}`);
  expect(read.busy).toBe(false);
});
