import type { Client } from "@get-bb/plugin";
import type { Logger } from "@get-bb/plugin/server";
import type { z } from "zod";
import type {
  Account as AccountService,
  AccountFetchResult,
  AccountSetup,
  AdoptResult,
  connectCredentialOutputSchema,
  JsonValue,
} from "./contract.js";
import type { Account, AccountStatus } from "./schemas.js";

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

export type SharedCredential = NonNullable<
  z.infer<typeof connectCredentialOutputSchema>["credential"]
>;

export interface AccountFetchRequest {
  target: "api" | "gate";
  method: "GET" | "POST";
  path: string;
  body: JsonValue | null;
}

export class AccountUnavailableError extends Error {
  constructor(detail: string) {
    super(`bb account isn't running (${detail})`);
    this.name = "AccountUnavailableError";
  }
}

export interface AccountClient {
  status(signal?: AbortSignal): Promise<AccountStatus>;
  waitForStatusChange(
    afterRevision: number,
    signal?: AbortSignal,
  ): Promise<AccountStatus>;
  fetch(request: AccountFetchRequest): Promise<AccountFetchResult>;
  adoptConnectCredential(input: {
    credential: string;
    baseUrl: string;
    replaces: string | null;
  }): Promise<{ result: AdoptResult }>;
  connectCredential(): Promise<SharedCredential | null>;
  confirmRefusedCredential(credential: string): Promise<AccountStatus>;
  redeemCode(input: {
    code: string;
    baseUrl: string | null;
  }): Promise<AccountStatus>;
}

export interface AccountServices {
  account: Client<typeof AccountService>;
  setup: Client<typeof AccountSetup>;
}

export function createAccountClient(
  current: () => AccountServices | null,
): AccountClient {
  async function call<T>(
    run: (services: AccountServices) => Promise<T>,
  ): Promise<T> {
    const services = current();
    if (services === null) throw new AccountUnavailableError("plugin is off");
    try {
      return await run(services);
    } catch (error) {
      if (current() === null) {
        throw new AccountUnavailableError(
          error instanceof Error ? error.message : String(error),
        );
      }
      throw error;
    }
  }
  const options = (signal?: AbortSignal) =>
    signal === undefined ? {} : { signal };

  return {
    status: (signal) =>
      call(({ account }) => account.status(undefined, options(signal))),
    waitForStatusChange: (afterRevision, signal) =>
      call(({ account }) =>
        account.waitForStatusChange({ afterRevision }, options(signal)),
      ),
    fetch: (request) => call(({ account }) => account.fetch(request)),
    adoptConnectCredential: (input) =>
      call(({ setup }) => setup.adoptConnectCredential(input)),
    connectCredential: async () =>
      (await call(({ setup }) => setup.connectCredential())).credential,
    confirmRefusedCredential: (credential) =>
      call(({ setup }) => setup.confirmRefusedCredential({ credential })),
    redeemCode: (input) => call(({ setup }) => setup.redeemCode(input)),
  };
}

export interface WatchAccountOptions {
  account: AccountClient;
  log: Logger;
  onAccount(account: Account | null): void;
  sync?(status: AccountStatus): Promise<boolean>;
  retryMinMs?: number;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function watchAccount(
  options: WatchAccountOptions,
  signal: AbortSignal,
): Promise<void> {
  let revision: number | null = null;
  let syncedRevision: number | null = null;
  let failures = 0;
  while (!signal.aborted) {
    try {
      const status: AccountStatus =
        revision === null
          ? await options.account.status(signal)
          : await options.account.waitForStatusChange(revision, signal);
      if (signal.aborted) return;
      if (options.sync !== undefined && status.revision !== syncedRevision) {
        syncedRevision = status.revision;
        if (await options.sync(status)) {
          revision = null;
          continue;
        }
      }
      revision = status.revision;
      failures = 0;
      options.onAccount(status.account);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof AccountUnavailableError) {
        options.onAccount(null);
      } else {
        options.log.warn(
          `could not read the bb account status: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      revision = null;
      syncedRevision = null;
      failures += 1;
      const base = options.retryMinMs ?? RETRY_MIN_MS;
      await sleep(Math.min(base * 2 ** (failures - 1), RETRY_MAX_MS), signal);
    }
  }
}
