import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CredentialItem, homePath } from "../credentials/contract.ts";
import { newSalt, open, seal, storeKey } from "../credentials/crypto.ts";
import { fileSecrets, masker, streamMasker } from "../credentials/mask.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";
import { ownComputer } from "./stand-in-computer.ts";

describe("how a stored value is kept", () => {
  it("opens what it sealed, with the same key and what it was bound to", async () => {
    const key = await storeKey("the deployment's secret", newSalt());
    const sealed = await seal(key, "npm_a1b2c3d4e5", "c1\nenv\nNPM_TOKEN");
    expect(JSON.stringify(sealed)).not.toContain("npm_a1b2c3d4e5");
    expect(await open(key, sealed, "c1\nenv\nNPM_TOKEN")).toBe(
      "npm_a1b2c3d4e5",
    );
  });

  it("does not open under another secret, another store's salt, or another item's name", async () => {
    const salt = newSalt();
    const key = await storeKey("the deployment's secret", salt);
    const sealed = await seal(key, "npm_a1b2c3d4e5", "c1\nenv\nNPM_TOKEN");
    await expect(
      open(
        await storeKey("another secret", salt),
        sealed,
        "c1\nenv\nNPM_TOKEN",
      ),
    ).rejects.toThrow();
    await expect(
      open(
        await storeKey("the deployment's secret", newSalt()),
        sealed,
        "c1\nenv\nNPM_TOKEN",
      ),
    ).rejects.toThrow();
    await expect(open(key, sealed, "c2\nenv\nOTHER")).rejects.toThrow();
  });

  it("seals the same value differently each time it is written", async () => {
    const key = await storeKey("the deployment's secret", newSalt());
    const first = await seal(key, "the same value", "c1");
    const second = await seal(key, "the same value", "c1");
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });
});

describe("masking", () => {
  const mask = masker([
    { name: "NPM_TOKEN", value: "npm_a1b2c3d4e5" },
    { name: "SHORT", value: "abc" },
    ...fileSecrets(
      "~/.env.deploy",
      'CF_TOKEN="cf-0123456789"\n# a comment\nREGION=eu\n',
    ),
  ]);

  it("replaces a value by a marker naming it, and leaves short values alone", () => {
    expect(mask("token is npm_a1b2c3d4e5, twice npm_a1b2c3d4e5")).toBe(
      "token is ‹NPM_TOKEN›, twice ‹NPM_TOKEN›",
    );
    expect(mask("abc eu")).toBe("abc eu");
  });

  it("masks a file read whole, and the values of its dotenv lines", () => {
    expect(mask('CF_TOKEN="cf-0123456789"\n# a comment\nREGION=eu\n')).toBe(
      "‹~/.env.deploy›\n",
    );
    expect(mask("deploying with cf-0123456789")).toBe(
      "deploying with ‹~/.env.deploy:CF_TOKEN›",
    );
    expect(mask("# a comment")).toBe("# a comment");
  });

  it("catches a value split across two chunks of a stream", () => {
    const stream = streamMasker(mask);
    const shown = [
      stream.push("first npm_a1b"),
      stream.push("2c3d4e5 then"),
      stream.push(" more"),
    ];
    const all = shown.join("") + stream.flush();
    expect(all).toBe("first ‹NPM_TOKEN› then more");
    // Nothing that was let go before the end held a piece of it.
    for (const piece of shown) expect(piece).not.toContain("npm_a");
  });

  it("holds nothing back of a stream whose end could not be the start of a value", () => {
    const stream = streamMasker(mask);
    expect(stream.push("building...\n")).toBe("building...\n");
    // Only what reads as the beginning of one waits for the next piece.
    expect(stream.push("done np")).toBe("done ");
    expect(stream.push("x")).toBe("npx");
    expect(stream.flush()).toBe("");
  });

  it("lets a stream through a character at a time without ever showing the value", () => {
    const stream = streamMasker(mask);
    let all = "";
    for (const char of "x npm_a1b2c3d4e5 y") all += stream.push(char);
    expect(all + stream.flush()).toBe("x ‹NPM_TOKEN› y");
  });
});

describe("a file item's path", () => {
  it("is under the home directory, and never the daemon's own folder", () => {
    expect(homePath("~/.npmrc")).toBe("~/.npmrc");
    expect(homePath("~/.config/gh/hosts.yml")).toBe("~/.config/gh/hosts.yml");
    for (const refused of [
      "/etc/passwd",
      ".npmrc",
      "~/../x",
      "~/a/../../x",
      "~/.agents/token",
      "~/.bb-box/daemon/bb.example.com-443/daemon.json",
      "~/",
    ]) {
      expect(homePath(refused)).toBeNull();
    }
  });
});

const NPM = "npm_Zx81kQ0aPq77";
const ASKED = "cf-token-5fGh2JkL9";
const TEAM_KEY = "team-key-Qw3rTy7Ui";
const NPMRC = "//registry.npmjs.org/:_authToken=file-token-8sD4fG6h\n";

describe("stored credentials on a sandbox", () => {
  let bb: Bb;
  const closing: (() => void)[] = [];
  beforeAll(async () => {
    bb = await deployment({
      AGENTS_SANDBOX: "stand-in",
      AGENTS_CREDENTIALS_FRESH_MS: "0",
    });
    await bb.person("maya");
  });
  afterAll(async () => {
    for (const close of closing) close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await bb.close();
  });

  const set = (user: string, body: object) =>
    bb.request(user, "PUT", "/api/v1/credentials", body);
  const stored = async (user: string, body: object) =>
    ((await (await set(user, body)).json()) as { item: CredentialItem }).item;
  const state = (threadId: string, user = "sawyer") =>
    bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`);
  const bash = (
    threadId: string,
    command: string,
    user = "sawyer",
    machine?: string,
  ) =>
    callTool(
      bb,
      threadId,
      "bash",
      { command, ...(machine ? { machine } : {}) },
      user,
    );
  /** The directory a thread's commands start in on its sandbox: the machine's home. */
  const homeOf = async (threadId: string, user = "sawyer") =>
    String((await bash(threadId, "pwd", user)).call.output)
      .trim()
      .split("\n")[0]!;

  it("never gives a value back from any door", async () => {
    const put = await set("sawyer", {
      scope: "personal",
      kind: "env",
      name: "NPM_TOKEN",
      value: NPM,
      inject: "always",
      label: "npm, publishing",
    });
    expect(put.status).toBe(200);
    const putText = await put.text();
    expect(putText).not.toContain(NPM);
    const { item } = JSON.parse(putText) as { item: CredentialItem };
    expect(item).toMatchObject({
      kind: "env",
      name: "NPM_TOKEN",
      inject: "always",
    });

    const file = await set("sawyer", {
      scope: "personal",
      kind: "file",
      path: "~/.npmrc",
      content: NPMRC,
      inject: "always",
    });
    const fileText = await file.text();
    expect(fileText).not.toContain("file-token");
    const fileItem = (JSON.parse(fileText) as { item: CredentialItem }).item;
    expect(fileItem).toMatchObject({
      kind: "file",
      path: "~/.npmrc",
      mode: 0o600,
    });

    const doors = [
      await bb.request("sawyer", "GET", "/api/v1/credentials?scope=personal"),
      await bb.request(
        "sawyer",
        "POST",
        `/api/v1/credentials/${item.id}/inject`,
        {
          scope: "personal",
          inject: "ask",
        },
      ),
      await bb.request(
        "sawyer",
        "POST",
        `/api/v1/credentials/${item.id}/inject`,
        {
          scope: "personal",
          inject: "always",
        },
      ),
      // The door every operation has, and the one the server keeps to itself.
      await bb.request("sawyer", "POST", "/api/v1/ops/credentials.list", {
        scope: "personal",
      }),
      await bb.request("sawyer", "POST", "/api/v1/ops/credentials.sealed", {}),
      await bb.request("sawyer", "GET", "/api/v1/audit?scope=personal"),
    ];
    for (const door of doors) {
      const text = await door.text();
      expect(text).not.toContain(NPM);
      expect(text).not.toContain("file-token");
    }
    for (const door of [doors[0]!, doors[3]!, doors[5]!])
      expect(door.status).toBe(200);
    // What is kept for the server's own use is not handed out, sealed or not.
    expect(doors[4]!.status).toBeGreaterThanOrEqual(400);

    // Nobody else reads or changes a person's own.
    const mayas = await bb.api<{ items: CredentialItem[] }>(
      "maya",
      "GET",
      "/api/v1/credentials?scope=personal",
    );
    expect(mayas.items).toEqual([]);
    const refused = await bb.request(
      "maya",
      "DELETE",
      `/api/v1/credentials/${item.id}?scope=personal`,
    );
    expect(refused.status).toBe(404);
    // What cannot be a name or a place is refused without being said back.
    expect(
      (
        await set("sawyer", {
          scope: "personal",
          kind: "env",
          name: "1BAD",
          value: "x",
          inject: "always",
        })
      ).status,
    ).toBe(400);
    const outside = await set("sawyer", {
      scope: "personal",
      kind: "file",
      path: "/etc/secret-place",
      content: "secret-content-123",
      inject: "always",
    });
    expect(outside.status).toBe(400);
    expect(await outside.text()).not.toContain("secret-content-123");

    // The server keeps the same: what a machine everyone shares is given, as the next tests use.
    for (const item of [
      { kind: "env", name: "NPM_TOKEN", value: NPM },
      { kind: "file", path: "~/.npmrc", content: NPMRC },
    ]) {
      expect(
        (await set("sawyer", { scope: "workspace", inject: "always", ...item }))
          .status,
      ).toBe(200);
    }
  });

  it("puts an env item in each command's environment, and masks it where it is printed", async () => {
    const thread = await newThread(bb);
    const counted = await bash(thread.id, 'printf %s "$NPM_TOKEN" | wc -c');
    expect(counted.call.status).toBe("done");
    expect(String(counted.call.output).trim()).toContain(String(NPM.length));

    const printed = await bash(thread.id, 'echo "token=$NPM_TOKEN"');
    expect(printed.call.output).toContain("token=‹NPM_TOKEN›");
    // Not in the result, not anywhere in what the thread shows, and not on the disk.
    expect(JSON.stringify(printed.state)).not.toContain(NPM);
    const home = await homeOf(thread.id);
    // The pattern is written so that the command's own text, which a job keeps, is no match.
    const grepped = await bash(
      thread.id,
      `grep -rl "${NPM.slice(0, 4)}[${NPM[4]}]${NPM.slice(5, 10)}" . ; echo searched`,
    );
    expect(String(grepped.call.output).trim()).toBe("searched");
    expect(home.startsWith("/")).toBe(true);

    // A command left running has it too, and what it prints is masked as well.
    const left = await callTool(bb, thread.id, "bash", {
      command: 'echo "bg=$NPM_TOKEN"; sleep 30',
      run_in_background: true,
    });
    expect(left.call.output).toContain("bg=‹NPM_TOKEN›");
    expect(JSON.stringify(left.state)).not.toContain(NPM);
    // A person reading its output along sees the name too: this is no tool's result, so it
    // is what the machine gave back that was masked.
    const jobs = await bb.api<{ jobs: { id: string }[] }>(
      "sawyer",
      "GET",
      `/api/v1/commands/${thread.id}`,
    );
    const id = jobs.jobs.at(-1)!.id;
    let log = "";
    for (let tries = 0; tries < 50 && !log.includes("bg="); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      log = JSON.stringify(
        await bb.api(
          "sawyer",
          "GET",
          `/api/v1/commands/${thread.id}/${id}/output?from=0`,
        ),
      );
    }
    expect(log).toContain("bg=‹NPM_TOKEN›");
    expect(log).not.toContain(NPM);
    await bb.api("sawyer", "POST", `/api/v1/commands/${thread.id}/${id}/stop`);

    // The agent is told the names and how they arrive, and nothing of the values.
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "/prompt credentials",
      requestId: "credentials-prompt",
    });
    const told = JSON.stringify(
      (await bb.follow("sawyer", thread.id, settled)).messages.at(-1),
    );
    expect(told).toContain(
      "On such a machine, in the environment of every command: NPM_TOKEN.",
    );
    expect(told).toContain(
      "On such a machine, files written to its home directory: ~/.npmrc.",
    );
    expect(told.toLowerCase()).not.toContain("sandbox");
    expect(told).not.toContain(NPM);
    expect(told).not.toContain("file-token");

    // Each use is in the audit log, by name.
    let audit = "";
    for (
      let tries = 0;
      tries < 50 && !audit.includes("credentials.used");
      tries++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      audit = JSON.stringify(await bb.api("sawyer", "GET", "/api/v1/audit"));
    }
    expect(audit).toContain("credentials.used");
    expect(audit).toContain("NPM_TOKEN");
    expect(audit).toContain("credentials.set");
    expect(audit).not.toContain(NPM);
    expect(audit).not.toContain("file-token");
  });

  it("writes a file item with its mode before the first command, and again when it changes", async () => {
    const thread = await newThread(bb);
    const home = await homeOf(thread.id);
    const file = join(home, ".npmrc");
    expect(readFileSync(file, "utf8")).toBe(NPMRC);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // Read by the agent, it is its name and not its content.
    const read = await callTool(bb, thread.id, "read", { path: ".npmrc" });
    expect(read.call.output).toContain("‹~/.npmrc");
    expect(JSON.stringify(read.state)).not.toContain("file-token-8sD4fG6h");
    // Read by its creator's Files panel, the same: a stored file, and a stored value in another.
    const panel = (path: string) =>
      bb.op<{ text: string | null }>("sawyer", "machines.readFile", {
        threadId: thread.id,
        path,
      });
    expect((await panel(file)).text).toContain("‹~/.npmrc");
    expect((await panel(file)).text).not.toContain("file-token-8sD4fG6h");
    writeFileSync(join(home, "notes.txt"), `the token is ${NPM}\n`);
    expect((await panel(join(home, "notes.txt"))).text).toBe(
      "the token is ‹NPM_TOKEN›\n",
    );

    const changed = "//registry.npmjs.org/:_authToken=file-token-NEW-1a2b3c\n";
    await stored("sawyer", {
      scope: "workspace",
      kind: "file",
      path: "~/.npmrc",
      content: changed,
      mode: 0o640,
      inject: "always",
    });
    await bash(thread.id, "true");
    expect(readFileSync(file, "utf8")).toBe(changed);
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it("asks the owner once about an item that asks first, and goes by the answer for the thread", async () => {
    // On a machine everyone shares it is the server's item that is asked about; a person's own
    // is never put there, so never asked about there.
    const shared = await stored("sawyer", {
      scope: "workspace",
      kind: "env",
      name: "CF_TOKEN",
      value: ASKED,
      inject: "ask",
    });
    const item = await stored("sawyer", {
      scope: "personal",
      kind: "env",
      name: "CF_TOKEN",
      value: ASKED,
      inject: "ask",
    });
    const thread = await newThread(bb, "sawyer", { private: false });
    const held = await bash(thread.id, 'printf %s "$CF_TOKEN" | wc -c');
    expect(held.call.status).toBe("error");
    expect(held.call.output).toContain("CF_TOKEN");
    expect(held.state.requests).toHaveLength(1);
    const request = held.state.requests[0]!;
    expect(request).toMatchObject({
      plugin: "credentials",
      title: "Use these stored credentials in this thread?",
      answer: "credentials.answer",
    });
    expect(request.data).toMatchObject({
      items: [{ id: shared.id, name: "CF_TOKEN", scope: "workspace" }],
    });
    // Asking again adds no second request.
    const again = await bash(thread.id, "echo again");
    expect(again.state.requests).toHaveLength(1);

    // Somebody the owner invited may write in the thread, and may not hand out its owner's.
    const answer = (
      user: string,
      threadId: string,
      requestId: string,
      body: object,
    ) =>
      bb.request(
        user,
        "POST",
        `/api/v1/credentials/${threadId}/requests/${requestId}`,
        body,
      );
    expect(
      (await answer("maya", thread.id, request.id, { action: "all" })).status,
    ).toBe(403);
    expect((await state(thread.id)).requests).toHaveLength(1);

    expect(
      (await answer("sawyer", thread.id, request.id, { action: "none" }))
        .status,
    ).toBe(200);
    const declined = await bash(thread.id, 'printf %s "$CF_TOKEN" | wc -c');
    expect(declined.call.status).toBe("done");
    expect(String(declined.call.output).trim()).toBe("0");
    // The answer holds: nobody is asked again in this thread.
    expect(declined.state.requests).toEqual([]);
    expect(
      (await answer("sawyer", thread.id, request.id, { action: "all" })).status,
    ).toBe(409);

    // In another thread the owner allows it, by its id, and there it is.
    const other = await newThread(bb);
    const waiting = await bash(other.id, "echo first");
    expect(waiting.call.status).toBe("error");
    const asked = waiting.state.requests[0]!;
    expect(
      (await answer("sawyer", other.id, asked.id, { allow: [shared.id] }))
        .status,
    ).toBe(200);
    const allowed = await bash(
      other.id,
      'printf %s "$CF_TOKEN" | wc -c; echo "cf=$CF_TOKEN npm=${NPM_TOKEN:+set}"',
    );
    expect(String(allowed.call.output).trim().split("\n")[0]!.trim()).toBe(
      String(ASKED.length),
    );
    // What is always used was there without being asked about.
    expect(allowed.call.output).toContain("cf=‹CF_TOKEN› npm=set");
    expect(allowed.state.requests).toEqual([]);
    expect(JSON.stringify(allowed.state)).not.toContain(ASKED);
    // Neither the door that takes an answer nor the one that removes an item says a value.
    const third = await newThread(bb);
    const pending = (await bash(third.id, "echo third")).state.requests[0]!;
    const answered = await answer("sawyer", third.id, pending.id, {
      action: "all",
    });
    expect(answered.status).toBe(200);
    expect(await answered.text()).not.toContain(ASKED);
    const removed = await bb.request(
      "sawyer",
      "DELETE",
      `/api/v1/credentials/${shared.id}?scope=workspace`,
    );
    expect(removed.status).toBe(200);
    expect(await removed.text()).not.toContain(ASKED);
    await bb.api(
      "sawyer",
      "DELETE",
      `/api/v1/credentials/${item.id}?scope=personal`,
    );
    // Once it is out of the store it is on no sandbox, whatever was answered.
    const gone = await bash(third.id, 'echo "cf=${CF_TOKEN:-none}"');
    expect(gone.call.output).toContain("cf=none");
  });

  it("puts nothing on a person's own computer, whatever the item says", async () => {
    const desk = await ownComputer(bb, "desk");
    closing.push(desk.close);
    const thread = await newThread(bb);
    const there = await bash(
      thread.id,
      'echo "npm=${NPM_TOKEN:-none}"; ls -a',
      "sawyer",
      "desk",
    );
    expect(there.call.status).toBe("done");
    expect(there.call.output).toContain("npm=none");
    expect(there.call.output).not.toContain(".npmrc");
    expect(() => statSync(join(desk.home, ".npmrc"))).toThrow();
  });

  it("gives the server's items to every member's thread, and a person's own to no machine everyone shares", async () => {
    // The owner keeps them; a member reads what is there and changes nothing.
    const refused = await set("maya", {
      scope: "workspace",
      kind: "env",
      name: "TEAM_KEY",
      value: TEAM_KEY,
      inject: "always",
    });
    expect(refused.status).toBe(403);
    const kept = await set("sawyer", {
      scope: "workspace",
      kind: "env",
      name: "TEAM_KEY",
      value: TEAM_KEY,
      inject: "always",
    });
    expect(kept.status).toBe(200);
    const seen = await bb.request(
      "maya",
      "GET",
      "/api/v1/credentials?scope=workspace",
    );
    const seenText = await seen.text();
    expect(seenText).toContain("TEAM_KEY");
    expect(seenText).not.toContain(TEAM_KEY);

    // Sawyer's own GH_PAT is kept for him alone.
    await set("sawyer", {
      scope: "personal",
      kind: "env",
      name: "GH_PAT",
      value: "ghp-own-value-0042",
      inject: "always",
    });

    const mayas = await newThread(bb, "maya");
    const ran = await bash(
      mayas.id,
      'printf %s "$TEAM_KEY" | wc -c; echo "team=$TEAM_KEY pat=${GH_PAT:-none}"',
      "maya",
    );
    expect(ran.call.status).toBe("done");
    expect(String(ran.call.output).trim().split("\n")[0]!.trim()).toBe(
      String(TEAM_KEY.length),
    );
    expect(ran.call.output).toContain("team=‹TEAM_KEY› pat=none");
    expect(JSON.stringify(ran.state)).not.toContain(TEAM_KEY);

    // The machine here is the server's, with every member's threads on it: what a person
    // stored for themselves is not put there, in their own threads either.
    const sawyers = await newThread(bb, "sawyer");
    const mine = await bash(
      sawyers.id,
      'echo "team=$TEAM_KEY pat=${GH_PAT:-none}"',
    );
    expect(mine.call.output).toContain("team=‹TEAM_KEY› pat=none");
  });

  it("keeps what the owner types into the agent's form, unless they say not to", async () => {
    const thread = await newThread(bb);
    const asked = await callTool(bb, thread.id, "request_secret", {
      secrets: [{ name: "KEPT_KEY" }, { name: "LOOSE_KEY" }],
    });
    const request = asked.state.requests[0]!;
    expect(request.data).toMatchObject({ keep: true });
    const given = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/secrets/${thread.id}/requests/${request.id}`,
      {
        values: { KEPT_KEY: "kept-value-0001", LOOSE_KEY: "loose-value-0002" },
      },
    );
    expect(given.status).toBe(200);
    const list = async () =>
      (
        await bb.api<{ items: CredentialItem[] }>(
          "sawyer",
          "GET",
          "/api/v1/credentials?scope=personal",
        )
      ).items.map((item) => item.name);
    expect(await list()).toEqual(
      expect.arrayContaining(["KEPT_KEY", "LOOSE_KEY"]),
    );
    // Kept for the person, it is not put on a machine everyone shares, in another thread of
    // theirs either.
    const next = await newThread(bb);
    const ran = await bash(next.id, 'echo "kept=${KEPT_KEY:-none}"');
    expect(ran.call.output).toContain("kept=none");

    const second = await callTool(bb, thread.id, "request_secret", {
      secrets: [{ name: "ONCE_KEY" }],
    });
    const off = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/secrets/${thread.id}/requests/${second.state.requests[0]!.id}`,
      { values: { ONCE_KEY: "once-value-0003" }, keep: false },
    );
    expect(off.status).toBe(200);
    expect(await list()).not.toContain("ONCE_KEY");
  });
});
