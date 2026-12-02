import { describe, expect, it } from "vite-plus/test";

import { afterSignInPath, oauthErrorOf, withoutOAuthError } from "./signInBounce";

describe("a GitHub sign-in that came back with an error", () => {
  it("says what the server said, or a line of its own for the code", () => {
    expect(oauthErrorOf("")).toBeNull();
    expect(oauthErrorOf("?next=%2Fpair")).toBeNull();
    expect(
      oauthErrorOf("?error=signup_not_allowed&error_description=Sign-up+is+by+invitation."),
    ).toBe("Sign-up is by invitation.");
    expect(oauthErrorOf("?error=signup_not_allowed")).toBe(
      "Sign-up is by invitation on this deployment.",
    );
    expect(oauthErrorOf("?error=access_denied")).toBe("GitHub sign-in was cancelled.");
    expect(oauthErrorOf("?error=account_not_linked")).toMatch(
      /link GitHub under Settings, Account/,
    );
    expect(oauthErrorOf("?error=account_already_linked_to_different_user")).toBe(
      "That GitHub account is already linked to another Do Code account.",
    );
    expect(oauthErrorOf("?error=state_mismatch")).toBe(
      "Signing in with GitHub did not work (state_mismatch).",
    );
  });

  it("is taken out of the address, and where to go next is kept", () => {
    expect(withoutOAuthError("?error=x&error_description=y")).toBe("");
    const kept = withoutOAuthError("?next=%2Fpair%3Fcode%3D1&error=x");
    expect(kept).toBe("?next=%2Fpair%3Fcode%3D1");
    expect(afterSignInPath(kept)).toBe("/pair?code=1");
  });
});
