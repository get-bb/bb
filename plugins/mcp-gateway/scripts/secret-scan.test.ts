import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanForSecrets } from "./secret-scan.js";

const SECRET = "bbgw_s_test-secret-0123456789";
const OTHER = "sk-other/secret+value=";
const SCRIPT = fileURLToPath(new URL("./secret-scan.ts", import.meta.url));

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "secret-scan-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(path: string, content: string | Buffer): Promise<string> {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, content);
  return file;
}

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

describe("scanForSecrets", () => {
  it("finds a secret raw and encoded, with file and offset, and nothing in clean files", async () => {
    const log = await put(
      "data/logs/server.log",
      "line one\nAuthorization: Bearer " + SECRET + "\n",
    );
    const transcript = await put(
      "data/threads/t.jsonl",
      JSON.stringify({ header: Buffer.from(SECRET).toString("base64") }),
    );
    const config = await put(
      "home/.claude.json",
      JSON.stringify({ url: "http://x/?k=" + encodeURIComponent(OTHER) }),
    );
    await put("data/clean.txt", "nothing to see");
    const result = await scanForSecrets({
      secrets: [SECRET, OTHER],
      paths: [join(root, "data"), join(root, "home")],
    });
    expect(result.files).toBe(4);
    expect(result.hits).toEqual(
      expect.arrayContaining([
        { file: log, offset: 31, secret: 1, form: "raw" },
        expect.objectContaining({
          file: transcript,
          secret: 1,
          form: "base64",
        }),
        expect.objectContaining({ file: config, secret: 2, form: "url" }),
      ]),
    );
    expect(result.hits).toHaveLength(3);
  });

  it("finds a secret that spans two reads", async () => {
    const file = await put(
      "big.bin",
      Buffer.concat([
        Buffer.alloc(13, 0),
        Buffer.from(SECRET),
        Buffer.alloc(5, 0),
      ]),
    );
    const result = await scanForSecrets({
      secrets: [SECRET],
      paths: [file],
      chunkSize: 16,
    });
    expect(result.hits).toEqual([{ file, offset: 13, secret: 1, form: "raw" }]);
  });

  it("does not follow symbolic links and refuses secrets short enough to match by chance", async () => {
    const outside = await mkdtemp(join(tmpdir(), "secret-scan-outside-"));
    try {
      await writeFile(join(outside, "leak.txt"), SECRET);
      await symlink(outside, join(root, "link"));
      const result = await scanForSecrets({ secrets: [SECRET], paths: [root] });
      expect(result.hits).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
    await expect(
      scanForSecrets({ secrets: ["short"], paths: [root] }),
    ).rejects.toThrow("secret #1 is shorter than 8 characters");
  });
});

describe("the command", () => {
  it("exits 1 on a hit and prints where, never the secret", async () => {
    await put("data/db.sqlite", "xx" + SECRET + "xx");
    await put(
      "home/.codex/config.toml",
      "[mcp_servers.bb]\nurl = 'http://127.0.0.1'\n",
    );
    const secrets = await put("secrets.txt", SECRET + "\n");
    const found = run([
      "--secrets-file",
      secrets,
      "--data-dir",
      join(root, "data"),
      "--home",
      join(root, "home"),
    ]);
    expect(found.status).toBe(1);
    expect(found.stdout).toContain(
      "HIT " + join(root, "data/db.sqlite") + " offset 2 (secret #1, raw)",
    );
    expect(found.stdout + found.stderr).not.toContain(SECRET);
    const clean = run(
      ["--secret-env", "SCAN_ME", "--home", join(root, "home")],
      { SCAN_ME: SECRET },
    );
    expect(clean.status).toBe(0);
    expect(clean.stdout).toContain("clean: 1 secret(s) in 1 file(s)");
  });

  it("exits 2 without secrets or without anything to scan", () => {
    expect(run(["--data-dir", root]).status).toBe(2);
    expect(run(["--secret-env", "SCAN_ME"], { SCAN_ME: SECRET }).status).toBe(
      2,
    );
  });
});
