import { describe, expect, it } from "vitest";
import { compareFormat } from "../../../scripts/check-format.mjs";

describe("check-format", () => {
  it("fails a newly unformatted file and passes baselined ones", () => {
    expect(compareFormat(["a.ts", "b.ts"], ["a.ts"])).toEqual({
      added: ["b.ts"],
      fixed: [],
    });
  });

  it("asks to shrink the baseline once a listed file is formatted", () => {
    expect(compareFormat([], ["a.ts"])).toEqual({ added: [], fixed: ["a.ts"] });
  });
});
