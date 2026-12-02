import { BbError } from "@bb-next/app-kit/frontend";
import { expect, test } from "vitest";
import { blocksSend, sendFailure } from "../src/sends.ts";

test("a reused request ID is a terminal send error but does not block a fresh send", () => {
  const error = new BbError("RequestIdReused", "The ID is already in use.", 422, "app");
  const failure = sendFailure(error);
  expect(failure).toEqual({
    message: "This message wasn’t sent. Write a new message to try again.",
    retryable: false,
  });
  expect(blocksSend({ id: "reused-id", thread: "thread", text: "A new message", failure })).toBe(
    false,
  );
});

test.each([
  [new BbError("Unavailable", "Platform offline", 503, "platform"), true],
  [new BbError("Unavailable", "Unavailable", 0, "app"), true],
  [new BbError("InternalError", "Private details", 500, "app"), true],
  [new DOMException("The operation timed out", "TimeoutError"), true],
  [new BbError("InvalidInput", "Operation schema mismatch", 400, "platform"), false],
  [new BbError("Forbidden", "Request forbidden", 403, "platform"), false],
  [new TypeError("Unknown failure"), false],
])("only temporary errors block a fresh send (%s)", (error, retryable) => {
  const failure = sendFailure(error);
  expect(failure.retryable).toBe(retryable);
  expect(failure.message).not.toContain(error.message);
  expect(blocksSend({ id: "failed-id", text: "A draft", failure })).toBe(retryable);
});
