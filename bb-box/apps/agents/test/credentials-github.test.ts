/**
 * Stored credentials and GitHub, through a real platform (bb box's slice 5). Ada is the owner,
 * Bea a member. A person's own credentials and their GitHub connection are theirs alone, and a
 * thread acts as its creator: Bea reads Ada's shared thread and is refused anything that would
 * make it act; in her own thread her things are used, never Ada's. The server's credentials are
 * everyone's, and only the owner changes them.
 *
 * Commands run on computers in Machines: Ada's threads on the server's computer (hers, shared
 * with Bea), Bea's on a computer of her own. Each is a person's own computer, with its own
 * logins, so no stored item and no GitHub token is given to a command there. GitHub is the
 * stand-in of Agents' own tests (`fake-github.ts`).
 */
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fakeGithub } from "../../../agents/plugins/test/fake-github.ts";
import {
  cleanUp,
  type Person,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  online,
  startDaemon,
  stopDaemons,
  Via,
} from "../../machines/test/helpers.ts";
import { serversComputer, withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled, toolsOf } from "./helpers.ts";

const ADA_GH = "ghp_ada000000000000000000";
const BEA_GH = "ghp_bea000000000000000000";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;
let gh: Awaited<ReturnType<typeof fakeGithub>>;

beforeAll(async () => {
  gh = await fakeGithub();
  gh.user(ADA_GH, "ada-gh", 1, { name: "Ada Gh", email: "ada@example.com" });
  gh.user(BEA_GH, "bea-gh", 2, { name: "Bea Gh", email: "bea@example.com" });
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(
    // Ada's and Bea's commands run on the server's computer, shared with Bea.
    withComputer({
      ...echoEnv,
      AGENTS_GITHUB_API_URL: gh.url,
      AGENTS_GITHUB_WEB_URL: gh.url,
      // A connection and the stored items are read again at once, so that a test sees what it
      // just changed.
      AGENTS_GITHUB_FRESH_MS: "1",
      AGENTS_CREDENTIALS_FRESH_MS: "1",
    }),
  ));
  await platform.waitFor(/\[agents\] ready/);
  await serversComputer(platform, people.ada, ws, true);
  // Bea's own computer, where her own threads work.
  const viaBea = new Via(platform, people.bea, ws);
  const enrolled = await viaBea.ok("enroll", {
    name: "bea-laptop",
    requestId: "bea-laptop",
  });
  startDaemon(enrolled.server, enrolled.token);
  await online(viaBea, (one) => one.id === enrolled.machine.id);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await stopDaemons();
  await cleanUp();
  await gh?.close();
});

/** A thread of a person's, answered. */
async function thread(client: Client) {
  const made = (await client.ok("threads.create", {
    text: "first words",
    requestId: requestId(),
  })) as { id: string };
  await (await client.follow(made.id)).until(settled);
  return made.id;
}

/** Have `client` ask the agent to run `command` in `threadId`, and answer what it printed. */
async function run(
  client: Client,
  threadId: string,
  command: string,
): Promise<string> {
  const view = await client.follow(threadId);
  const before = toolsOf(view.state!).length;
  await client.ok("threads.send", {
    threadId,
    text: `/tool bash ${JSON.stringify({ command })}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > before,
  );
  return String(toolsOf(state).at(-1)!.output ?? "");
}

/** What a reader of someone else's thread is told when she tries to make it act. */
const ONLY_ADA = "Only Ada, who created this thread, can write in it.";
/** Bea's attempt to send in Ada's thread, refused in words. */
const beaSends = async (threadId: string, text: string) => {
  const { status, body } = await bea.call("threads.send", {
    threadId,
    text,
    requestId: requestId(),
  });
  expect(status).toBe(422);
  expect(body.error.message).toBe(ONLY_ADA);
};

const refusal = async (client: Client, op: string, input: unknown) => {
  const { status, body } = await client.call(op, input);
  expect(status).toBe(422);
  return body.error as { name: string; message: string };
};

describe("stored credentials", () => {
  test("each changes only what is theirs to, and a command on a person's own computer is given none", async () => {
    await ada.ok("credentials.set", {
      scope: "personal",
      kind: "env",
      name: "ADA_KEY",
      value: "ada-secret-1",
      inject: "always",
    });
    await ada.ok("credentials.set", {
      scope: "personal",
      kind: "file",
      path: "~/.ada-file",
      content: "ada's own file",
      inject: "always",
    });
    await ada.ok("credentials.set", {
      scope: "workspace",
      kind: "env",
      name: "SHARED_KEY",
      value: "shared-1",
      inject: "always",
    });
    await bea.ok("credentials.set", {
      scope: "personal",
      kind: "env",
      name: "BEA_KEY",
      value: "bea-secret-12",
      inject: "always",
    });
    expect(
      (
        await refusal(bea, "credentials.set", {
          scope: "workspace",
          kind: "env",
          name: "HERS",
          value: "x",
          inject: "always",
        })
      ).message,
    ).toBe("Only the owner changes the server's stored credentials.");

    // Each lists their own, and the server's; never a value.
    const names = async (client: Client, scope: string) => {
      const listed = await client.ok("credentials.list", { scope });
      expect(JSON.stringify(listed)).not.toMatch(/secret|own file|shared-1/);
      return (
        listed as { items: { name?: string; path?: string }[] }
      ).items.map((item) => item.name ?? item.path);
    };
    expect(await names(ada, "personal")).toEqual(["ADA_KEY", "~/.ada-file"]);
    expect(await names(bea, "personal")).toEqual(["BEA_KEY"]);
    expect(await names(bea, "workspace")).toEqual(["SHARED_KEY"]);

    // What a command is given: none of them. Every computer in bb box is somebody's own, with
    // its own logins on it, and Agents gives stored items only to a machine that started empty.
    const look =
      'echo "ada=${#ADA_KEY} bea=${#BEA_KEY} shared=${#SHARED_KEY}"; test -f ~/.ada-file && echo file=yes || echo file=no';
    const shared = await thread(ada);
    expect(await run(ada, shared, look)).toContain(
      "ada=0 bea=0 shared=0\nfile=no",
    );
    // Bea reads Ada's thread and cannot make it run anything.
    await beaSends(shared, `/tool bash ${JSON.stringify({ command: look })}`);
    const hers = await thread(bea);
    expect(await run(bea, hers, look)).toContain(
      "ada=0 bea=0 shared=0\nfile=no",
    );
    // And the agent is told so.
    const view = await ada.follow(shared);
    const before = view.state!.messages.length;
    await ada.ok("threads.send", {
      threadId: shared,
      text: "/prompt credentials",
      requestId: requestId(),
    });
    const told = await view.until(
      (one: ThreadState) => settled(one) && one.messages.length >= before + 2,
    );
    const prompt = JSON.stringify(told.messages.at(-1));
    expect(prompt).toContain(
      "A person's own computer gets none of them: it has its owner's own logins.",
    );
    expect(prompt.toLowerCase()).not.toContain("sandbox");

    // One kept to be asked about first is not asked about: nothing would be given.
    const { item: askedItem } = (await ada.ok("credentials.set", {
      scope: "personal",
      kind: "env",
      name: "ASKED_KEY",
      value: "asked-value",
      inject: "ask",
    })) as { item: { id: string } };
    expect(await run(ada, shared, 'echo "asked=${#ASKED_KEY}"')).toContain(
      "asked=0",
    );
    const state = (await ada.ok("threads.state", { threadId: shared })) as {
      requests?: { id: string; kind?: string }[];
    };
    expect(
      state.requests?.find((one) => JSON.stringify(one).includes("ASKED_KEY")),
    ).toBe(undefined);
    await ada.ok("credentials.remove", { scope: "personal", id: askedItem.id });
  });
});

describe("GitHub", () => {
  test("a member's own GitHub serves her own threads; in Ada's thread she is refused, from the page and in words", async () => {
    expect(await ada.ok("github.connect", { token: ADA_GH })).toMatchObject({
      login: "ada-gh",
    });
    expect(await bea.ok("github.connect", { token: BEA_GH })).toMatchObject({
      login: "bea-gh",
    });
    expect(await bea.ok("github.connection", {})).toMatchObject({
      login: "bea-gh",
    });
    expect(JSON.stringify(await ada.ok("github.connection", {}))).not.toContain(
      ADA_GH,
    );

    const shared = await thread(ada);
    expect(await ada.ok("github.status", { threadId: shared })).toEqual({
      connected: true,
      login: "ada-gh",
    });
    // Whom Ada's thread acts as on GitHub is hers to ask; Bea's own thread is Bea's.
    expect(
      (await refusal(bea, "github.status", { threadId: shared })).message,
    ).toBe(ONLY_ADA);
    const hers = await thread(bea);
    expect(await bea.ok("github.status", { threadId: hers })).toEqual({
      connected: true,
      login: "bea-gh",
    });

    // On a person's own computer: its own git and `gh`, and nothing of the connection.
    const look = 'echo "gh=${#GH_TOKEN} author=${GIT_AUTHOR_NAME:-none}"';
    expect(await run(ada, shared, look)).toContain("gh=0 author=none");
    expect(await run(bea, hers, look)).toContain("gh=0 author=none");

    const pull = `${gh.url}/acme/site/pull/1`;
    gh.pulls.set("acme/site#1", {
      number: 1,
      title: "A change",
      state: "open",
      draft: false,
      merged: false,
      merged_at: null,
      closed_at: null,
      updated_at: "2026-12-01T10:00:00Z",
      mergeable: true,
      html_url: pull,
      user: { login: "ada-gh" },
      head: { ref: "change", sha: "abc" },
      base: { ref: "main" },
      requested_reviewers: [],
    });
    // Bea cannot make Ada's thread act on GitHub: from the page, or through its agent.
    expect(
      (await refusal(bea, "github.track", { threadId: shared, url: pull }))
        .message,
    ).toBe(ONLY_ADA);
    expect(
      (await refusal(bea, "github.openPullRequest", { threadId: shared }))
        .message,
    ).toBe(ONLY_ADA);
    await beaSends(
      shared,
      `/tool pull_request ${JSON.stringify({ action: "track", url: pull })}`,
    );
    // Ada tracks it: read as her, from GitHub.
    const seen = gh.seen.length;
    expect(
      await ada.ok("github.track", { threadId: shared, url: pull }),
    ).toMatchObject({
      kind: "pull-request",
    });
    expect(gh.seen.slice(seen).map((one) => one.login)).toContain("ada-gh");
    // Each lists their own pull requests across GitHub, and forgets their own connection.
    expect(await ada.ok("github.pullRequests", {})).toMatchObject({
      connected: true,
      items: [{ title: "A change" }],
    });
    await bea.ok("github.disconnect", {});
    expect(await bea.ok("github.connection", {})).toMatchObject({
      connected: false,
    });
    expect(await ada.ok("github.connection", {})).toMatchObject({
      login: "ada-gh",
    });
  });
});
