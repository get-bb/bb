import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchReleaseChecksum,
  resolveStandaloneExecutable,
  standaloneUpdateCommand,
  type StandaloneUpdateLayout,
} from "./standalone-update.js";

const execFileAsync = promisify(execFile);
const URL = "https://releases.test/tool";
const ELF = Buffer.from("7f454c4600", "hex");

const cli = (version: string) => `#!/bin/sh\necho "${version} (Tool)"\n`;

describe.skipIf(process.platform === "win32")("standalone updates", () => {
  let root: string;
  let bin: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "bb-alone-")));
    bin = path.join(root, "fake-bin");
    await mkdir(bin);
    await script(
      path.join(bin, "curl"),
      '#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncp "$FAKE_DOWNLOAD" "$2"\n',
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await execFileAsync("chmod", ["-R", "u+rwX", root]);
    await rm(root, { recursive: true, force: true });
  });

  async function script(file: string, contents: string) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
    await chmod(file, 0o755);
  }

  async function archive(source: string, entries: string[]) {
    const file = path.join(root, "download.tar.gz");
    await execFileAsync("tar", ["-czf", file, "-C", source, ...entries]);
    return file;
  }

  async function update(
    download: string,
    layout: StandaloneUpdateLayout,
    sha256?: string,
  ) {
    const plan = standaloneUpdateCommand({
      url: URL,
      version: "2.0.0",
      layout,
      sha256:
        sha256 ??
        createHash("sha256")
          .update(await readFile(download))
          .digest("hex"),
    });
    return execFileAsync(plan.command, plan.args, {
      env: {
        ...process.env,
        FAKE_DOWNLOAD: download,
        PATH: `${bin}:${process.env.PATH}`,
      },
    }).then(
      ({ stdout }) => ({ ok: true, output: stdout }),
      (error: { stdout: string; stderr: string }) => ({
        ok: false,
        output: error.stdout + error.stderr,
      }),
    );
  }

  it("replaces a binary and leaves no staging files", async () => {
    const executable = path.join(root, "install", "tool");
    const download = path.join(root, "download");
    await script(executable, cli("1.0.0"));
    await writeFile(download, cli("2.0.0"));

    expect(
      await update(download, { kind: "binary", executable }),
    ).toMatchObject({ ok: true });
    expect((await execFileAsync(executable)).stdout).toContain("2.0.0");
    expect(await readdir(path.dirname(executable))).toEqual(["tool"]);
  });

  it.each([
    ["the checksum differs", "2.0.0", "0".repeat(64), "Checksum mismatch"],
    ["the version differs", "2.0.01", undefined, "Expected version 2.0.0"],
  ])("keeps the binary when %s", async (_, version, sha256, message) => {
    const executable = path.join(root, "install", "tool");
    const download = path.join(root, "download");
    await script(executable, cli("1.0.0"));
    await writeFile(download, cli(version));

    const result = await update(
      download,
      { kind: "binary", executable },
      sha256,
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain(message);
    expect(await readFile(executable, "utf8")).toBe(cli("1.0.0"));
    expect(await readdir(path.dirname(executable))).toEqual(["tool"]);
  });

  it.skipIf(process.getuid?.() === 0)(
    "uses sudo without prompting for a location it cannot write",
    async () => {
      const directory = path.join(root, "install");
      const executable = path.join(directory, "tool");
      const download = path.join(root, "download");
      await script(executable, cli("1.0.0"));
      await writeFile(download, cli("2.0.0"));
      await chmod(directory, 0o555);

      await script(path.join(bin, "sudo"), "#!/bin/sh\nexit 1\n");
      const refused = await update(download, { kind: "binary", executable });
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain("Permission denied");
      expect(refused.output).toContain("without a password");

      await script(
        path.join(bin, "sudo"),
        `#!/bin/sh\n[ "$1" = -n ] || exit 9\nshift\n[ "$1" = -- ] && shift\nchmod u+w '${directory}'\nexec "$@"\n`,
      );
      expect(
        await update(download, { kind: "binary", executable }),
      ).toMatchObject({ ok: true });
      expect((await execFileAsync(executable)).stdout).toContain("2.0.0");
    },
  );

  it("overlays an unpacked archive and keeps unrelated files", async () => {
    const directory = path.join(root, "install");
    const executable = path.join(directory, "tool");
    await script(executable, cli("1.0.0"));
    await writeFile(path.join(directory, "mine.txt"), "mine");
    await script(path.join(root, "pkg/tool/tool"), cli("2.0.0"));
    await script(path.join(root, "pkg/tool/docs/a"), "new");
    const download = await archive(path.join(root, "pkg"), ["tool"]);

    expect(
      await update(download, { kind: "directory", executable, root: "tool" }),
    ).toMatchObject({ ok: true });
    expect((await execFileAsync(executable)).stdout).toContain("2.0.0");
    expect((await readdir(directory)).sort()).toEqual([
      "docs",
      "mine.txt",
      "tool",
    ]);
  });

  it("restores every file when an overlay fails partway", async () => {
    const directory = path.join(root, "install");
    const executable = path.join(directory, "tool");
    await script(executable, cli("1.0.0"));
    await script(path.join(directory, "docs/a"), "old");
    await script(path.join(root, "pkg/tool/tool"), cli("2.0.0"));
    await script(path.join(root, "pkg/tool/docs/a"), "new");
    const download = await archive(path.join(root, "pkg"), ["tool"]);
    await script(
      path.join(bin, "mv"),
      '#!/bin/sh\ncase "$1" in */new/tool) exit 1 ;; esac\nexec /bin/mv "$@"\n',
    );

    const result = await update(download, {
      kind: "directory",
      executable,
      root: "tool",
    });
    expect(result.ok).toBe(false);
    expect(await readFile(executable, "utf8")).toBe(cli("1.0.0"));
    expect(await readFile(path.join(directory, "docs/a"), "utf8")).toBe("old");
    expect((await readdir(directory)).sort()).toEqual(["docs", "tool"]);
  });

  it("links a new release with its helpers and prunes only older releases bb installed", async () => {
    const releasesDirectory = path.join(root, "lib", "releases");
    const link = path.join(root, "bin", "tool");
    await mkdir(path.dirname(link));
    for (const release of ["v1", "bb-old", "vendor-old"]) {
      await script(
        path.join(releasesDirectory, release, "bin/tool"),
        cli("1.0.0"),
      );
    }
    await writeFile(
      path.join(releasesDirectory, "bb-old", ".installed-by-bb"),
      "",
    );
    await symlink(path.join(releasesDirectory, "v1/bin/tool"), link);
    const helper = path.join(root, "bin", "helper");
    const unrelated = path.join(root, "bin", "unrelated");
    await symlink(path.join(releasesDirectory, "v1/bin/helper"), helper);
    await symlink("/elsewhere/unrelated", unrelated);
    await script(path.join(root, "pkg/bin/tool"), cli("2.0.0"));
    await script(path.join(root, "pkg/bin/helper"), cli("2.0.0"));
    await script(path.join(root, "pkg/bin/unrelated"), cli("2.0.0"));
    const download = await archive(path.join(root, "pkg"), ["bin"]);

    expect(
      await update(download, {
        kind: "releases",
        link,
        releasesDirectory,
        releaseName: "v2",
        entrypoint: "bin/tool",
      }),
    ).toMatchObject({ ok: true });
    expect(await readlink(link)).toBe(
      path.join(releasesDirectory, "v2/bin/tool"),
    );
    expect(await readlink(helper)).toBe(
      path.join(releasesDirectory, "v2/bin/helper"),
    );
    expect(await readlink(unrelated)).toBe("/elsewhere/unrelated");
    expect((await readdir(releasesDirectory)).sort()).toEqual([
      "v1",
      "v2",
      "vendor-old",
    ]);
  });

  it("accepts only native binaries outside package manager folders", async () => {
    const place = async (relative: string, contents: Buffer | string) => {
      const file = path.join(root, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
      return file;
    };
    const binary = await place("local/tool", ELF);
    const link = path.join(root, "linked");
    await symlink(binary, link);
    expect(await resolveStandaloneExecutable(link, "tool")).toBe(binary);

    for (const file of [
      await place("Caskroom/x/tool", ELF),
      await place("mise/installs/x/tool", ELF),
      await place("node_modules/x/tool", ELF),
      await place("script/tool", "#!/bin/sh\n"),
      await place("versions/2.0.0", ELF),
    ]) {
      expect(await resolveStandaloneExecutable(file, "tool")).toBeNull();
    }
  });

  it("reads one asset's checksum and treats a missing one as unknown", async () => {
    const sha = "a".repeat(64);
    vi.stubGlobal(
      "fetch",
      async () => new Response(`${"b".repeat(64)}  x-tool\n${sha}  tool\n`),
    );
    expect(await fetchReleaseChecksum(URL, "tool")).toBe(sha);
    expect(await fetchReleaseChecksum(URL, "other")).toBeNull();
  });
});
