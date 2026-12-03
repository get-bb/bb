import { expect, it } from "vitest";
import { receiveUpload, signUploadPlace } from "../src/uploads.ts";

const secret = "only-for-these-tests-0123456789abcdef";
const id = `u${"a".repeat(32)}`;

function platform() {
  const put: { key: string; size: number }[] = [];
  return {
    put,
    platform: {
      env: { DOCODE_AUTH_SECRET: secret },
      config: {},
      db: { get: async () => undefined },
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
    expiresAt: Date.now() + 60_000,
  });
  const { put, platform: given } = platform();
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
