/**
 * What a thread's command is given to reach its bb box (src/box.ts), without a platform: git's
 * configuration from the environment sends the token to the box's repositories and nowhere else,
 * with the machine's real `git` against small servers that write down what they were sent; and
 * a token is given again only while more than half its life is left.
 */
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { layEnv } from "@bb-box/agents-builtin-plugins/credentials/env.ts";
import { boxEnv, boxSkills, stillGiven } from "../src/box.ts";

/** A server that answers every request 404 and keeps what each was sent. */
const listening = async () => {
  const seen: { path: string; authorization?: string; other?: string }[] = [];
  const server: Server = createServer((request, response) => {
    seen.push({
      path: request.url ?? "",
      ...(request.headers.authorization === undefined
        ? {}
        : { authorization: request.headers.authorization }),
      ...(request.headers["x-other"] === undefined
        ? {}
        : { other: String(request.headers["x-other"]) }),
    });
    response.writeHead(404).end("Nothing here.\n");
  });
  // Every address of the machine, so that `localhost` reaches it however it resolves.
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  return { server, seen, port };
};

let home: string;
let box: Awaited<ReturnType<typeof listening>>;
let other: Awaited<ReturnType<typeof listening>>;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "box-env-"));
  box = await listening();
  other = await listening();
});
afterAll(() => {
  box.server.close();
  other.server.close();
  rmSync(home, { recursive: true, force: true });
});

/** `git ls-remote <url>` with this environment over a plain one; it fails, as nothing is there. */
const lsRemote = (url: string, env: Record<string, string>) =>
  new Promise<void>((resolve) => {
    execFile(
      "git",
      ["ls-remote", url],
      {
        env: {
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          HOME: home,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          ...env,
        },
        timeout: 20_000,
      },
      () => resolve(),
    );
  });

const TOKEN = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJtZW1fYWRhIn0.c2lnbmVk";

describe("git, given what a thread's command is given", () => {
  it("sends the token to the box's repositories, and not to another host, port or path", async () => {
    const url = `http://127.0.0.1:${box.port}`;
    const env = boxEnv({ url, workspace: "ws_1", token: TOKEN });
    await lsRemote(`${url}/git/jot.git`, env);
    // The same server under another name, another server, and the box outside `/git/`.
    await lsRemote(`http://localhost:${box.port}/git/jot.git`, env);
    await lsRemote(`http://127.0.0.1:${other.port}/git/jot.git`, env);
    await lsRemote(`${url}/elsewhere/jot.git`, env);
    const refs = "/info/refs?service=git-upload-pack";
    expect(box.seen).toEqual([
      { path: `/git/jot.git${refs}`, authorization: `Bearer ${TOKEN}` },
      { path: `/git/jot.git${refs}` },
      { path: `/elsewhere/jot.git${refs}` },
    ]);
    expect(other.seen).toEqual([{ path: `/git/jot.git${refs}` }]);
  });

  it("keeps git's configuration a command already has, and adds to it", async () => {
    // The command's own header for every address, and the box's after it: git sends both to
    // the box, and only the command's own elsewhere.
    box.seen.length = 0;
    other.seen.length = 0;
    const url = `http://127.0.0.1:${box.port}`;
    const own = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.extraHeader",
      GIT_CONFIG_VALUE_0: "X-Other: kept",
    };
    const env = layEnv(boxEnv({ url, workspace: "ws_1", token: TOKEN }), own);
    await lsRemote(`${url}/git/jot.git`, env);
    await lsRemote(`http://127.0.0.1:${other.port}/git/jot.git`, env);
    expect(box.seen).toEqual([
      expect.objectContaining({
        authorization: `Bearer ${TOKEN}`,
        other: "kept",
      }),
    ]);
    expect(other.seen).toEqual([
      { path: "/git/jot.git/info/refs?service=git-upload-pack", other: "kept" },
    ]);
  });

  it("without a token, has nothing of git's and no token", () => {
    expect(boxEnv({ url: "http://box", workspace: "ws_1" })).toEqual({
      BB_BOX_URL: "http://box",
      BB_BOX_WORKSPACE: "ws_1",
    });
  });
});

describe("a thread's token", () => {
  it("is given again while more than half its hour is left, then a new one is asked for", () => {
    const held = { token: "t", issuedAt: 1000, expiresAt: 1000 + 3600 };
    expect(stillGiven(held, 1000)).toBe(true);
    expect(stillGiven(held, 1000 + 1799)).toBe(true);
    expect(stillGiven(held, 1000 + 1800)).toBe(false);
    expect(stillGiven(held, 1000 + 3600)).toBe(false);
  });
});

describe("the skill bb-box", () => {
  it("names the three variables, the list, the guide, and never asks the person for a token", () => {
    const [skill] = boxSkills;
    expect(skill!.name).toBe("bb-box");
    const text = skill!.contents["SKILL.md"]!;
    for (const words of [
      "BB_BOX_URL",
      "BB_BOX_WORKSPACE",
      "BB_BOX_TOKEN",
      '"$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE/apis"',
      '"$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE/raw/box/guide.md"',
      "Do not ask them for a token",
    ])
      expect(text).toContain(words);
    expect(skill!.description).toMatch(/this box/);
  });
});
