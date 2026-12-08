import { describe, expect, it } from "vitest";
import { experimental_matchFileName } from "../file-name-match.js";

describe("experimental_matchFileName", () => {
  const names = [".env", ".env.*", "dockerfile", "dockerfile.*", "*.config.js"];

  it.each([
    ["services/.env", ".env"],
    ["services/.ENV", ".env"],
    ["services/.env.local", ".env.*"],
    ["C:\\repo\\.env.production", ".env.*"],
    ["images/Dockerfile", "dockerfile"],
    ["images/Dockerfile.dev", "dockerfile.*"],
    ["vite.config.js", "*.config.js"],
    ["services/.envrc", null],
    ["services/.env.", ".env.*"],
    ["services/my.env", null],
    ["Makefile", null],
  ])("matches %s to %s", (path, expected) => {
    expect(experimental_matchFileName(path, names)).toBe(expected);
  });

  it("prefers an exact name, then the pattern with more fixed characters", () => {
    expect(
      experimental_matchFileName(".env.local", [
        ".env*",
        ".env.*",
        ".env.local",
      ]),
    ).toBe(".env.local");
    expect(
      experimental_matchFileName(".env.local", [".env.*", ".env.l*"]),
    ).toBe(".env.l*");
  });

  it("treats regular-expression characters in a name literally", () => {
    expect(experimental_matchFileName("a+b.txt", ["a+b.*"])).toBe("a+b.*");
    expect(experimental_matchFileName("aab.txt", ["a+b.*"])).toBeNull();
  });
});
