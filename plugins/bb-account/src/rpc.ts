import type { Implementation } from "@get-bb/plugin";
import { Refusal } from "@get-bb/plugin/server";
import { AccountError, type AccountService } from "./account.js";
import { normalizeOrigin, type BaseUrlAllowed } from "./base-url.js";
import type { Account, AccountSetup } from "./contract.js";
import { isConnectPlugin } from "./fetch-path.js";
import { HostedRequestError, RedeemError } from "./hosted.js";
import type { LinkLogins } from "./login.js";

export interface BaseUrlPolicy {
  defaultBaseUrl: string;
  allowed: BaseUrlAllowed;
}

export function resolveBaseUrl(
  override: string | null,
  policy: BaseUrlPolicy,
): string {
  if (override === null) return policy.defaultBaseUrl;
  const origin = normalizeOrigin(override, "baseUrl");
  if (!policy.allowed(origin)) {
    throw new Error(
      `bb can't sign in to ${origin}; use https://getbb.app or https://vibecodethis.site (a development build also accepts http://bb.localhost:<port>)`,
    );
  }
  return origin;
}

export function toCodedError(error: unknown): Error {
  if (error instanceof RedeemError || error instanceof AccountError) {
    return new Error(error.code);
  }
  if (error instanceof HostedRequestError) return new Error(error.code);
  return error instanceof Error ? error : new Error(String(error));
}

async function rethrowCoded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toCodedError(error);
  }
}

function assertConnect(plugin: string, action: string): void {
  if (isConnectPlugin(plugin)) return;
  throw new Refusal({
    code: "forbidden",
    message: `only the connect plugin can ${action}`,
  });
}

export function accountImplementation(
  account: AccountService,
): Implementation<typeof Account> {
  return {
    status: () => account.status(),
    waitForStatusChange: ({ afterRevision }) =>
      account.waitForStatusChange(afterRevision),
    fetch: (input, call) => account.fetch(input, call.plugin),
  };
}

export function accountSetupImplementation(args: {
  account: AccountService;
  logins: LinkLogins;
  baseUrls: BaseUrlPolicy;
}): Implementation<typeof AccountSetup> {
  const { account, logins, baseUrls } = args;
  return {
    adoptConnectCredential(input, call) {
      assertConnect(call.plugin, "hand over its pairing");
      return account.adoptConnectCredential(input);
    },
    connectCredential(_input, call) {
      assertConnect(call.plugin, "read the server credential");
      return { credential: account.connectCredential() };
    },
    confirmRefusedCredential({ credential }, call) {
      assertConnect(call.plugin, "report a refused server credential");
      return account.confirmRefusedCredential(credential);
    },
    startLogin: ({ baseUrl }) =>
      rethrowCoded(() => logins.start(resolveBaseUrl(baseUrl, baseUrls))),
    pollLogin: ({ loginId }) => ({
      login: logins.view(loginId),
      status: account.status(),
    }),
    cancelLogin: ({ loginId }) => ({ login: logins.cancel(loginId) }),
    redeemCode: ({ code, baseUrl }) =>
      rethrowCoded(() =>
        logins.redeemCode(code, resolveBaseUrl(baseUrl, baseUrls)),
      ),
    signOut: () => logins.signOut(),
  };
}
