/**
 * Every Do Code thread connected to the box's own MCP server (docs/installing-apps.md, step 2,
 * piece 9), with the echo model and a real platform, Do Code and Machines. Ada is the owner, Bea
 * a member. The server's computer is Ada's; Bea has no computer, until Ada shares hers.
 *
 * - A thread with no computer has `box_list_apis`, `box_describe_api` and `box_call_operation`
 *   from its first turn, with the server's instructions in its prompt.
 * - Ada's thread lists the APIs, an app is installed after it began (the starter, from a command,
 *   as deploy.test.ts installs it), and the next list has it; the thread describes an operation
 *   and calls it, and the app's backend saw the call as Ada, made by an agent through Do Code.
 * - Bea's thread on Ada's computer, shared with her (no token in its commands), has the tools and
 *   is refused the owner's operation: the model is shown the platform's sentence, as an error.
 * - Do Code's own operations cannot be called.
 * - A token the platform ended behind Do Code's back is asked for anew, once, by the next call.
 * - Archived and brought back, a thread's tools work again, with a new token.
 * - What the model is shown, and the tools' arguments, never hold a token.
 * - The box is not a connector: Settings lists none, and the thread's tools list has the box's
 *   under the bb box plugin. They follow the workspace's tool rules as a connector's tools do.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadState, ToolPart } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { Via } from "../../machines/test/helpers.ts";
import { serversComputer, withComputer } from "./computer.ts";
import {
  backendPid,
  Client,
  echoEnv,
  requestId,
  settled,
  toolsOf,
} from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;
let server: { id: string; name: string };

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  server = await serversComputer(platform, people.ada, ws);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** Every thread made here, to look through for tokens at the end. */
const threads: [Client, string][] = [];
/** Every token a command was given here. */
const tokens: string[] = [];

/** A new thread of `client`'s whose first message is `text`; its state once it is at rest. */
async function start(client: Client, text: string) {
  const made = (await client.ok("threads.create", {
    text,
    requestId: requestId(),
  })) as { id: string };
  threads.push([client, made.id]);
  const view = await client.follow(made.id);
  const state = await view.until(settled, 120_000);
  view.events.close();
  return { threadId: made.id, state };
}

/** Says `text` in a thread; its state once the agent has answered. */
async function say(client: Client, threadId: string, text: string) {
  const view = await client.follow(threadId);
  const before = view.state!.messages.length;
  await client.ok("threads.send", { threadId, text, requestId: requestId() });
  const state = await view.until(
    (one: ThreadState) => settled(one) && one.messages.length >= before + 2,
    120_000,
  );
  view.events.close();
  return state;
}

/** The agent calls `name` with `args`: the call as the thread shows it, and its answer after. */
async function call(
  client: Client,
  threadId: string,
  name: string,
  args: unknown,
): Promise<{ tool: ToolPart; answer: string; state: ThreadState }> {
  const state = await say(
    client,
    threadId,
    `/tool ${name} ${JSON.stringify(args)}`,
  );
  const tool = toolsOf(state).at(-1)!;
  expect(tool.name).toBe(name);
  return { tool, answer: JSON.stringify(state.messages.at(-1)), state };
}

/** What a command printed. */
async function run(client: Client, threadId: string, command: string) {
  const { tool } = await call(client, threadId, "bash", { command });
  return String(tool.output ?? "");
}

/** The token a command of the thread is given, from a file the command wrote. */
async function tokenOf(client: Client, threadId: string, file: string) {
  const printed = await run(
    client,
    threadId,
    `printf %s "$BB_BOX_TOKEN" > "$HOME/${file}"; echo "home=$HOME"`,
  );
  const home = /^home=(.+)$/m.exec(printed)![1]!;
  const token = readFileSync(join(home, file), "utf8");
  tokens.push(token);
  return token;
}

/** `GET /apis` with a token, from outside any thread: whether it is still good. */
const statusWith = async (token: string) =>
  (
    await fetch(`${platform.url}/api/w/${ws}/apis`, {
      headers: { authorization: `Bearer ${token}` },
    })
  ).status;

/** The structured answer of a box tool's call, from the JSON text it showed the model. */
const answerOf = (tool: ToolPart) => JSON.parse(String(tool.output));

/** A thread keeps the rules it read for 3 s (plugins/approvals, `RULES_TTL_MS`). */
const rulesHeld = () => new Promise((resolve) => setTimeout(resolve, 3_100));

const BOX_TOOLS = ["box_call_operation", "box_describe_api", "box_list_apis"];

/** The starter named Jot, whose notes say who called and how, sent to the install route. */
const BEARER = '-H "Authorization: Bearer $BB_BOX_TOKEN"';
const API = '"$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE';
const deploy = [
  "set -e",
  'work=$(mktemp -d) && cd "$work"',
  `curl -fsS -o starter.tgz ${BEARER} ${API}/raw/box/starter.tgz"`,
  "mkdir jot && tar -xzf starter.tgz -C jot && cd jot",
  `sed -i 's/"id": "notes"/"id": "jot"/; s/"name": "Notes"/"name": "Jot"/' app.json`,
  "sed -i 's/app\\.local\\.notes/app.local.jot/' api.json public/app.js",
  "sed -i 's/^      caller.name,$/      `${caller.name} via ${caller.via} from ${caller.app}`,/' server.js",
  "grep -c 'caller.via' server.js",
  "tar -czf ../jot.tgz .",
  `curl -sS -X POST --data-binary @../jot.tgz ${BEARER} -H "Content-Type: application/gzip" ${API}/raw/box/install"`,
].join("\n");

describe("the box's own tools", () => {
  let adas: string;

  test("are a thread's from its first turn, on no computer, with the server's instructions", async () => {
    // Bea has no computer, and none is shared with her: her thread works on none.
    const first = await start(bea, "/tools");
    const offered = JSON.stringify(first.state.messages.at(-1));
    for (const name of BOX_TOOLS) expect(offered).toContain(name);
    expect(offered).not.toMatch(/\bbash\b/);

    const told = JSON.stringify(
      (await say(bea, first.threadId, "/prompt bb-box")).messages.at(-1),
    );
    expect(told).toContain("This is a bb box");
    // The server's words, with its tools' names as the thread has them.
    expect(told).toContain("Begin with box_list_apis.");
    expect(told).not.toMatch(/[^_]list_apis/);

    // A new thread's very first message calls one.
    const listed = await start(bea, "/tool box_list_apis {}");
    const tool = toolsOf(listed.state).at(-1)!;
    expect(tool).toMatchObject({ name: "box_list_apis", status: "done" });
    const answer = answerOf(tool);
    expect(answer.caller).toMatchObject({
      via: "agent",
      app: "do-code",
      member: { name: "Bea", role: "member" },
    });
    expect(answer.apis.map((api: { name: string }) => api.name)).toContain(
      "app.bb.box",
    );
  });

  test("list an app installed after the thread began, describe it, and call it as the thread's person", async () => {
    const began = await start(ada, "/tool box_list_apis {}");
    adas = began.threadId;
    const before = answerOf(toolsOf(began.state).at(-1)!);
    expect(before.caller.member).toMatchObject({ name: "Ada", role: "owner" });
    expect(before.apis.map((api: { name: string }) => api.name)).not.toContain(
      "app.local.jot",
    );

    // Installed from a command of the same thread, on Ada's own computer.
    const installed = await run(ada, adas, deploy);
    expect(installed).toContain(
      '{"app":"jot","version":1,"message":"Jot version 1 is live."}',
    );

    const listed = await call(ada, adas, "box_list_apis", {});
    const jot = answerOf(listed.tool).apis.find(
      (api: { name: string }) => api.name === "app.local.jot",
    );
    expect(jot).toMatchObject({ app: "jot", appName: "Jot" });
    expect(
      jot.operations.map((op: { name: string; holds: boolean }) => [
        op.name,
        op.holds,
      ]),
    ).toEqual([
      ["list", true],
      ["add", true],
      ["edit", true],
      ["delete", true],
    ]);

    const described = await call(ada, adas, "box_describe_api", {
      api: "app.local.jot",
      operation: "add",
    });
    expect(described.tool.status).toBe("done");
    expect(answerOf(described.tool)).toMatchObject({
      api: "app.local.jot",
      operation: "add",
      kind: "mutation",
      holds: true,
      input: { required: ["text"] },
    });
    // The timeline names the app: the call's details carry its name.
    expect(described.tool.details).toEqual({ app: "Jot" });

    const added = await call(ada, adas, "box_call_operation", {
      api: "app.local.jot",
      operation: "add",
      input: { text: "From the tools" },
    });
    expect(added.tool.status).toBe("done");
    expect(added.tool.details).toEqual({ app: "Jot" });
    // The app's backend saw Ada, by an agent, through Do Code.
    expect(answerOf(added.tool).note).toMatchObject({
      text: "From the tools",
      author: { name: "Ada via agent from do-code" },
    });
    // The model was shown the answer.
    expect(added.answer).toContain("Ada via agent from do-code");

    const notes = await call(ada, adas, "box_call_operation", {
      api: "app.local.jot",
      operation: "list",
    });
    expect(answerOf(notes.tool).notes).toHaveLength(1);
  });

  test("of a member on a computer the owner shared with her are refused the owner's operation, with its sentence", async () => {
    const via = new Via(platform, people.ada, ws);
    await via.ok("update", { machine: server.id, shared: true });
    const { threadId } = await start(bea, "first words");
    // Her commands run on Ada's computer, and are given no token there.
    expect(
      await run(bea, threadId, 'echo "token=${#BB_BOX_TOKEN} host=$HOME"'),
    ).toMatch(/^token=0 host=/m);

    const refused = await call(bea, threadId, "box_call_operation", {
      api: "app.bb.box",
      operation: "apps.makeLive",
      input: { app: "jot", version: 1 },
    });
    const SENTENCE =
      'Forbidden: Only the owner has "Install and remove apps", and Bea is not the owner.';
    expect(refused.tool.status).toBe("error");
    expect(refused.tool.notRun).toBeUndefined();
    expect(refused.tool.output).toBe(SENTENCE);
    // As it is, to the model, which says what it was shown.
    expect(refused.answer).toContain(
      'Only the owner has \\"Install and remove apps\\", and Bea is not the owner.',
    );

    // What a member may do, she does, as herself.
    const added = await call(bea, threadId, "box_call_operation", {
      api: "app.local.jot",
      operation: "add",
      input: { text: "Bea's" },
    });
    expect(answerOf(added.tool).note.author.name).toBe(
      "Bea via agent from do-code",
    );
  });

  test("cannot call Do Code's own operations", async () => {
    const own = await call(ada, adas, "box_call_operation", {
      api: "app.bb.docode",
      operation: "threads.list",
      input: {},
    });
    expect(own.tool.status).toBe("error");
    expect(own.tool.output).toMatch(
      /^Forbidden: .* is private to Do Code: a token reaches only what is public\.$/,
    );
  });

  test("ask for a new token, once, when the platform ended the one held", async () => {
    const held = await tokenOf(ada, adas, "held-token");
    expect(await statusWith(held)).toBe(200);
    // Ended behind Do Code's back, as only the platform could: with Do Code's own key.
    const appToken = readFileSync(
      `/proc/${backendPid(platform)}/environ`,
      "utf8",
    )
      .split("\0")
      .find((line) => line.startsWith("BB_APP_TOKEN="))!
      .slice("BB_APP_TOKEN=".length);
    const revoked = await fetch(`${platform.url}/bb/token/revoke`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${appToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ label: `thread ${adas}` }),
    });
    expect(revoked.status).toBe(200);
    expect(await statusWith(held)).toBe(401);

    const listed = await call(ada, adas, "box_list_apis", {});
    expect(listed.tool.status).toBe("done");
    // The new one is the thread's from then on, for its commands too.
    const next = await tokenOf(ada, adas, "next-token");
    expect(next).not.toBe(held);
    expect(await statusWith(next)).toBe(200);
  });

  test("work again with a new token after the thread is archived and brought back", async () => {
    const before = await tokenOf(ada, adas, "before-archive");
    await ada.ok("threads.archive", { threadId: adas });
    await waitUntil(async () => (await statusWith(before)) === 401, 30_000);
    await ada.ok("threads.unarchive", { threadId: adas });
    const listed = await call(ada, adas, "box_list_apis", {});
    expect(listed.tool.status).toBe("done");
    expect(answerOf(listed.tool).caller.member.name).toBe("Ada");
    const after = await tokenOf(ada, adas, "after-archive");
    expect(after).not.toBe(before);
    expect(await statusWith(after)).toBe(200);
  });

  test("are not a connector, and answer to the workspace's tool rules as a connector's tools do", async () => {
    expect(await ada.ok("connectors.list", {})).toEqual({ connectors: [] });
    const listed = (await ada.ok("tools.thread", { threadId: adas })) as {
      groups: {
        source: { kind: string; id: string };
        tools: { name: string; effective: string }[];
      }[];
    };
    const group = listed.groups.find((one) =>
      one.tools.some((tool) => tool.name === "box_call_operation"),
    )!;
    expect(group.source).toMatchObject({ kind: "builtin", id: "bb-box" });
    expect(group.tools.map((tool) => [tool.name, tool.effective])).toEqual(
      expect.arrayContaining(BOX_TOOLS.map((name) => [name, "allow"])),
    );

    // Asked first, as any tool can be: the call waits for a person; listing does not.
    await ada.ok("approvals.setRules", {
      scope: "workspace",
      rules: { "tool:box_call_operation": "ask" },
    });
    await rulesHeld();
    try {
      const asked = await call(ada, adas, "box_call_operation", {
        api: "app.local.jot",
        operation: "add",
        input: { text: "Not without asking" },
      });
      expect(asked.tool).toMatchObject({ status: "error", notRun: true });
      expect((await call(ada, adas, "box_list_apis", {})).tool.status).toBe(
        "done",
      );
    } finally {
      await ada.ok("approvals.setRules", {
        scope: "workspace",
        rules: { "tool:box_call_operation": "allow" },
      });
      await rulesHeld();
    }
    const notes = await call(ada, adas, "box_call_operation", {
      api: "app.local.jot",
      operation: "list",
    });
    expect(
      answerOf(notes.tool).notes.map((note: { text: string }) => note.text),
    ).not.toContain("Not without asking");
  });

  test("never put a token in what the model is shown or in a tool's arguments", async () => {
    expect(tokens.length).toBeGreaterThan(0);
    for (const [client, threadId] of threads) {
      const state = JSON.stringify(
        await client.ok("threads.state", { threadId }),
      );
      for (const token of tokens) {
        expect(state).not.toContain(token);
        expect(state).not.toContain(token.split(".")[2]!);
      }
      // Nor any other: a token is three parts, the first a JSON header.
      expect(state).not.toMatch(/eyJ[\w-]+\.[\w-]+\.[\w-]+/);
    }
  });
});
