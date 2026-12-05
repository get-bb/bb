import { describe, expect, it } from "vite-plus/test";

import { parseAgentsPlace } from "./agentsPlace";

describe("parseAgentsPlace", () => {
  it("reads the machine's name and the folder from a place on a machine", () => {
    expect(
      parseAgentsPlace("dc://t_1/sandbox-7f3a/home/user/do-computer"),
    ).toEqual({
      machine: "sandbox-7f3a",
      path: "/home/user/do-computer",
      folder: "do-computer",
    });
  });

  it("reads a machine's home as a place with no folder", () => {
    expect(parseAgentsPlace("dc://t_1/Sawyer%27s%20MacBook/~")).toEqual({
      machine: "Sawyer's MacBook",
      path: null,
      folder: null,
    });
  });

  it("has nothing to say about another server's worktree path", () => {
    expect(
      parseAgentsPlace("/Users/sawyer/.agents/worktrees/repo/feature"),
    ).toBeNull();
    expect(parseAgentsPlace("dc://t_1")).toBeNull();
    expect(parseAgentsPlace(null)).toBeNull();
    expect(parseAgentsPlace(undefined)).toBeNull();
  });
});
