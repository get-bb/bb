/**
 * Stored credentials and GitHub, through a real platform (bb box's slice 5). Ada is the owner,
 * Bea a member. A person's own credentials and their GitHub connection are theirs alone: in
 * Ada's shared thread, what Bea asks runs with none of Ada's, as with a person's own model
 * sign-in. The server's credentials are everyone's, and only the owner changes them.
 *
 * Commands run on computers in Machines: Ada's threads on the server's computer (hers, shared
 * with Bea), Bea's on a computer of her own; a person's own stored credentials go to their own
 * computer, for their own requests. GitHub is the stand-in of Do Code's own tests (`fake-github.ts`).
 */
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fakeGithub } from "../../../do-code/plugins/test/fake-github.ts";
import { cleanUp, type Person, type Running, withTwo } from "../../../platform/test/platform.ts";
import { online, startDaemon, stopDaemons, Via } from "../../machines/test/helpers.ts";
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
      DOCODE_GITHUB_API_URL: gh.url,
      DOCODE_GITHUB_WEB_URL: gh.url,
      // A connection and the stored items are read again at once, so that a test sees what it
      // just changed.
      DOCODE_GITHUB_FRESH_MS: "1",
      DOCODE_CREDENTIALS_FRESH_MS: "1",
    }),
  ));
  await platform.waitFor(/\[do-code\] ready/);
  await serversComputer(platform, people.ada, ws, true);
  // Bea's own computer, where her own threads work.
  const viaBea = new Via(platform, people.bea, ws);
  const enrolled = await viaBea.ok("enroll", { name: "bea-laptop", requestId: "bea-laptop" });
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
async function run(client: Client, threadId: string, command: string): Promise<string> {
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

/** The tool's output of `/tool <name> <args>` sent by `client`. */
async function tool(client: Client, threadId: string, name: string, args: unknown) {
  const view = await client.follow(threadId);
  const before = toolsOf(view.state!).length;
  await client.ok("threads.send", {
    threadId,
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > before,
  );
  return toolsOf(state).at(-1)!;
}

const refusal = async (client: Client, op: string, input: unknown) => {
  const { status, body } = await client.call(op, input);
  expect(status).toBe(422);
  return body.error as { name: string; message: string };
};

describe("stored credentials", () => {
  test("a person's own serve only their own requests; the server's serve everyone, and only the owner changes them", async () => {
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
      return (listed as { items: { name?: string; path?: string }[] }).items.map(
        (item) => item.name ?? item.path,
      );
    };
    expect(await names(ada, "personal")).toEqual(["ADA_KEY", "~/.ada-file"]);
    expect(await names(bea, "personal")).toEqual(["BEA_KEY"]);
    expect(await names(bea, "workspace")).toEqual(["SHARED_KEY"]);

    // What a command is given: by length, since a value is masked wherever it is printed.
    const look =
      'echo "ada=${#ADA_KEY} bea=${#BEA_KEY} shared=${#SHARED_KEY}"; test -f ~/.ada-file && echo file=yes || echo file=no';
    const shared = await thread(ada);
    expect(await run(ada, shared, look)).toContain("ada=12 bea=0 shared=8\nfile=yes");
    // Bea asks in Ada's shared thread: none of Ada's, and Ada's file is off the machine.
    expect(await run(bea, shared, look)).toContain("ada=0 bea=0 shared=8\nfile=no");
    // Ada again: hers are back.
    expect(await run(ada, shared, look)).toContain("ada=12 bea=0 shared=8\nfile=yes");
    // In Bea's own thread, hers.
    const hers = await thread(bea);
    expect(await run(bea, hers, look)).toContain("ada=0 bea=13 shared=8\nfile=no");
    // A value printed is masked by its name.
    expect(await run(ada, shared, "echo $ADA_KEY")).not.toContain("ada-secret-1");

    // One kept to be asked about first: the thread's owner is asked, and only she may answer.
    const { item: askedItem } = (await ada.ok("credentials.set", {
      scope: "personal",
      kind: "env",
      name: "ASKED_KEY",
      value: "asked-value",
      inject: "ask",
    })) as { item: { id: string } };
    const askLook = 'echo "asked=${#ASKED_KEY}"';
    expect(await run(ada, shared, askLook)).toContain("has now been asked whether to use them");
    const state = (await ada.ok("threads.state", { threadId: shared })) as {
      requests?: { id: string; kind?: string }[];
    };
    const request = state.requests?.find((one) => JSON.stringify(one).includes("ASKED_KEY"));
    expect(request).toBeDefined();
    const answer = { threadId: shared, requestId: request!.id, action: "all" };
    expect((await refusal(bea, "credentials.answer", answer)).message).toBe(
      "Only the thread's owner decides which stored credentials are used in it.",
    );
    await ada.ok("credentials.answer", answer);
    expect(await run(ada, shared, askLook)).toContain("asked=11");
    expect(await run(bea, shared, askLook)).toContain("asked=0");
    await ada.ok("credentials.remove", { scope: "personal", id: askedItem.id });
  });
});

describe("GitHub", () => {
  test("a member's own GitHub serves only their own requests, in the thread and from the page", async () => {
    expect(await ada.ok("github.connect", { token: ADA_GH })).toMatchObject({ login: "ada-gh" });
    expect(await bea.ok("github.connect", { token: BEA_GH })).toMatchObject({ login: "bea-gh" });
    expect(await bea.ok("github.connection", {})).toMatchObject({ login: "bea-gh" });
    expect(JSON.stringify(await ada.ok("github.connection", {}))).not.toContain(ADA_GH);

    const shared = await thread(ada);
    expect(await ada.ok("github.status", { threadId: shared })).toEqual({
      connected: true,
      login: "ada-gh",
    });
    expect(await bea.ok("github.status", { threadId: shared })).toEqual({ connected: false });

    // On the thread's computer, which is Ada's and shared: her name on commits for her
    // requests, and not her token, which only a thread's own sandbox is given; nothing for Bea's.
    const look = 'echo "gh=${#GH_TOKEN} author=${GIT_AUTHOR_NAME:-none}"';
    expect(await run(ada, shared, look)).toContain("gh=0 author=Ada Gh");
    expect(await run(bea, shared, look)).toContain("gh=0 author=none");

    const notYours =
      "This thread's GitHub is Ada's. A person's own GitHub connection serves only their own requests, so Ada's does not serve yours: ask Ada to do it, or do it in a thread of your own.";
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
    // From the page.
    expect(await refusal(bea, "github.track", { threadId: shared, url: pull })).toEqual({
      name: "Denied",
      message: notYours,
      from: "app",
    });
    expect((await refusal(bea, "github.openPullRequest", { threadId: shared })).message).toBe(
      notYours,
    );
    // By the agent, for Bea.
    const asked = await tool(bea, shared, "pull_request", { action: "track", url: pull });
    expect(asked.status).toBe("error");
    expect(String(asked.output)).toContain("does not serve yours");
    // Ada tracks it: read as her, from GitHub.
    const seen = gh.seen.length;
    expect(await ada.ok("github.track", { threadId: shared, url: pull })).toMatchObject({
      kind: "pull-request",
    });
    expect(gh.seen.slice(seen).map((one) => one.login)).toContain("ada-gh");
    // Each lists their own pull requests across GitHub, and forgets their own connection.
    expect(await ada.ok("github.pullRequests", {})).toMatchObject({
      connected: true,
      items: [{ title: "A change" }],
    });
    await bea.ok("github.disconnect", {});
    expect(await bea.ok("github.connection", {})).toMatchObject({ connected: false });
    expect(await ada.ok("github.connection", {})).toMatchObject({ login: "ada-gh" });
  });
});
