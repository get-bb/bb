import { describe, expect, it } from "vitest";
import { formatWorkspaceTag } from "./workspace-tag";

const BASE = {
  branchName: "bb/fix-login",
  id: "env_1",
  machineName: null,
  name: null,
  path: "/home/me/worktrees/env_1/app",
};

describe("formatWorkspaceTag", () => {
  it("names the folder and the branch, and the machine only when given one", () => {
    expect(formatWorkspaceTag(BASE)).toBe("app/bb/fix-login");
    expect(formatWorkspaceTag({ ...BASE, machineName: "bee" })).toBe(
      "bee:app/bb/fix-login",
    );
  });

  it("reads the folder from a Windows path and from a path that ends in a separator", () => {
    expect(
      formatWorkspaceTag({ ...BASE, path: "C:\\work\\env_1\\app\\" }),
    ).toBe("app/bb/fix-login");
  });

  it("falls back to the environment's name, then its id, before a path exists", () => {
    expect(
      formatWorkspaceTag({
        ...BASE,
        path: null,
        name: "first",
        branchName: null,
      }),
    ).toBe("first");
    expect(formatWorkspaceTag({ ...BASE, path: null, branchName: null })).toBe(
      "env_1",
    );
  });
});
