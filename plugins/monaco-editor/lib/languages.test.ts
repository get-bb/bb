import { describe, expect, it } from "vitest";
import { languageForPath } from "./languages.js";

describe("languageForPath", () => {
  it("resolves dotfiles and extensionless files in LANGUAGE_BY_EXTENSION", () => {
    expect(languageForPath(".env")).toBe("shell");
    expect(languageForPath("/Users/alice/.config/app/.env")).toBe("shell");
    expect(languageForPath("C:\\repo\\.env")).toBe("shell");
    expect(languageForPath("Dockerfile")).toBe("dockerfile");
    expect(languageForPath("infra/Dockerfile")).toBe("dockerfile");
    expect(languageForPath(".eslintrc.json")).toBe("json");
    expect(languageForPath("src/index.ts")).toBe("typescript");
    expect(languageForPath("Makefile")).toBe("plaintext");
    expect(languageForPath(".")).toBe("plaintext");
    expect(languageForPath("..")).toBe("plaintext");
  });
});
