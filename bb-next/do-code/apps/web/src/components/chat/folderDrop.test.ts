import { describe, expect, it } from "@effect/vitest";
import { folderDropTarget, resolveDroppedFolderPath } from "./folderDrop";

describe("folderDropTarget", () => {
  it("targets remote when Electron has no local environment", () => {
    expect(
      folderDropTarget({
        localEnvironmentDisabled: true,
        serverKnown: true,
      }),
    ).toBe("remote");
  });

  it("targets the server once it is known", () => {
    expect(
      folderDropTarget({
        localEnvironmentDisabled: false,
        serverKnown: true,
      }),
    ).toBe("local");
  });

  it("targets remote when no primary environment is known", () => {
    expect(
      folderDropTarget({
        localEnvironmentDisabled: false,
        serverKnown: false,
      }),
    ).toBe("remote");
  });
});

describe("resolveDroppedFolderPath", () => {
  it("returns the native path when the bridge provides it", () => {
    const folder = new File([], "contracts");
    expect(resolveDroppedFolderPath(folder, () => "/tmp/project/contracts")).toBe(
      "/tmp/project/contracts",
    );
  });

  it("returns null for an outside-folder drop even when the folder name matches a project directory", () => {
    const folder = new File([], "contracts");
    expect(resolveDroppedFolderPath(folder, undefined)).toBeNull();
  });

  it("returns null when the bridge returns an empty path", () => {
    const folder = new File([], "contracts");
    expect(resolveDroppedFolderPath(folder, () => "")).toBeNull();
  });
});
