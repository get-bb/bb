import { describe, expect, it } from "vitest";
import { resolveGitFilePathRoot, resolveGitFileTarget } from "./file-target.js";

describe("resolveGitFileTarget", () => {
  const subdirRepo = [{ label: "", rootPath: "/code/app" }];

  it("strips the subdirectory prefix for files inside the workspace", () => {
    expect(
      resolveGitFileTarget({
        environmentId: "env-1",
        path: "frontend/src/App.vue",
        repos: subdirRepo,
        workspacePath: "/code/app/frontend",
        hostId: "host-1",
      }),
    ).toEqual({
      kind: "workspace",
      environmentId: "env-1",
      path: "src/App.vue",
    });
  });

  it("uses a host target for files outside the subdirectory workspace", () => {
    expect(
      resolveGitFileTarget({
        environmentId: "env-1",
        path: "backend/api.py",
        repos: subdirRepo,
        workspacePath: "/code/app/frontend",
        hostId: "host-1",
      }),
    ).toEqual({
      kind: "host",
      hostId: "host-1",
      path: "/code/app/backend/api.py",
    });
  });

  it("preserves experimental_ref for workspace files", () => {
    expect(
      resolveGitFileTarget({
        environmentId: "env-1",
        path: "frontend/src/Removed.vue",
        repos: subdirRepo,
        workspacePath: "/code/app/frontend",
        hostId: "host-1",
        experimental_ref: "HEAD",
      }),
    ).toEqual({
      kind: "workspace",
      environmentId: "env-1",
      path: "src/Removed.vue",
      experimental_ref: "HEAD",
    });
  });

  it("handles Windows subdirectory paths", () => {
    const windowsRepos = [{ label: "", rootPath: "C:\\code\\app" }];
    expect(
      resolveGitFileTarget({
        environmentId: "env-win",
        path: "frontend/src/App.vue",
        repos: windowsRepos,
        workspacePath: "C:\\code\\app\\frontend",
        hostId: "host-win",
      }),
    ).toEqual({
      kind: "workspace",
      environmentId: "env-win",
      path: "src/App.vue",
    });
    expect(
      resolveGitFileTarget({
        environmentId: "env-win",
        path: "backend/api.py",
        repos: windowsRepos,
        workspacePath: "C:\\code\\app\\frontend",
        hostId: "host-win",
      }),
    ).toEqual({
      kind: "host",
      hostId: "host-win",
      path: "C:\\code\\app\\backend\\api.py",
    });
  });

  it("uses a host target for extra folder repos outside the workspace", () => {
    expect(
      resolveGitFileTarget({
        environmentId: "env-1",
        path: "../shared/notes.md",
        repos: [
          { label: "", rootPath: "/work/app" },
          { label: "../shared", rootPath: "/work/shared" },
        ],
        workspacePath: "/work/app",
        hostId: "host-1",
      }),
    ).toEqual({
      kind: "host",
      hostId: "host-1",
      path: "/work/shared/notes.md",
    });
  });
});

describe("resolveGitFilePathRoot", () => {
  it("returns the main repo root when the workspace is a subdirectory", () => {
    expect(
      resolveGitFilePathRoot({
        path: "frontend/src/App.vue",
        repos: [{ label: "", rootPath: "/code/app" }],
        workspacePath: "/code/app/frontend",
      }),
    ).toBe("/code/app");
  });
});
