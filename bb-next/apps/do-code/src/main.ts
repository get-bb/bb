/**
 * Do Code's backend as a bb next app, started by the platform with the environment of
 * docs/protocol/2-calls.md. Every operation in `api.json` is one handler: the member the
 * platform vouched for becomes Do Code's caller, and Do Code decides the rest (what they are in
 * the thread the call names, what its feature allows) as it always has. A thread's events go out
 * on its `thread` topic as they happen; who may follow one is asked of Do Code each time.
 *
 * On SIGTERM it drains (`drain.ts`): it stops starting model requests and tool calls, waits a
 * little for the ones under way, then closes. What was cut short is taken up at the next start.
 *
 * Settings: `DOCODE_*` and the model keys the manifest lets through (`backend.env`), and
 * `BB_DO_CODE_WORKSPACE_NAME` for what the workspace is called.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Api,
  AppError,
  type Caller,
  type JsonSchema,
  type Operation,
  followRemovals,
  members,
  publish,
  revoke,
  serve,
  type Topic,
} from "@bb-next/app-kit";
import { nodeBuiltinPlugins } from "@do-code/builtin-plugins/node";
import { OpError } from "@do-code/plugin";
import type { Member } from "@do-code/server";
import { createNodeDeployment } from "@do-code/server/node";
import { ERRORS } from "./catalog.ts";

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set.`);
  return value;
};

/** The catalog this backend serves, as app-kit takes it: the schemas are the platform's. */
const catalog = JSON.parse(readFileSync(new URL("../api.json", import.meta.url), "utf8")) as {
  name: string;
  permissions: Api["permissions"];
  operations: Record<
    string,
    Omit<Operation, "input" | "output"> & { input: JsonSchema; output: JsonSchema }
  >;
  topics: Record<string, Omit<Topic, "events">>;
};
const api = {
  name: catalog.name,
  permissions: catalog.permissions,
  operations: Object.fromEntries(
    Object.entries(catalog.operations).map(([name, op]) => [
      name,
      { ...op, input: { json: op.input }, output: { json: op.output } },
    ]),
  ),
  topics: Object.fromEntries(
    Object.entries(catalog.topics).map(([name, topic]) => [name, { ...topic, events: {} }]),
  ),
} satisfies Api;

/**
 * The daemon people run on their own computers, as `pnpm --filter @do-code/daemon build` made
 * it. Where that has not been run there is nothing to hand out.
 */
const daemon = async () => {
  try {
    // @ts-ignore The file is made by the daemon's build, which a checkout may not have run.
    const built = await import("@do-code/server/daemon-bundle");
    return {
      version: built.DAEMON_VERSION as string,
      sha256: built.DAEMON_SHA256 as string,
      bundle: built.DAEMON_BUNDLE as string,
    };
  } catch {
    return undefined;
  }
};

/**
 * The platform sends calls to this backend only once it has answered `GET /bb/health`. Anything
 * published before then (a thread's `reread`, as a run cut short by a restart is taken up)
 * sends pages to read from a backend the platform does not call yet, which they are refused
 * (502). So nothing is published until the platform has asked, and a moment more for it to note
 * the answer.
 */
let markServing = () => {};
const serving = new Promise<void>((resolve) => (markServing = resolve));
const SERVING_AFTER_MS = 100;

const deployment = createNodeDeployment({
  dataDir: env("BB_DATA_DIR"),
  workspace: {
    id: env("BB_WORKSPACE"),
    name: process.env["BB_DO_CODE_WORKSPACE_NAME"] || "Do Code",
  },
  // Links the app hands out (a page, a file, the daemon's installer) are on its open routes.
  env: { DOCODE_BASE_URL: process.env["BB_OPEN_URL"], ...process.env },
  plugins: nodeBuiltinPlugins,
  daemon,
  live: {
    // A thread's events, in order: the publisher waits for each one's position.
    thread: async (threadId, event) => {
      await serving;
      return publish(api, "thread", threadId, event as never, { timeoutMs: 5000 });
    },
    member: async (userId, event) => {
      await serving;
      await publish(api, "member", userId, event as never, { timeoutMs: 5000 });
    },
    revoke: async (threadId, userId, message) => {
      await revoke(api, "thread", threadId, {
        ...(userId === null ? {} : { member: userId }),
        message,
      });
    },
  },
});

const memberOf = (caller: Caller): Member => ({
  id: caller.id,
  name: caller.name,
  email: caller.email,
  role: caller.role,
});

/** Do Code's failure as the error its operation declares; anything else is the backend's. */
const declared = (error: unknown): never => {
  if (error instanceof OpError) {
    throw new AppError(ERRORS[error.code as keyof typeof ERRORS] ?? "Invalid", error.message);
  }
  throw error;
};

const handlers = Object.fromEntries(
  Object.keys(api.operations).map((name) => [
    name,
    (input: unknown, caller: Caller) =>
      deployment.call(memberOf(caller), name, input).catch(declared),
  ]),
);

/**
 * Everyone the platform says is a member is one here before any call of theirs (a collaborator
 * is picked from them), and a member it removed is taken out, from a cursor kept with the data,
 * so that a removal made while this backend was down still reaches it.
 */
const removalsAt = join(env("BB_DATA_DIR"), "removals-cursor");
let unfollow = () => {};
const following = (async () => {
  for (const member of await members()) await deployment.admit(member);
  unfollow = followRemovals({
    after: existsSync(removalsAt) ? readFileSync(removalsAt, "utf8").trim() : "0",
    onRemoved: async (removed, cursor) => {
      for (const { id } of removed) await deployment.removeMember(id);
      writeFileSync(removalsAt, cursor);
    },
  });
})();
following.catch((error: unknown) => console.error("Reading the members failed:", error));

const server = serve(api, handlers as never, {
  maySubscribe: {
    thread: (key, caller) => deployment.mayRead(memberOf(caller), key),
  },
});
server.on("request", (request) => {
  if (request.url === "/bb/health") setTimeout(markServing, SERVING_AFTER_MS);
});

/** How long the drain waits for what is under way: within the manifest's `stopSeconds`. */
const DRAIN_MS = 6000;
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  unfollow();
  server.close();
  server.closeAllConnections();
  void deployment
    .drain(DRAIN_MS)
    .catch((error: unknown) => console.error("Draining failed:", error))
    .then(() => deployment.close())
    .finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
