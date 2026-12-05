import { bytesToBase64, FILE_CHUNK_BYTES } from "@bb-box/agents-protocol";
import { expect, it } from "vitest";
import { LinkCore } from "../src/link-core.ts";

/** A computer that answers a read with `chunks` full chunks, whatever it was asked for. */
function overSender(chunks: number) {
  const ids: string[] = [];
  const link: LinkCore = new LinkCore((frame) => {
    const parsed = JSON.parse(frame) as { t: string; id: string };
    if (parsed.t === "read") ids.push(parsed.id);
    return true;
  });
  const send = () => {
    const data = bytesToBase64(new Uint8Array(FILE_CHUNK_BYTES).fill(1));
    for (let seq = 0; seq < chunks; seq++) {
      link.onFrame(
        JSON.stringify({
          t: "file_chunk",
          id: ids[0],
          seq,
          data,
          last: seq === chunks - 1,
        }),
      );
    }
  };
  return { link, send };
}

it("refuses a read once a computer sends more than was asked for, and drops the rest", async () => {
  const { link, send } = overSender(16);
  const reading = link.readFile("/tmp/huge", 4 * FILE_CHUNK_BYTES);
  send();
  await expect(reading).rejects.toMatchObject({ code: "too_large" });
  expect(link.pendingCount).toBe(0);
});

it("assembles a read that fits from chunks decoded as they arrive", async () => {
  const { link, send } = overSender(3);
  const reading = link.readFile("/tmp/fits", 4 * FILE_CHUNK_BYTES);
  send();
  const bytes = await reading;
  expect(bytes.length).toBe(3 * FILE_CHUNK_BYTES);
  expect(bytes.every((byte) => byte === 1)).toBe(true);
});
