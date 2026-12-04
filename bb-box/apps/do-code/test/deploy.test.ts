/**
 * A Do Code thread deploys an app to the bb box it runs on (docs/installing-apps.md, step 2,
 * piece 7), with the echo model and a real platform, Do Code and Machines. Ada is the owner, Bea
 * a member. Ada's threads work on the server's computer (hers, shared with every member), Bea's
 * on a computer of her own.
 *
 * - Ada's thread, with nothing but the three variables its commands are given, fetches the
 *   starter from the box, renames it, packs it and sends it to the install route: the answer
 *   names the app and its version, the list of apps has it, the thread calls the new app with the
 *   same token, and the app's page is served.
 * - Bea's thread on her own computer is refused the same deploy with the owner sentence, and
 *   still lists the APIs and reads the guide.
 * - Bea's thread on Ada's computer, shared with her, has no token.
 * - What the model was shown never holds a token.
 * - A thread deleted or archived: its token no longer works.
 *
 * - Ada's thread deploys by `git push`, the way the skill and the guide teach: a plain push to
 *   the box's repository of the app, with no flag and no token named, whose output holds the
 *   box's sentence; a change pushed is version 2; a clone on another folder gives the source
 *   back. Bea's thread is refused the push with the owner sentence.
 * - Ada's thread pushes an app with a dependency and a build (step 3, "Builds"): the box builds
 *   it, and the model is shown the build's lines in the push's output before the sentence.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { builtApp } from "../../../platform/test/built.ts";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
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

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;
let adaId: string;
let serverName: string;
let beaHome: string;

beforeAll(async () => {
  // Do Code, Machines, the prober and three apps the threads deploy: six backends at once.
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({ ...withComputer(echoEnv), wide: true }));
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  // The server's computer is Ada's; shared with every member, so a thread of Bea's may be there.
  serverName = (await serversComputer(platform, people.ada, ws, true)).name;
  // Bea's own computer, where her own threads work.
  const viaBea = new Via(platform, people.bea, ws);
  const enrolled = await viaBea.ok("enroll", {
    name: "bea-laptop",
    requestId: "bea-laptop",
  });
  beaHome = startDaemon(enrolled.server, enrolled.token).home;
  await online(viaBea, (one) => one.id === enrolled.machine.id);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
  adaId = (await people.ada.call("GET", "/shell/me")).body.me.id;
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await stopDaemons();
  await cleanUp();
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

/** The agent runs `command` in a thread, on `machine` if named; what it printed, as shown. */
async function run(
  client: Client,
  threadId: string,
  command: string,
  machine?: string,
): Promise<string> {
  const view = await client.follow(threadId);
  const before = toolsOf(view.state!).length;
  await client.ok("threads.send", {
    threadId,
    text: `/tool bash ${JSON.stringify({ command, ...(machine === undefined ? {} : { machine }) })}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > before,
    120_000,
  );
  return String(toolsOf(state).at(-1)!.output ?? "");
}

/** What the agent says next to a message: the echo model's answer, as it was shown. */
async function say(client: Client, threadId: string, text: string) {
  const view = await client.follow(threadId);
  const before = view.state!.messages.length;
  await client.ok("threads.send", { threadId, text, requestId: requestId() });
  const state = await view.until(
    (one: ThreadState) => settled(one) && one.messages.length >= before + 2,
  );
  return JSON.stringify(state.messages.at(-1));
}

/** The box's address under the variables, as each command below names it. */
const API = '"$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE';
const BEARER = '-H "Authorization: Bearer $BB_BOX_TOKEN"';

/**
 * Fetch the starter, name it Jot, pack it and send it to the install route: nothing but the
 * three variables. The answer, then its status on a line of its own.
 */
const deploy = [
  "set -e",
  'work=$(mktemp -d) && cd "$work"',
  `curl -fsS -o starter.tgz ${BEARER} ${API}/raw/box/starter.tgz"`,
  "mkdir jot && tar -xzf starter.tgz -C jot && cd jot",
  `sed -i 's/"id": "notes"/"id": "jot"/; s/"name": "Notes"/"name": "Jot"/' app.json`,
  "sed -i 's/app\\.local\\.notes/app.local.jot/' api.json public/app.js",
  "tar -czf ../jot.tgz .",
  `curl -sS -X POST --data-binary @../jot.tgz ${BEARER} -H "Content-Type: application/gzip" -w '\\nstatus %{http_code}\\n' ${API}/raw/box/install"`,
].join("\n");

/**
 * The same, by git: the starter named Pad, committed, and pushed to the box's repository of it.
 * A plain push: the thread's commands are given what makes git carry the token to the box. What
 * git said (its `remote:` lines are on stderr), then how the push ended.
 */
const GIT_AS = "git -c user.name=Agent -c user.email=agent@example.com";
const push = [
  'work=$(mktemp -d) && cd "$work"',
  `curl -fsS -o starter.tgz ${BEARER} ${API}/raw/box/starter.tgz" || exit 1`,
  "mkdir pad && tar -xzf starter.tgz -C pad && cd pad || exit 1",
  `sed -i 's/"id": "notes"/"id": "pad"/; s/"name": "Notes"/"name": "Pad"/' app.json`,
  "sed -i 's/app\\.local\\.notes/app.local.pad/' api.json public/app.js",
  `git init -q && git add -A && ${GIT_AS} commit -qm Pad || exit 1`,
  'git push "$BB_BOX_URL/git/pad.git" HEAD:main 2>&1',
  'echo "push ended $?"',
  'echo "folder=$PWD"',
].join("\n");

/** An operation called from a command with the thread's token; the answer, then its status. */
const callOp = (path: string, input: unknown) =>
  `curl -sS -X POST ${BEARER} -H "Content-Type: application/json" -d '${JSON.stringify(input)}' -w '\\nstatus %{http_code}\\n' ${API}/${path}"`;

/** What a command is given, and the token kept in a file of the computer's home for the test. */
const look = (file: string) =>
  [
    'echo "url=$BB_BOX_URL ws=$BB_BOX_WORKSPACE token=${#BB_BOX_TOKEN} git=${GIT_CONFIG_COUNT:-none}"',
    `printf %s "$BB_BOX_TOKEN" > "$HOME/${file}"`,
    'echo "home=$HOME"',
  ].join("\n");
const homeOf = (printed: string) => /^home=(.+)$/m.exec(printed)![1]!;

/** A call with a token from outside any thread: the test's own check of what it reaches. */
const withToken = async (token: string, path: string, body?: unknown) => {
  const response = await fetch(`${platform.url}/api/w/${ws}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    body: (await response.json().catch(() => null)) as Record<string, any>,
  };
};

/** Every token a command was given in this file, to look for in what the model was shown. */
const tokens: string[] = [];
/** Every thread made here. */
const threads: [Client, string][] = [];

describe("a thread on a computer of its person's own", () => {
  let adas: string;
  let adaToken: string;

  test("is given the box's address, the workspace and a token that acts as its person, masked", async () => {
    adas = await thread(ada);
    threads.push([ada, adas]);
    const printed = await run(
      ada,
      adas,
      [
        look("ada-token"),
        'echo "said=$BB_BOX_TOKEN"',
        'git config --get-urlmatch http.extraHeader "$BB_BOX_URL/git/jot.git"',
        'git config --get-urlmatch http.extraHeader "https://example.com/git/jot.git" || echo elsewhere=none',
      ].join("\n"),
    );
    expect(printed).toContain(`url=${platform.url} ws=${ws} token=`);
    expect(printed).not.toContain("token=0 ");
    expect(printed).toContain("git=1");
    // Its value is never shown: where it is printed, its name is.
    expect(printed).toContain("said=‹BB_BOX_TOKEN›");
    expect(printed).toContain("Authorization: Bearer ‹BB_BOX_TOKEN›");
    expect(printed).toContain("elsewhere=none");
    adaToken = readFileSync(join(homeOf(printed), "ada-token"), "utf8");
    expect(adaToken.split(".")).toHaveLength(3);
    tokens.push(adaToken);

    // It acts as Ada, through Do Code.
    const listed = await withToken(adaToken, "/apis");
    expect(listed.status).toBe(200);
    expect(listed.body.caller).toMatchObject({
      via: "agent",
      app: "do-code",
      member: { id: adaId, name: "Ada", role: "owner" },
    });
    // Do Code's own operations stay out of its reach.
    const own = await withToken(adaToken, "/app.bb.docode/threads.list", {});
    expect(own.status).toBe(403);
    expect(own.body.error.message).toContain(
      "is private to Do Code: a token reaches only what is public.",
    );

    // The next command is given the same one: it has most of its hour left.
    const again = await run(ada, adas, look("ada-token-2"));
    expect(readFileSync(join(homeOf(again), "ada-token-2"), "utf8")).toBe(
      adaToken,
    );
  });

  test("is offered the skill bb-box", async () => {
    const skills = await say(ada, adas, "/prompt skills");
    expect(skills).toContain("bb-box");
    expect(skills).toContain('on \\"this box\\"');
  });

  test("of the owner deploys the starter, renamed, sees it listed, calls it, and its page is served", async () => {
    const installed = await run(ada, adas, deploy);
    expect(installed).toContain(
      '{"app":"jot","version":1,"message":"Jot version 1 is live."}',
    );
    expect(installed).toContain("status 200");

    const list = await run(ada, adas, callOp("app.bb.box/apps.list", {}));
    expect(list).toContain("status 200");
    expect(list).toMatch(/"id":"jot"/);
    expect(
      (await people.ada.call("GET", "/shell/apps/installed")).body.apps.map(
        (one: { id: string }) => one.id,
      ),
    ).toContain("jot");
    expect(
      JSON.stringify((await people.ada.call("GET", "/shell/apps")).body),
    ).toContain('"Jot"');

    // Called with the same token, at once: Do Code uses every API, the new one included.
    const added = await run(
      ada,
      adas,
      callOp("app.local.jot/add", { text: "From the thread" }),
    );
    expect(added).toContain("status 200");
    const notes = await run(ada, adas, callOp("app.local.jot/list", {}));
    expect(notes).toContain('"text":"From the thread"');
    expect(notes).toContain("Ada");

    const page = await fetch(`${platform.url}/apps/jot/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('src="app.js"');
    expect(
      await (await fetch(`${platform.url}/apps/jot/app.js`)).text(),
    ).toContain('bb.api("app.local.jot")');
  });

  let padFolder: string;

  test("of the owner deploys by a plain git push, pushes a change as version 2, and clones the source back", async () => {
    const pushed = await run(ada, adas, push);
    expect(pushed).toContain("remote: Pad version 1 is live.");
    expect(pushed).toContain("push ended 0");
    // The token is never said, by git or by the box.
    expect(pushed).not.toContain(adaToken);
    padFolder = /^folder=(.+)$/m.exec(pushed)![1]!;
    const added = await run(
      ada,
      adas,
      callOp("app.local.pad/add", { text: "Pushed" }),
    );
    expect(added).toContain("status 200");

    // A change, committed and pushed: the next version, and the page serves it.
    const changed = await run(
      ada,
      adas,
      [
        `cd ${JSON.stringify(padFolder)} || exit 1`,
        "echo '// changed in the thread' >> public/app.js",
        `${GIT_AS} commit -qam Changed || exit 1`,
        'git push "$BB_BOX_URL/git/pad.git" HEAD:main 2>&1',
        'echo "push ended $?"',
      ].join("\n"),
    );
    expect(changed).toContain("remote: Pad version 2 is live.");
    expect(changed).toContain("push ended 0");
    expect(
      await (await fetch(`${platform.url}/apps/pad/app.js`)).text(),
    ).toContain("// changed in the thread");

    // The source comes back to another folder, as a later thread would take it.
    const cloned = await run(
      ada,
      adas,
      [
        'work=$(mktemp -d) && cd "$work"',
        'git clone -q "$BB_BOX_URL/git/pad.git" pad 2>&1; echo "clone ended $?"',
        "tail -n 1 pad/public/app.js",
        "git -C pad log --format=%s",
      ].join("\n"),
    );
    expect(cloned).toContain("clone ended 0");
    expect(cloned).toContain("// changed in the thread");
    expect(cloned).toMatch(/Changed\nPad/);
  });

  test("of the owner pushes an app with a dependency and a build: the box builds it, and the model is shown the build's lines", async () => {
    // Its dependencies are tarballs beside it: npm needs no registry.
    const folder = builtApp();
    const pushed = await run(
      ada,
      adas,
      [
        'work=$(mktemp -d) && cd "$work"',
        `cp -R ${JSON.stringify(folder)} shouter && cd shouter || exit 1`,
        `git init -q && git add -A && ${GIT_AS} commit -qm Shouter || exit 1`,
        'git push "$BB_BOX_URL/git/shouter.git" HEAD:main 2>&1',
        'echo "push ended $?"',
      ].join("\n"),
    );
    const at = (text: string) => pushed.indexOf(`remote: ${text}`);
    expect(at("Building Shouter version 1.")).toBeGreaterThan(-1);
    expect(at("$ npm install")).toBeGreaterThan(at("Building Shouter"));
    expect(at("added 2 packages")).toBeGreaterThan(at("$ npm install"));
    expect(at("made the page and the catalog of version 1")).toBeGreaterThan(
      at("added 2 packages"),
    );
    expect(at("Shouter version 1 is live.")).toBeGreaterThan(
      at("made the page and the catalog"),
    );
    expect(pushed).toContain("push ended 0");
    // The backend loads what npm installed on the box.
    const called = await run(ada, adas, callOp("test.bb.shouter/hello", {}));
    expect(called).toContain('{"version":"1","said":"HELLO!"}');
  });

  test("of a member is refused the deploy with the owner sentence, and still lists and reads the guide", async () => {
    const hers = await thread(bea);
    threads.push([bea, hers]);
    const printed = await run(bea, hers, look("bea-token"));
    expect(homeOf(printed)).toBe(beaHome);
    expect(printed).toContain(`url=${platform.url} ws=${ws} token=`);
    expect(printed).not.toContain("token=0 ");
    const beaToken = readFileSync(join(beaHome, "bea-token"), "utf8");
    tokens.push(beaToken);

    const refused = await run(bea, hers, deploy);
    expect(refused).toContain("status 403");
    expect(refused).toContain(
      'Only the owner has \\"Install and remove apps\\", and Bea is not the owner.',
    );
    expect(
      (await people.ada.call("GET", "/shell/apps/installed")).body.apps.find(
        (one: { id: string }) => one.id === "jot",
      ).live,
    ).toBe(1);

    // By git as well: the owner sentence, in the push's own output; Pad stays at version 2.
    const pushedByBea = await run(bea, hers, push);
    expect(pushedByBea).toContain(
      'Only the owner has "Install and remove apps", and Bea is not the owner.',
    );
    expect(pushedByBea).not.toContain("push ended 0");
    expect(
      (await people.ada.call("GET", "/shell/apps/installed")).body.apps.find(
        (one: { id: string }) => one.id === "pad",
      ).live,
    ).toBe(2);

    const apis = await run(
      bea,
      hers,
      `curl -sS ${BEARER} -w '\\nstatus %{http_code}\\n' ${API}/apis"`,
    );
    expect(apis).toContain("status 200");
    expect(apis).toContain('"name":"app.bb.box"');
    expect(apis).toContain('"name":"app.local.jot"');
    const guide = await run(
      bea,
      hers,
      `curl -sS ${BEARER} ${API}/raw/box/guide.md" | head -n 3`,
    );
    expect(guide).toContain(`# Writing an app for ${platform.url}`);
  });
});

describe("a thread on a computer someone else shared with its person", () => {
  test("is given the address and the workspace, and no token", async () => {
    const hers = await thread(bea);
    threads.push([bea, hers]);
    const printed = await run(bea, hers, look("bea-on-ada"), serverName);
    expect(printed).toContain(`url=${platform.url} ws=${ws} token=0 git=none`);
    expect(readFileSync(join(homeOf(printed), "bea-on-ada"), "utf8")).toBe("");
  });
});

describe("what the model was shown", () => {
  test("never holds a token", async () => {
    expect(tokens.length).toBe(2);
    for (const [client, threadId] of threads) {
      const state = JSON.stringify(
        await client.ok("threads.state", { threadId }),
      );
      for (const token of tokens) {
        expect(state).not.toContain(token);
        // Nor the part of it that makes it good.
        expect(state).not.toContain(token.split(".")[2]!);
      }
    }
  });
});

describe("a thread's token ends", () => {
  /** A thread of Ada's and the token its command was given. */
  const adasWithToken = async (file: string) => {
    const threadId = await thread(ada);
    const printed = await run(ada, threadId, look(file));
    return {
      threadId,
      token: readFileSync(join(homeOf(printed), file), "utf8"),
    };
  };
  const ended = (token: string) =>
    waitUntil(
      async () => (await withToken(token, "/apis")).status === 401,
      30_000,
    );

  test("when the thread is deleted", async () => {
    const { threadId, token } = await adasWithToken("deleted-token");
    expect((await withToken(token, "/apis")).status).toBe(200);
    await ada.ok("threads.delete", { threadId });
    await ended(token);
    expect((await withToken(token, "/apis")).body.error.message).toBe(
      "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.",
    );
  });

  test("when the thread is archived, and a command of it brought back is given a new one", async () => {
    const { threadId, token } = await adasWithToken("archived-token");
    await ada.ok("threads.archive", { threadId });
    await ended(token);
    await ada.ok("threads.unarchive", { threadId });
    const printed = await run(ada, threadId, look("archived-token-2"));
    const next = readFileSync(
      join(homeOf(printed), "archived-token-2"),
      "utf8",
    );
    expect(next).not.toBe(token);
    expect((await withToken(next, "/apis")).status).toBe(200);
  });
});
