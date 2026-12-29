import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { HostDaemonOnlineRpcCommand } from "@bb/host-daemon-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchOnlineRpcCommand } from "../../src/command-dispatch.js";
import { disposeFolderWalker } from "../../src/folder-walker.js";
import {
  STUCK_FOLDER_NAME,
  STUCK_FOLDER_PIPE,
} from "../fixtures/stuck-folder-reads.js";
import { createHarness } from "./dispatch-helpers.js";

const LIBUV_THREADS = 4;
const preload = `--import=${new URL("../fixtures/stuck-folder-reads.ts", import.meta.url).href}`;
const pipes: string[] = [];
let root: string;
let log: string;

function initRepo(repoPath: string): void {
  mkdirSync(repoPath, { recursive: true });
  execFileSync("git", ["init", "-q", repoPath]);
}

function stickFolder(parent: string): void {
  const folder = path.join(parent, STUCK_FOLDER_NAME);
  mkdirSync(folder, { recursive: true });
  const pipe = path.join(folder, STUCK_FOLDER_PIPE);
  execFileSync("mkfifo", [pipe]);
  pipes.push(pipe);
}

function dispatch(command: HostDaemonOnlineRpcCommand, signal: AbortSignal) {
  return dispatchOnlineRpcCommand(
    command,
    createHarness().dispatchOptions(),
    signal,
  );
}

function findRepos(folder: string) {
  return dispatch(
    {
      type: "host.find_git_repos",
      folderPaths: [folder],
      maxDepth: 2,
      maxRepos: 32,
    },
    new AbortController().signal,
  );
}

function foundOnlyWeb(folder: string) {
  const repo = path.join(folder, "web");
  return {
    folders: [
      {
        path: folder,
        exists: true,
        gitRoot: null,
        repos: [{ path: repo, gitRoot: repo }],
        truncated: true,
      },
    ],
  };
}

function searchPaths(query: string | undefined, signal: AbortSignal) {
  return dispatch(
    {
      type: "host.list_paths",
      rootPaths: [root],
      followRootSymlink: false,
      includeFiles: true,
      includeDirectories: true,
      includeHidden: false,
      respectGitIgnore: false,
      excludeNames: [],
      ...(query === undefined ? {} : { query }),
      limit: 20,
    },
    signal,
  );
}

function processesThatRead(folder: string): string[] {
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.endsWith(` ${folder}`))
    .map((line) => line.slice(0, line.indexOf(" ")));
}

async function daemonCanStillReadFiles(): Promise<boolean> {
  return Promise.race([
    fs.stat(root).then(() => true),
    delay(1_000, false, { ref: false }),
  ]);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "bb-stuck-walk-")));
  log = `${root}.log`;
  writeFileSync(log, "");
  vi.stubEnv("FOLDER_READS_LOG", log);
  process.execArgv.push(preload);
});

afterEach(async () => {
  process.execArgv.splice(process.execArgv.indexOf(preload), 1);
  vi.unstubAllEnvs();
  for (const pipe of pipes.splice(0)) {
    const writer = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK);
    await delay(100);
    closeSync(writer);
  }
  disposeFolderWalker();
  rmSync(root, { recursive: true, force: true });
  rmSync(log, { force: true });
});

describe.skipIf(process.platform === "win32")(
  "a folder that never answers",
  () => {
    it("leaves the daemon's own file work alone while repo searches wait on it", async () => {
      const folders = Array.from({ length: LIBUV_THREADS }, (_, index) =>
        path.join(root, String(index)),
      );
      for (const folder of folders) {
        stickFolder(folder);
        initRepo(path.join(folder, "web"));
      }

      const searches = Promise.all(folders.map(findRepos));
      searches.catch(() => undefined);
      await delay(1_000);

      expect(await daemonCanStillReadFiles()).toBe(true);
      expect(await searches).toEqual(folders.map(foundOnlyWeb));
    });

    it("leaves the daemon's own file work alone after cancelled file searches", async () => {
      stickFolder(root);
      for (let index = 0; index < LIBUV_THREADS; index += 1) {
        const typing = new AbortController();
        const search = searchPaths("readme".slice(0, index + 1), typing.signal);
        search.catch(() => undefined);
        await delay(200);
        typing.abort();
        await expect(search).rejects.toMatchObject({ code: "cancelled" });
      }

      expect(await daemonCanStillReadFiles()).toBe(true);
    });

    it("is read once for the same search asked several times at once", async () => {
      stickFolder(root);
      initRepo(path.join(root, "web"));

      const results = await Promise.all(
        Array.from({ length: 4 }, () => findRepos(root)),
      );

      expect(results).toEqual(Array(4).fill(foundOnlyWeb(root)));
      expect(
        processesThatRead(path.join(root, STUCK_FOLDER_NAME)),
      ).toHaveLength(1);
    });

    it("does not lose another search when the one that waits on it is cancelled", async () => {
      stickFolder(root);
      const other = path.join(root, "zz-other");
      stickFolder(other);
      initRepo(path.join(other, "web"));
      const typing = new AbortController();
      const cancelled = searchPaths(undefined, typing.signal);
      cancelled.catch(() => undefined);
      await vi.waitFor(
        () => {
          expect(
            processesThatRead(path.join(root, STUCK_FOLDER_NAME)),
          ).toHaveLength(1);
        },
        { timeout: 5_000 },
      );
      const found = findRepos(other);
      typing.abort();

      await expect(cancelled).rejects.toMatchObject({ code: "cancelled" });
      expect(await found).toEqual(foundOnlyWeb(other));
      expect(new Set(processesThatRead(other)).size).toBe(2);
    });

    it("does not hold threads that the next search needs", async () => {
      stickFolder(root);
      await findRepos(root);
      await delay(1_500);
      await findRepos(root);

      expect(new Set(processesThatRead(root)).size).toBe(2);
    });
  },
);

it("fails a search whose process keeps crashing", async () => {
  const crash = "--import=data:text/javascript,process.exit(1)";
  process.execArgv.push(crash);
  try {
    await expect(findRepos(root)).rejects.toMatchObject({
      code: "folder_walk_failed",
    });
  } finally {
    process.execArgv.splice(process.execArgv.indexOf(crash), 1);
  }
});
