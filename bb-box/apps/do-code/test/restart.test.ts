/**
 * The backend killed while the agent is writing a reply, and started again by the platform: the
 * reply is finished, once, and whoever follows the thread sees it finished.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  cleanUp,
  restartPort,
  startPlatform,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  backendPid,
  Client,
  doCodeApps,
  echoEnv,
  requestId,
  settled,
} from "./helpers.ts";

const folder = mkdtempSync(join(tmpdir(), "bbn-do-code-stall-"));
afterAll(async () => {
  await cleanUp();
  rmSync(folder, { recursive: true, force: true });
});

test("a backend killed in the middle of a reply finishes the reply once after the platform starts it again", async () => {
  // While this file is there, the echo model holds a reply to a `/stall` message after its
  // first words: the backend is killed with part of the reply written, not at a moment of a rate.
  const stall = join(folder, "stall");
  writeFileSync(stall, "");
  const {
    platform,
    ada: person,
    workspace,
  } = await withTwo({
    apps: doCodeApps(),
    // Slowly enough that the first words come as a piece of their own.
    env: {
      ...echoEnv,
      DOCODE_ECHO_TOKENS_PER_SECOND: "80",
      DOCODE_ECHO_STALL_WHILE: stall,
    },
  });
  await platform.waitFor(/\[do-code\] ready/);
  const ada = new Client(platform, person, workspace);
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const reply = `Every word of it comes back. `.repeat(14).trim();
  const text = `Please answer.\n/stall\n/reply ${reply}`;
  await ada.ok("threads.send", {
    threadId: thread.id,
    text,
    requestId: requestId(),
  });

  // Part of the reply has been written, and no more is.
  const writing = await view.until((state) => {
    const last = state.messages.at(-1);
    return state.busy && last?.role === "assistant" && textOf(last) !== "";
  });
  const begun = textOf(writing.messages.at(-1)!);
  expect(reply.startsWith(begun)).toBe(true);
  expect(begun.length).toBeLessThan(reply.length);
  // It holds there: a moment later no more has been written.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await view.catchUp();
  expect(textOf(view.state!.messages.at(-1)!)).toBe(begun);
  const pid = backendPid(platform);
  process.kill(pid, "SIGKILL");
  rmSync(stall);
  await waitUntil(() => {
    try {
      return backendPid(platform) !== pid;
    } catch {
      return false;
    }
  }, 30_000);

  // The page's connection carries on; what the new backend publishes says to read again.
  const state = await view.until(settled, 60_000);
  const replies = state.messages.filter(
    (message) => message.role === "assistant",
  );
  expect(replies.map(textOf)).toEqual([reply]);
  expect(state.status).toBe("idle");
  // Read afresh, it is the same: one reply, whole, and at rest.
  const read = await ada.ok("threads.state", { threadId: thread.id });
  const again = read.messages.filter(
    (message: { role: string }) => message.role === "assistant",
  );
  expect(again.map(textOf)).toEqual([reply]);
  expect(read.busy).toBe(false);
  expect(read.status).toBe("idle");
});

test("a platform stopped with Ctrl-C in the middle of a reply longer than the drain finishes the reply once, in place of what was cut", async () => {
  // The reply holds after its first words until this file goes: past the backend's drain (6 s),
  // so the stop cuts it, as a long reply would be cut.
  const stall = join(folder, "stall-stop");
  writeFileSync(stall, "");
  const env = {
    ...echoEnv,
    DOCODE_ECHO_TOKENS_PER_SECOND: "80",
    DOCODE_ECHO_STALL_WHILE: stall,
  };
  const apps = doCodeApps();
  const {
    platform,
    ada: person,
    workspace,
  } = await withTwo({ apps, env, port: restartPort });
  await platform.waitFor(/\[do-code\] ready/);
  const ada = new Client(platform, person, workspace);
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const reply = `Every word of it comes back. `.repeat(14).trim();
  const text = `Please answer.\n/stall\n/reply ${reply}`;
  await ada.ok("threads.send", {
    threadId: thread.id,
    text,
    requestId: requestId(),
  });
  await view.until((state) => {
    const last = state.messages.at(-1);
    return state.busy && last?.role === "assistant" && textOf(last) !== "";
  });

  // One Ctrl-C: the platform stops its backend, which drains for as long as it may and closes.
  const before = platform.output().length;
  await platform.stop("SIGINT");
  const stopping = platform.output().slice(before);
  expect(stopping).toMatch(
    /\[do-code\] Stopping: drained for \d+ ms\. .*under way: 1, in threads: 1; cut: 1;/,
  );
  // What failed as the platform stopped answering is a line each, with no stack.
  expect(stopping).not.toMatch(/\[do-code\]\s+at /);
  rmSync(stall);
  const again = await startPlatform({
    apps,
    env,
    dataDir: platform.dataDir,
    port: restartPort,
  });
  await again.waitFor(/\[do-code\] ready/);
  const back = new Client(again, person, workspace);
  const read = await waitUntil(async () => {
    const state = (await back.call("threads.state", { threadId: thread.id }))
      .body;
    return (
      state?.messages !== undefined && !state.busy && state.status === "idle"
    );
  }, 60_000).then(() => back.ok("threads.state", { threadId: thread.id }));
  const replies = read.messages.filter(
    (message: { role: string }) => message.role === "assistant",
  );
  expect(replies.map(textOf)).toEqual([reply]);
  expect(replies.map((message: { status: string }) => message.status)).toEqual([
    "done",
  ]);
  // And a page that follows it from now on reads the same.
  const page = await back.follow(thread.id);
  expect(
    page
      .state!.messages.filter((message) => message.role === "assistant")
      .map(textOf),
  ).toEqual([reply]);
}, 120_000);

function textOf(message: { parts: { type: string; text?: string }[] }): string {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text!] : []))
    .join("");
}
