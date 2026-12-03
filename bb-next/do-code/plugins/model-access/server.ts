import {
  definePlugin,
  deny,
  doc,
  fail,
  models as modelsContract,
  threadHost,
} from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { withTimeout } from "@do-code/runtime";
import { isPersonalWorkspace, type ModelOption, personalWorkspaceId } from "@do-code/protocol";
import type { AuthEvent, AuthInteraction, AuthPrompt, Credential } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import {
  type Account as AccountOption,
  type AccountRef,
  modelAccess,
  type Payer,
  type ProviderInfo,
  type Resolved,
  type Scope,
  type SignIn,
  type Step,
} from "./contract.ts";
import { isExtraModel } from "./extra-models.ts";
import {
  inOfferedOrder,
  isFeatured,
  modelOption,
  modelProviders,
  nameOf,
  signInMethods,
} from "./providers.ts";
import { open, seal } from "./seal.ts";

/** How long someone has to finish a sign-in before it is given up. */
const SIGN_IN_TTL_MS = 15 * 60_000;
/** Sign-ins under way with one holder. Each may poll a provider. */
const MAX_SIGN_INS = 4;
/** The longest a request waits for a sign-in to move before it is answered as it stands. */
const MAX_WAIT_MS = 25_000;
/** How long starting or answering waits for a sign-in to reach its next step. */
const REST_MS = 2_000;
/** A token with less than this left is exchanged for a new one before a thread is handed it. */
const FRESH_MS = 10 * 60_000;
const REFRESH_TIMEOUT_MS = 15_000;
const MAX_ERROR_CHARS = 400;

/**
 * Which of a provider's own choices is made for the person, where only one of them can work
 * from a page. Anthropic's other way ends at an address on the machine that asked, which is the
 * server here and not the person's.
 */
const CHOSEN: Record<string, string> = { anthropic: "copy_code" };

type By = { id: string | null; name: string };
type Kept = {
  sealed: string;
  type: Credential["type"];
  by: By;
  at: number;
  expires?: number;
  /** The provider, where the account's id is not the provider's own. */
  provider?: string;
  label?: string;
};
type Book = {
  /** Sign-ins, by account id. The first account with a provider has the provider's id. */
  items: Record<string, Kept>;
  device: string | null;
  /**
   * The account a holder's threads use for a provider where they chose none. A person's may be
   * an account of a workspace's (`workspaceId`), used by their threads in that workspace.
   */
  defaults?: Record<string, AccountRef>;
};

/** Between a provider's id and the rest of an account's id: `anthropic~1a2b3c4d`. */
const ACCOUNT_SEP = "~";
/** The provider an account is with, by its id. */
const providerOfAccount = (id: string): string =>
  id.includes(ACCOUNT_SEP) ? id.slice(0, id.indexOf(ACCOUNT_SEP)) : id;
const providerOfKept = (id: string, kept: Kept | undefined): string =>
  kept?.provider ?? providerOfAccount(id);
/** A holder's accounts with a provider: its first one, then the rest as they were added. */
const accountsOf = (state: Book, providerId: string): [string, Kept][] =>
  Object.entries(state.items)
    .filter(([id, kept]) => providerOfKept(id, kept) === providerId)
    .sort(([a, x], [b, y]) => (a === providerId ? -1 : b === providerId ? 1 : x.at - y.at));
const labelOf = (_state: Book, from: Provider, _id: string, kept: Kept): string =>
  kept.label ?? nameOf(from);
const BookDoc = doc<Book>("model-access.sign-ins", () => ({ items: {}, device: null }));
/** The account a thread chose for each provider, where it chose one. */
const ChoiceDoc = doc<{ by: Record<string, AccountRef> }>("model-access.choice", () => ({
  by: {},
}));
const PayersDoc = doc<{ by: Record<string, Payer> }>("model-access.payers", () => ({ by: {} }));

type Running = {
  step: Step;
  by: By;
  readonly abort: AbortController;
  answer: { id: string; resolve(value: string): void; reject(error: Error): void } | undefined;
  waiting: Set<() => void>;
  ended: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/** What a provider said went wrong, without the trace some of them append to it. */
export function reason(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? error.cause : undefined;
  // pi wraps what a provider's sign-in threw; the cause is what says why.
  if (cause instanceof Error && cause.message !== "") text = cause.message;
  const trace = text.indexOf("; stack=");
  if (trace !== -1) text = text.slice(0, trace);
  text = withoutSecrets(text.replace(/\s+/g, " ").trim());
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

/** Where a provider's words leave out what might be a secret. */
const NOT_SHOWN = "[not shown]";
/**
 * A provider's error without what may be a token or a code in it, for a step, a thread or a log
 * line: some put the body of a token endpoint's answer in their error (pi's Anthropic,
 * `body=...`), or the answer itself as JSON (pi's OpenAI Codex, when a field is missing), and
 * that answer can hold the tokens. So a body and anything in braces are not shown, nor is any
 * run of 24 or more letters and digits with a digit in it, which is what tokens, codes and keys
 * look like and words do not.
 */
export function withoutSecrets(text: string): string {
  return text
    .replace(/\bbody=[^;]*/g, `body=${NOT_SHOWN}`)
    .replace(/\{.*\}/g, NOT_SHOWN)
    .replace(/[A-Za-z0-9_\-+=~]{24,}/g, (run) => (/[0-9]/.test(run) ? NOT_SHOWN : run));
}

const DEPLOYMENT: Payer = { paidBy: "deployment", subscription: false };

/** A setting that is a list: its entries, comma-separated. */
const listed = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

export type ModelAccessOptions = {
  /** The providers there are to sign in to. Default: every one pi has that a page can sign in to. */
  readonly providers?: () => readonly Provider[];
};

/**
 * Sign-ins to model providers: a person's own, kept with their personal workspace, and a
 * workspace's, for everyone in it. A thread runs on its owner's sign-in where there is one,
 * else its workspace's, else the deployment's key. Its owner's only for what its owner asks:
 * what another member asks in it runs on the workspace's.
 */
export function createModelAccessPlugin(options: ModelAccessOptions = {}) {
  let catalog: readonly Provider[] | undefined;
  // The deployment's settings, as a realm is given them when it starts.
  let settings: Readonly<Record<string, string | undefined>> = {};
  // `DOCODE_EXTRA_MODELS` adds models to a provider's own list (`extra-models.ts`).
  const providers = () =>
    (catalog ??= options.providers?.() ?? modelProviders(listed(settings.DOCODE_EXTRA_MODELS)));
  const provider = (id: string | undefined): Provider => {
    const found = providers().find((entry) => entry.id === id);
    if (found === undefined) fail("not_found", "There is no such model provider.");
    return found as Provider;
  };

  return definePlugin({
    manifest: {
      id: "model-access",
      name: "Model sign-ins",
      description:
        "Sign-ins to model providers, a person's own and a workspace's: a Claude or ChatGPT subscription through the provider's own sign-in, or a key.",
    },
    contracts: [modelAccess],
    server(api) {
      const bb = api as TrustedServerApi;
      settings = bb.env;
      const secret = () => bb.env.DOCODE_AUTH_SECRET ?? "";
      if (bb.realm === "app") return gateway(bb);
      if (bb.realm === "workspace") return holder(bb, secret);
      return thread(bb, secret);
    },
  });

  /** The gateway: who may, and which holder. */
  function gateway(bb: TrustedServerApi) {
    const db = bb.db;
    if (db === null) return;
    /** As the plugin itself, so the call goes to the workspace it names and not the caller's. */
    const held = <T>(input: Parameters<typeof call>[0]): Promise<T> =>
      new Promise<T>((resolve, reject) =>
        bb.background(() => call(input).then((out) => resolve(out as T), reject)),
      );
    const call = (input: {
      workspaceId: string;
      action: string;
      scope: Scope;
      provider?: string;
      kind?: "subscription" | "key";
      accountId?: string;
      label?: string;
      threadWorkspace?: string;
      peek?: boolean;
      account?: AccountRef | null;
      value?: string;
      promptId?: string;
      rev?: number;
      wait?: number;
      by?: By;
      extra?: boolean;
    }) => bb.call(modelAccess.held, input);
    /** A thread's own choice, or its parent's, asked of the thread as the plugin itself. */
    const choiceOf = (input: {
      threadId: string;
      provider: string;
      set?: boolean;
      account?: AccountRef | null;
    }): Promise<{ account: AccountRef | null; via: "thread" | "parent" | null }> =>
      new Promise((resolve, reject) =>
        bb.background(() => bb.call(modelAccess.choice, input).then(resolve, reject)),
      );

    const roleIn = async (userId: string, workspaceId: string) => {
      if (isPersonalWorkspace(workspaceId)) {
        return workspaceId === personalWorkspaceId(userId) ? "owner" : undefined;
      }
      const row = await db.get<{ role: string }>(
        "SELECT role FROM docode_members WHERE workspace_id = ? AND user_id = ?",
        workspaceId,
        userId,
      );
      return row?.role;
    };
    // The people the models a deployment added are for, by the addresses of their accounts;
    // `*` names everyone.
    const extraFor = listed(bb.env.DOCODE_EXTRA_MODELS_FOR).map((email) => email.toLowerCase());
    const extraForEveryone = extraFor.includes("*");
    type Account = { email: string | null };
    // An address is the one the platform has for its member: people join bb next by invitation.
    const namedForExtra = (account: Account) =>
      account.email !== null &&
      (extraForEveryone || extraFor.includes(account.email.toLowerCase()));
    /**
     * Whether a workspace is offered the models the deployment added to a provider's list:
     * where everyone in it is someone they are for, a person's own workspace or a team of such
     * people alone. Asked each time, so that it stops being so the moment someone else joins.
     */
    const offersExtra = async (workspaceId: string): Promise<boolean> => {
      if (extraFor.length === 0) return false;
      const accounts = isPersonalWorkspace(workspaceId)
        ? await db.all<Account>(
            "SELECT email FROM docode_people WHERE id = ?",
            workspaceId.slice(personalWorkspaceId("").length),
          )
        : await db.all<Account>(
            `SELECT u.email
               FROM docode_members m LEFT JOIN docode_people u ON u.id = m.user_id
              WHERE m.workspace_id = ?`,
            workspaceId,
          );
      return accounts.length > 0 && accounts.every(namedForExtra);
    };
    /** The holder a call is about, once the caller is seen to be allowed it. */
    const holderOf = async (
      caller: { user: string | null; workspace: string | null },
      input: { scope: Scope; workspaceId?: string },
      write: boolean,
    ) => {
      const user = caller.user;
      if (user === null) return deny("Only a person can manage sign-ins.");
      if (input.scope === "personal") {
        const own = personalWorkspaceId(user);
        return { workspaceId: own, scope: input.scope, user, extra: await offersExtra(own) };
      }
      const workspaceId = input.workspaceId ?? caller.workspace;
      if (workspaceId == null) return fail("invalid", "Say which workspace.");
      const role = await roleIn(user, workspaceId);
      if (role === undefined) return fail("not_found", "There is no such workspace.");
      // A person's own workspace has nobody to share a sign-in with, and its threads use
      // their owner's own: one kept as the workspace's would be used by nothing.
      if (write && isPersonalWorkspace(workspaceId)) {
        return fail(
          "invalid",
          "This is your own workspace: sign in for yourself (scope \"personal\"). A workspace's sign-ins are for a team's.",
        );
      }
      if (write && role !== "owner" && role !== "admin") {
        return deny("Only an admin of the workspace can change its sign-ins.");
      }
      return { workspaceId, scope: input.scope, user, extra: await offersExtra(workspaceId) };
    };
    const byOf = async (userId: string): Promise<By> => ({
      id: userId,
      name: (await bb.person(userId))?.name ?? "Someone",
    });

    bb.implement(modelAccess.providers, async () => ({
      providers: providers().flatMap((entry): ProviderInfo[] => {
        const methods = signInMethods(entry);
        return methods.length === 0
          ? []
          : [{ id: entry.id, name: nameOf(entry), featured: isFeatured(entry), methods }];
      }),
    }));
    bb.implement(modelAccess.list, async (input, { caller }) => {
      const at = await holderOf(caller, input, false);
      return {
        workspaceId: at.workspaceId,
        signIns: await held<SignIn[]>({ ...at, action: "list" }),
      };
    });
    bb.implement(modelAccess.startSignIn, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      const step = await held<Step>({
        ...at,
        action: "start",
        provider: input.provider,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
        ...(input.label === undefined ? {} : { label: input.label }),
        by: await byOf(at.user),
      });
      return { step };
    });
    bb.implement(modelAccess.signIn, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      const step = await held<Step | null>({
        ...at,
        action: "step",
        provider: input.provider,
        ...(input.rev === undefined ? {} : { rev: input.rev }),
        ...(input.wait === undefined ? {} : { wait: input.wait }),
        by: await byOf(at.user),
      });
      return { step };
    });
    bb.implement(modelAccess.completeSignIn, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      const step = await held<Step>({
        ...at,
        action: "answer",
        provider: input.provider,
        value: input.code,
        ...(input.promptId === undefined ? {} : { promptId: input.promptId }),
        by: await byOf(at.user),
      });
      if (step.status === "done") bb.changed(modelsContract.list);
      return { step };
    });
    bb.implement(modelAccess.cancelSignIn, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      await held({ ...at, action: "cancel", provider: input.provider, by: await byOf(at.user) });
      return { ok: true };
    });
    bb.implement(modelAccess.setKey, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      const signIn = await held<SignIn>({
        ...at,
        action: "setKey",
        provider: input.provider,
        value: input.key,
        ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
        ...(input.label === undefined ? {} : { label: input.label }),
        by: await byOf(at.user),
      });
      bb.changed(modelsContract.list);
      return { signIn };
    });
    bb.implement(modelAccess.signOut, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      await held({
        ...at,
        action: "signOut",
        provider: input.provider,
        ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
      });
      bb.changed(modelsContract.list);
      return { ok: true };
    });
    bb.implement(modelAccess.updateAccount, async (input, { caller }) => {
      const at = await holderOf(caller, input, true);
      const signIn = await held<SignIn>({
        ...at,
        action: "update",
        provider: providerOfAccount(input.accountId),
        accountId: input.accountId,
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.default === true ? { value: "default" } : {}),
      });
      if (input.default === true) bb.changed(modelsContract.list);
      return { signIn };
    });

    type Row = { owner_id: string | null; workspace_id: string; parent_id: string | null };
    type Found = { accountId: string; sealed?: string; subscription: boolean };
    type Picked = { source: Scope; holder: string; account: AccountRef; found: Found };
    /**
     * The account a thread's requests to a provider are made with: the one it chose (or its
     * parent did), else its owner's default, else its workspace's. A choice that is not there
     * any more gives way to the defaults. `peek`: which, without the credential.
     *
     * `owners`: whether the owner's own accounts may serve, which is only when what is run is
     * for the owner (`ownersOwn`). Everyone in a workspace writes in a shared thread, and a
     * person's own account is theirs alone: what another member asks of the thread runs on the
     * workspace's.
     */
    const pick = async (
      row: Row,
      providerId: string,
      chosen: AccountRef | null,
      peek: boolean,
      owners = true,
    ): Promise<Picked | null> => {
      const own = row.owner_id === null || !owners ? null : personalWorkspaceId(row.owner_id);
      const team =
        row.owner_id !== null && row.workspace_id === personalWorkspaceId(row.owner_id)
          ? null
          : row.workspace_id;
      const ask = async (holder: string, scope: Scope, accountId?: string) =>
        held<Found | { use: AccountRef; fallback: Found | null } | null>({
          workspaceId: holder,
          scope,
          action: "credential",
          provider: providerId,
          ...(accountId === undefined ? {} : { accountId }),
          ...(peek ? { peek } : {}),
          ...(scope === "personal" ? { threadWorkspace: row.workspace_id } : {}),
        });
      const exact = async (ref: AccountRef): Promise<Picked | null> => {
        // A person's own account serves their threads; a workspace's, the threads in it.
        const holder =
          ref.scope === "personal"
            ? own
            : ref.workspaceId === undefined || ref.workspaceId === team
              ? team
              : null;
        if (holder === null) return null;
        const found = await ask(holder, ref.scope, ref.accountId);
        if (found === null || "use" in found) return null;
        return {
          source: ref.scope,
          holder,
          account: { scope: ref.scope, accountId: ref.accountId },
          found,
        };
      };
      if (chosen !== null) {
        const found = await exact(chosen);
        if (found !== null) return found;
      }
      if (own !== null) {
        const found = await ask(own, "personal");
        if (found !== null && "use" in found) {
          const used = await exact(found.use);
          if (used !== null) return used;
        }
        const mine = found !== null && "use" in found ? found.fallback : found;
        if (mine !== null) {
          return {
            source: "personal",
            holder: own,
            account: { scope: "personal", accountId: mine.accountId },
            found: mine,
          };
        }
      }
      if (team !== null) {
        const found = await ask(team, "workspace");
        const theirs = found !== null && "use" in found ? found.fallback : found;
        if (theirs !== null) {
          return {
            source: "workspace",
            holder: team,
            account: { scope: "workspace", accountId: theirs.accountId },
            found: theirs,
          };
        }
      }
      return null;
    };
    const threadOf = async (threadId: string) => {
      const row = await db.get<Row>(
        "SELECT owner_id, workspace_id, parent_id FROM docode_threads WHERE id = ?",
        threadId,
      );
      if (row === undefined) return fail("not_found", "There is no such thread.");
      return row;
    };
    type Listed = { accounts: AccountOption[]; preferred: AccountRef | null };
    const accountsIn = (workspaceId: string, scope: Scope, providerId: string) =>
      held<Listed>({ workspaceId, scope, action: "accounts", provider: providerId });
    /** The accounts someone may choose from for a thread of theirs in `workspaceId`. */
    const choosable = async (user: string, workspaceId: string, providerId: string) => {
      const own = personalWorkspaceId(user);
      const mine = await accountsIn(own, "personal", providerId);
      const team =
        workspaceId === own || (await roleIn(user, workspaceId)) === undefined
          ? { accounts: [], preferred: null }
          : await accountsIn(workspaceId, "workspace", providerId);
      return { own, mine, team, accounts: [...mine.accounts, ...team.accounts] };
    };
    const known = (accounts: readonly AccountOption[], ref: AccountRef) =>
      accounts.some((one) => one.scope === ref.scope && one.accountId === ref.accountId);

    bb.implement(modelAccess.accounts, async (input, { caller }) => {
      const from = provider(input.provider);
      const user = caller.user;
      if (user === null) return deny("Only a person can choose an account.");
      const nothing = {
        provider: from.id,
        providerName: nameOf(from),
        accounts: [],
        chosen: null,
        via: "default" as const,
        inUse: null,
        byDefault: null,
        canChoose: false,
      };
      if (input.threadId !== undefined) {
        const row = await threadOf(input.threadId);
        // Whose sign-ins a thread runs on is its owner's to see and to say.
        if (row.owner_id !== user) return nothing;
        const { accounts } = await choosable(user, row.workspace_id, from.id);
        const choice = await choiceOf({ threadId: input.threadId, provider: from.id });
        const inUse = await pick(row, from.id, choice.account, true);
        const byDefault = choice.account === null ? inUse : await pick(row, from.id, null, true);
        return {
          ...nothing,
          accounts,
          chosen:
            choice.account === null
              ? null
              : { scope: choice.account.scope, accountId: choice.account.accountId },
          via: choice.via ?? ("default" as const),
          inUse: inUse?.account ?? null,
          byDefault: byDefault?.account ?? null,
          canChoose: true,
        };
      }
      const workspaceId = input.workspaceId ?? caller.workspace ?? personalWorkspaceId(user);
      if ((await roleIn(user, workspaceId)) === undefined) {
        return fail("not_found", "There is no such workspace.");
      }
      const { accounts, mine } = await choosable(user, workspaceId, from.id);
      const row: Row = { owner_id: user, workspace_id: workspaceId, parent_id: null };
      const inUse = await pick(row, from.id, null, true);
      // What the person chose for their new threads, where it applies to this workspace.
      const preferred = mine.preferred;
      const chosen =
        preferred !== null &&
        (preferred.workspaceId === undefined || preferred.workspaceId === workspaceId) &&
        known(accounts, preferred)
          ? { scope: preferred.scope, accountId: preferred.accountId }
          : null;
      return {
        ...nothing,
        accounts,
        chosen,
        inUse: inUse?.account ?? null,
        byDefault: inUse?.account ?? null,
        canChoose: true,
      };
    });
    bb.implement(modelAccess.choose, async (input, { caller }) => {
      const from = provider(input.provider);
      const user = caller.user;
      if (user === null) return deny("Only a person can choose an account.");
      const ref = input.account;
      if (input.threadId !== undefined) {
        const row = await threadOf(input.threadId);
        if (row.owner_id !== user) {
          return deny("Only the thread's owner can choose the account it runs on.");
        }
        if (ref !== null) {
          const { accounts } = await choosable(user, row.workspace_id, from.id);
          if (!known(accounts, ref)) return fail("not_found", "There is no such account.");
        }
        await choiceOf({
          threadId: input.threadId,
          provider: from.id,
          set: true,
          account: ref === null ? null : { scope: ref.scope, accountId: ref.accountId },
        });
        return { ok: true };
      }
      // No thread yet: the account the person's new threads start on.
      const workspaceId = input.workspaceId ?? caller.workspace ?? personalWorkspaceId(user);
      if ((await roleIn(user, workspaceId)) === undefined) {
        return fail("not_found", "There is no such workspace.");
      }
      const { own, accounts } = await choosable(user, workspaceId, from.id);
      if (ref !== null && !known(accounts, ref))
        return fail("not_found", "There is no such account.");
      await held({
        workspaceId: own,
        scope: "personal",
        action: "prefer",
        provider: from.id,
        account:
          ref === null
            ? null
            : ref.scope === "workspace"
              ? { scope: "workspace", workspaceId, accountId: ref.accountId }
              : { scope: "personal", accountId: ref.accountId },
      });
      bb.changed(modelsContract.list);
      return { ok: true };
    });

    /**
     * Whether a thread's owner's own accounts serve what is run for `asking`: the person it is
     * answering, or who started it. Only for its owner; for nobody (work nobody asked for, on
     * the owner's thread) as well.
     */
    const ownersOwn = (row: Row, asking: string | null) =>
      row.owner_id !== null && (asking === null || asking === row.owner_id);

    // A thread asks, before each request to a model: the account it chose, else its owner's
    // default, else its workspace's. Its owner's only for its owner.
    bb.implement(
      modelAccess.resolve,
      async ({ threadId, provider: id, account, asking }): Promise<Resolved> => {
        const from = provider(id);
        const row = await threadOf(threadId);
        const owner =
          row.owner_id === null ? null : ((await bb.person(row.owner_id))?.name ?? null);
        const owners = ownersOwn(row, asking ?? null);
        const picked = await pick(row, from.id, account ?? null, false, owners);
        if (picked === null) {
          return { source: null, owner, ownersOwn: owners, providerName: nameOf(from) };
        }
        return {
          source: picked.source,
          holder: picked.holder,
          account: picked.account,
          ...(picked.found.sealed === undefined ? {} : { sealed: picked.found.sealed }),
          subscription: picked.found.subscription,
          owner,
          ownersOwn: owners,
          providerName: nameOf(from),
        };
      },
    );

    // What a person is offered: their own sign-ins' models, then their workspace's, then the
    // deployment's. The echo model only when there is nothing else.
    bb.on(modelsContract.list, async (input, next) => {
      // Core says first whether the caller may ask about this thread at all.
      const deployment = await next(input);
      const caller = next.origin;
      if (caller.user === null) return deployment;
      // For a thread: what it can run for the caller (its owner's own accounts only for its
      // owner), and nothing else of their sign-ins.
      if (input.threadId !== undefined) {
        const row = await threadOf(input.threadId);
        if (row.owner_id === null) return deployment;
        const theirs = await offeredFor(
          row.owner_id,
          row.workspace_id,
          deployment,
          ownersOwn(row, caller.user),
        );
        return {
          ...theirs,
          models: theirs.models.map(
            ({ source: _source, subscription: _paid, ...option }) => option,
          ),
        };
      }
      return offeredFor(caller.user, input.workspaceId ?? caller.workspace, deployment);
    });
    /**
     * What a person is offered in a workspace: their own sign-ins' (unless not `withOwn`), its,
     * then the deployment's.
     */
    const offeredFor = async (
      user: string,
      workspaceId: string | null | undefined,
      deployment: { models: ModelOption[]; default: string },
      withOwn = true,
    ) => {
      const offered = (workspaceId: string, scope: Scope, extra: boolean) =>
        held<ModelOption[]>({ workspaceId, scope, action: "models", extra }).catch(
          (): ModelOption[] => [],
        );
      const personal = personalWorkspaceId(user);
      const team =
        workspaceId != null &&
        workspaceId !== personal &&
        (await roleIn(user, workspaceId)) !== undefined
          ? workspaceId
          : null;
      // A model the deployment added is offered where everyone who would see a thread on it
      // is someone it is for: in a team, that is the whole team.
      const extra = await offersExtra(team ?? personal);
      const list = withOwn ? await offered(personal, "personal", extra) : [];
      const seen = new Set(list.map((option) => option.id));
      const add = (more: readonly ModelOption[]) => {
        for (const option of more) {
          if (seen.has(option.id)) continue;
          seen.add(option.id);
          list.push(option);
        }
      };
      if (team !== null) add(await offered(team, "workspace", extra));
      if (list.length === 0) return deployment;
      add(deployment.models.filter((option) => !option.id.startsWith("echo/")));
      const first = list.find((option) => option.id === deployment.default) ?? list[0]!;
      return { models: list, default: first.id };
    };
  }

  /** A holder: the actor of a person's own workspace, or of a team's. */
  function holder(bb: TrustedServerApi, secret: () => string) {
    const workspace = bb.workspace;
    if (workspace === null) return;
    const book = workspace.doc(BookDoc);
    const chains = new Map<string, Promise<unknown>>();
    // Sign-ins under way, by provider: one at a time for each provider.
    const running = new Map<string, Running>();
    /** One write to an account's sign-in at a time, so a token is never exchanged twice at once. */
    const queue = <T>(id: string, task: () => Promise<T>): Promise<T> => {
      const run = (chains.get(id) ?? Promise.resolve()).then(task, task);
      chains.set(
        id,
        run.catch(() => undefined),
      );
      return run;
    };
    const read = async (id: string): Promise<Credential | undefined> => {
      const kept = (await book.get()).items[id];
      return kept === undefined ? undefined : open<Credential>(secret(), workspace.id, kept.sealed);
    };
    const write = async (
      id: string,
      provider: string,
      credential: Credential,
      by?: By,
      label?: string,
    ) => {
      const sealed = await seal(secret(), workspace.id, credential);
      const at = bb.now();
      await book.update((state) => {
        const before = state.items[id];
        const named = label?.trim() || before?.label;
        state.items[id] = {
          sealed,
          type: credential.type,
          by: by ?? before?.by ?? { id: null, name: "Someone" },
          at: by === undefined ? (before?.at ?? at) : at,
          ...(credential.type === "oauth" ? { expires: credential.expires } : {}),
          ...(id === provider ? {} : { provider }),
          ...(named ? { label: named } : {}),
        };
      });
    };
    const modify = (
      id: string,
      provider: string,
      change: (current: Credential | undefined) => Promise<Credential | undefined>,
    ) =>
      queue(id, async () => {
        const current = await read(id);
        const next = await change(current);
        if (next === undefined) return current;
        await write(id, provider, next);
        return next;
      });
    const remove = (ids: readonly string[]) =>
      Promise.all(
        ids.map((id) =>
          queue(id, () =>
            book.update((state) => {
              const provider = providerOfKept(id, state.items[id]);
              delete state.items[id];
              // A default that named it names nothing now.
              const chosen = state.defaults?.[provider];
              if (chosen?.accountId === id && chosen.workspaceId === undefined) {
                delete state.defaults![provider];
              }
            }),
          ),
        ),
      );

    const isSubscription = (from: Provider, kept: Kept) =>
      kept.type === "oauth" && from.auth.oauth?.isSubscription === true;
    /** A sign-in's models. `extra`: with those the deployment added to the provider's list. */
    const offered = (from: Provider, kept: Kept, extra: boolean) => {
      const handled = kept.type === "oauth" ? from.auth.oauth : from.auth.apiKey;
      if (handled === undefined) return [];
      return from.getModels().filter((model) => extra || !isExtraModel(model));
    };
    /** The account a thread of this holder's uses where it chose none: its default, else the first. */
    const defaultOf = (state: Book, providerId: string): string | undefined => {
      const accounts = accountsOf(state, providerId);
      const chosen = state.defaults?.[providerId];
      if (
        chosen !== undefined &&
        chosen.workspaceId === undefined &&
        accounts.some(([id]) => id === chosen.accountId)
      ) {
        return chosen.accountId;
      }
      return accounts[0]?.[0];
    };
    const shown = (
      state: Book,
      from: Provider,
      id: string,
      kept: Kept,
      scope: Scope,
      extra: boolean,
    ): SignIn => ({
      provider: from.id,
      accountId: id,
      label: labelOf(state, from, id, kept),
      default: defaultOf(state, from.id) === id,
      name: nameOf(from),
      kind: kept.type === "oauth" ? "subscription" : "key",
      subscription: isSubscription(from, kept),
      scope,
      by: kept.by,
      at: kept.at,
      ...(kept.expires === undefined ? {} : { expiresAt: kept.expires }),
      models: offered(from, kept, extra).length,
    });
    const signInOf = async (from: Provider, id: string, scope: Scope, extra: boolean) => {
      const state = await book.get();
      const kept = state.items[id];
      return kept === undefined ? undefined : shown(state, from, id, kept, scope, extra);
    };
    /** An account's id for a new sign-in: the provider's own for its first. */
    const newAccountId = (state: Book, from: Provider) =>
      state.items[from.id] === undefined
        ? from.id
        : `${from.id}${ACCOUNT_SEP}${crypto.randomUUID().slice(0, 8)}`;
    /** An account of this provider's that is there, by its id. */
    const accountOf = (state: Book, from: Provider, id: string) => {
      const kept = state.items[id];
      if (kept === undefined || providerOfKept(id, kept) !== from.id) {
        return fail("not_found", `There is no such ${nameOf(from)} account.`);
      }
      return kept;
    };

    /** The credential for a thread's request: one whose token will last the call. */
    const credentialFor = async (from: Provider, id: string, peek: boolean) => {
      const oauth = from.auth.oauth;
      const stored = peek ? undefined : await read(id);
      if (!peek && stored === undefined) return null;
      const short = (credential: Credential) =>
        credential.type === "oauth" && bb.now() + FRESH_MS >= credential.expires;
      if (stored?.type === "oauth" && oauth !== undefined && short(stored)) {
        try {
          await modify(id, from.id, async (current) => {
            // Signed out, or exchanged by a call that was ahead of this one.
            if (current?.type !== "oauth" || !short(current)) return undefined;
            return withTimeout(REFRESH_TIMEOUT_MS, (signal) => oauth.refresh(current, signal));
          });
        } catch (error) {
          const current = await read(id);
          // The exchange was early. While the token it failed to replace still works, it is used.
          if (!(current?.type === "oauth" && bb.now() < current.expires)) {
            fail(
              "conflict",
              `Not signed in to ${nameOf(from)}: the sign-in has run out and could not be renewed (${reason(error)}). Whoever signed in needs to sign in to ${nameOf(from)} again.`,
            );
          }
        }
      }
      const kept = (await book.get()).items[id];
      return kept === undefined
        ? null
        : {
            accountId: id,
            ...(peek ? {} : { sealed: kept.sealed }),
            subscription: isSubscription(from, kept),
          };
    };

    const moved = (one: Running) => {
      one.step.rev++;
      const waiting = [...one.waiting];
      one.waiting.clear();
      for (const tell of waiting) tell();
    };
    const end = (one: Running, status: Step["status"], error?: string) => {
      if (one.ended) return;
      one.ended = true;
      if (one.timer !== undefined) clearTimeout(one.timer);
      const pending = one.answer;
      one.answer = undefined;
      Object.assign(one.step, {
        status,
        prompt: null,
        authUrl: null,
        deviceCode: null,
        progress: null,
        error: error ?? null,
      });
      moved(one);
      pending?.reject(new Error("Login cancelled"));
      one.abort.abort();
    };
    const interaction = (one: Running): AuthInteraction => ({
      signal: one.abort.signal,
      prompt: (prompt: AuthPrompt) => {
        if (one.ended || prompt.signal?.aborted === true) {
          return Promise.reject(new Error("Login cancelled"));
        }
        if (prompt.type === "select") {
          const chosen = CHOSEN[one.step.provider];
          if (chosen !== undefined && prompt.options.some((option) => option.id === chosen)) {
            return Promise.resolve(chosen);
          }
        }
        const id = crypto.randomUUID().slice(0, 8);
        one.answer?.reject(new Error("Login cancelled"));
        one.step.prompt = {
          id,
          type: prompt.type,
          message: prompt.message,
          ...(mayBeBlank(prompt) ? { allowEmpty: true } : {}),
          ...("placeholder" in prompt && prompt.placeholder !== undefined
            ? { placeholder: prompt.placeholder }
            : {}),
          ...(prompt.type === "select"
            ? { options: prompt.options.map((option) => ({ ...option })) }
            : {}),
        };
        return new Promise<string>((resolve, reject) => {
          one.answer = { id, resolve, reject };
          // A provider withdraws a question when it has its answer another way.
          prompt.signal?.addEventListener(
            "abort",
            () => {
              if (one.answer?.id !== id) return;
              one.answer = undefined;
              one.step.prompt = null;
              moved(one);
              reject(new Error("Login cancelled"));
            },
            { once: true },
          );
          moved(one);
        });
      },
      notify: (event: AuthEvent) => {
        if (one.ended) return;
        const { step } = one;
        if (event.type === "auth_url") {
          step.authUrl = {
            url: event.url,
            ...(event.instructions === undefined
              ? {}
              : { instructions: forTheWeb(event.instructions) }),
          };
        } else if (event.type === "device_code") {
          step.deviceCode = {
            userCode: event.userCode,
            verificationUri: event.verificationUri,
            ...(event.expiresInSeconds === undefined
              ? {}
              : { expiresAt: bb.now() + event.expiresInSeconds * 1000 }),
          };
        } else if (event.type === "progress") {
          step.progress = event.message;
        } else {
          step.notes.push({
            message: event.message,
            ...(event.links === undefined
              ? {}
              : { links: event.links.map((link) => ({ ...link })) }),
          });
        }
        moved(one);
      },
    });
    /** Resolve when the step has moved past `rev`, or after `ms` at the latest. */
    const settle = (one: Running, rev: number, ms: number): Promise<void> => {
      if (one.step.rev > rev || one.ended || ms <= 0) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          one.waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        one.waiting.add(done);
      });
    };
    /** Resolve when the sign-in has come to something for the person, or its end. */
    const rest = async (one: Running, ms: number): Promise<void> => {
      const until = Date.now() + ms;
      const { step } = one;
      while (!one.ended && step.prompt === null && step.deviceCode === null) {
        const left = until - Date.now();
        if (left <= 0) return;
        await settle(one, step.rev, left);
      }
    };
    const device = async () => {
      const kept = (await book.get()).device;
      if (kept !== null) return kept;
      const id = crypto.randomUUID();
      return book.update((state) => (state.device ??= id));
    };

    const start = async (
      from: Provider,
      kind: "subscription" | "key",
      scope: Scope,
      by: By,
      extra: boolean,
      target: { accountId?: string | undefined; label?: string | undefined },
    ) => {
      const method = kind === "subscription" ? from.auth.oauth : from.auth.apiKey;
      if (
        method?.login === undefined ||
        !signInMethods(from).some((entry) => entry.kind === kind)
      ) {
        fail("invalid", `${nameOf(from)} cannot be signed in to that way.`);
      }
      // Signing an account in again keeps it, and what was chosen of it.
      if (target.accountId !== undefined) accountOf(await book.get(), from, target.accountId);
      // Starting again leaves the sign-in that was under way behind.
      const before = running.get(from.id);
      if (before !== undefined) end(before, "cancelled");
      if ([...running.values()].filter((other) => !other.ended).length >= MAX_SIGN_INS) {
        fail("conflict", "Too many sign-ins are under way. Finish or cancel one first.");
      }
      const one: Running = {
        step: {
          id: crypto.randomUUID(),
          rev: 0,
          provider: from.id,
          kind,
          scope,
          status: "waiting",
          prompt: null,
          authUrl: null,
          deviceCode: null,
          progress: null,
          notes: [],
          error: null,
        },
        by,
        abort: new AbortController(),
        answer: undefined,
        waiting: new Set(),
        ended: false,
        timer: undefined,
      };
      running.set(from.id, one);
      one.timer = setTimeout(
        () => end(one, "failed", "The sign-in was not finished in time. Start it again."),
        SIGN_IN_TTL_MS,
      );
      (one.timer as unknown as { unref?: () => void }).unref?.();
      // A provider asks for it without waiting, so it is read before the sign-in starts.
      const deviceId = await device();
      // In the background, which keeps this actor loaded while the person is at the provider.
      // The provider's own sign-in is run here, and not pi's, which would keep the credential
      // under the provider's id: the account it is kept under is this plugin's to say.
      const login = method!.login!.bind(method);
      bb.background(() =>
        login(
          { ...interaction(one), signal: one.abort.signal },
          { agentName: "Do Code", getDeviceId: () => deviceId },
        )
          .then(async (credential) => {
            if (one.ended) return;
            const id = target.accountId ?? newAccountId(await book.get(), from);
            // An account signed in again keeps its name unless it is given another.
            const label =
              target.label ?? (target.accountId === undefined ? await nextLabel(from) : undefined);
            await queue(id, () => write(id, from.id, credential, by, label));
            const signIn = await signInOf(from, id, scope, extra);
            if (signIn !== undefined) one.step.signIn = signIn;
            end(one, "done");
          })
          // Cancelled or out of time, it has ended already, and this is what that left behind.
          .catch((error: unknown) => end(one, "failed", reason(error))),
      );
      await rest(one, REST_MS);
      return one.step;
    };
    /** What a new account is called where nobody said: "Anthropic", then "Anthropic 2". */
    const nextLabel = async (from: Provider) => {
      const state = await book.get();
      const taken = new Set(
        accountsOf(state, from.id).map(([id, kept]) => labelOf(state, from, id, kept)),
      );
      const name = nameOf(from);
      if (!taken.has(name)) return name;
      for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`)) return `${name} ${n}`;
    };
    /** A sign-in is its starter's: what is typed into it is theirs, and so is what it shows. */
    const mine = (id: string, by: By | undefined): Running => {
      const one = running.get(id);
      if (one === undefined || one.by.id !== by?.id) {
        return fail("not_found", "That sign-in is no longer under way. Start it again.");
      }
      return one;
    };

    bb.implement(modelAccess.held, async (input) => {
      const { action, scope } = input;
      // Whether the gateway found this holder to be offered the models the deployment added.
      const extra = input.extra === true;
      const state = await book.get();
      if (action === "list") {
        return providers().flatMap((entry) =>
          accountsOf(state, entry.id).map(([id, kept]) =>
            shown(state, entry, id, kept, scope, extra),
          ),
        );
      }
      if (action === "models") {
        return providers().flatMap((entry) => {
          const id = defaultOf(state, entry.id);
          const kept = id === undefined ? undefined : state.items[id];
          if (kept === undefined) return [];
          const subscription = isSubscription(entry, kept);
          return inOfferedOrder(offered(entry, kept, extra)).map((model) =>
            modelOption(model, entry, scope, subscription),
          );
        });
      }
      if (action === "prefer") {
        // The account a person's new threads use for the provider, which may be a workspace's.
        const providerId = provider(input.provider).id;
        const chosen = input.account ?? null;
        await book.update((next) => {
          next.defaults ??= {};
          if (chosen === null) delete next.defaults[providerId];
          else next.defaults[providerId] = { ...chosen };
        });
        return null;
      }
      const from = provider(input.provider);
      if (action === "accounts") {
        const preferred = state.defaults?.[from.id];
        return {
          accounts: accountsOf(state, from.id).map(([id, kept]) => ({
            scope,
            accountId: id,
            label: labelOf(state, from, id, kept),
            kind: kept.type === "oauth" ? "subscription" : "key",
            subscription: isSubscription(from, kept),
            default: defaultOf(state, from.id) === id,
          })),
          preferred: preferred === undefined ? null : { ...preferred },
        };
      }
      if (action === "credential") {
        const peek = input.peek === true;
        if (input.accountId !== undefined) {
          const kept = state.items[input.accountId];
          if (kept === undefined || providerOfKept(input.accountId, kept) !== from.id) return null;
          return credentialFor(from, input.accountId, peek);
        }
        // A person's default may be an account of the workspace the thread is in.
        const preferred = state.defaults?.[from.id];
        const own = defaultOf(state, from.id);
        const fallback = own === undefined ? null : await credentialFor(from, own, peek);
        if (
          preferred?.workspaceId !== undefined &&
          preferred.scope === "workspace" &&
          preferred.workspaceId === input.threadWorkspace
        ) {
          return { use: { ...preferred }, fallback };
        }
        return fallback;
      }
      if (action === "signOut") {
        const one = running.get(from.id);
        if (one !== undefined) end(one, "cancelled");
        const ids =
          input.accountId === undefined
            ? accountsOf(state, from.id).map(([id]) => id)
            : (accountOf(state, from, input.accountId), [input.accountId]);
        await remove(ids);
        return null;
      }
      const by = input.by ?? { id: null, name: "Someone" };
      if (action === "update") {
        const id = input.accountId ?? "";
        accountOf(state, from, id);
        const label = input.label?.trim();
        await book.update((next) => {
          const kept = next.items[id];
          if (kept === undefined) return;
          if (label) kept.label = label;
          if (input.value === "default") {
            next.defaults ??= {};
            next.defaults[from.id] = { scope, accountId: id };
          }
        });
        return signInOf(from, id, scope, extra);
      }
      if (action === "setKey") {
        const key = (input.value ?? "").trim();
        if (key === "" || from.auth.apiKey === undefined) {
          fail("invalid", `${nameOf(from)} cannot be signed in to with a key.`);
        }
        if (input.accountId !== undefined) accountOf(state, from, input.accountId);
        const id = input.accountId ?? newAccountId(state, from);
        const label =
          input.label ?? (input.accountId === undefined ? await nextLabel(from) : undefined);
        await queue(id, () => write(id, from.id, { type: "api_key", key }, by, label));
        return signInOf(from, id, scope, extra);
      }
      if (action === "start") {
        const kind = input.kind ?? signInMethods(from)[0]?.kind ?? "key";
        return start(from, kind, scope, by, extra, {
          accountId: input.accountId,
          label: input.label,
        });
      }
      if (action === "step") {
        const one = running.get(from.id);
        if (one === undefined || one.by.id !== by.id) return null;
        await settle(one, input.rev ?? -1, Math.min(input.wait ?? 0, MAX_WAIT_MS));
        return one.step;
      }
      const one = mine(from.id, by);
      if (action === "cancel") {
        end(one, "cancelled");
        return null;
      }
      if (action === "answer") {
        const asked = one.answer;
        const prompt = one.step.prompt;
        if (
          asked === undefined ||
          prompt === null ||
          (input.promptId !== undefined && asked.id !== input.promptId)
        ) {
          return fail("conflict", "That sign-in is not waiting for an answer.");
        }
        const value = input.value ?? "";
        // Nothing is an answer where the provider says it is: "blank for github.com".
        if (value.trim() === "" && prompt.allowEmpty !== true) fail("invalid", "Give an answer.");
        if (prompt.type === "select" && !prompt.options?.some((option) => option.id === value)) {
          fail("invalid", "Choose one of the options.");
        }
        one.answer = undefined;
        one.step.prompt = null;
        moved(one);
        asked.resolve(prompt.type === "select" ? value : value.trim());
        // What the answer leads to, where that comes at once.
        await rest(one, REST_MS);
        return one.step;
      }
      return fail("invalid", `There is no such action "${action}".`);
    });
  }

  /** A thread: what its requests to a model are made with, and who pays. */
  function thread(bb: TrustedServerApi, secret: () => string) {
    const here = bb.thread;
    if (here === null) return;
    const payers = here.doc(PayersDoc);
    const known = new Set(providers().map((entry) => entry.id));
    const paying = async (providerId: string, payer: Payer) => {
      const before = (await payers.get()).by[providerId] ?? DEPLOYMENT;
      if (before.paidBy === payer.paidBy && before.subscription === payer.subscription) return;
      await payers.update((state) => void (state.by[providerId] = payer));
    };
    const choices = here.doc(ChoiceDoc);
    /** The account this thread chose for a provider, else the one its parent did. */
    const choiceFor = async (
      providerId: string,
    ): Promise<{ account: AccountRef | null; via: "thread" | "parent" | null }> => {
      const own = (await choices.get()).by[providerId];
      if (own !== undefined) return { account: { ...own }, via: "thread" };
      // A sub-thread runs on what its parent runs on, as the parent has it now.
      const { parentId } = await here.info();
      if (parentId === null) return { account: null, via: null };
      try {
        const theirs = await bb.call(modelAccess.choice, {
          threadId: parentId,
          provider: providerId,
        });
        return theirs.via === "thread" && theirs.account !== null
          ? { account: theirs.account, via: "parent" }
          : { account: null, via: null };
      } catch {
        // The parent was deleted: the defaults it would have given way to.
        return { account: null, via: null };
      }
    };
    bb.implement(modelAccess.choice, async ({ provider: providerId, set, account }) => {
      if (set === true) {
        await choices.update((state) => {
          if (account == null) delete state.by[providerId];
          else state.by[providerId] = { scope: account.scope, accountId: account.accountId };
        });
      }
      // Asked by a sub-thread of this one, or for the composer: its own, else its parent's.
      return choiceFor(providerId);
    });
    bb.add(threadHost.modelAccess, {
      providers,
      async resolve(providerId) {
        // The echo model, or a provider of the deployment's that nobody can sign in to.
        if (!known.has(providerId)) return { missing: "" };
        const { account } = await choiceFor(providerId);
        const info = await here.info();
        const found = (await bb.call(modelAccess.resolve, {
          threadId: here.id,
          provider: providerId,
          ...(account === null ? {} : { account }),
          asking: info.answering ?? info.createdBy,
        })) as Resolved;
        const name = found.providerName;
        const whose = found.owner === null ? "its owner" : `${found.owner}, whose thread this is,`;
        const missing = found.ownersOwn
          ? `Not signed in to ${name}: this thread runs on a ${name} model, and neither ${whose} nor the workspace is signed in to ${name}. Sign in to ${name} under Settings, or choose another model for the thread.`
          : `Not signed in to ${name}: this thread runs on a ${name} model, and the workspace is not signed in to ${name}. A person's own sign-in serves only their own requests, so ${whose === "its owner" ? "its owner's" : `${found.owner}'s`} does not serve yours. Ask the workspace's owner to sign the workspace in to ${name} under Settings, or choose another model.`;
        if (found.source === null || found.sealed === undefined || found.holder === undefined) {
          await paying(providerId, DEPLOYMENT);
          return { missing };
        }
        const credential = await open<Credential>(secret(), found.holder, found.sealed);
        await paying(providerId, {
          paidBy: found.source,
          subscription: found.subscription === true,
        });
        return { credential, missing };
      },
    });
    bb.add(modelAccess.payer, async (model) => {
      const slash = model.indexOf("/");
      if (slash === -1) return DEPLOYMENT;
      return (await payers.get()).by[model.slice(0, slash)] ?? DEPLOYMENT;
    });
  }
}

/**
 * Whether a provider's question may be answered with nothing. Some say so (`allowEmpty`), and
 * some only in their words, as GitHub Copilot's does of its enterprise host.
 */
const mayBeBlank = (prompt: { type: string; message: string; allowEmpty?: boolean }): boolean =>
  prompt.type !== "select" &&
  (prompt.allowEmpty === true || /\b(blank|empty|optional)\b/i.test(prompt.message));

/**
 * What a provider says beside its sign-in link, put for a page in a browser. The providers'
 * words are a command line's: there is no "here" to paste into but the field under the link,
 * and no browser that opens by itself. Words that are not known are the provider's, as given.
 */
const WEB_WORDING: readonly [RegExp, string][] = [
  [
    /^Complete (?:sign-in|login) in your browser\. If (?:the browser is on another machine|the callback does not complete), paste the final redirect URL here\.$/,
    "Open the link and sign in. The page you end on may not load: copy its whole address from the address bar and paste it below.",
  ],
  [
    /^Complete login in your browser, then copy the code (.+) shows and paste it here\.$/,
    "Open the link and sign in, then copy the code $1 shows and paste it below.",
  ],
  // OpenAI Codex's: its sign-in ends at an address on the server's own machine
  // (localhost:1455), which a browser elsewhere cannot reach.
  [
    /^A browser window should open\. Complete login to finish\.$/,
    "Open the link and sign in. The page you end on may not load: copy its whole address from the address bar and paste it below.",
  ],
  [/^Continue in your browser\.$/, "Open the link and continue there."],
];
export const forTheWeb = (instructions: string): string => {
  for (const [said, put] of WEB_WORDING) {
    if (said.test(instructions.trim())) return instructions.trim().replace(said, put);
  }
  return instructions;
};

export const modelAccessPlugin = createModelAccessPlugin();
