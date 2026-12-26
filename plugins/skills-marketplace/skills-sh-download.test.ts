import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin-sdk/process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@get-bb/plugin-sdk/process")>()),
  experimental_spawnHostProcess: spawnMock,
}));

import { createRegistry } from "./registry.js";

function stubCli() {
  const child = Object.assign(new EventEmitter(), {
    kill: vi.fn(() => child.emit("close", null)),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  spawnMock.mockReturnValue(child);
  return child;
}

function download(registrySkillId: string, signal: AbortSignal) {
  return createRegistry({ log: { warn: () => {} }, signal }).download({
    registrySkillId,
    directory: "/tmp/download",
  });
}

const { signal } = new AbortController();

afterEach(() => {
  spawnMock.mockReset();
  vi.unstubAllEnvs();
});

describe("downloading from skills.sh", () => {
  it("runs the skills CLI through the bundled npx instead of PATH", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    vi.stubEnv("SECRET_TOKEN", "secret");
    const cli = stubCli();
    const result = download(
      "github.com/vercel-labs/skills/find-skills",
      signal,
    );
    cli.emit("close", 0);

    await expect(result).resolves.toEqual({
      directory: join("/tmp/download", ".agents", "skills", "find-skills"),
    });
    const [command, args, options] = spawnMock.mock.calls[0] as [
      string,
      string[],
      { cwd: string; env: NodeJS.ProcessEnv },
    ];
    expect(command).toBe(process.execPath);
    expect(args[0]).toMatch(/npx-cli\.js$/u);
    expect(existsSync(args[0]!)).toBe(true);
    expect(args).toContain("vercel-labs/skills");
    expect(options.cwd).toBe("/tmp/download");
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(options.env.SECRET_TOKEN).toBeUndefined();
  });

  it("reports what the CLI said when it fails", async () => {
    const cli = stubCli();
    const result = download("owner/repo/find-skills", signal);
    cli.stderr.emit("data", "No such skill\n");
    cli.emit("close", 1);
    await expect(result).rejects.toMatchObject({
      status: 502,
      code: "registry_install_failed",
      body: { message: "No such skill" },
    });
  });

  it("stops the CLI when the plugin stops", async () => {
    const cli = stubCli();
    const lifetime = new AbortController();
    const result = download("owner/repo/find-skills", lifetime.signal);
    lifetime.abort();
    await expect(result).rejects.toMatchObject({ status: 502 });
    expect(cli.kill).toHaveBeenCalledOnce();
  });

  it.each(["github.com/../find-skills", "github.com/-x/find-skills"])(
    "rejects %s before starting the CLI",
    async (id) => {
      await expect(download(id, signal)).rejects.toMatchObject({ status: 400 });
      expect(spawnMock).not.toHaveBeenCalled();
    },
  );
});
