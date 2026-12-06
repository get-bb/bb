import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  writeFile,
  symlink,
  rm,
  chmod,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, decodeOutput, runtimeEnvironment } from "./runtime.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
const done = { type: "done", exitCode: 0, durationMs: 1 };
const endpoint = "ws://127.0.0.1:9999/cdp?token=private-secret";
const frames = (...items: object[]) =>
  items.map((item) => JSON.stringify(item)).join("\n");
describe("runtime output boundary", () => {
  it("returns a readable temporary JPEG path without embedding image bytes", async () => {
    const home = await mkdtemp(join(tmpdir(), "browser-capture-test-"));
    dirs.push(home);
    await mkdir(join(home, "tmp"));
    const path = join(home, "tmp", "capture.jpg");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    await writeFile(path, jpeg);
    const result = await decodeOutput(
      frames({ type: "image", path, width: 640, height: 400 }, done),
      home,
      endpoint,
      "1.0.0-test",
    );
    expect(result.images).toEqual([
      {
        path: await realpath(path),
        mimeType: "image/jpeg",
        width: 640,
        height: 400,
      },
    ]);
    expect(await readFile(result.images[0]!.path)).toEqual(jpeg);
    expect(JSON.stringify(result)).not.toContain(jpeg.toString("base64"));
  });
  it("does not inherit unrelated credentials or DevBrowser routing overrides", () => {
    const env = runtimeEnvironment("/tmp/session-one");
    expect(env.DEV_BROWSER_HOME).toBe("/tmp/session-one");
    expect(env.DEV_BROWSER_SOCKET).toBe(
      join("/tmp/session-one", "daemon.sock"),
    );
    expect(
      Object.keys(env).every((key) =>
        [
          "PATH",
          "HOME",
          "LANG",
          "LC_ALL",
          "TMPDIR",
          "XDG_RUNTIME_DIR",
          "DBUS_SESSION_BUS_ADDRESS",
          "DEV_BROWSER_HOME",
          "DEV_BROWSER_SOCKET",
        ].includes(key),
      ),
    ).toBe(true);
  });
  it("redacts connection credentials and runtime paths", async () => {
    const result = await decodeOutput(
      frames(
        {
          type: "stdout",
          data: `${endpoint} private-secret /tmp/isolated/file`,
        },
        done,
      ),
      "/tmp/isolated",
      endpoint,
      "1.0.0-test",
    );
    expect(result.text).not.toContain("private-secret");
    expect(result.text).not.toContain("/tmp/isolated");
  });
  it("redacts native path credentials alone, in paths, and in full endpoints", async () => {
    const token = "native-private-credential";
    const path = `/devtools/browser/${token}`;
    const endpoint = `ws://127.0.0.1:9999${path}`;
    const result = await decodeOutput(
      frames(
        {
          type: "stdout",
          data: `${token} ${path} ${endpoint} http://localhost:9999/health 9999`,
        },
        done,
      ),
      "/tmp/isolated",
      endpoint,
      "1.0.0-test",
    );
    expect(result.text).not.toContain(token);
    expect(result.text).not.toContain(path);
    expect(result.text).not.toContain(endpoint);
    expect(result.text).toContain("http://localhost:9999/health 9999");
  });
  it("redacts native credentials from failure diagnostics", async () => {
    const token = "failed-connection-private-token";
    const path = `/devtools/browser/${token}`;
    const endpoint = `ws://127.0.0.1:9999${path}`;
    const result = await decodeOutput(
      frames(
        {
          type: "error",
          kind: "daemon",
          name: "WebSocketError",
          message: `Failed ${endpoint}; path ${path}; credential ${token}`,
        },
        { type: "done", exitCode: 1, durationMs: 1 },
      ),
      "/tmp/isolated",
      endpoint,
      "1.0.0-test",
    );
    expect(result.exitCode).toBe(1);
    expect(result.text).toContain("WebSocketError");
    expect(result.text).not.toContain(token);
    expect(result.text).not.toContain(path);
    expect(result.text).not.toContain(endpoint);
  });
  it("rejects incomplete, malformed, and trailing frames", async () => {
    await expect(
      decodeOutput(
        frames({ type: "stdout", data: "hello" }),
        "/tmp/home",
        endpoint,
        "1.0.0-test",
      ),
    ).rejects.toThrow("completion");
    await expect(
      decodeOutput(frames(done, done), "/tmp/home", endpoint, "1.0.0-test"),
    ).rejects.toThrow("after completion");
    await expect(
      decodeOutput(
        frames({ type: "image", path: "/tmp/x", width: -1, height: 20 }, done),
        "/tmp/home",
        endpoint,
        "1.0.0-test",
      ),
    ).rejects.toThrow();
  });
  it("refuses capture-directory symlink escapes", async () => {
    const home = await mkdtemp(join(tmpdir(), "devbrowser-test-"));
    dirs.push(home);
    await mkdir(join(home, "tmp"));
    await writeFile(
      join(home, "secret.jpg"),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    );
    await symlink(join(home, "secret.jpg"), join(home, "tmp", "image.jpg"));
    await expect(
      decodeOutput(
        frames(
          {
            type: "image",
            path: join(home, "tmp", "image.jpg"),
            width: 1,
            height: 1,
          },
          done,
        ),
        home,
        endpoint,
        "1.0.0-test",
      ),
    ).rejects.toThrow("escaped");
  });
});

const describeOnPosix = process.platform === "win32" ? describe.skip : describe;

describeOnPosix("runtime session", () => {
  it("launches local Chrome without the macOS app-bundle clone that a signal stop leaves behind", async () => {
    const root = await mkdtemp(join(tmpdir(), "browser-runtime-test-"));
    dirs.push(root);
    const binary = join(root, "dev-browser");
    await writeFile(
      binary,
      `#!${process.execPath}
const fs = require("node:fs");
if (process.argv[2] === "daemon") {
  fs.writeFileSync(process.env.DEV_BROWSER_HOME + "/daemon.pid", String(process.pid));
  setInterval(() => {}, 1000);
} else {
  fs.writeSync(1, JSON.stringify({ type: "done", exitCode: 0, durationMs: 1 }) + "\\n");
}
`,
    );
    await chmod(binary, 0o755);
    const chrome = join(root, "runtime", "chrome");
    const argsFile = join(root, "chrome-args.json");
    await mkdir(join(root, "runtime"), { recursive: true });
    await writeFile(
      chrome,
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args));
const profile = args.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(profile + "/DevToolsActivePort", "9222\\n/devtools/browser/test\\n");
setInterval(() => {}, 1000);
`,
    );
    await chmod(chrome, 0o755);
    const session = await createRuntime({
      runtime: { binary, version: "1.0.0-test", source: "release" },
      dataDir: root,
      tempDir: join(root, "sessions"),
      signal: AbortSignal.timeout(10_000),
    });
    try {
      expect(JSON.parse(await readFile(argsFile, "utf8"))).toContain(
        "--disable-features=MacAppCodeSignClone",
      );
    } finally {
      await session.close();
    }
  });

  it("keeps the session open after a run passes the output limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "browser-runtime-test-"));
    dirs.push(root);
    const binary = join(root, "dev-browser");
    await writeFile(
      binary,
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "daemon") {
  fs.writeFileSync(process.env.DEV_BROWSER_HOME + "/daemon.pid", String(process.pid));
  setInterval(() => {}, 1000);
} else {
  const script = args[args.indexOf("-e") + 1];
  if (script === "flood") setInterval(() => fs.writeSync(1, "x".repeat(64000)), 5);
  else {
    fs.writeSync(1, JSON.stringify({ type: "result", value: script }) + "\\n");
    fs.writeSync(1, JSON.stringify({ type: "done", exitCode: 0, durationMs: 1 }) + "\\n");
  }
}
`,
    );
    await chmod(binary, 0o755);
    const session = await createRuntime({
      runtime: { binary, version: "1.0.0-test", source: "release" },
      dataDir: root,
      tempDir: join(root, "sessions"),
      connectionUrl: "ws://127.0.0.1:9/devtools/browser/test",
      signal: AbortSignal.timeout(10_000),
    });
    try {
      const flood = await session.run(
        "flood",
        10_000,
        AbortSignal.timeout(10_000),
      );
      expect(flood.exitCode).toBe(1);
      expect(flood.text).toContain("DevBrowser output exceeded 512 KB");
      expect(
        await session.run("after", 10_000, AbortSignal.timeout(10_000)),
      ).toEqual({ text: "after", images: [], exitCode: 0 });
    } finally {
      await session.close();
    }
  });
});
