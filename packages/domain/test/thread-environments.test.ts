import { describe, expect, it } from "vitest";
import { threadEnvironmentIds } from "../src/thread-environments.js";

describe("threadEnvironmentIds", () => {
  it("lists the environment the agent runs in first, then the ones it made or attached", () => {
    expect(
      threadEnvironmentIds({
        environmentId: "env_own",
        workEnvironmentIds: ["env_attached", "env_own"],
      }),
    ).toEqual(["env_own", "env_attached"]);
  });

  it("lists only the made and attached ones for a thread that runs in none", () => {
    expect(
      threadEnvironmentIds({
        environmentId: null,
        workEnvironmentIds: ["env_a", "env_b"],
      }),
    ).toEqual(["env_a", "env_b"]);
    expect(
      threadEnvironmentIds({
        environmentId: "env_own",
        workEnvironmentIds: [],
      }),
    ).toEqual(["env_own"]);
    expect(threadEnvironmentIds(undefined)).toEqual([]);
  });
});
