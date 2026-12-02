import { describe, expect, it } from "vite-plus/test";

import { DO_CODE_SETTINGS_LABELS, DO_CODE_SETTINGS_NAV, isDoCodeSettingsPath } from "./settingsNav";
import { afterSignInPath, signInPath } from "./signInBounce";

describe("Do Code's settings pages", () => {
  it("lists every named page once, under You or Workspace", () => {
    const listed = DO_CODE_SETTINGS_NAV.flatMap((group) => group.items.map((item) => item.to));
    expect(DO_CODE_SETTINGS_NAV.map((group) => group.heading)).toEqual(["You", "Workspace"]);
    expect([...listed].sort()).toEqual(Object.keys(DO_CODE_SETTINGS_LABELS).sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("tells its own paths from the general settings' paths", () => {
    expect(isDoCodeSettingsPath("/settings/people")).toBe(true);
    expect(isDoCodeSettingsPath("/settings/people/")).toBe(true);
    expect(isDoCodeSettingsPath("/settings/general")).toBe(false);
    expect(isDoCodeSettingsPath("/settings/toString")).toBe(false);
  });

  it("sends a link through the sign-in page with the link as `next`", () => {
    expect(signInPath("/pair?code=ABCD-1234")).toBe("/login?next=%2Fpair%3Fcode%3DABCD-1234");
  });

  it("comes back to that link after signing in, and to nowhere outside the app", () => {
    expect(afterSignInPath("?next=%2Fpair%3Fcode%3DABCD-1234")).toBe("/pair?code=ABCD-1234");
    expect(afterSignInPath("?next=%2Finvite%2Fk1")).toBe("/invite/k1");
    expect(afterSignInPath("")).toBe("/");
    expect(afterSignInPath("?next=https%3A%2F%2Fevil.example")).toBe("/");
    expect(afterSignInPath("?next=%2F%2Fevil.example")).toBe("/");
    expect(afterSignInPath("?next=%2F%5Cevil.example")).toBe("/");
  });
});
