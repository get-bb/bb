import { definePlugin, deny, doc, fail, threads } from "@do-code/plugin";
import { defineTool, GenerationTask, hook, section, ToolTask, Type } from "@do-code/plugin/agent";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { withTimeout } from "@do-code/runtime";
import { type Json, PULL_REQUEST_KIND, type Resource } from "@do-code/protocol";
import { approvals } from "../approvals/contract.ts";
import { credentials } from "../credentials/contract.ts";
import { git } from "../git/contract.ts";
import { machines } from "../machines/contract.ts";
import { open, seal } from "../model-access/seal.ts";
import { resources } from "../resources/contract.ts";
import {
  call,
  type Cadence,
  DEFAULT_CADENCE,
  unwatchedSteps,
  ghViewCommand,
  myPullRequests,
  nextRefreshAt,
  parsePullRequestUrl,
  placeFrom,
  type Read,
  readPullRequest,
  reason,
  repositoryOfRemote,
  stateFromGh,
  type Tags,
} from "./api.ts";
import {
  github,
  type GithubConnection,
  type MyPullRequests,
  type PullRequestData,
  type PullRequestState,
} from "./contract.ts";

/** What is kept of a connection beside its token: what GitHub said of the account. */
type Profile = {
  login: string;
  id: number;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
  scopes: string[] | null;
  expiresAt: number | null;
  connectedAt: number;
};
/** What is sealed: the token and the profile, so that a thread opens both at once. */
type Kept = { token: string; profile: Profile };

/**
 * A person's connection, kept in their own store (every operation of `github` is `own`). `sealed` opens only with the
 * deployment's secret; the profile beside it is what `connection` answers with. `device` is a
 * sign-in by code that is under way: its device code is sealed too.
 */
const ConnectionDoc = doc<{
  sealed: string | null;
  profile: Profile | null;
  device: { sealed: string; expiresAt: number; interval: number } | null;
}>("github.connection", () => ({ sealed: null, profile: null, device: null }));

/** What a thread remembers of reading its pull requests. No token, no profile. */
const PullsDoc = doc<{
  tags: Record<string, Tags>;
  refreshedAt: number;
  activityAt: number;
  /** Look again at the next wake-up, whatever the cadence says. */
  soon: boolean;
  /** The thread was found settled: nothing is read until something happens in it again. */
  stopped: boolean;
  /**
   * When its pull requests could last not be read through its machine (nobody connected
   * GitHub, and `gh` there would not show them). Zero: not so. They are left for a while then.
   */
  unreadableAt?: number;
  /**
   * They have been read through the thread's machine before: a computer that is away now
   * (asleep, offline) is asked again in a while, where a thread that never could is not.
   */
  viaMachine?: boolean;
}>("github.pulls", () => ({
  tags: {},
  refreshedAt: 0,
  activityAt: 0,
  soon: false,
  stopped: false,
}));

const PUSH_MS = 2 * 60_000;
/** Scopes asked for by the device flow: repositories and pull requests, and reading teams. */
const DEFAULT_SCOPES = "repo read:org";
const NOT_CONNECTED =
  "The person this thread belongs to has not connected GitHub. They connect it in Settings, under GitHub; then try again.";
/** A command that may have opened, pushed to or merged a pull request. */
const MENTIONS = /\bgh\s+pr\b|\bgit\s+push\b|\bmerge\b/;

const holderOf = (store: string) => `github:${store}`;

/** The caller's pull requests: a page's size, how long one is kept, and how deep search goes. */
const PR_PAGE_SIZE = 30;
const PR_PAGE_FRESH_MS = 60_000;
const MAX_PR_PAGES = 10;
const shown = (profile: Profile | null): GithubConnection =>
  profile === null
    ? { connected: false }
    : {
        connected: true,
        login: profile.login,
        ...(profile.name === null ? {} : { name: profile.name }),
        ...(profile.avatarUrl === null ? {} : { avatarUrl: profile.avatarUrl }),
        ...(profile.scopes === null ? {} : { scopes: profile.scopes }),
        ...(profile.expiresAt === null ? {} : { expiresAt: profile.expiresAt }),
        connectedAt: profile.connectedAt,
      };

const titleOf = (data: PullRequestData, title: string) =>
  `${data.owner}/${data.repo}#${data.number}${title === "" ? "" : `: ${title}`}`.slice(0, 200);

/**
 * GitHub, as the person. Each person connects their own account; a thread's pushes and pull
 * requests are its owner's, with the owner's access. The token is sealed with the person, is
 * given to no operation's answer and to no model, and reaches a command only as environment on
 * a sandbox, through the same door stored credentials take, masked by the same masker.
 */
export const githubPlugin = definePlugin({
  manifest: {
    id: "github",
    name: "GitHub",
    description:
      "Each person's own GitHub connection: pushes and pull requests from their threads, and the state of the pull requests a thread tracks.",
  },
  contracts: [github],
  server(bb: TrustedServerApi) {
    const place = placeFrom(bb.env);
    const secret = bb.env.DOCODE_AUTH_SECRET ?? "";
    const clientId = bb.env.DOCODE_GITHUB_CLIENT_ID ?? "";
    const scopes = bb.env.DOCODE_GITHUB_SCOPES ?? DEFAULT_SCOPES;
    const number = (name: string, otherwise: number) =>
      Number(bb.env[name]) > 0 ? Number(bb.env[name]) : otherwise;
    const cadence: Cadence = {
      activeMs: number("DOCODE_GITHUB_REFRESH_MS", DEFAULT_CADENCE.activeMs),
      idleMs: number("DOCODE_GITHUB_REFRESH_IDLE_MS", DEFAULT_CADENCE.idleMs),
      activeForMs: number("DOCODE_GITHUB_ACTIVE_FOR_MS", DEFAULT_CADENCE.activeForMs),
      unwatched:
        unwatchedSteps(bb.env.DOCODE_GITHUB_REFRESH_UNWATCHED) ?? DEFAULT_CADENCE.unwatched,
    };
    /** How long pull requests that `gh` on a machine would not show are left before it is asked again. */
    const unreadableMs = number("DOCODE_GITHUB_UNREADABLE_MS", 30 * 60_000);

    bb.add(approvals.ability, {
      id: "github:force-push",
      label: "Force-push a branch",
      description: "Overwrites what is on the remote. Pushing without force is not asked about.",
      tools: ["push"],
      when: (args) => args.force === true,
      default: "ask",
    });

    // ---- The person's connection, in their own store -------------------------------------
    const home = bb.store;
    if (bb.realm === "store" && home !== null) {
      const store = home.doc(ConnectionDoc);
      const holder = holderOf(home.id);
      /** A connection as it is answered: who, and whether a code can be had here. */
      const told = (profile: Profile | null): GithubConnection => ({
        ...shown(profile),
        deviceFlow: clientId !== "",
      });
      const mine = (caller: { user: string | null }) => {
        if (caller.user === null || home.person !== caller.user) {
          deny("A person's GitHub connection is theirs alone.");
        }
      };

      // Pages of the person's own pull requests, for the new thread page. GitHub allows a person
      // about 30 searches a minute, so a page is kept a minute and asked again with its ETag.
      // A new connection, or none, starts them over.
      const pages = new Map<string, { at: number; etag: string | null; answer: MyPullRequests }>();

      /** Ask GitHub whose token this is, and keep it sealed with what it said. */
      const keep = async (token: string): Promise<GithubConnection> => {
        const user = await call(place, token, "GET", "/user").catch(() => null);
        if (user === null) return fail("unavailable", "GitHub could not be reached.");
        if (user.status !== 200 || typeof user.json?.login !== "string") {
          return fail("invalid", `GitHub did not take that token: ${reason(user)}`);
        }
        const scoped = user.headers.get("x-oauth-scopes");
        const expires = Date.parse(
          user.headers.get("github-authentication-token-expiration") ?? "",
        );
        const profile: Profile = {
          login: user.json.login,
          id: Number(user.json.id),
          name: typeof user.json.name === "string" ? user.json.name : null,
          email:
            typeof user.json.email === "string" && user.json.email !== "" ? user.json.email : null,
          avatarUrl: typeof user.json.avatar_url === "string" ? user.json.avatar_url : null,
          scopes:
            scoped === null
              ? null
              : scoped
                  .split(",")
                  .map((one) => one.trim())
                  .filter(Boolean),
          expiresAt: Number.isFinite(expires) ? expires : null,
          connectedAt: bb.now(),
        };
        const sealed = await seal(secret, holder, { token, profile } satisfies Kept);
        pages.clear();
        await store.update((state) => {
          state.sealed = sealed;
          state.profile = profile;
          state.device = null;
        });
        bb.changed(github.connection);
        return told(profile);
      };

      bb.implement(github.connection, async (_input, { caller }) => {
        mine(caller);
        return told((await store.get()).profile);
      });
      bb.implement(github.connect, async ({ token }, { caller }) => {
        mine(caller);
        return keep(token.trim());
      });
      bb.implement(github.disconnect, async (_input, { caller }) => {
        mine(caller);
        pages.clear();
        await store.update((state) => {
          state.sealed = null;
          state.profile = null;
          state.device = null;
        });
        bb.changed(github.connection);
        return { ok: true as const };
      });

      /** One of the two calls of GitHub's device flow, which are on the site and not the API. */
      const device = (path: string, body: Record<string, string>) =>
        withTimeout(20_000, async (signal) => {
          const response = await fetch(`${place.webUrl}${path}`, {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          });
          return (await response.json().catch(() => ({}))) as Record<string, unknown>;
        });
      bb.implement(github.startConnect, async (_input, { caller }) => {
        mine(caller);
        if (clientId === "") {
          return fail(
            "unavailable",
            "This deployment has no GitHub app to sign in through: connect with a personal access token instead.",
          );
        }
        const answer = await device("/login/device/code", { client_id: clientId, scope: scopes });
        if (typeof answer.device_code !== "string" || typeof answer.user_code !== "string") {
          return fail("unavailable", "GitHub did not start a sign-in.");
        }
        const expiresAt = bb.now() + Number(answer.expires_in ?? 900) * 1000;
        const interval = Number(answer.interval ?? 5);
        const sealed = await seal(secret, `${holder}:device`, answer.device_code);
        await store.update((state) => {
          state.device = { sealed, expiresAt, interval };
        });
        return {
          userCode: answer.user_code,
          verificationUri: String(answer.verification_uri ?? `${place.webUrl}/login/device`),
          expiresAt,
          interval,
        };
      });
      bb.implement(github.pollConnect, async (_input, { caller }) => {
        mine(caller);
        const { device: under, profile } = await store.get();
        if (under === null) {
          return profile === null
            ? { status: "expired" as const }
            : { status: "done" as const, connection: told(profile) };
        }
        const drop = () =>
          store.update((state) => {
            state.device = null;
          });
        if (under.expiresAt <= bb.now()) {
          await drop();
          return { status: "expired" as const };
        }
        const answer = await device("/login/oauth/access_token", {
          client_id: clientId,
          device_code: await open<string>(secret, `${holder}:device`, under.sealed),
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        });
        if (typeof answer.access_token === "string") {
          return { status: "done" as const, connection: await keep(answer.access_token) };
        }
        if (answer.error === "authorization_pending") {
          return { status: "pending" as const, interval: under.interval };
        }
        if (answer.error === "slow_down") {
          const interval = Number(answer.interval ?? under.interval + 5);
          await store.update((state) => {
            if (state.device !== null) state.device.interval = interval;
          });
          return { status: "pending" as const, interval };
        }
        await drop();
        return {
          status: answer.error === "access_denied" ? ("denied" as const) : ("expired" as const),
        };
      });
      bb.implement(github.sealed, async () => ({
        sealed: (await store.get()).sealed,
        store: home.id,
      }));

      // The person's own pull requests, for the new thread page.
      bb.implement(github.pullRequests, async ({ page: asked, mergedSince }, { caller }) => {
        mine(caller);
        const { sealed } = await store.get();
        if (sealed === null) return { connected: false, items: [], nextPage: null };
        const page = Math.min(MAX_PR_PAGES, Math.max(1, Math.floor(asked ?? 1)));
        const since =
          page === 1 && mergedSince !== undefined && Number.isFinite(mergedSince)
            ? new Date(Math.floor(mergedSince / 1000) * 1000).toISOString().replace(".000Z", "Z")
            : null;
        const key = `${page}:${since ?? ""}`;
        const kept = pages.get(key);
        if (kept !== undefined && bb.now() - kept.at < PR_PAGE_FRESH_MS) return kept.answer;
        const { token, profile } = await open<Kept>(secret, holder, sealed);
        const search = (q: string, perPage: number, etag?: string) =>
          call(
            place,
            token,
            "GET",
            `/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${perPage}&page=${page}`,
            { etag },
          ).catch(() => null);
        const mineQuery = `is:pr author:${profile.login} archived:false`;
        const [answer, merged] = await Promise.all([
          search(mineQuery, PR_PAGE_SIZE, kept?.etag ?? undefined),
          since === null ? null : search(`${mineQuery} is:merged merged:>=${since}`, 1),
        ]);
        if (answer === null) return fail("unavailable", "GitHub could not be reached.");
        const mergedCount =
          merged?.status === 200 && Number.isFinite(Number(merged.json?.total_count))
            ? Number(merged.json.total_count)
            : kept?.answer.mergedSinceCount;
        if (answer.status === 304 && kept !== undefined) {
          const result = {
            ...kept.answer,
            ...(mergedCount === undefined ? {} : { mergedSinceCount: mergedCount }),
          };
          pages.set(key, { ...kept, at: bb.now(), answer: result });
          return result;
        }
        if (answer.status !== 200) {
          return fail("unavailable", `GitHub did not list pull requests: ${reason(answer)}`);
        }
        const total = Number(answer.json?.total_count ?? 0);
        const result: MyPullRequests = {
          connected: true,
          items: myPullRequests(answer.json),
          nextPage: page < MAX_PR_PAGES && page * PR_PAGE_SIZE < total ? page + 1 : null,
          ...(mergedCount === undefined ? {} : { mergedSinceCount: mergedCount }),
        };
        pages.set(key, { at: bb.now(), etag: answer.etag, answer: result });
        return result;
      });
    }

    // ---- A thread: its owner's connection, its pushes and its pull requests ---------------
    const thread = bb.thread;
    const threadId = thread?.id ?? "";
    const inThread = bb.realm === "thread" && thread !== null;
    const freshMs = number("DOCODE_GITHUB_FRESH_MS", 15_000);

    /** The owner's connection, opened. Asked again after a moment, so a disconnect is seen. */
    let read: { at: number; kept: Promise<Kept | null> } | undefined;
    const owner = (): Promise<Kept | null> => {
      if (!inThread) return Promise.resolve(null);
      if (read !== undefined && bb.now() - read.at < freshMs) return read.kept;
      const kept = (async () => {
        const info = await thread!.info();
        if (info.createdBy === null) return null;
        const { sealed, store } = await bb.call(github.sealed, {});
        if (sealed === null) return null;
        try {
          return await open<Kept>(secret, holderOf(store), sealed);
        } catch {
          bb.log.warn("A GitHub connection could not be opened", { store });
          return null;
        }
      })();
      read = { at: bb.now(), kept };
      kept.catch(() => {
        if (read?.kept === kept) read = undefined;
      });
      return kept;
    };

    /**
     * Who a call is for: the person who made it, or, for the agent and for work nobody asked
     * for, the person the thread is answering.
     */
    const askerOf = async (caller?: { user: string | null; door: string }) =>
      caller !== undefined && caller.door !== "agent" && caller.user !== null
        ? caller.user
        : (await thread!.info()).answering;

    /**
     * Whether the owner's connection serves this call. A person's own GitHub serves only their
     * own requests (as their own model sign-in does): what another member asks in their shared
     * thread is not pushed, opened, read or committed as them. Work nobody asked for is the
     * owner's.
     */
    const serves = async (caller?: { user: string | null; door: string }) => {
      if (!inThread) return false;
      const asker = await askerOf(caller);
      return asker === null || asker === (await thread!.info()).createdBy;
    };

    /** The owner's connection, where it serves this call; null where it does not, or is none. */
    const ownerFor = async (caller?: { user: string | null; door: string }) =>
      (await serves(caller)) ? owner() : null;

    const ownerName = async () => {
      const info = await thread!.info();
      return (
        (info.createdBy === null ? null : (await bb.person(info.createdBy))?.name) ?? "its owner"
      );
    };

    /** Said to another member who asks for what only the owner's connection could do. */
    const notYours = async () => {
      const name = await ownerName();
      return `This thread's GitHub is ${name}'s. A person's own GitHub connection serves only their own requests, so ${name}'s does not serve yours: ask ${name} to do it, or do it in a thread of your own.`;
    };

    /**
     * The computer of somebody's own that the thread works on, by name: one with its owner's
     * things on it, `gh` signed in among them. Null on a sandbox, which has `gh` signed in
     * only as an owner who connected GitHub, and with no machine.
     */
    const ownComputer = async (): Promise<string | null> => {
      if (!inThread) return null;
      const { machine } = await bb.call(machines.current, { threadId });
      return machine !== null && machine.realPrograms && machine.traits.state === "lived-in"
        ? machine.name
        : null;
    };

    /**
     * A pull request read through `gh` on the computer the thread works on: for a thread whose
     * owner has not connected GitHub here. Their own computer is signed in to GitHub already,
     * which is how their thread opened the pull request, and without this its state was never
     * read at all: it stayed "open" for good, and a thread whose pull request was merged or
     * closed never settled. A look, not work: nothing is woken for it. Throws when there is
     * no such computer, or `gh` there would not show the pull request.
     */
    const readOnMachine = async (data: PullRequestData): Promise<PullRequestState> => {
      const machine = await ownComputer();
      if (machine === null) throw new Error("No computer of the owner's to ask `gh` on");
      const outcome = await bb.call(machines.exec, {
        threadId,
        machine,
        command: ghViewCommand(data.url),
        env: { GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
        timeoutMs: 20_000,
        wake: false,
      });
      const state = outcome.exitCode === 0 ? stateFromGh(outcome.output, bb.now()) : undefined;
      if (state === undefined) {
        throw new Error(
          `\`gh\` on ${machine} would not show ${data.owner}/${data.repo}#${data.number}`,
        );
      }
      return state;
    };

    /** Read one pull request: as the owner where they connected GitHub, else through `gh`. */
    const readOne = async (
      kept: Kept | null,
      data: PullRequestData,
      before: { state: PullRequestState | undefined; tags: Tags },
    ): Promise<Read> => {
      if (kept !== null) return readPullRequest(place, kept.token, data, before, bb.now());
      const state = await readOnMachine(data);
      const told = (one: PullRequestState) => JSON.stringify({ ...one, syncedAt: 0 });
      const same = before.state !== undefined && told(before.state) === told(state);
      return { state: same ? undefined : state, tags: {}, requests: 1, notModified: same ? 1 : 0 };
    };

    /** What a pull request resource says of where it is; one tracked by hand says it in words. */
    const dataOf = (resource: Resource): PullRequestData | null => {
      const data = resource.data as Partial<PullRequestData> | null;
      if (
        typeof data?.host === "string" &&
        typeof data.owner === "string" &&
        typeof data.repo === "string" &&
        typeof data.number === "number" &&
        typeof data.url === "string"
      ) {
        return data as PullRequestData;
      }
      return parsePullRequestUrl(
        `${resource.detail ?? ""} ${resource.title} ${JSON.stringify(resource.data ?? "")}`,
        place,
      );
    };

    bb.add(resources.kind, {
      kind: PULL_REQUEST_KIND,
      label: "Pull request",
      async derive(resource, context) {
        const data = dataOf(resource);
        const kept = await owner();
        if (data === null || (kept === null && (await ownComputer()) === null)) return undefined;
        const { state } = await readOne(kept, data, { state: undefined, tags: {} });
        // One the agent tracked by its address alone is given what a list needs to show it.
        if ((resource.data as { url?: unknown } | null)?.url !== data.url && state !== undefined) {
          await bb.call(resources.update, {
            ...context,
            resourceId: resource.id,
            data,
            title: titleOf(data, state.title),
            detail: data.url,
          });
        }
        return state as unknown as Json | undefined;
      },
      actions: [
        { id: "open", label: "Open on GitHub" },
        { id: "refresh", label: "Refresh" },
      ],
      // Refreshing is what follows any action; opening is the address, which the app follows.
      async act(resource, action) {
        return action === "open" ? (dataOf(resource)?.url ?? undefined) : undefined;
      },
    });

    if (!inThread) return;
    const pulls = thread!.doc(PullsDoc);

    bb.add(credentials.source, {
      id: "github",
      async give(machine) {
        // A machine with somebody's things on it has its owner's own git and `gh`.
        if (machine.traits.state !== "blank") return { env: {}, files: [] };
        // Nothing of the owner's for a command run for another member: not their token, and
        // not their name on the commits.
        const kept = await ownerFor();
        if (kept === null) return { env: {}, files: [] };
        const { token, profile } = kept;
        const name = profile.name ?? profile.login;
        const email = profile.email ?? `${profile.id}+${profile.login}@users.noreply.github.com`;
        const helper = `credential.https://${place.host}.helper`;
        const who = {
          GIT_AUTHOR_NAME: name,
          GIT_AUTHOR_EMAIL: email,
          GIT_COMMITTER_NAME: name,
          GIT_COMMITTER_EMAIL: email,
        };
        // The token only on a machine that is this thread's alone. On one everyone
        // shares, a teammate's thread could read it out of a command's environment: there
        // commits are still the owner's, and pushing and pull requests go through the tools,
        // which keep the token here.
        if (!machine.owner.startsWith("thread:")) {
          return { env: who, files: [] };
        }
        return {
          env: {
            GH_TOKEN: token,
            GITHUB_TOKEN: token,
            ...(place.host === "github.com"
              ? {}
              : { GH_HOST: place.host, GH_ENTERPRISE_TOKEN: token }),
            // Git's credentials for the host, from the environment alone: nothing is written.
            // The empty value first drops any helper the machine has for the host.
            GIT_CONFIG_COUNT: "2",
            GIT_CONFIG_KEY_0: helper,
            GIT_CONFIG_VALUE_0: "",
            GIT_CONFIG_KEY_1: helper,
            GIT_CONFIG_VALUE_1:
              '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GH_TOKEN"; }; f',
            GIT_TERMINAL_PROMPT: "0",
            ...who,
          },
          files: [],
        };
      },
      async secrets() {
        const kept = await owner().catch(() => null);
        return kept === null ? [] : [{ name: "GH_TOKEN", value: kept.token }];
      },
    });

    bb.implement(github.status, async (_input, { caller }) => {
      const kept = await ownerFor(caller);
      return kept === null ? { connected: false } : { connected: true, login: kept.profile.login };
    });

    const tracked = async (): Promise<Resource[]> =>
      (await bb.call(resources.list, { threadId })).resources.filter(
        (one) => one.kind === PULL_REQUEST_KIND,
      );
    const over = (resource: Resource) =>
      ["merged", "closed"].includes((resource.state as { state?: string } | null)?.state ?? "");

    /** Something happened here: pull requests are read often again, and a stop is undone. */
    const stirred = async (soon = false) => {
      const now = bb.now();
      const state = await pulls.get();
      const unreadable = (state.unreadableAt ?? 0) > 0;
      if (!soon && !state.stopped && !unreadable && now - state.activityAt < 30_000) return;
      // With no pull request that is still open there is nothing to read more often, and nothing
      // is written down: this is asked at every message and every round of tools of every
      // thread, and most threads have none. Tracking one stirs the thread itself (`soon`).
      if (!soon && (await tracked()).every(over)) return;
      await pulls.update((next) => {
        next.activityAt = now;
        next.stopped = false;
        // Whatever kept `gh` from showing them may be over: they are asked about again.
        next.unreadableAt = 0;
        // Read at the next wake-up, which also tells the thread list what was found.
        if (soon) next.soon = true;
      });
    };

    // A message began a run, or was added to one: the thread is being worked in again, and its
    // pull requests are read as often as that, whatever its agent goes on to do.
    bb.on(threads.active, () =>
      stirred().catch((error: unknown) =>
        bb.log.warn("A thread at work again could not be noted", { reason: String(error) }),
      ),
    );

    /** Read every pull request that is not over, conditionally, and write down what changed. */
    const refresh = async () => {
      const counts = { checked: 0, changed: 0, notModified: 0, requests: 0 };
      const kept = await owner();
      const open = (await tracked()).filter((one) => !over(one));
      const { tags } = await pulls.get();
      const next: Record<string, Tags> = {};
      // With nobody to read them as, they are read through `gh` on the owner's own computer,
      // where the thread works on one; and are left for a while where that does not work.
      const through = kept === null ? await ownComputer().catch(() => null) : null;
      // The computer they were read through is away: looked for again in a while.
      let unreadable = kept === null && through === null && (await pulls.get()).viaMachine === true;
      for (const resource of kept === null && through === null ? [] : open) {
        if (unreadable) break;
        const data = dataOf(resource);
        if (data === null) continue;
        counts.checked++;
        try {
          const before = resource.state as unknown as PullRequestState | undefined;
          const found = await readOne(kept, data, {
            state: before,
            tags: tags[resource.id] ?? {},
          });
          counts.requests += found.requests;
          counts.notModified += found.notModified;
          next[resource.id] = found.tags;
          if (found.state === undefined) continue;
          counts.changed++;
          await bb.call(resources.update, {
            threadId,
            resourceId: resource.id,
            state: found.state as unknown as Json,
            data,
            title: titleOf(data, found.state.title),
          });
        } catch (error) {
          next[resource.id] = tags[resource.id] ?? {};
          // What stops `gh` showing one (not installed, not signed in, the computer away) stops
          // it showing the rest.
          if (kept === null) unreadable = true;
          bb.log.warn("A pull request could not be read", { reason: String(error) });
        }
      }
      await pulls.update((state) => {
        state.tags = next;
        state.refreshedAt = bb.now();
        state.soon = false;
        state.unreadableAt = unreadable ? bb.now() : 0;
        if (through !== null) state.viaMachine = true;
      });
      if (counts.changed > 0) bb.emit(resources.changed, { threadId });
      return counts;
    };
    bb.implement(github.refresh, refresh);

    /**
     * When they are next read. A thread nobody has open is read less often the longer it has
     * been quiet (`Cadence`); the host asks again when someone opens it, which is what makes an
     * opened thread's pull requests current.
     */
    const dueAt = async (state: { refreshedAt: number; activityAt: number }) =>
      nextRefreshAt(state, bb.now(), cadence, await thread!.watched());

    bb.wake({
      async tick() {
        const state = await pulls.get();
        if (state.stopped || (await tracked()).every(over)) return;
        if (!state.soon && bb.now() < (await dueAt(state))) return;
        if (!state.soon && bb.now() < (state.unreadableAt ?? 0) + unreadableMs) return;
        // A settled thread's pull requests are left alone until something happens in it.
        const summary = await bb.call(threads.get, { threadId }).catch(() => null);
        if (summary !== null && summary.settledAt != null) {
          await pulls.update((next) => {
            next.stopped = true;
          });
          return;
        }
        await refresh();
      },
      // Looking again is not work: it does not keep the thread from being at rest.
      next: async () => {
        const state = await pulls.get();
        if (state.stopped || (await tracked()).every(over)) return null;
        // Nobody to read them as, and no computer of the owner's to ask `gh` on: the next
        // thing that happens here asks again.
        if (
          (await owner().catch(() => null)) === null &&
          (await ownComputer().catch(() => null)) === null &&
          state.viaMachine !== true
        ) {
          return null;
        }
        if (state.soon) return bb.now();
        return Math.max(
          await dueAt(state),
          (state.unreadableAt ?? 0) > 0 ? state.unreadableAt! + unreadableMs : 0,
        );
      },
    });

    /** Put a pull request on the list, with what could be read of it. */
    const track = async (
      found_: PullRequestData,
      made: boolean,
      by: "user" | "agent" = "agent",
    ): Promise<Resource> => {
      // Who linked it is said once, by whoever linked it first: tracking it again keeps that.
      const before = (await tracked()).find((resource) => dataOf(resource)?.url === found_.url);
      const linkedBy = (before?.data as Partial<PullRequestData> | null)?.linkedBy ?? by;
      const data: PullRequestData = { ...found_, linkedBy };
      const kept = await owner();
      // With no connection it is read through `gh` on the owner's computer, if it can be.
      const found =
        kept === null
          ? await readOne(null, data, { state: undefined, tags: {} }).catch(() => undefined)
          : await readPullRequest(
              place,
              kept.token,
              data,
              { state: undefined, tags: {} },
              bb.now(),
            );
      const resource = await bb.call(resources.track, {
        threadId,
        kind: PULL_REQUEST_KIND,
        title: titleOf(data, found?.state?.title ?? ""),
        detail: data.url,
        data,
        key: data.url,
        ...(made ? { ownership: "owned" as const } : {}),
        ...(found?.state === undefined ? {} : { state: found.state as unknown as Json }),
      });
      if (found !== undefined) {
        await pulls.update((state) => {
          state.tags[resource.id] = found.tags;
        });
      }
      await stirred(true);
      return resource;
    };

    bb.implement(github.track, async ({ url }, { caller }) => {
      const data = parsePullRequestUrl(url, place);
      if (data === null) {
        return fail("invalid", `That is not a pull request's address on ${place.host}.`);
      }
      // A pull request on the list is read as the owner from then on.
      if (!(await serves(caller))) return deny(await notYours());
      return track(data, false, caller.door === "agent" || caller.user === null ? "agent" : "user");
    });

    /** Push the branch of the work a call means, and say where it went. */
    const push = async (
      input: { resourceId?: string; setUpstream?: boolean; force?: boolean },
      caller: { user: string | null; door: string },
    ) => {
      const work = await bb.call(git.status, {
        threadId,
        ...(input.resourceId === undefined ? {} : { resourceId: input.resourceId }),
      });
      const { machines: usable } = await bb.call(machines.usable, { threadId });
      const machine = usable.find((one) => one.name === work.machine);
      // A sandbox has no login of its own: it pushes as the owner, and so does their own
      // computer. Either is theirs to push from, and no one else's.
      const asOwner =
        machine?.traits.state === "blank" ||
        machine?.owner === `user:${(await thread!.info()).createdBy}`;
      if (asOwner && !(await serves(caller))) return deny(await notYours());
      if (machine?.traits.state === "blank" && (await owner()) === null) {
        return fail("unavailable", NOT_CONNECTED);
      }
      const flags = [
        ...(input.force === true ? ["--force-with-lease"] : []),
        ...(input.setUpstream === false ? [] : ["-u"]),
      ].join(" ");
      const script = [
        `branch=$(git symbolic-ref --short -q HEAD) || { echo "This work is not on a branch."; exit 2; }`,
        `remote=$(git config "branch.$branch.remote" 2>/dev/null)`,
        `{ [ -n "$remote" ] && [ "$remote" != "." ]; } || remote=$(git remote | head -n 1)`,
        `[ -n "$remote" ] || { echo "The repository has no remote to push to."; exit 2; }`,
        `git push ${flags} "$remote" "$branch" 2>&1 || exit 1`,
        `echo "--pushed"; echo "remote=$remote"; echo "url=$(git remote get-url "$remote")"`,
        `echo "branch=$branch"; echo "subject=$(git log -1 --format=%s)"`,
      ].join("\n");
      const outcome = await bb.call(machines.exec, {
        threadId,
        machine: work.machine,
        cwd: work.path,
        command: script,
        timeoutMs: PUSH_MS,
      });
      const [said = "", fields = ""] = outcome.output.split("--pushed\n");
      if (outcome.exitCode !== 0 || !outcome.output.includes("--pushed\n")) {
        const why = outcome.timedOut ? "it took too long" : said.trim().slice(-2000) || "no output";
        return fail("conflict", `The push failed: ${why}`);
      }
      const field = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(fields)?.[1] ?? "";
      await bb.call(resources.refresh, { threadId, resourceId: work.resourceId }).catch(() => {});
      return {
        resourceId: work.resourceId,
        branch: field("branch"),
        remote: field("remote"),
        address: field("url"),
        subject: field("subject"),
        base: work.state.base,
        message: `Pushed ${field("branch")} to ${field("remote")}.`,
      };
    };
    bb.implement(github.push, async (input, { caller }) => {
      const { resourceId, branch, remote, message } = await push(input, caller);
      return { resourceId, branch, remote, message };
    });

    bb.implement(github.openPullRequest, async (input, { caller }) => {
      if (!(await serves(caller))) return deny(await notYours());
      const kept = await owner();
      if (kept === null) return fail("unavailable", NOT_CONNECTED);
      const pushed = await push(
        input.resourceId === undefined ? {} : { resourceId: input.resourceId },
        caller,
      );
      const named = /^([\w.-]+)\/([\w.-]+)$/.exec(input.repository ?? "");
      const repository =
        named === null ? repositoryOfRemote(pushed.address) : { owner: named[1]!, repo: named[2]! };
      if (repository === null) {
        return fail(
          "invalid",
          `The remote (${pushed.address}) does not say which GitHub repository it is: say it with repository, as owner/repo.`,
        );
      }
      const { owner: org, repo } = repository;
      const path = `/repos/${org}/${repo}`;
      // The base as the worktree knows it is a ref of the clone: `origin/main` is `main` there.
      let base = input.base ?? pushed.base?.replace(new RegExp(`^${pushed.remote}/`), "") ?? "";
      if (base === "") {
        const about = await call(place, kept.token, "GET", path);
        base = typeof about.json?.default_branch === "string" ? about.json.default_branch : "main";
      }
      const made = await call(place, kept.token, "POST", `${path}/pulls`, {
        body: {
          title: input.title ?? (pushed.subject || pushed.branch),
          head: pushed.branch,
          base,
          ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.draft === true ? { draft: true } : {}),
        },
      });
      let pull = made.status === 201 ? made.json : null;
      if (pull === null && made.status === 422 && /already exists/i.test(reason(made))) {
        const there = await call(
          place,
          kept.token,
          "GET",
          `${path}/pulls?state=open&head=${encodeURIComponent(`${org}:${pushed.branch}`)}`,
        );
        pull = Array.isArray(there.json) ? (there.json[0] ?? null) : null;
      }
      if (pull === null)
        return fail("conflict", `GitHub did not open the pull request: ${reason(made)}`);
      const data: PullRequestData = {
        host: place.host,
        owner: org,
        repo,
        number: Number(pull.number),
        url: String(pull.html_url ?? `${place.webUrl}/${org}/${repo}/pull/${pull.number}`),
      };
      const resource = await track(data, made.status === 201);
      return {
        resourceId: resource.id,
        url: data.url,
        number: data.number,
        created: made.status === 201,
        message:
          made.status === 201
            ? `Opened ${data.url} as ${kept.profile.login}.`
            : `${data.url} was already open for ${pushed.branch}; it is tracked now.`,
      };
    });

    const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });
    const line = (resource: Resource) => {
      const state = resource.state as unknown as PullRequestState | undefined;
      return state === undefined
        ? `${resource.title} (not read yet)`
        : `${resource.title} [${state.draft && state.state === "open" ? "draft" : state.state}; checks ${state.checks.state}; review ${state.review ?? "none"}; ${state.head} -> ${state.base}] ${resource.detail ?? ""}`;
    };
    let mentioned = false;

    bb.agent.extend({
      sections: [
        section("github", async () => {
          if (!(await serves().catch(() => false))) {
            return `GitHub: this thread's GitHub connection is ${await ownerName()}'s own, and serves only their requests. This request is someone else's, so \`push\` and \`pull_request\` are not for it, and git and \`gh\` on a sandbox are not signed in for it. Say so if they are asked for.`;
          }
          const kept = await owner().catch(() => null);
          return [
            kept === null
              ? "GitHub: the person this thread belongs to has not connected GitHub. On a sandbox, `push` and `pull_request` fail until they connect it in Settings, under GitHub; say so instead of trying other ways in."
              : `GitHub: connected as ${kept.profile.login}. Pushes, commits and pull requests from this thread are theirs. On a sandbox, git and \`gh\` are already signed in as them; you are never shown the token and must not ask for one.`,
            "Push with `push` and open a pull request with `pull_request` only when the person asked for it. A pull request you opened another way (with `gh`, say) is put on the thread's list with `pull_request` and action `track`, so that people see its state and the thread settles when it is merged.",
          ].join("\n");
        }),
      ],
      tools: [
        defineTool({
          name: "pull_request",
          description:
            "Open a pull request for the branch of a tracked worktree (it is pushed first), track one that exists by its address, or read the state of the ones this thread tracks.",
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("open"),
              Type.Literal("track"),
              Type.Literal("status"),
            ]),
            title: Type.Optional(
              Type.String({ description: "For open. Default: the last commit's subject." }),
            ),
            body: Type.Optional(Type.String({ description: "For open: the description." })),
            base: Type.Optional(
              Type.String({ description: "For open: the branch to merge into." }),
            ),
            draft: Type.Optional(Type.Boolean({ description: "For open: as a draft." })),
            repository: Type.Optional(
              Type.String({ description: "For open: owner/repo, where the remote does not say." }),
            ),
            resourceId: Type.Optional(
              Type.String({ description: "For open: the worktree, by its id." }),
            ),
            url: Type.Optional(
              Type.String({ description: "For track: the pull request's address." }),
            ),
          }),
          execute: async (args) => {
            try {
              if (args.action === "status") {
                await refresh();
                const all = await tracked();
                return text(
                  all.length === 0 ? "No pull request is tracked." : all.map(line).join("\n"),
                );
              }
              if (args.action === "track") {
                if (args.url === undefined) return { ...text("track needs a url"), isError: true };
                return text(
                  `Tracking ${line(await bb.call(github.track, { threadId, url: args.url }))}`,
                );
              }
              const { action: _action, url: _url, ...rest } = args;
              const opened = await bb.call(github.openPullRequest, { threadId, ...rest });
              return text(opened.message);
            } catch (error) {
              return {
                ...text(error instanceof Error ? error.message : String(error)),
                isError: true,
              };
            }
          },
        }),
      ],
      hooks: [
        hook(ToolTask, {
          async afterTool(call) {
            const command =
              typeof call.arguments?.command === "string" ? call.arguments.command : "";
            if (call.name === "bash" && MENTIONS.test(command)) mentioned = true;
            return undefined;
          },
        }),
        hook(GenerationTask, {
          // A command that pushed or merged may have changed a pull request: look now, and
          // not when the cadence next comes round.
          async afterTools() {
            try {
              await stirred();
              if (!mentioned) return;
              mentioned = false;
              await refresh();
            } catch (error) {
              bb.log.warn("Pull requests could not be read again", { reason: String(error) });
            }
          },
        }),
      ],
    });
  },
});
