/**
 * An upload nobody sent is let go of once its time is up: one made only to be saved by its link
 * an hour after it came, any other a week after, as a draft may wait. The server's store does it
 * as it opens and every hour after; until then an upload counts towards its person's limits as
 * any other does, being kept with them.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileBlobStore } from "@do-code/runtime/node";
import { afterEach, expect, it } from "vitest";
import { blobFolder } from "../src/platform.node.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";
import { sweepUploads, UPLOAD_BRIEF_MS, UPLOAD_KEPT_MS } from "../src/uploads.ts";

const bytes = new TextEncoder().encode("# A plan\n");

let bb: TestDeployment | undefined;
afterEach(async () => {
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
  const dataDir = mkdtempSync(join(tmpdir(), "docode-upload-sweep-"));
  bb = await createTestDeployment({ dataDir });
  await bb.person("ada");
  const up = async (brief: boolean) => {
    const place = await bb!.op<{ id: string; url: string }>("ada", "uploads.place", {
      size: bytes.length,
      contentType: "text/markdown",
      ...(brief ? { brief } : {}),
    });
    const posted = await bb!.serve(
      new Request(`http://docode.test${place.url}`, { method: "POST", body: bytes }),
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
  const kept = new Map((await store.list("")).map((one) => [one.key.split("/").at(-1)!, one]));
  const due = kept.get(saved)!.expiresAt!;
  expect(due).toBeGreaterThanOrEqual(before + UPLOAD_BRIEF_MS);
  expect(due).toBeLessThanOrEqual(after + UPLOAD_BRIEF_MS);
  expect(kept.get(sent)!.expiresAt).toBeUndefined();
  const about = async (id: string) =>
    (await bb!.op<{ upload: unknown }>("ada", "uploads.about", { id })).upload;

  expect(await sweepUploads(store, "", due - 1)).toBe(0);
  expect(await sweepUploads(store, "", due)).toBe(1);
  expect([await about(saved), await about(sent)]).toEqual([null, expect.anything()]);
  const week = kept.get(sent)!.uploadedAt + UPLOAD_KEPT_MS;
  expect(await sweepUploads(store, "", week - 1)).toBe(0);
  expect(await sweepUploads(store, "", week)).toBe(1);
  expect(await about(sent)).toBeNull();
});

it("the server's store lets go of every person's uploads whose time is up, by itself", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "docode-upload-sweep-"));
  const store = new FileBlobStore(blobFolder(dataDir, "uploads"));
  const due = `ada/u${"a".repeat(32)}`;
  const waiting = `bea/u${"b".repeat(32)}`;
  // Left by a page closed before it let go of it, and a file a draft of Bea's waits with.
  await store.put(due, bytes, { contentType: "text/markdown", expiresAt: Date.now() - 1 });
  await store.put(waiting, bytes, { contentType: "text/plain" });
  bb = await createTestDeployment({ dataDir });
  await bb.person("ada");
  await bb.op("ada", "server.presence", {});
  await until(async () => (await store.head(due)) === undefined);
  expect(await store.head(waiting)).toMatchObject({ size: bytes.length });
});
