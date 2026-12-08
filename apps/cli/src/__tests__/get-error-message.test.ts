import { describe, expect, it } from "vitest";
import { getErrorMessage } from "../commands/helpers.js";

describe("getErrorMessage", () => {
  it("unwraps the cause chain so connect errors survive fetch failed", () => {
    const err = new TypeError("fetch failed", {
      cause: new Error("connect EPERM 127.0.0.1:38886"),
    });

    expect(getErrorMessage(err)).toBe(
      "fetch failed: connect EPERM 127.0.0.1:38886",
    );
  });

  it("unwraps every connection error in an aggregate cause", () => {
    const err = new TypeError("fetch failed", {
      cause: new AggregateError([
        new Error("connect EPERM ::1:38886"),
        new Error("connect ECONNREFUSED 127.0.0.1:38886"),
      ]),
    });

    expect(getErrorMessage(err)).toBe(
      "fetch failed: connect EPERM ::1:38886: connect ECONNREFUSED 127.0.0.1:38886",
    );
  });

  it("stops on a cyclic cause chain", () => {
    const err = new Error("loop");
    err.cause = err;

    expect(getErrorMessage(err)).toBe("loop");
  });
});
