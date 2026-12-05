import { describe, expect, it } from "vite-plus/test";

import { signInAnswer } from "./ModelSignInsModel";

describe("the answer to a sign-in's prompt", () => {
  it("is what was typed, without the space around it", () => {
    expect(signInAnswer({}, "  abc#state \n")).toBe("abc#state");
    expect(signInAnswer({ allowEmpty: true }, " ghe.example.com ")).toBe(
      "ghe.example.com",
    );
  });

  it("is not there yet while the field is empty", () => {
    expect(signInAnswer({}, "")).toBeNull();
    expect(signInAnswer({ allowEmpty: false }, "   ")).toBeNull();
    expect(signInAnswer(null, "")).toBeNull();
  });

  it("is the empty string where the server says the prompt takes one", () => {
    expect(signInAnswer({ allowEmpty: true }, "")).toBe("");
    expect(signInAnswer({ allowEmpty: true }, "  ")).toBe("");
  });
});
