import { randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import { EventReceipts } from "../../src/internal/event-receipts.js";

it("shares in-flight writes only for matching host and contents and retries failed stores", async () => {
  const receipts = new EventReceipts();
  const id = randomUUID();
  const store = vi.fn(async () => "ok");
  const first = receipts.run("host-a", id, [1], store);
  expect(receipts.run("host-a", id, [1], store)).toBe(first);
  expect(() => receipts.run("host-a", id, [2], store)).toThrow(/reused/);
  await receipts.run("host-b", id, [1], store);
  expect(store).toHaveBeenCalledTimes(2);
  const other = randomUUID();
  store.mockRejectedValueOnce(new Error("unavailable"));
  await expect(receipts.run("host-a", other, [1], store)).rejects.toThrow(
    "unavailable",
  );
  expect(await receipts.run("host-a", other, [1], store)).toBe("ok");
  expect(store).toHaveBeenCalledTimes(4);
});
