import { describe, expect, it } from "vitest";
import {
  OAuthCallbackUrlError,
  readOAuthSignInTarget,
  validateLoopbackOAuthCallbackUrl,
} from "./oauth-callback.js";

const target = {
  redirectUri: "http://localhost:53682/callback",
  state: "state-1",
};

function reasonFor(value: string): string {
  try {
    validateLoopbackOAuthCallbackUrl({ value, target });
    return "accepted";
  } catch (error) {
    if (error instanceof OAuthCallbackUrlError) {
      return error.reason;
    }
    throw error;
  }
}

describe("readOAuthSignInTarget", () => {
  it("reads the redirect URI and state from an authorization URL", () => {
    expect(
      readOAuthSignInTarget(
        "https://auth.example/authorize?client_id=c&redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fcallback&state=state-1",
      ),
    ).toEqual(target);
  });

  it("refuses URLs without exactly one redirect URI and state", () => {
    expect(
      readOAuthSignInTarget("https://auth.example/authorize?state=a"),
    ).toBeNull();
    expect(
      readOAuthSignInTarget(
        "https://auth.example/authorize?redirect_uri=x&state=a&state=b",
      ),
    ).toBeNull();
    expect(readOAuthSignInTarget("not a url")).toBeNull();
  });
});

describe("validateLoopbackOAuthCallbackUrl", () => {
  it("accepts the redirect a browser lands on, with or without a scheme", () => {
    expect(
      reasonFor("http://localhost:53682/callback?code=abc&state=state-1"),
    ).toBe("accepted");
    expect(reasonFor("localhost:53682/callback?code=abc&state=state-1")).toBe(
      "accepted",
    );
    expect(
      reasonFor(
        "http://localhost:53682/callback?error=access_denied&state=state-1",
      ),
    ).toBe("accepted");
  });

  it("refuses a callback that is not on a loopback host", () => {
    expect(
      reasonFor("http://169.254.169.254:53682/callback?code=a&state=state-1"),
    ).toBe("not-loopback");
    expect(
      reasonFor("http://evil.example:53682/callback?code=a&state=state-1"),
    ).toBe("not-loopback");
  });

  it("refuses a callback from another sign-in or with a changed shape", () => {
    expect(
      reasonFor("http://localhost:53682/callback?code=abc&state=other"),
    ).toBe("not-this-sign-in");
    expect(
      reasonFor("http://localhost:1/callback?code=abc&state=state-1"),
    ).toBe("not-this-sign-in");
    expect(
      reasonFor("http://localhost:53682/other?code=abc&state=state-1"),
    ).toBe("not-this-sign-in");
    expect(
      reasonFor(
        "http://localhost:53682/callback?code=abc&error=x&state=state-1",
      ),
    ).toBe("not-this-sign-in");
    expect(reasonFor("http://localhost:53682/callback?state=state-1")).toBe(
      "not-this-sign-in",
    );
    expect(reasonFor("")).toBe("not-this-sign-in");
  });
});
