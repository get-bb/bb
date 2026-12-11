import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox } from "../secrets.js";
import { createRequestStateCodec, requestDigest } from "./request-state.js";

describe("request state", () => {
  const digest = requestDigest("tools/call", {
    name: "ask",
    arguments: { a: 1, b: 2 },
  });

  it("gives the same digest whatever the key order", () => {
    expect(
      requestDigest("tools/call", { arguments: { b: 2, a: 1 }, name: "ask" }),
    ).toBe(digest);
    expect(
      requestDigest("tools/call", { name: "ask", arguments: { a: 1, b: 3 } }),
    ).not.toBe(digest);
    expect(
      requestDigest("prompts/get", { name: "ask", arguments: { a: 1, b: 2 } }),
    ).not.toBe(digest);
  });

  it("opens only for the same caller and request, and only until it expires", () => {
    let now = 0;
    const codec = createRequestStateCodec(
      createSecretBox(randomBytes(32)),
      () => now,
    );
    const sealed = codec.seal({
      caller: "token-a",
      digest,
      ttlMs: 1_000,
      state: { kind: "park", boot: "b1", id: "p1" },
    });
    expect(codec.open({ sealed, caller: "token-a", digest })).toEqual({
      kind: "park",
      boot: "b1",
      id: "p1",
    });
    expect(codec.open({ sealed, caller: "token-b", digest })).toBeNull();
    expect(
      codec.open({ sealed, caller: "token-a", digest: "other" }),
    ).toBeNull();
    expect(
      codec.open({ sealed: "eyJrIjoicGFyayJ9", caller: "token-a", digest }),
    ).toBeNull();
    now = 1_000;
    expect(codec.open({ sealed, caller: "token-a", digest })).toBeNull();
  });
});
