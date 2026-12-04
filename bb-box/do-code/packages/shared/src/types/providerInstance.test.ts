import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

const decodeProviderDriverKind = Schema.decodeUnknownSync(ProviderDriverKind);
const decodeProviderInstanceId = Schema.decodeUnknownSync(ProviderInstanceId);

describe("provider slug validation (shared by driver + instance ids)", () => {
  const cases = [
    { schemaName: "ProviderInstanceId", decode: decodeProviderInstanceId },
    { schemaName: "ProviderDriverKind", decode: decodeProviderDriverKind },
  ] as const;

  describe.each(cases)("$schemaName", ({ decode }) => {
    it.each([
      "codex",
      "codex_personal",
      "codex-work",
      "claudeAgent",
      "x",
      "abc123",
      "ollama",
    ])("accepts %s", (id) => {
      expect(decode(id)).toBe(id);
    });

    it.each([
      ["empty string", ""],
      ["leading digit", "1codex"],
      ["leading dash", "-codex"],
      ["leading underscore", "_codex"],
      ["whitespace inside", "codex personal"],
      ["dot inside", "codex.personal"],
      ["slash inside", "codex/personal"],
    ])("rejects %s", (_label, value) => {
      expect(() => decode(value)).toThrow();
    });

    it("trims surrounding whitespace before validating", () => {
      expect(decode("  codex_work  ")).toBe("codex_work");
    });

    it("rejects ids longer than 64 characters", () => {
      const tooLong = "a".repeat(65);
      expect(() => decode(tooLong)).toThrow();
      const justRight = "a".repeat(64);
      expect(decode(justRight)).toBe(justRight);
    });
  });
});
