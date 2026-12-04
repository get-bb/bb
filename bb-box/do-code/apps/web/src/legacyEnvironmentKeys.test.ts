import { describe, expect, it } from "vite-plus/test";

import {
  withoutLegacyEnvironment,
  withoutLegacyEnvironmentKeys,
} from "./legacyEnvironmentKeys";

const ENVIRONMENT = "do-code-0e51a7f5-6098-44e5-b8df-91d9e71562f2";

describe("legacy environment keys", () => {
  it("takes Do Code's environment off a key and leaves other colons alone", () => {
    expect(withoutLegacyEnvironment(`${ENVIRONMENT}:thread-1`)).toBe(
      "thread-1",
    );
    expect(withoutLegacyEnvironment(`${ENVIRONMENT}:mcp:1234`)).toBe(
      "mcp:1234",
    );
    expect(withoutLegacyEnvironment("mcp:1234")).toBe("mcp:1234");
    expect(withoutLegacyEnvironment("thread-1")).toBe("thread-1");
  });

  it("takes the web's later fixed environment off a key too", () => {
    expect(withoutLegacyEnvironment("primary:thread-1")).toBe("thread-1");
    expect(withoutLegacyEnvironment("primary:/scratch")).toBe("/scratch");
    expect(withoutLegacyEnvironment("primary-thread")).toBe("primary-thread");
  });

  it("rekeys a record, keeping a newer key over its older twin", () => {
    expect(
      withoutLegacyEnvironmentKeys({
        [`${ENVIRONMENT}:a`]: 1,
        [`${ENVIRONMENT}:b`]: 2,
        b: 3,
      }),
    ).toEqual({ a: 1, b: 3 });
  });
});
