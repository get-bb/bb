import { describe, expect, it } from "vitest";
import { fitPathMiddle } from "./truncate-path-middle";

describe("fitPathMiddle", () => {
  const measure = (text: string) => text.length;
  const path = "~/.bb/plugins/worktrees/thr_abc-1/bb";

  it("replaces whole middle segments with an ellipsis segment", () => {
    expect(fitPathMiddle(path, 28, measure)).toBe(
      "~/.bb/plugins/…/thr_abc-1/bb",
    );
    expect(fitPathMiddle(path, 22, measure)).toBe("~/.bb/…/thr_abc-1/bb");
  });

  it("keeps only the last segment once only the root is left", () => {
    expect(fitPathMiddle(path, 10, measure)).toBe("~/…/bb");
  });

  it("cuts the start of the last segment as a final fallback", () => {
    expect(fitPathMiddle("~/a/b/long-segment", 8, measure)).toBe("~/…gment");
  });

  it("keeps the root of paths outside home and on Windows", () => {
    expect(fitPathMiddle("/tmp/qa/run/external-root", 24, measure)).toBe(
      "/tmp/…/run/external-root",
    );
    expect(fitPathMiddle("/tmp/qa/run/external-root", 20, measure)).toBe(
      "/tmp/…/external-root",
    );
    expect(fitPathMiddle("C:\\Users\\me\\Code\\bb", 12, measure)).toBe(
      "C:\\…\\Code\\bb",
    );
  });

  it("start-truncates a path with no head to shorten", () => {
    expect(fitPathMiddle("/repo/very-long-name", 10, measure)).toBe(
      "…long-name",
    );
  });
});
