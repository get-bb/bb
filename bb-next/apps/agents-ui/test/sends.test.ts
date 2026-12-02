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
