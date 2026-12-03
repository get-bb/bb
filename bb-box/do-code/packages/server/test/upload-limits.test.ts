import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeAppDatabase } from "@do-code/runtime/node";
import { expect, it } from "vitest";
import { removeMember } from "../src/app/access.ts";
import { migrateAppDatabase } from "../src/app/schema.ts";
import { receiveUpload, signUploadPlace } from "../src/uploads.ts";

const secret = "only-for-these-tests-0123456789abcdef";
const id = `u${"a".repeat(32)}`;

async function platform() {
  const put: { key: string; size: number }[] = [];
  const { app: db } = openNodeAppDatabase(
    join(mkdtempSync(join(tmpdir(), "dc-upload-limits-")), "app.sqlite"),
  );
  await migrateAppDatabase(db);
  return {
    put,
    db,
    platform: {
      env: { DOCODE_AUTH_SECRET: secret },
      config: {},
      db,
      uploads: {
        put: async (key: string, bytes: Uint8Array) => void put.push({ key, size: bytes.length }),
      },
    } as unknown as Parameters<typeof receiveUpload>[1],
  };
}

/** A body that says no length, and is made only as it is read. */
function stream(chunks: number, chunk: number) {
  const made = { bytes: 0 };
  let left = chunks;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (left-- === 0) return controller.close();
      made.bytes += chunk;
      controller.enqueue(new Uint8Array(chunk));
    },
  });
  return { body, made };
}

it("refuses an upload without a length once it passes the signed size, without holding all of it", async () => {
  const size = 1024 * 1024;
  const place = await signUploadPlace(secret, {
    userId: "sawyer",
    id,
    size,
    contentType: "application/octet-stream",
    expiresAt: Date.now() + 60_000,
  });
  const { put, platform: given } = await platform();
  // 64 MiB on offer, with no content-length to refuse it by.
  const { body, made } = stream(1024, 64 * 1024);
  const answer = await receiveUpload(
    new Request(`http://docode.test${place}`, {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit),
    given,
  );
  expect(answer?.status).toBe(413);
  expect(made.bytes).toBeLessThanOrEqual(size + 3 * 64 * 1024);
  expect(put).toEqual([]);

  const fits = stream(8, 64 * 1024);
  const taken = await receiveUpload(
    new Request(`http://docode.test${place}`, {
      method: "POST",
      body: fits.body,
      duplex: "half",
    } as RequestInit),
    given,
  );
  expect(taken?.status).toBe(204);
  expect(put).toEqual([{ key: `sawyer/${id}`, size: 8 * 64 * 1024 }]);
});

it("keeps nothing of an upload whose person was removed while its bytes were on their way", async () => {
  const place = await signUploadPlace(secret, {
    userId: "sawyer",
    id,
    size: 1024,
    contentType: "text/plain",
    expiresAt: Date.now() + 60_000,
  });
  const { put, db, platform: given } = await platform();
  // The first bytes come, then the platform removes them, then the rest come.
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent === 1) await removeMember(db, "sawyer");
      if (sent++ === 2) return controller.close();
      controller.enqueue(new Uint8Array(16));
    },
  });
  const answer = await receiveUpload(
    new Request(`http://docode.test${place}`, {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit),
    given,
  );
  expect(answer?.status).toBe(404);
  expect(put).toEqual([]);
});

it("keeps nothing of an upload whose place's time ran out while its bytes were on their way", async () => {
  let clock = 1_000_000;
  const expiresAt = clock + 60_000;
  const place = await signUploadPlace(secret, {
    userId: "sawyer",
    id,
    size: 1024,
    contentType: "text/plain",
    expiresAt,
  });
  const { put, platform: given } = await platform();
  // Admitted in time; the last bytes come after the place's time is over.
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === 1) clock = expiresAt + 1;
      if (sent++ === 2) return controller.close();
      controller.enqueue(new Uint8Array(16));
    },
  });
  const answer = await receiveUpload(
    new Request(`http://docode.test${place}`, {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit),
    given,
    () => clock,
  );
  expect(answer?.status).toBe(404);
  expect(put).toEqual([]);
});
