import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isExpectedCommandDispatchError } from "../command-dispatch-support.js";
import { cloneProject } from "./project.js";
import { runGit } from "bb-environment-provider-host/workspace-git";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-project-clone-"));
  tempDirs.push(dir);
  return dir;
}

async function createRemoteRepo(root: string): Promise<string> {
  const source = path.join(root, "source");
  const remote = path.join(root, "remote.git");
  await fs.mkdir(source, { recursive: true });
  await runGit(["init"], { cwd: source });
  await fs.writeFile(path.join(source, "README.md"), "hello\n");
  await fs.writeFile(path.join(source, ".gitattributes"), "* -text\n");
  await runGit(["add", "README.md", ".gitattributes"], { cwd: source });
  await runGit(
    [
      "-c",
      "user.name=BB Test",
      "-c",
      "user.email=bb@example.test",
      "commit",
      "-m",
      "initial",
    ],
    { cwd: source },
  );
  await runGit(["clone", "--bare", source, remote], { cwd: root });
  return remote;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("project.clone", () => {
  it("clones a real repository and reports the resolved path and origin", async () => {
    const root = await tempDir();
    const remoteUrl = await createRemoteRepo(root);
    const cloneUrl = pathToFileURL(remoteUrl).href;
    const progress: string[] = [];
    const result = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "My Project",
      remoteUrl: cloneUrl,
      onProgress: (line) => progress.push(line),
    });

    expect(result).toEqual({
      path: path.join(root, "data", "checkouts", "my-project"),
      gitRemoteUrl: cloneUrl,
    });
    await expect(
      fs.readFile(path.join(result.path, "README.md"), "utf8"),
    ).resolves.toBe("hello\n");
    expect(progress.join("\n")).toContain("Cloning into");
    expect(progress.join("\n")).toContain("Receiving objects:");
  });

  it("refuses a non-empty target with a structured error", async () => {
    const root = await tempDir();
    const targetPath = path.join(root, "target");
    await fs.mkdir(targetPath);
    await fs.writeFile(path.join(targetPath, "keep.txt"), "keep");

    const error = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "project",
      remoteUrl: path.join(root, "remote.git"),
      targetPath,
    }).catch((caught) => caught);
    expect(isExpectedCommandDispatchError(error)).toBe(true);
    expect(error).toMatchObject({ code: "target_not_empty" });
  });

  it("preserves git stderr in a structured clone failure", async () => {
    const root = await tempDir();
    const missingRemote = path.join(root, "missing.git");
    const error = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "project",
      remoteUrl: missingRemote,
    }).catch((caught) => caught);

    expect(isExpectedCommandDispatchError(error)).toBe(true);
    expect(error).toMatchObject({ code: "git_command_failed" });
    expect(error.message).toContain(
      process.platform === "win32"
        ? `fatal: '${missingRemote}' does not appear to be a git repository`
        : `fatal: repository '${missingRemote}' does not exist`,
    );
  });

  it("rejects a leading-dash remoteUrl before invoking git", async () => {
    const root = await tempDir();
    const traceFile = path.join(root, "git-trace.log");
    const targetPath = path.join(root, "checkout");

    for (const remoteUrl of ["--upload-pack=evil", "-c", "-u"]) {
      const error = await cloneProject({
        dataDir: path.join(root, "data"),
        projectSlug: "project",
        remoteUrl,
        targetPath,
        env: {
          ...process.env,
          GIT_TRACE: traceFile,
        },
      }).catch((caught) => caught);

      expect(isExpectedCommandDispatchError(error)).toBe(true);
      expect(error).toMatchObject({ code: "invalid_remote_url" });
      await expect(fs.stat(traceFile)).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  });

  it("passes -- before remoteUrl when cloning", async () => {
    const root = await tempDir();
    const remoteUrl = await createRemoteRepo(root);
    const cloneUrl = pathToFileURL(remoteUrl).href;
    const traceFile = path.join(root, "git-trace.log");

    await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "My Project",
      remoteUrl: cloneUrl,
      env: {
        ...process.env,
        GIT_TRACE: traceFile,
      },
    });

    const trace = await fs.readFile(traceFile, "utf8");
    expect(trace).toContain(`git clone --progress -- ${cloneUrl}`);
  });
});
