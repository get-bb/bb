import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openPathInTargetWithRuntime,
  type WorkspaceOpenTargetRuntime,
} from "../src/index.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const filesystem = { ...original, stat: vi.fn(original.stat) };
  return {
    ...filesystem,
    default: filesystem,
  };
});

afterEach(() => {
  vi.mocked(fs.stat).mockReset();
});

describe.each(["default-app", "file-manager", "terminal", "vscode"] as const)(
  "local Windows paths opened in %s",
  (targetId) => {
    it.each([
      { input: "/D:/notes/draft.md", expected: "D:/notes/draft.md" },
      { input: "/d:\\notes\\draft.md", expected: "d:\\notes\\draft.md" },
      { input: "D:/notes/draft.md", expected: "D:/notes/draft.md" },
      { input: "D:\\notes\\draft.md", expected: "D:\\notes\\draft.md" },
      {
        input: "\\\\fileserver\\notes\\draft.md",
        expected: "\\\\fileserver\\notes\\draft.md",
      },
      { input: "/notes/draft.md", expected: "/notes/draft.md" },
      { input: "/D:notes/draft.md", expected: "/D:notes/draft.md" },
    ])(
      "resolves $input before checking existence",
      async ({ input, expected }) => {
        const directory = await fs.mkdtemp(
          path.join(os.tmpdir(), "bb-open-path-"),
        );
        const fixture = path.join(directory, "draft.md");
        await fs.writeFile(fixture, "draft");
        const fixtureStat = await fs.stat(fixture);
        vi.mocked(fs.stat).mockImplementation(async (target) => {
          if (target === expected) return fixtureStat;
          throw new Error("Path not found");
        });
        const execFile = vi.fn<WorkspaceOpenTargetRuntime["execFile"]>();
        execFile.mockResolvedValue({ stdout: "" });
        try {
          await openPathInTargetWithRuntime(
            {
              context: { kind: "local" },
              columnNumber: null,
              lineNumber: null,
              path: input,
              targetId,
            },
            {
              applicationDirectories: [],
              execFile,
              hasExecutable: async () => true,
              platform: "win32",
            },
          );
          expect(fs.stat).toHaveBeenLastCalledWith(expected);
          const invocation = execFile.mock.calls.at(-1);
          if (targetId === "vscode") {
            expect(invocation?.slice(0, 2)).toEqual(["code", [expected]]);
          } else {
            const openPath =
              targetId === "file-manager"
                ? path.win32.normalize(expected)
                : targetId === "terminal"
                  ? path.win32.dirname(expected)
                  : expected;
            expect(invocation?.[2]?.env?.WORKSPACE_OPEN_TARGET_PATH).toBe(
              openPath,
            );
          }
        } finally {
          await fs.rm(directory, { recursive: true, force: true });
        }
      },
    );
  },
);

it("preserves a POSIX path that resembles a drive path on Linux", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bb-open-path-"));
  const directoryStat = await fs.stat(directory);
  vi.mocked(fs.stat).mockResolvedValue(directoryStat);
  try {
    await openPathInTargetWithRuntime(
      {
        context: { kind: "local" },
        columnNumber: null,
        lineNumber: null,
        path: "/D:/notes",
        targetId: "default-app",
      },
      {
        applicationDirectories: [],
        execFile: async () => ({ stdout: "" }),
        hasExecutable: async () => true,
        platform: "linux",
      },
    );
    expect(fs.stat).toHaveBeenLastCalledWith("/D:/notes");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
