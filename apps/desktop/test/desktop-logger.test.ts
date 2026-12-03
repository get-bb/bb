import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { createDesktopLogger } from "../src/desktop-logger.js";
import { resolveCurrentLogFile } from "../src/log-viewer.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function logDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "bb-desktop-logger-"));
  tempDirs.push(path);
  return join(path, "logs");
}

it("persists all desktop levels without a terminal and appends across launches", async () => {
  const logDir = await logDirectory();
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const logger = createDesktopLogger({ logDir });
  logger.info("updater checking");
  logger.warn("Connect auth failed");
  logger.error("startup failed\nError: details");
  createDesktopLogger({ logDir }).info("next launch");

  const records = (await readFile(join(logDir, "desktop.log"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(records).toEqual([
    expect.objectContaining({
      component: "desktop",
      level: 30,
      time: expect.any(Number),
      msg: "updater checking",
    }),
    expect.objectContaining({
      component: "desktop",
      level: 40,
      msg: "Connect auth failed",
    }),
    expect.objectContaining({
      component: "desktop",
      level: 50,
      msg: "startup failed\nError: details",
    }),
    expect.objectContaining({ msg: "next launch" }),
  ]);
});

it("retains the error even when the launcher's stderr is closed", async () => {
  const logDir = await logDirectory();
  vi.spyOn(process.stderr, "write").mockImplementation(() => {
    throw new Error("closed stderr");
  });
  const logger = createDesktopLogger({ logDir });
  expect(() => logger.error("startup failure")).not.toThrow();
  expect(await readFile(join(logDir, "desktop.log"), "utf8")).toContain(
    "startup failure",
  );
});

it("does not raise an uncaught EPIPE when stderr is a closed pipe", async () => {
  const logDir = await logDirectory();
  const loggerUrl = pathToFileURL(
    resolve(__dirname, "../src/desktop-logger.ts"),
  ).href;
  const childScript = `
    import { createDesktopLogger } from ${JSON.stringify(loggerUrl)};
    process.once("message", (dir) => {
      const logger = createDesktopLogger({ logDir: dir });
      logger.info("Checking for update");
      logger.warn("Second write after closed pipe");
      setTimeout(() => process.exit(0), 50);
    });
  `;
  const exit = await new Promise<{ code: number | null; stderr: string }>(
    (resolveExit, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          "--input-type=module",
          "-e",
          childScript,
        ],
        { stdio: ["ignore", "ignore", "pipe", "ipc"] },
      );
      const stderrStream = child.stderr;
      if (!stderrStream) {
        reject(new Error("expected piped stderr stream"));
        return;
      }
      let stderr = "";
      stderrStream.setEncoding("utf8");
      stderrStream.on("data", (chunk) => {
        stderr += chunk;
      });
      stderrStream.once("close", () => child.send(logDir));
      stderrStream.destroy();
      child.on("error", reject);
      child.on("exit", (code) => resolveExit({ code, stderr }));
    },
  );
  expect(exit).toEqual({ code: 0, stderr: "" });
  const content = await readFile(join(logDir, "desktop.log"), "utf8");
  expect(content).toContain("Checking for update");
  expect(content).toContain("Second write after closed pipe");
});

it("rotates at the byte limit and retains only the four latest archives", async () => {
  const logDir = await logDirectory();
  await mkdir(logDir);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const logger = createDesktopLogger({ logDir });
  const padding = "x".repeat(10 * 1024 * 1024 - 100);
  for (let index = 0; index < 6; index += 1) {
    await writeFile(join(logDir, "desktop.log"), `${index}${padding}`);
    logger.info("界".repeat(20));
  }
  expect((await readdir(logDir)).sort()).toEqual([
    "desktop.1.log",
    "desktop.2.log",
    "desktop.3.log",
    "desktop.4.log",
    "desktop.log",
  ]);
  for (let index = 1; index <= 4; index += 1) {
    expect(
      (await readFile(join(logDir, `desktop.${index}.log`), "utf8"))[0],
    ).toBe(String(6 - index));
  }
  expect(
    JSON.parse(await readFile(join(logDir, "desktop.log"), "utf8")).msg,
  ).toBe("界".repeat(20));
  expect(await resolveCurrentLogFile({ component: "desktop", logDir })).toBe(
    join(logDir, "desktop.log"),
  );
});

it("falls back to stderr on a filesystem failure and resumes persistence after recovery", async () => {
  const logDir = await logDirectory();
  await writeFile(logDir, "obstructed directory");
  const stderr = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(() => true);
  const logger = createDesktopLogger({ logDir });
  expect(() => logger.error("updater failed")).not.toThrow();
  expect(stderr.mock.calls.flat().join("")).toContain("could not write");
  expect(stderr.mock.calls.flat().join("")).toContain("updater failed");
  await rm(logDir);
  logger.info("logging recovered");
  expect(await readFile(join(logDir, "desktop.log"), "utf8")).toContain(
    "logging recovered",
  );
});
