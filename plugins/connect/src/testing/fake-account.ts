import type { StartedPlugin } from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import type { AccountFetchRequest } from "bb-plugin-bb-account/src/client.js";
import {
  Account as AccountContract,
  AccountSetup,
  type AccountFetchResult,
  type AdoptResult,
} from "bb-plugin-bb-account/src/contract.js";
import type {
  Account,
  AccountStatus,
} from "bb-plugin-bb-account/src/schemas.js";

export interface AdoptRequest {
  credential: string;
  baseUrl: string;
  replaces: string | null;
}

type FetchRoute = (
  request: AccountFetchRequest,
) => AccountFetchResult | Promise<AccountFetchResult>;

export const TEST_ACCOUNT: Account = {
  userId: "usr_1",
  githubLogin: "sawyerhood",
  name: "Sawyer Hood",
  avatarUrl: null,
  handle: "sawyer",
  serverId: "srv_1",
  serverLabel: "sawyer",
  serverUrl: "https://sawyer.getbb.app",
  baseUrl: "https://getbb.app",
};

export class FakeAccount {
  private plugin: StartedPlugin | null = null;
  readonly services = [
    fakeService(AccountContract, {
      status: () => this.current,
      waitForStatusChange: ({ afterRevision }, { signal }) =>
        this.waitForChange(afterRevision, signal),
      fetch: (request) => this.answer(request),
    }),
    fakeService(AccountSetup, {
      adoptConnectCredential: (request) => {
        this.adoptions.push(request);
        const result = this.adopt(request);
        if (result === "adopted") {
          this.serverCredential = request.credential;
          this.signIn();
        }
        return { result };
      },
      connectCredential: () => {
        this.credentialReads += 1;
        const account = this.current.account;
        return {
          credential:
            account === null || this.serverCredential === null
              ? null
              : {
                  baseUrl: account.baseUrl,
                  serverUrl: account.serverUrl,
                  serverId: account.serverId,
                  credential: this.serverCredential,
                },
        };
      },
      confirmRefusedCredential: ({ credential }) => {
        this.refusedCredentials.push(credential);
        return this.current;
      },
      redeemCode: (input) => {
        this.redemptions.push(input);
        this.signIn(this.redeem(input));
        return this.current;
      },
    }),
  ];
  readonly fetches: AccountFetchRequest[] = [];
  readonly adoptions: unknown[] = [];
  readonly redemptions: unknown[] = [];
  serverCredential: string | null = null;
  credentialReads = 0;
  readonly refusedCredentials: string[] = [];
  adopt: (input: AdoptRequest) => AdoptResult = () => "rejected";
  redeem: (input: { code: string; baseUrl: string | null }) => Account = () => {
    throw new Error("invalid_code");
  };
  private current: AccountStatus = {
    state: "signed-out",
    revision: 1,
    account: null,
  };
  private readonly routes = new Map<string, FetchRoute>();
  private readonly waiters = new Set<() => void>();

  get status(): AccountStatus {
    return this.current;
  }

  signIn(overrides: Partial<Account> = {}): Account {
    const account = { ...TEST_ACCOUNT, ...overrides };
    this.current = {
      state: "signed-in",
      revision: this.current.revision + 1,
      account,
    };
    this.wake();
    return account;
  }

  signOut(): void {
    this.current = {
      state: "signed-out",
      revision: this.current.revision + 1,
      account: null,
    };
    this.wake();
  }

  route(
    target: AccountFetchRequest["target"],
    method: AccountFetchRequest["method"],
    path: string,
    handler: FetchRoute,
  ): void {
    this.routes.set(`${target} ${method} ${path}`, handler);
  }

  attach(plugin: StartedPlugin): void {
    this.plugin = plugin;
  }

  start(): void {
    for (const service of this.services) this.plugin?.offer(service);
  }

  stop(): void {
    this.plugin?.withdraw(AccountContract);
    this.plugin?.withdraw(AccountSetup);
  }

  private wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private waitForChange(
    afterRevision: number,
    signal: AbortSignal | undefined,
  ): Promise<AccountStatus> {
    if (this.current.revision > afterRevision) {
      return Promise.resolve(this.current);
    }
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.waiters.delete(finish);
        signal?.removeEventListener("abort", abort);
        resolve(this.current);
      };
      const abort = () => {
        clearTimeout(timer);
        this.waiters.delete(finish);
        reject(signal?.reason ?? new Error("aborted"));
      };
      const timer = setTimeout(finish, 25_000);
      timer.unref?.();
      this.waiters.add(finish);
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  private answer(
    request: AccountFetchRequest,
  ): AccountFetchResult | Promise<AccountFetchResult> {
    this.fetches.push(request);
    if (this.current.state !== "signed-in") {
      return { status: 401, body: { error: "signed-out" } };
    }
    const route = this.routes.get(
      `${request.target} ${request.method} ${request.path}`,
    );
    if (route === undefined) {
      return { status: 404, body: { error: "not-found" } };
    }
    return route(request);
  }
}
