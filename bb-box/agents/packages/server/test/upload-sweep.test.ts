/**
 * An upload nobody sent is let go of once its time is up: one made only to be saved by its link
 * an hour after it came, any other a week after, as a draft may wait. The server's store does it
 * as it opens and every hour after; until then an upload counts towards its person's limits as
 * any other does, being kept with them.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileBlobStore } from "@bb-box/agents-runtime/node";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterEach, expect, it, vi } from "vitest";
import {
  linkSecret,
  pageLinkFor,
  PAGES_PREFIX,
  UPLOAD_LINK_THREAD,
} from "../src/pages.ts";
import { blobFolder } from "../src/platform.node.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";
import {
  sweepUploads,
  UPLOAD_BRIEF_MS,
  UPLOAD_KEPT_MS,
} from "../src/uploads.ts";

const bytes = new TextEncoder().encode("# A plan\n");

let bb: TestDeployment | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await bb?.close();
  bb = undefined;
});

async function until(what: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long");
    await new Promise((done) => setTimeout(done, 20));
  }
}

it("one made to be saved by its link goes an hour after it came, any other a week after", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-upload-sweep-"));
  bb = await createTestDeployment({ dataDir });
  await bb.person("ada");
  const up = async (brief: boolean) => {
    const place = await bb!.op<{ id: string; url: string }>(
      "ada",
      "uploads.place",
      {
        size: bytes.length,
        contentType: "text/markdown",
        ...(brief ? { brief } : {}),
      },
    );
    const posted = await bb!.serve(
      new Request(`http://agents.test${place.url}`, {
        method: "POST",
        body: bytes,
      }),
      null,
    );
    expect(posted?.status).toBe(204);
    return place.id;
  };
  const before = Date.now();
  const saved = await up(true);
  const after = Date.now();
  const sent = await up(false);

  const store = new FileBlobStore(blobFolder(dataDir, "uploads"));
  const kept = new Map(
    (await store.list("")).map((one) => [one.key.split("/").at(-1)!, one]),
  );
  const due = kept.get(saved)!.expiresAt!;
  expect(due).toBeGreaterThanOrEqual(before + UPLOAD_BRIEF_MS);
  expect(due).toBeLessThanOrEqual(after + UPLOAD_BRIEF_MS);
  expect(kept.get(sent)!.expiresAt).toBeUndefined();
  const about = async (id: string) =>
    (await bb!.op<{ upload: unknown }>("ada", "uploads.about", { id })).upload;

  expect(await sweepUploads(store, "", due - 1)).toBe(0);
  expect(await sweepUploads(store, "", due)).toBe(1);
  expect([await about(saved), await about(sent)]).toEqual([
    null,
    expect.anything(),
  ]);
  const week = kept.get(sent)!.uploadedAt + UPLOAD_KEPT_MS;
  expect(await sweepUploads(store, "", week - 1)).toBe(0);
  expect(await sweepUploads(store, "", week)).toBe(1);
  expect(await about(sent)).toBeNull();
});

it("the server's store lets go of every person's uploads whose time is up, by itself", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-upload-sweep-"));
  const store = new FileBlobStore(blobFolder(dataDir, "uploads"));
  const due = `ada/u${"a".repeat(32)}`;
  const waiting = `bea/u${"b".repeat(32)}`;
  // Left by a page closed before it let go of it, and a file a draft of Bea's waits with.
  await store.put(due, bytes, {
    contentType: "text/markdown",
    expiresAt: Date.now() - 1,
  });
  await store.put(waiting, bytes, { contentType: "text/plain" });
  bb = await createTestDeployment({ dataDir });
  await bb.person("ada");
  await bb.op("ada", "server.presence", {});
  await until(async () => (await store.head(due)) === undefined);
  expect(await store.head(waiting)).toMatchObject({ size: bytes.length });
});

it("one whose time is up is there for nobody before the sweep comes; one sent in time is its message's", async () => {
  bb = await createTestDeployment();
  await bb.person("ada");
  const store = bb.platform.uploads;
  // The server's store opens, and lets go of what is due as it does; not again for an hour.
  const swept = `ada/u${"e".repeat(32)}`;
  await store.put(swept, bytes, {
    contentType: "text/markdown",
    expiresAt: Date.now() - 1,
  });
  await bb.op("ada", "server.presence", {});
  await until(async () => (await store.head(swept)) === undefined);

  const late = `u${"c".repeat(32)}`;
  const due = Date.now() + 60_000;
  const early = `u${"d".repeat(32)}`;
  const brief = { contentType: "text/markdown", name: "plan.md" };
  await store.put(`ada/${late}`, bytes, {
    ...brief,
    expiresAt: Date.now() - 1,
  });
  await store.put(`ada/${early}`, bytes, { ...brief, expiresAt: due });
  const status = async (name: string, input: object) =>
    (await bb!.request("ada", "POST", `/api/v1/ops/${name}`, input)).status;
  const served = async (url: string) =>
    (await bb!.serve(new Request(`http://agents.test${url}`), null))?.status;

  // Past its time: not read back, given no link, not served under one made before, not sent.
  expect(
    (await bb.op<{ upload: unknown }>("ada", "uploads.about", { id: late }))
      .upload,
  ).toBeNull();
  expect(
    (await bb.op<{ upload: unknown }>("ada", "uploads.read", { id: late }))
      .upload,
  ).toBeNull();
  expect(await status("pages.link", { kind: "upload", id: late })).toBe(404);
  const before = await pageLinkFor(
    linkSecret(bb.platform),
    { kind: "upload", threadId: UPLOAD_LINK_THREAD, id: late, userId: "ada" },
    Date.now(),
    PAGES_PREFIX,
  );
  expect(await served(before.url)).toBe(404);
  const thread = await bb.api<ThreadSummary>("ada", "POST", "/api/v1/threads", {
    text: "hi",
  });
  const file = {
    name: "plan.md",
    mimeType: "text/markdown",
    size: bytes.length,
  };
  const send = (id: string, requestId: string) =>
    bb!.request("ada", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "the plan",
      requestId,
      delivery: "queue",
      files: [{ ...file, id }],
    });
  const refused = await send(late, "late");
  expect(refused.status).toBe(400);
  expect(await refused.text()).toContain("no longer on the server");

  // In its time: its link lasts no longer than it does.
  const link = await bb.op<{ url: string; expiresAt: number }>(
    "ada",
    "pages.link",
    {
      kind: "upload",
      id: early,
    },
  );
  expect(link.expiresAt).toBe(due);
  expect(await served(link.url)).toBe(200);
  // Sent with a message, it is the thread's file, kept as any other is: after its hour too.
  expect((await send(early, "early")).status).toBeLessThan(300);
  expect(await store.head(`ada/${early}`)).toBeUndefined();
  // Sent to wait behind the reply to "hi", it is the queue's until that run has rested and the
  // next one takes it: the thread is followed until then, before the clock is moved on.
  const filed = (state: ThreadState) =>
    state.messages.find((one) => one.role === "user" && one.files?.length)
      ?.files;
  await bb.follow(
    "ada",
    thread.id,
    (state) =>
      filed(state) !== undefined &&
      !state.busy &&
      state.queued.length === 0 &&
      state.messages.at(-1)?.role === "assistant",
  );
  vi.spyOn(Date, "now").mockReturnValue(due + 1);
  const state = await bb.api<ThreadState>(
    "ada",
    "GET",
    `/api/v1/threads/${thread.id}/state`,
  );
  expect(filed(state)).toEqual([{ ...file, id: early }]);
  const kept = await bb.op<{ url: string }>("ada", "pages.link", {
    kind: "file",
    threadId: thread.id,
    id: early,
  });
  expect(await served(kept.url)).toBe(200);
});
