import { describe, expect, it } from "vite-plus/test";

import { typedSecrets } from "./secretRequestModel";

describe("the secret card's answer", () => {
  it("has values only once every name has one, trimmed", () => {
    expect(typedSecrets(["A", "B"], { A: " one " })).toBeNull();
    expect(typedSecrets(["A", "B"], { A: " one ", B: "   " })).toBeNull();
    expect(
      typedSecrets(["A", "B"], { A: " one ", B: "two\n", C: "not asked" }),
    ).toEqual({
      A: "one",
      B: "two",
    });
  });
});
