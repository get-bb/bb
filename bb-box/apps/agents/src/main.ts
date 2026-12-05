/**
 * Agents' backend as a bb box app, started by the platform with the environment of
 * docs/protocol/2-calls.md. Every operation in `api.json` is one handler: the member the
 * platform vouched for becomes Agents' caller, and Agents decides the rest (what they are in
 * the thread the call names, what its feature allows) as it always has. A thread's events go out
 * on its `thread` topic as they happen; who may follow one is asked of Agents each time.
 *
 * On SIGTERM it drains (`drain.ts`): it stops starting model requests and tool calls, waits a
 * little for the ones under way, then closes. What was cut short is taken up at the next start.
 *
 * Settings: what the manifest lets through (`backend.env`: `AGENTS_*`, `OPENROUTER_API_KEY`, the
 * machine providers'). Not `AGENTS_EXTRA_MODELS_FOR`: it grants models by email address, and an email here is whatever
 * the person typed when they joined (platform-needs-inbox.md).
 *
 * Sign-ins to model providers are sealed, and Agents' links signed, under a key derived from
 * the app's own secret (`appSecret()`), which the platform keeps apart from the data folder.
 */
import { hkdfSync } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  type Api,
  AppError,
  appSecret,
  type Caller,
  type JsonSchema,
  type Operation,
  follow,
  followRemovals,
  publish,
  revoke,
  serve,
  type Topic,
} from "@bb-box/app-kit";
import { createModelAccessPlugin } from "@bb-box/agents-builtin-plugins/model-access/server.ts";
import { builtinPlugins } from "@bb-box/agents-builtin-plugins";
import { OpError } from "@bb-box/agents-plugin";
import type { Member } from "@bb-box/agents-server";
import { createNodeDeployment } from "@bb-box/agents-server/node";
import { injectHtmlRenderBootstrap } from "@bb-box/agents-shared/htmlRender";
import type { ThreadSummary } from "@bb-box/agents-protocol";
import { servedNames } from "./api.ts";
import { machinesApi } from "../../machines/src/api.ts";
import { machinesAppPlugin } from "./machines.ts";
import { boxPlugin } from "./box.ts";
import { ERRORS } from "./catalog.ts";

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new Error(`${name} is not set.`);
  return value;
};

/** The catalog this backend serves, as app-kit takes it: the schemas are the platform's. */
const catalog = JSON.parse(
  readFileSync(new URL("../api.json", import.meta.url), "utf8"),
) as {
  name: string;
  permissions: Api["permissions"];
  operations: Record<
    string,
    Omit<Operation, "input" | "output"> & {
      input: JsonSchema;
      output: JsonSchema;
    }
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
    Object.entries(catalog.topics).map(([name, topic]) => [
      name,
      { ...topic, events: {} },
    ]),
  ),
} satisfies Api;

/**
 * For a test of a platform that is slow to end a subscription, or refuses to for a while: while
 * the file `AGENTS_REVOKE_FAULT` names is there, each revoke adds a line to `<file>.tries`, and
 * then fails (the file says `refuse`) or waits until the file is gone (anything else).
 */
const revokeFault = process.env["AGENTS_REVOKE_FAULT"];
const revokeFaulted = async () => {
  if (
    revokeFault === undefined ||
    revokeFault === "" ||
    !existsSync(revokeFault)
  )
    return;
  appendFileSync(`${revokeFault}.tries`, "try\n");
  let says = "";
  try {
    says = readFileSync(revokeFault, "utf8").trim();
  } catch {
    return;
  }
  if (says === "refuse")
    throw new Error("The platform refused the revoke (AGENTS_REVOKE_FAULT).");
  while (existsSync(revokeFault))
    await new Promise((resolve) => setTimeout(resolve, 100));
};

/**
 * For a test: the model providers there are to sign in to, from a module of the test's own
 * (`AGENTS_TEST_MODEL_PROVIDERS`, a file exporting `providers()`), in place of the real ones,
 * so that no test reaches a real provider.
 */
const testProviders = process.env["AGENTS_TEST_MODEL_PROVIDERS"];
const builtin =
  testProviders === undefined || testProviders === ""
    ? builtinPlugins
    : await (async () => {
        const { providers } = (await import(testProviders)) as {
          providers: NonNullable<
            Parameters<typeof createModelAccessPlugin>[0]
          >["providers"];
        };
        return builtinPlugins.map((plugin) =>
          plugin.manifest.id === "model-access"
            ? createModelAccessPlugin({ providers })
            : plugin,
        );
      })();
// Threads work on a computer in the Machines app (machines.ts), and reach the box itself from
// their commands, with the skill that says how (box.ts).
const plugins = [...builtin, machinesAppPlugin, boxPlugin];

const deployment = createNodeDeployment({
  dataDir: env("BB_DATA_DIR"),
  // Links the app hands out (a page, a file) are on its open routes. What Agents keeps in
  // folders of its own is kept in the app's data folder, as its databases are: not under the
  // folder it was started in.
  env: {
    AGENTS_BASE_URL: process.env["BB_OPEN_URL"],
    ...process.env,
    AGENTS_DATA_DIR: env("BB_DATA_DIR"),
    AGENTS_EXTRA_MODELS_FOR: undefined,
    // Links Agents signs (a picture, a file, a page, a place to upload to) are on its open
    // routes, `/pages` and `/uploads` (app.json).
    AGENTS_LINKS_URL: env("BB_OPEN_URL"),
    AGENTS_AUTH_SECRET: Buffer.from(
      hkdfSync("sha256", appSecret(), "", "agents auth", 32),
    ).toString("base64url"),
    // A thread works on a computer of its starter's in Machines, or on none.
    AGENTS_SANDBOX: process.env["AGENTS_SANDBOX"] || "machines",
  },
  plugins,
  // A visual or a panel is served with Agents' own few lines in it, as Agents' server served
  // them: the page's theme, its links opened by the app, and its height posted to the frame
  // that shows it, which fits it (the frame cannot measure a page of another origin).
  decoratePage: injectHtmlRenderBootstrap,
  live: {
    // One item at a time, numbered by the backend (`ThreadMark`): one whose answer is late is
    // followed by a `reread`.
    thread: async (threadId, item) =>
      publish(api, "thread", threadId, item as never, {
        timeoutMs: 5000,
      }).catch((error: unknown) => {
        throw oneLine(error);
      }),
    member: async (userId, event) => {
      await publish(api, "member", userId, event as never, {
        timeoutMs: 5000,
      }).catch((error: unknown) => {
        throw oneLine(error);
      });
    },
    revoke: async (threadId, userId, message) => {
      await revokeFaulted();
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

/** Agents' failure as the error its operation declares; anything else is the backend's. */
const declared = (error: unknown): never => {
  if (error instanceof OpError) {
    throw new AppError(
      ERRORS[error.code as keyof typeof ERRORS] ?? "Invalid",
      error.message,
    );
  }
  throw error;
};

// Each operation is served under its name in the catalog, and called by Agents'.
const agentsNames = servedNames();
const handlers = Object.fromEntries(
  Object.keys(api.operations).map((name) => [
    name,
    (input: unknown, caller: Caller) =>
      deployment
        .call(memberOf(caller), agentsNames.get(name) ?? name, input)
        .catch(declared),
  ]),
);

// Use the same member-scoped thread directory as the app, not a platform-wide index.
handlers["items.list"] = async (_, caller) => {
  const pages = await Promise.all(
    [false, true].map((archived) =>
      deployment
        .call(memberOf(caller), "threads.list", { scope: "all", archived })
        .catch(declared),
    ),
  );
  return {
    items: pages.flatMap((page) =>
      (page as { threads: ThreadSummary[] }).threads.map((thread) => ({
        label: thread.title,
        detail: thread.ownerName ?? "",
        path: `/${thread.id}`,
        updatedAt: thread.updatedAt,
      })),
    ),
  };
};

/**
 * Each member the platform removed is taken out, followed from a cursor kept with the data ("0"
 * at first), so that a removal made while this backend was down still reaches it. A member is
 * one here from their first call (`Deployment.admit`), and one removed is never admitted again.
 */
const cursorOf = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8").trim() : "0";
const removalsAt = join(env("BB_DATA_DIR"), "removals-cursor");
const unfollowRemovals = followRemovals({
  after: cursorOf(removalsAt),
  onRemoved: async (removed, cursor) => {
    for (const { id } of removed) await deployment.removeMember(id);
    writeFileSync(removalsAt, cursor);
  },
});
let stopping = false;

/**
 * The commands a thread left running on a computer in Machines that ended (`jobs.watch`): the
 * thread is told, and looks at them now. Machines publishes them under this app's id, to this
 * backend alone. Followed until Agents stops, tried again while Machines cannot be asked (it is
 * starting, say); what was missed meanwhile a thread finds at its next look.
 */
let unfollowJobs: (() => void) | undefined;
const followJobs = async (attempt = 0): Promise<void> => {
  if (stopping) return;
  try {
    unfollowJobs = await follow(machinesApi, "jobs", env("BB_APP"), (event) => {
      void deployment.jobsEnded(event.scope, [event.job]).catch(() => {});
    });
    if (stopping) unfollowJobs();
  } catch {
    setTimeout(
      () => void followJobs(attempt + 1),
      Math.min(30_000, 500 * 2 ** attempt),
    ).unref();
  }
};
void followJobs();

/**
 * A failed publish as one line: once the platform stops answering (as it does while it stops),
 * every publish fails the same way, and a stack for each says nothing more.
 */
function oneLine(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const line = new Error(message);
  line.stack = `Error: ${message}`;
  return line;
}

/**
 * A request on one of the open routes, handed to Agents as a web request and answered with what
 * it says. Anyone on the network may ask: Agents answers nothing without a good signature.
 */
const openRoute =
  (route: "pages" | "uploads") =>
  async (
    request: IncomingMessage,
    response: ServerResponse,
    _caller: null,
    path: string,
  ) => {
    const query = new URL(request.url ?? "/", "http://backend").search;
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined) continue;
      for (const one of Array.isArray(value) ? value : [value])
        headers.append(name, one);
    }
    const withBody = request.method !== "GET" && request.method !== "HEAD";
    const answer = await deployment.serveLink(
      route,
      new Request(`http://backend${path === "" ? "/" : path}${query}`, {
        method: request.method ?? "GET",
        headers,
        ...(withBody
          ? { body: Readable.toWeb(request) as ReadableStream, duplex: "half" }
          : {}),
      } as RequestInit),
    );
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    if (answer.body === null || request.method === "HEAD") {
      await answer.body?.cancel().catch(() => {});
      response.end();
      return;
    }
    Readable.fromWeb(answer.body as never)
      .on("error", () => response.destroy())
      .pipe(response);
  };

/** The longest code and state a service's return may carry here, and an error's name. */
const RETURN_LIMITS = { code: 4096, state: 1024, error: 100 };

/**
 * The return from a connector's sign-in at its service (`/connectors/callback`, the address Do
 * Code registers with the service): the person's browser, with the service's `code` and `state`.
 * Nothing is finished here, as nobody here is known: the browser is sent on into Agents' page,
 * Settings, Skills and connectors, at the platform's own address, where the person who started
 * the sign-in finishes it as themselves (`connectors.authorize`). The store checks the state, and
 * that whoever finishes is who set out, as it always has; a state it is not waiting for, or one
 * used once already, is refused there. A service that says the person did not sign in is sent on
 * with its error's name.
 */
const connectorReturn = async (
  request: IncomingMessage,
  response: ServerResponse,
  _caller: null,
  path: string,
) => {
  const plain = (status: number, text: string) => {
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    response.end(`${text}\n`);
  };
  if (path !== "/callback") return plain(404, "Nothing here.");
  if (request.method !== "GET") return plain(405, "Only GET is answered here.");
  const query = new URL(request.url ?? "/", "http://backend").searchParams;
  const one = (name: keyof typeof RETURN_LIMITS) => {
    const values = query.getAll(name);
    return values.length === 1 &&
      values[0] !== "" &&
      values[0]!.length <= RETURN_LIMITS[name]
      ? values[0]!
      : undefined;
  };
  const state = one("state");
  const code = one("code");
  const error = one("error");
  const sent = new URLSearchParams();
  if (state !== undefined && code !== undefined) {
    sent.set("connector_code", code);
    sent.set("connector_state", state);
  } else if (error !== undefined && /^[A-Za-z0-9_.-]+$/.test(error)) {
    sent.set("connector_error", error);
  } else {
    return plain(400, "This is not the return from a service's sign-in.");
  }
  // On into the app, at the address the person came back to; never anywhere the request names.
  response.writeHead(303, {
    location: `/a/${env("BB_APP")}/settings/skills?${sent}`,
    "cache-control": "no-store",
    "content-type": "text/plain; charset=utf-8",
  });
  response.end("On to Agents.\n");
};

const server = serve(api, handlers as never, {
  maySubscribe: {
    thread: (key, caller) => deployment.mayRead(memberOf(caller), key),
  },
  open: {
    "/pages": { http: openRoute("pages") },
    "/uploads": { http: openRoute("uploads") },
    "/connectors": { http: connectorReturn },
  },
});
/** How long the drain waits for what is under way: within the manifest's `stopSeconds` (10). */
const DRAIN_MS = 6000;
/** How long closing (the actors) may take after the drain, before the process exits. */
const CLOSE_MS = 2500;
const stop = () => {
  if (stopping) return;
  stopping = true;
  unfollowRemovals();
  unfollowJobs?.();
  server.close();
  server.closeAllConnections();
  const bounded = (work: Promise<unknown>, ms: number, what: string) =>
    Promise.race([
      work.catch((error: unknown) => console.error(`${what} failed:`, error)),
      new Promise((resolve) =>
        setTimeout(() => {
          console.error(`${what} took more than ${ms} ms; going on.`);
          resolve(undefined);
        }, ms),
      ),
    ]);
  const drained = deployment
    .drain(DRAIN_MS)
    .then((report) =>
      console.log(
        `Stopping: drained for ${report.ms} ms. Model requests and tool calls under way: ` +
          `${report.inFlight}, in threads: ${report.threads}; cut: ${report.cut}; held for the ` +
          `next start: ${report.held}.`,
      ),
    );
  void bounded(drained, DRAIN_MS + 500, "Draining")
    .then(() => bounded(deployment.close(), CLOSE_MS, "Closing"))
    .finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
