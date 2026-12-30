import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  DarwinFolderPickerPathError,
  normalizeDarwinFolderPickerPath,
} from "./folder-picker-path.js";

const execFileAsync = promisify(execFile);

const ALIAS_POSIX_PATH = [
  "on run argv",
  "POSIX path of (POSIX file (item 1 of argv) as alias)",
  "end run",
].join("\n");

const HFS_TEXT_POSIX_PATH = [
  "on run argv",
  "POSIX path of ((POSIX file (item 1 of argv) as alias) as text)",
  "end run",
].join("\n");

function refuseDirectoryProbe(): boolean {
  throw new Error("directory existence should not be consulted");
}

function directories(paths: readonly string[]): (candidate: string) => boolean {
  const existing = new Set(paths);
  return (candidate) => existing.has(candidate);
}

describe("normalizeDarwinFolderPickerPath", () => {
  it("drops a leaked trailing colon when only the real directory exists", () => {
    const exists = directories([
      "/Volumes/My Drive/Projects/code",
      "/Volumes/Example Disk - Data/Users/My Projects",
      "/Users/me/My Project",
    ]);
    expect(
      normalizeDarwinFolderPickerPath(
        "/Volumes/My Drive/Projects/code:/\n",
        exists,
      ),
    ).toBe("/Volumes/My Drive/Projects/code");
    expect(
      normalizeDarwinFolderPickerPath(
        "/Volumes/Example Disk - Data/Users/My Projects:/\r\n",
        exists,
      ),
    ).toBe("/Volumes/Example Disk - Data/Users/My Projects");
    expect(
      normalizeDarwinFolderPickerPath("/Users/me/My Project:/\n", exists),
    ).toBe("/Users/me/My Project");
  });

  it("keeps a colon that belongs to the directory name", () => {
    expect(
      normalizeDarwinFolderPickerPath(
        "/Users/me/Yes:No Folder/\n",
        refuseDirectoryProbe,
      ),
    ).toBe("/Users/me/Yes:No Folder");
    expect(
      normalizeDarwinFolderPickerPath(
        "/proj/code:/\n",
        directories(["/proj/code:", "/proj/code"]),
      ),
    ).toBe("/proj/code:");
  });

  it("keeps spaces in an ordinary chosen folder", () => {
    expect(
      normalizeDarwinFolderPickerPath(
        "/Users/me/My Project/\n",
        refuseDirectoryProbe,
      ),
    ).toBe("/Users/me/My Project");
    expect(
      normalizeDarwinFolderPickerPath(
        "/Volumes/My External Drive/Team Folder/App Name/\n",
        refuseDirectoryProbe,
      ),
    ).toBe("/Volumes/My External Drive/Team Folder/App Name");
  });

  it("preserves the root directory", () => {
    expect(normalizeDarwinFolderPickerPath("/", refuseDirectoryProbe)).toBe(
      "/",
    );
    expect(normalizeDarwinFolderPickerPath("/\n", refuseDirectoryProbe)).toBe(
      "/",
    );
  });

  it("returns null when the folder picker is cancelled", () => {
    expect(
      normalizeDarwinFolderPickerPath("", refuseDirectoryProbe),
    ).toBeNull();
    expect(
      normalizeDarwinFolderPickerPath("\n", refuseDirectoryProbe),
    ).toBeNull();
  });

  it("rejects a trailing colon that names no directory", () => {
    expect(() =>
      normalizeDarwinFolderPickerPath("/missing/code:/\n", () => false),
    ).toThrow(DarwinFolderPickerPathError);
  });
});

describe.skipIf(process.platform !== "darwin")(
  "macOS alias POSIX paths",
  () => {
    const roots: string[] = [];

    afterEach(async () => {
      await Promise.all(
        roots
          .splice(0)
          .map((root) => rm(root, { recursive: true, force: true })),
      );
    });

    async function makeRoot(): Promise<string> {
      const root = await mkdtemp(path.join(tmpdir(), "bb-folder-picker-"));
      roots.push(root);
      return root;
    }

    async function aliasStdout(
      script: string,
      folder: string,
    ): Promise<string> {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", script, folder],
        { encoding: "utf8" },
      );
      return stdout;
    }

    it("keeps spaces, root, and colon names from the alias conversion", async () => {
      const root = await makeRoot();
      const spaced = path.join(root, "My Project");
      const embeddedColon = path.join(root, "Yes:No Folder");
      const trailingColon = path.join(root, "trail:");
      await mkdir(spaced);
      await mkdir(embeddedColon);
      await mkdir(trailingColon);

      const spacedPath = normalizeDarwinFolderPickerPath(
        await aliasStdout(ALIAS_POSIX_PATH, spaced),
      );
      expect(spacedPath?.endsWith(":")).toBe(false);
      expect(await realpath(spacedPath ?? "")).toBe(await realpath(spaced));

      const embeddedPath = normalizeDarwinFolderPickerPath(
        await aliasStdout(ALIAS_POSIX_PATH, embeddedColon),
      );
      expect(embeddedPath?.includes(":")).toBe(true);
      expect(await realpath(embeddedPath ?? "")).toBe(
        await realpath(embeddedColon),
      );

      const trailingPath = normalizeDarwinFolderPickerPath(
        await aliasStdout(ALIAS_POSIX_PATH, trailingColon),
      );
      expect(trailingPath?.endsWith(":")).toBe(true);
      expect(await realpath(trailingPath ?? "")).toBe(
        await realpath(trailingColon),
      );

      expect(
        normalizeDarwinFolderPickerPath(
          await aliasStdout(ALIAS_POSIX_PATH, "/"),
        ),
      ).toBe("/");
    });

    it("does not select the sibling when both the colon name and the plain name exist", async () => {
      const root = await makeRoot();
      const plain = path.join(root, "code");
      const colonName = path.join(root, "code:");
      await mkdir(plain);
      await mkdir(colonName);

      const chosen = normalizeDarwinFolderPickerPath(
        await aliasStdout(ALIAS_POSIX_PATH, colonName),
      );
      expect(await realpath(chosen ?? "")).toBe(await realpath(colonName));
      expect(await realpath(chosen ?? "")).not.toBe(await realpath(plain));

      const collapsed = normalizeDarwinFolderPickerPath(
        await aliasStdout(HFS_TEXT_POSIX_PATH, colonName),
      );
      expect(await realpath(collapsed ?? "")).toBe(await realpath(plain));
    });

    it("does not fall back when the literal path cannot be inspected", async () => {
      const root = await makeRoot();
      const plain = path.join(root, "code");
      const literal = path.join(root, "code:");
      await mkdir(plain);
      await symlink(literal, literal);

      expect(() => normalizeDarwinFolderPickerPath(`${literal}/\n`)).toThrow(
        DarwinFolderPickerPathError,
      );
    });

    it("resolves a leaked trailing colon on disk when the colon directory is absent", async () => {
      const root = await makeRoot();
      const spaced = path.join(root, "My Project");
      await mkdir(spaced);
      const canonical = await realpath(spaced);
      expect(normalizeDarwinFolderPickerPath(`${canonical}:/\n`)).toBe(
        canonical,
      );
    });
  },
);
