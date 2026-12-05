import type { PluginDefinition } from "@bb-box/agents-plugin";
import type {
  ThreadState,
  ThreadSummary,
  ToolPart,
} from "@bb-box/agents-protocol";
import {
  createTestDeployment,
  type TestDeployment,
} from "@bb-box/agents-server/testing";
import { builtinPlugins } from "../index.ts";
import { STAND_IN, standInComputerPlugin } from "./stand-in-computer.ts";

export type Bb = TestDeployment;

/**
 * A deployment with every built-in plugin, a stand-in computer, the echo model and one person
 * signed up. `extra` are
 * plugins under test: each replaces the built-in one of its id, or is loaded after them all.
 */
export async function deployment(
  env: Record<string, string | undefined> = {},
  extra: readonly PluginDefinition[] = [],
  /** Its data, for one started again over what another left: a restart. */
  dataDir?: string,
): Promise<Bb> {
  // One given here stands in for the built-in one of the same id, in its place in the order:
  // a test hands in a plugin built with what it needs to watch (a judge, a fetch).
  const given = new Map(extra.map((plugin) => [plugin.manifest.id, plugin]));
  const listed = new Set(builtinPlugins.map((plugin) => plugin.manifest.id));
  const plugins = [
    ...builtinPlugins.map((plugin) => given.get(plugin.manifest.id) ?? plugin),
    standInComputerPlugin,
    ...extra.filter((plugin) => !listed.has(plugin.manifest.id)),
  ];
  const bb = await createTestDeployment({
    plugins,
    // Threads work on the stand-in computer unless a test says otherwise.
    env: { AGENTS_SANDBOX: STAND_IN, ...env },
    ...(dataDir === undefined ? {} : { dataDir }),
  });
  await bb.person("sawyer");
  return bb;
}

export const settled = (state: ThreadState) =>
  !state.busy &&
  state.status !== "working" &&
  state.messages.at(-1)?.role === "assistant";

/** Every tool call of a thread, in order. */
export const toolsOf = (state: ThreadState): ToolPart[] =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "tool" ? [part] : [])),
  );

let sent = 0;

/**
 * Have the echo model call a tool in a thread, and resolve with the thread once it has come to
 * rest. The echo model calls the tool a message of the form `/tool <name> <json>` names.
 */
export async function callTool(
  bb: Bb,
  threadId: string,
  name: string,
  args: Record<string, unknown>,
  user = "sawyer",
): Promise<{ state: ThreadState; call: ToolPart }> {
  const before = toolsOf(
    await bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`),
  ).length;
  await bb.api(user, "POST", `/api/v1/threads/${threadId}/messages`, {
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: `tool-${++sent}`,
  });
  const state = await bb.follow(
    user,
    threadId,
    (next) => settled(next) && toolsOf(next).length > before,
  );
  return { state, call: toolsOf(state).at(-1)! };
}

/** A thread of the person's own: private unless `body` says otherwise, so only they read it. */
export async function newThread(
  bb: Bb,
  user = "sawyer",
  body: object = {},
): Promise<ThreadSummary> {
  return bb.api<ThreadSummary>(user, "POST", "/api/v1/threads", {
    private: true,
    ...body,
  });
}
