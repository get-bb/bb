import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSecretBox } from "./secrets.js";
import { SESSION_TOKEN_PREFIX, createSessionTokens } from "./tokens.js";

describe("session tokens", () => {
  it("names the thread it was minted for", () => {
    const tokens = createSessionTokens(createSecretBox(randomBytes(32)));
    const token = tokens.mint({ threadId: "thr_1", ttlMs: 60_000 });
    expect(token.startsWith(SESSION_TOKEN_PREFIX)).toBe(true);
    expect(tokens.verify(token)?.threadId).toBe("thr_1");
    expect(
      tokens.verify(tokens.mint({ threadId: null, ttlMs: 60_000 }))?.threadId,
    ).toBeNull();
  });

  it("refuses expired, altered and foreign tokens", () => {
    let now = 1_000;
    const box = createSecretBox(randomBytes(32));
    const tokens = createSessionTokens(box, () => now);
    const token = tokens.mint({ threadId: "thr_1", ttlMs: 500 });
    now = 1_500;
    expect(tokens.verify(token)).toBeNull();
    now = 1_000;

    const [payload = "", signature = ""] = token
      .slice(SESSION_TOKEN_PREFIX.length)
      .split(".");
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const forged = Buffer.from(
      JSON.stringify({ ...claims, t: "thr_2" }),
    ).toString("base64url");
    expect(
      tokens.verify(`${SESSION_TOKEN_PREFIX}${forged}.${signature}`),
    ).toBeNull();

    const other = createSessionTokens(
      createSecretBox(randomBytes(32)),
      () => now,
    );
    expect(other.verify(token)).toBeNull();
    for (const junk of [
      null,
      undefined,
      "",
      "bbgw_s_",
      "bbgw_s_a.b.c",
      "Bearer x",
    ]) {
      expect(tokens.verify(junk)).toBeNull();
    }
  });
});
