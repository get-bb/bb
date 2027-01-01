import { expect, it, vi } from "vitest";
import { runPiTransientAuthConstruction } from "./rpc-session.js";

it("exhausts the initial construction and eight transient-auth retries deterministically", async () => {
  const errors = Array.from(
    { length: 9 },
    (_, index) => new Error(`mismatch ${index + 1}`),
  );
  const attempt = vi.fn(async () => ({
    ok: false as const,
    error: errors[attempt.mock.calls.length - 1]!,
  }));
  const discardFailedAttempt = vi.fn();
  const waitBeforeRetry = vi.fn(async () => undefined);

  await expect(
    runPiTransientAuthConstruction({
      attempt,
      discardFailedAttempt,
      isClosed: () => false,
      waitBeforeRetry,
    }),
  ).rejects.toBe(errors[8]);

  expect(attempt).toHaveBeenCalledTimes(9);
  expect(discardFailedAttempt).toHaveBeenCalledTimes(9);
  expect(waitBeforeRetry).toHaveBeenCalledTimes(8);
});

it("waits for failed runtime cleanup before retrying", async () => {
  const order: string[] = [];
  let finishCleanup!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    finishCleanup = resolve;
  });
  const attempt = vi.fn(async () => {
    order.push("attempt");
    return attempt.mock.calls.length === 1
      ? { ok: false as const, error: new Error("not authenticated yet") }
      : { ok: true as const };
  });
  const pending = runPiTransientAuthConstruction({
    attempt,
    discardFailedAttempt: async () => {
      await cleanup;
      order.push("cleanup");
    },
    isClosed: () => false,
    waitBeforeRetry: async () => {
      order.push("wait");
    },
  });
  await Promise.resolve();
  expect(attempt).toHaveBeenCalledTimes(1);
  finishCleanup();
  await pending;
  expect(order).toEqual(["attempt", "cleanup", "wait", "attempt"]);
});

it("cleans a thrown startup failure without retrying it", async () => {
  const error = new Error("startup timed out");
  const attempt = vi.fn(async () => {
    throw error;
  });
  const discardFailedAttempt = vi.fn(async () => undefined);
  const waitBeforeRetry = vi.fn(async () => undefined);
  await expect(
    runPiTransientAuthConstruction({
      attempt,
      discardFailedAttempt,
      isClosed: () => false,
      waitBeforeRetry,
    }),
  ).rejects.toBe(error);
  expect(attempt).toHaveBeenCalledTimes(1);
  expect(discardFailedAttempt).toHaveBeenCalledTimes(1);
  expect(waitBeforeRetry).not.toHaveBeenCalled();
});
