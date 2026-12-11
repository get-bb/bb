import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { Provider } from "@earendil-works/pi-ai/models";
import {
  SIGN_INS_TAG,
  signInsRpcContract,
  type SignInProvider,
} from "./contract.js";
import {
  createSignInFlows,
  MAX_WAIT_MS,
  SignInError,
  type SignInFlows,
} from "./flows.js";
import {
  isFeatured,
  modelProviders,
  nameOf,
  signInMethods,
} from "./providers.js";
import {
  ACCOUNT_POOL_PROVIDERS,
  accountPoolProviders,
  type AccountPool,
} from "./account-pool.js";
import { accountLabel, providerOfAccount } from "./accounts.js";
import { codexClientVersion } from "./codex-client-version.js";
import { STAND_IN_ENV, standInProviders } from "./stand-in.js";
import { createSignInStore, type SignInStore } from "./store.js";

export interface SignIns {
  readonly store: SignInStore;
  readonly flows: SignInFlows;
  providers(): readonly Provider[];
  describe(provider: Provider): SignInProvider;
  listed(): Promise<SignInProvider[]>;
  dispose(): void;
}

export interface SignInsArgs {
  directory: string;
  agentName: string;
  log: (message: string, detail?: unknown) => void;
  standInUrl?: string | undefined;
  accountPool?: AccountPool | undefined;
  fetch?: typeof fetch | undefined;
}

export function createSignIns(args: SignInsArgs): SignIns {
  const store = createSignInStore({
    directory: args.directory,
    log: args.log,
  });
  const standInUrl = args.standInUrl ?? process.env[STAND_IN_ENV];
  const fetch = args.fetch ?? globalThis.fetch;
  const now = Date.now;
  const codexVersion = codexClientVersion({ fetch, now });
  const offered: Provider[] = [
    ...(standInUrl === undefined || standInUrl === ""
      ? []
      : standInProviders(standInUrl)),
    ...(args.accountPool === undefined
      ? []
      : accountPoolProviders({
          ask: args.accountPool.ask,
          codexClientVersion: codexVersion,
          fetch,
          now,
        })),
    ...modelProviders({ codexClientVersion: codexVersion, fetch }),
  ];
  const providers = (): readonly Provider[] => offered;
  const pooled = new Set<string>(ACCOUNT_POOL_PROVIDERS);
  const single = (providerId: string): boolean => pooled.has(providerId);
  const flows = createSignInFlows({
    providers,
    store,
    agentName: args.agentName,
    single,
  });

  function describe(provider: Provider): SignInProvider {
    const chosen = store.defaultAccount(provider.id);
    const accounts = store.accounts(provider.id).map((account, index) => {
      const handled =
        account.type === "oauth" ? provider.auth.oauth : provider.auth.apiKey;
      return {
        id: account.id,
        label: accountLabel(account.label, index),
        isDefault: account.id === chosen,
        kind:
          account.type === "oauth"
            ? ("subscription" as const)
            : ("key" as const),
        subscription:
          account.type === "oauth" &&
          provider.auth.oauth?.isSubscription === true,
        at: account.at,
        ...(account.expires === undefined
          ? {}
          : { expiresAt: account.expires }),
        ...(account.ranOut === true ? { ranOut: true } : {}),
        models: handled === undefined ? 0 : provider.getModels().length,
      };
    });
    const first = accounts.find((account) => account.isDefault);
    return {
      id: provider.id,
      name: nameOf(provider),
      featured: isFeatured(provider),
      methods: signInMethods(provider),
      signIn:
        first === undefined
          ? null
          : {
              kind: first.kind,
              subscription: first.subscription,
              at: first.at,
              ...(first.expiresAt === undefined
                ? {}
                : { expiresAt: first.expiresAt }),
              models: first.models,
            },
      accounts,
      multipleAccounts: !single(provider.id),
    };
  }

  async function listed(): Promise<SignInProvider[]> {
    const poolOn =
      (await args.accountPool?.present().catch(() => false)) === true;
    return offered
      .filter(
        (provider) =>
          poolOn ||
          !pooled.has(provider.id) ||
          store.accounts(provider.id).length > 0,
      )
      .map(describe);
  }

  return {
    store,
    flows,
    providers,
    describe,
    listed,
    dispose() {
      flows.dispose();
    },
  };
}

function refusing<T>(work: () => Promise<T>): Promise<T> {
  return work().catch((error: unknown) => {
    if (error instanceof SignInError) {
      throw new experimental_PluginRpcRefusal({
        code: error.code,
        message: error.message,
      });
    }
    throw error;
  });
}

export function registerSignInsRpc(bb: BbPluginApi, signIns: SignIns): void {
  const { flows, store } = signIns;
  const providerOf = (id: string): Provider => {
    const found = signIns.providers().find((provider) => provider.id === id);
    if (found === undefined) {
      throw new SignInError(
        "not_found",
        `There is no model provider "${id}" to sign in to.`,
      );
    }
    return found;
  };
  const accountOf = (from: Provider, account: string): string => {
    if (
      providerOfAccount(account) !== from.id ||
      !store.accounts(from.id).some((kept) => kept.id === account)
    ) {
      throw new SignInError(
        "not_found",
        `That account of ${nameOf(from)} is no longer signed in.`,
      );
    }
    return account;
  };
  store.onChange(() => {
    bb.rpc.experimental_invalidate([SIGN_INS_TAG]);
  });
  bb.rpc.register(signInsRpcContract, {
    "signIns.list": async () => ({
      holder: "server" as const,
      providers: await signIns.listed(),
    }),
    "signIns.start": ({ provider, kind, account, add }) =>
      refusing(() => flows.start(provider, kind, account, add)),
    "signIns.step": ({ id, rev, waitMs }) =>
      refusing(() => flows.step(id, rev, waitMs ?? MAX_WAIT_MS)),
    "signIns.answer": ({ id, promptId, value }) =>
      refusing(() => flows.answer(id, promptId, value)),
    "signIns.cancel": ({ id }) => refusing(async () => flows.cancel(id)),
    "signIns.setKey": ({ provider, key, account, add }) =>
      refusing(async () => {
        await flows.setKey(provider, key, account, add);
        return signIns.describe(providerOf(provider));
      }),
    "signIns.signOut": ({ provider, account }) =>
      refusing(async () => {
        const from = providerOf(provider);
        const leaving =
          account === undefined
            ? store.accounts(from.id).map((kept) => kept.id)
            : [accountOf(from, account)];
        for (const id of leaving) {
          await store.delete(id);
        }
        return signIns.describe(from);
      }),
    "signIns.rename": ({ provider, account, label }) =>
      refusing(async () => {
        const from = providerOf(provider);
        await store.rename(accountOf(from, account), label);
        return signIns.describe(from);
      }),
    "signIns.setDefault": ({ provider, account }) =>
      refusing(async () => {
        const from = providerOf(provider);
        await store.setDefault(accountOf(from, account));
        return signIns.describe(from);
      }),
  });
}
