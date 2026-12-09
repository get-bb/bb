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
}

export function createSignIns(args: SignInsArgs): SignIns {
  const store = createSignInStore({
    directory: args.directory,
    log: args.log,
  });
  const standInUrl = args.standInUrl ?? process.env[STAND_IN_ENV];
  const offered: Provider[] = [
    ...(standInUrl === undefined || standInUrl === ""
      ? []
      : standInProviders(standInUrl)),
    ...(args.accountPool === undefined
      ? []
      : accountPoolProviders(args.accountPool.ask)),
    ...modelProviders(),
  ];
  const providers = (): readonly Provider[] => offered;
  const flows = createSignInFlows({
    providers,
    store,
    agentName: args.agentName,
  });

  function describe(provider: Provider): SignInProvider {
    const record = store.records()[provider.id];
    const handled =
      record === undefined
        ? undefined
        : record.type === "oauth"
          ? provider.auth.oauth
          : provider.auth.apiKey;
    return {
      id: provider.id,
      name: nameOf(provider),
      featured: isFeatured(provider),
      methods: signInMethods(provider),
      signIn:
        record === undefined
          ? null
          : {
              kind: record.type === "oauth" ? "subscription" : "key",
              subscription:
                record.type === "oauth" &&
                provider.auth.oauth?.isSubscription === true,
              at: record.at,
              ...(record.expires === undefined
                ? {}
                : { expiresAt: record.expires }),
              models: handled === undefined ? 0 : provider.getModels().length,
            },
    };
  }

  async function listed(): Promise<SignInProvider[]> {
    const poolOn =
      (await args.accountPool?.present().catch(() => false)) === true;
    const pooled = new Set<string>(ACCOUNT_POOL_PROVIDERS);
    return offered
      .filter(
        (provider) =>
          poolOn ||
          !pooled.has(provider.id) ||
          store.records()[provider.id] !== undefined,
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
  store.onChange(() => {
    bb.rpc.experimental_invalidate([SIGN_INS_TAG]);
  });
  bb.rpc.register(signInsRpcContract, {
    "signIns.list": async () => ({
      holder: "server" as const,
      providers: await signIns.listed(),
    }),
    "signIns.start": ({ provider, kind }) =>
      refusing(() => flows.start(provider, kind)),
    "signIns.step": ({ id, rev, waitMs }) =>
      refusing(() => flows.step(id, rev, waitMs ?? MAX_WAIT_MS)),
    "signIns.answer": ({ id, promptId, value }) =>
      refusing(() => flows.answer(id, promptId, value)),
    "signIns.cancel": ({ id }) => refusing(async () => flows.cancel(id)),
    "signIns.setKey": ({ provider, key }) =>
      refusing(async () => {
        await flows.setKey(provider, key);
        return signIns.describe(providerOf(provider));
      }),
    "signIns.signOut": ({ provider }) =>
      refusing(async () => {
        const from = providerOf(provider);
        await store.delete(from.id);
        return signIns.describe(from);
      }),
  });
}
