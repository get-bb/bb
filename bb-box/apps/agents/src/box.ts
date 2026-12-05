/**
 * The bb box a thread runs on, reached from the thread's commands (docs/installing-apps.md,
 * step 2, piece 6). Every command the agent runs on a computer is given, through the credentials
 * plugin's `credentials.source` (so the machines plugin puts it in each command's environment
 * and masks it in what comes back):
 *
 * - `BB_BOX_URL`: the box's public address (`BB_PUBLIC_URL`), as a computer reaches it;
 * - `BB_BOX_WORKSPACE`: the workspace's id;
 * - only on a computer the thread's person owns (the server's own computer is the owner's):
 *   `BB_BOX_TOKEN`, a token that acts as that person (`POST /bb/token`, labelled with the
 *   thread), and git's own configuration from the environment that sends it as
 *   `Authorization: Bearer` to `$BB_BOX_URL/git/` and nowhere else.
 *
 * On a computer someone else shared with the person, other people's programs could read a
 * command's environment, so the token is not given there; the skill says what to do.
 *
 * A token lives an hour on the platform's side. One is asked for per thread and given again
 * while more than half its life is left, so that a command always starts with at least half an
 * hour on it; then a new one is asked for. Every token of a thread is revoked by its label when
 * the thread is deleted or archived. The person is always the thread's creator, the one it acts
 * as (a sub-thread and a schedule's run are their parent's creator's), never whoever looks at it.
 *
 * It also ships the skill `bb-box`, which says how to discover, call and deploy with these, and
 * connects every thread to the box's own MCP server with the same token (box-tools.ts, piece 9):
 * the agent has `box_list_apis`, `box_describe_api` and `box_call_operation` from its first turn,
 * on any computer or none, since that token never leaves this process.
 */
import { appToken } from "@bb-box/app-kit";
import { definePlugin, threads } from "@bb-box/agents-plugin";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import { credentials } from "@bb-box/agents-builtin-plugins/credentials/contract.ts";
import { skills } from "@bb-box/agents-builtin-plugins/skills/contract.ts";
import { bundledSkills } from "@bb-box/agents-builtin-plugins/skills/bundled-skills.ts";
import { boxConnection } from "./box-tools.ts";

/** What a token is said to be in what is masked: the variable it is given as. */
export const TOKEN_NAME = "BB_BOX_TOKEN";

/** A token the platform gave for a thread: its value, and its life in seconds since 1970. */
export type HeldToken = {
  token: string;
  issuedAt: number;
  expiresAt: number;
};

/** Whether a token may still be given to a command: more than half its life is left. */
export const stillGiven = (held: HeldToken, nowSeconds: number): boolean =>
  held.expiresAt - nowSeconds > (held.expiresAt - held.issuedAt) / 2;

/** What a thread is labelled as on the platform: what its tokens are revoked by. */
export const labelOf = (threadId: string) => `thread ${threadId}`;

/**
 * What a command is given: the box's address and the workspace always, and with a token, the
 * token and git's configuration that sends it to the box's repositories (`<url>/git/`) only.
 */
export function boxEnv(given: {
  url: string;
  workspace: string;
  token?: string;
}): Record<string, string> {
  const base = { BB_BOX_URL: given.url, BB_BOX_WORKSPACE: given.workspace };
  if (given.token === undefined) return base;
  return {
    ...base,
    [TOKEN_NAME]: given.token,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${given.url}/git/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Bearer ${given.token}`,
  };
}

/**
 * The tokens of each thread in this process: the one given now, one being asked for, and older
 * ones still alive (a command left running may hold one), which stay masked until their hour
 * is up. Kept in memory: after a restart a thread asks for a new one.
 */
type Held = { now?: HeldToken; asking?: Promise<HeldToken>; old: HeldToken[] };
const held = new Map<string, Held>();

const platformUrl = () => {
  const url = process.env["BB_PLATFORM_URL"];
  if (url === undefined || url === "")
    throw new Error("BB_PLATFORM_URL is not set; the platform sets it.");
  return url;
};

/**
 * A call to the platform as this backend (docs/protocol/2-calls.md, "A token that acts as a
 * person"), answered within 10 s, body and all. The timer is cleared as soon as it is answered:
 * an abort signal made with a timeout would stay pending for its whole time, which Agents keeps
 * out of anything an actor runs (packages/runtime, `withTimeout`).
 */
async function platformPost(path: string, body: unknown): Promise<unknown> {
  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(new Error(`${path} was not answered within 10 s.`)),
    10_000,
  );
  try {
    const response = await fetch(`${platformUrl()}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${appToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: limit.signal,
    });
    const answer = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(
        `${path} answered ${response.status}: ${answer.error?.message ?? "no reason given"}`,
      );
    }
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/** The token to give a command of this thread now, asked for when there is none worth giving. */
async function tokenFor(threadId: string, member: string): Promise<HeldToken> {
  let mine = held.get(threadId);
  if (mine === undefined) {
    mine = { old: [] };
    held.set(threadId, mine);
  }
  const now = Date.now() / 1000;
  if (mine.now !== undefined && stillGiven(mine.now, now)) return mine.now;
  if (mine.asking !== undefined) return mine.asking;
  const entry = mine;
  const asking = (async () => {
    const issuedAt = Math.floor(Date.now() / 1000);
    const answer = (await platformPost("/bb/token", {
      member,
      label: labelOf(threadId),
    })) as { token: string; expiresAt: number };
    return { token: answer.token, expiresAt: answer.expiresAt, issuedAt };
  })();
  entry.asking = asking;
  try {
    const got = await asking;
    if (entry.now !== undefined) entry.old.push(entry.now);
    entry.now = got;
    return got;
  } finally {
    entry.asking = undefined;
  }
}

/** Every token of a thread that is still alive, to be masked. */
const aliveOf = (threadId: string): HeldToken[] => {
  const mine = held.get(threadId);
  if (mine === undefined) return [];
  const now = Date.now() / 1000;
  mine.old = mine.old.filter((one) => one.expiresAt > now);
  return [...mine.old, ...(mine.now === undefined ? [] : [mine.now])];
};

/**
 * The platform said a token of a thread has ended (a `401`): if it is the one given now, it is
 * given no more, and the next command or call asks for a new one. Kept with the older ones, to be
 * masked until its hour is up.
 */
function forgetEnded(threadId: string, token: string) {
  const mine = held.get(threadId);
  if (mine?.now === undefined || mine.now.token !== token) return;
  mine.old.push(mine.now);
  mine.now = undefined;
}

/**
 * End every token of a thread: forgotten here first, so no command is given one again, then
 * revoked on the platform by its label once any being asked for has arrived (it carries the
 * same label). A later command of the thread (one brought back from the archive) asks anew.
 */
async function endTokens(threadId: string): Promise<number> {
  const mine = held.get(threadId);
  held.delete(threadId);
  await mine?.asking?.catch(() => undefined);
  const { revoked } = (await platformPost("/bb/token/revoke", {
    label: labelOf(threadId),
  })) as { revoked: number };
  return revoked;
}

const SKILL_DESCRIPTION =
  'Build, change, deploy, list or call apps on this bb box, the workspace this thread runs in. Load it when asked to make an app and put it "here", on "this box" or on "bb box", to deploy or update one, to see which apps there are, or to call one.';

const SKILL_BODY = `# This bb box

This thread runs in a workspace of a bb box: apps in a rail, each with an API the box checks every call to. Your commands are given:

- \`BB_BOX_URL\`: the box's address.
- \`BB_BOX_WORKSPACE\`: the workspace's id.
- \`BB_BOX_TOKEN\`: a token that acts as the person whose thread this is, with at least half an hour left on it when a command starts. You never see its value: where it would be printed you see ‹BB_BOX_TOKEN›. Use the variable; do not print it, write it to a file or send it anywhere but \`$BB_BOX_URL\`.

git sends the token to \`$BB_BOX_URL/git/\` by itself: no flag and no credential is needed there.

## What there is, and calling it

The box's own tools are already yours in this thread, acting as its person, on any computer or none: \`box_list_apis\` (every API you may use, each operation with whether you hold it), \`box_describe_api\` (an operation's input and output schemas) and \`box_call_operation\`. Use them to find an app's operations and call them: list first, describe an operation before calling it the first time. The apps installed, with their versions: \`app.bb.box\`'s \`apps.list\`.

From a command (a script, or what the tools do not carry: a raw route, a file's bytes, deploying), the same with \`curl\`. What the token may call, each operation with its description, its \`path\`, whether this person may call it (\`holds\`) and if not why (\`refusal\`):

\`\`\`sh
curl -sS -H "Authorization: Bearer $BB_BOX_TOKEN" "$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE/apis"
\`\`\`

The input and output schemas are at each API's \`catalog\`. An operation is a POST of JSON:

\`\`\`sh
curl -sS -X POST -H "Authorization: Bearer $BB_BOX_TOKEN" -H "Content-Type: application/json" \\
  -d '{}' "$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE/<api>/<operation>"
\`\`\`

## Writing and deploying an app

Before writing or changing an app, read the box's guide, all of it: \`box_call_operation\` with \`app.bb.box\` and \`guide\`, or

\`\`\`sh
curl -sS -H "Authorization: Bearer $BB_BOX_TOKEN" "$BB_BOX_URL/api/w/$BB_BOX_WORKSPACE/raw/box/guide.md"
\`\`\`

It says what an app is, how to start from the starter, how to check that it starts, and how to deploy it: a \`git push\` to the app's repository on the box (\`$BB_BOX_URL/git/<id>.git\`, to \`main\`), or, on a computer without git, the packed folder sent to the install route. Do it the way the guide says. The box's answer (in the push's output, or the route's) is one sentence: give it to the person. An app whose app.json has \`build\` is built on the box first, and the build's lines come before that sentence; a build that failed ends with what it printed: fix it and push again. Only the workspace's owner installs apps; anyone else's deploy is refused, and the sentence says so.

Once it is live, call one of its operations with \`box_call_operation\` to see that it works, and give the person its page, \`$BB_BOX_URL/a/<id>\`.

## No token

If \`BB_BOX_TOKEN\` is empty, this command ran on a computer someone else shared with the thread's person. The token is given only on a computer of the person's own (the server's computer is the owner's), since other people's programs on a shared computer could read it. You can still read \`$BB_BOX_URL\` and \`$BB_BOX_WORKSPACE\`. The \`box_\` tools still work: they act as the person from Agents itself, not from the computer. Tell the person so, and that to deploy here they can work on a computer of their own (paired in Machines). Do not ask them for a token, and do not look for one.

A token ends after its hour, and when the thread is deleted or archived. A command that runs longer than half an hour may see \`401\` "This token has ended": run it again, and it is given a new one.
`;

/** The skill this plugin ships, in every thread of Agents on a bb box. */
export const boxSkills = bundledSkills([
  {
    name: "bb-box",
    description: SKILL_DESCRIPTION,
    body: SKILL_BODY,
    needsRealPrograms: true,
  },
]);

/**
 * The plugin: the skill, the variables and the token for a thread's commands, and the end of a
 * thread's tokens when it is deleted or archived.
 */
export const boxPlugin = definePlugin({
  manifest: {
    id: "bb-box",
    name: "This bb box",
    description:
      "The box's address, the workspace and a token for the thread's person in its commands, the box's own tools (its MCP server, as that person), and the skill bb-box.",
    requires: ["credentials", "skills"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    bb.add(skills.source, { id: "bb-box", skills: () => boxSkills });

    if (bb.realm === "app") {
      const end = ({ threadId }: { threadId: string }) =>
        endTokens(threadId).catch((error: unknown) =>
          bb.log.warn("A thread's bb box tokens could not be revoked", {
            threadId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      bb.on(threads.deleted, end);
      bb.on(threads.archived, end);
      return;
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;

    // The box's own MCP server, as the thread's person, whatever computer the thread is on.
    const platform = process.env["BB_PLATFORM_URL"] ?? "";
    if (platform !== "") {
      const box = boxConnection({
        url: `${platform.replace(/\/+$/, "")}/mcp`,
        auth: {
          async token() {
            const member = (await thread.info()).createdBy;
            if (member === null)
              throw new Error(
                "This thread acts for nobody, so it has no token for this bb box.",
              );
            return (await tokenFor(thread.id, member)).token;
          },
          ended: (token) => forgetEnded(thread.id, token),
        },
        offer: (extension) => bb.agent.extend(extension),
        warn: (message, fields) => bb.log.warn(message, fields),
      });
      // Whatever gives the agent a turn is a message sent to the thread: the tools are in before
      // it goes in, so the first turn has them.
      bb.on(threads.send, async (input, next) => {
        await box.ready();
        return next(input);
      });
      bb.onDispose(() => box.close());
    }

    const url = (process.env["BB_PUBLIC_URL"] ?? "").replace(/\/+$/, "");
    const workspace = process.env["BB_WORKSPACE"] ?? "";
    if (url === "" || workspace === "") return;

    bb.add(credentials.source, {
      id: "bb-box",
      async give(machine) {
        const plain = { env: boxEnv({ url, workspace }), files: [] };
        const member = (await thread.info()).createdBy;
        // Only on a computer of the thread's person's own: elsewhere its owner's programs, and
        // other people's threads there, could read a command's environment.
        if (member === null || machine.owner !== `user:${member}`) return plain;
        try {
          const { token } = await tokenFor(thread.id, member);
          return { env: boxEnv({ url, workspace, token }), files: [] };
        } catch (error) {
          // The command still runs, without it: its own failure says what was missing.
          bb.log.warn("A token for the thread's person could not be had", {
            reason: error instanceof Error ? error.message : String(error),
          });
          return plain;
        }
      },
      async secrets() {
        return aliveOf(thread.id).map((one) => ({
          name: TOKEN_NAME,
          value: one.token,
        }));
      },
    });
  },
});
