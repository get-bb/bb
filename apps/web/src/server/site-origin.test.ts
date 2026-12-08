import { describe, expect, it } from "vitest";

import { resolveSiteOrigin } from "./site-origin.js";

describe("resolveSiteOrigin", () => {
  it("fails the build rather than guessing an origin", () => {
    expect(() => resolveSiteOrigin(undefined)).toThrow(/APP_URL is missing/);
    expect(() => resolveSiteOrigin("   ")).toThrow(/APP_URL is missing/);
    expect(() => resolveSiteOrigin("getbb.app")).toThrow(/not a valid URL/);
  });
});
