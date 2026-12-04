/**
 * Helpers for the tests of push to publish (git.test.ts, and the package's): the machine's real
 * `git` as the client, with a home of its own so that nothing of the person's configuration
 * (hooks, credential helpers, signing) takes part, and the starter renamed as an app to push.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameCall, type Person, type Running, tempDir } from "./platform.ts";

/** The built starter in a checkout (packages/starter/dist, made by pnpm build). */
export const checkoutStarter = fileURLToPath(
  new URL("../../packages/starter/dist/starter.tgz", import.meta.url),
);

/** What a git command printed, all of it, and how it exited. */
export interface Ran {
  readonly code: number;
  readonly output: string;
}

/** git, as a person on another computer runs it: a home of its own, no prompt. */
export const gitClient = () => {
  const home = tempDir("git-home");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"],
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Ada",
    GIT_AUTHOR_EMAIL: "ada@example.com",
    GIT_COMMITTER_NAME: "Ada",
    GIT_COMMITTER_EMAIL: "ada@example.com",
    LANG: "C",
    LC_ALL: "C",
  };
  writeFileSync(join(home, ".gitconfig"), "");
  const run = (cwd: string, args: ReadonlyArray<string>) =>
    new Promise<Ran>((resolve, reject) => {
      const child = spawn("git", args, { cwd, env });
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (text: string) => (output += text));
      child.stderr.on("data", (text: string) => (output += text));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code: code ?? -1, output }));
    });
  /** Runs git and fails the test if it fails. */
  const ok = async (cwd: string, args: ReadonlyArray<string>) => {
    const ran = await run(cwd, args);
    if (ran.code !== 0)
      throw new Error(`git ${args.join(" ")} failed:\n${ran.output}`);
    return ran.output;
  };
  /** The flag that gives git the token, as the guide shows. */
  const auth = (token: string) => [
    "-c",
    `http.extraHeader=Authorization: Bearer ${token}`,
  ];
  return { run, ok, auth, env };
};

/** The starter, unpacked into a folder and renamed: `id`, its name, and its API `app.local.<id>`. */
export const starterApp = (starter: string, id: string, name: string) => {
  const dir = join(tempDir(`push-${id}`), id);
  mkdirSync(dir, { recursive: true });
  execFileSync("tar", ["-xzf", starter, "-C", dir]);
  const edit = (file: string, change: (text: string) => string) =>
    writeFileSync(
      join(dir, file),
      change(readFileSync(join(dir, file), "utf8")),
    );
  edit("app.json", (text) => JSON.stringify({ ...JSON.parse(text), id, name }));
  edit("api.json", (text) =>
    JSON.stringify({ ...JSON.parse(text), name: `app.local.${id}` }),
  );
  edit("public/app.js", (text) =>
    text.replace(`bb.api("app.local.notes")`, `bb.api("app.local.${id}")`),
  );
  return dir;
};

/** A token that acts as `person`, from the everywhere fixture's backend (it uses every API). */
export const agentToken = async (
  platform: Running,
  person: Person,
  workspace: string,
  label = "thread th_git",
) => {
  const asked = await frameCall(
    platform.url,
    await person.frameToken("everywhere"),
    `/api/w/${workspace}/test.bb.everywhere/token`,
    { label },
  );
  if (asked.status !== 200) throw new Error(JSON.stringify(asked.body));
  return asked.body.token as string;
};

/** A call with a token, as an agent makes it. */
export const withToken = async (
  platform: Running,
  token: string,
  path: string,
  body: unknown = {},
) => {
  const response = await fetch(platform.url + path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};
