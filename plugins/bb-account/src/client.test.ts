import { expect, it } from "vitest";
import {
  createAccountClient,
  watchAccount,
  type AccountServices,
} from "./client.js";
import type { AccountStatus } from "./schemas.js";

type Step = { status: AccountStatus } | { error: "stopped" | "failed" };

interface WatchCase {
  name: string;
  steps: Step[];
  syncResults?: boolean[];
  accounts: (string | null)[];
  calls: string[];
  warnings: number;
}

function signedIn(revision: number): Step {
  return {
    status: {
      state: "signed-in",
      revision,
      account: {
        userId: "usr_1",
        githubLogin: "sawyerhood",
        name: "Sawyer Hood",
        avatarUrl: null,
        handle: "sawyer",
        serverId: "srv_1",
        serverLabel: "sawyer",
        serverUrl: "https://sawyer.getbb.app",
        baseUrl: "https://getbb.app",
      },
    },
  };
}

function signedOut(revision: number): Step {
  return { status: { state: "signed-out", revision, account: null } };
}

const cases: WatchCase[] = [
  {
    name: "reports the signed-in account, then long-polls from its revision",
    steps: [signedIn(1), signedOut(2)],
    accounts: ["srv_1", null],
    calls: ["status", "waitForStatusChange(1)"],
    warnings: 0,
  },
  {
    name: "reports no account while bb account isn't running",
    steps: [{ error: "stopped" }, signedIn(1)],
    accounts: [null, "srv_1"],
    calls: ["status", "status"],
    warnings: 0,
  },
  {
    name: "reports no account when bb account stops during a long poll",
    steps: [signedIn(1), { error: "stopped" }, signedIn(1)],
    accounts: ["srv_1", null, "srv_1"],
    calls: ["status", "waitForStatusChange(1)", "status"],
    warnings: 0,
  },
  {
    name: "keeps the account and warns when reading it fails another way",
    steps: [signedIn(1), { error: "failed" }, signedIn(1)],
    accounts: ["srv_1", "srv_1"],
    calls: ["status", "waitForStatusChange(1)", "status"],
    warnings: 1,
  },
  {
    name: "reads the status again when the sync step changed it",
    steps: [signedOut(1), signedIn(2)],
    syncResults: [true, false],
    accounts: ["srv_1"],
    calls: ["status", "status"],
    warnings: 0,
  },
  {
    name: "syncs each revision once",
    steps: [signedIn(1), signedIn(1), signedIn(2)],
    syncResults: [false, false],
    accounts: ["srv_1", "srv_1", "srv_1"],
    calls: ["status", "waitForStatusChange(1)", "waitForStatusChange(1)"],
    warnings: 0,
  },
];

it.each(cases)("watchAccount $name", async (row) => {
  const steps = [...row.steps];
  const controller = new AbortController();
  const calls: string[] = [];
  const accounts: (string | null)[] = [];
  const synced: number[] = [];
  let warnings = 0;
  let stopped = false;
  const next = async (call: string): Promise<AccountStatus> => {
    calls.push(call);
    const step = steps.shift();
    if (step === undefined) {
      controller.abort();
      throw new Error("script finished");
    }
    if ("error" in step) {
      stopped = step.error === "stopped";
      throw new Error("request failed");
    }
    return step.status;
  };
  const services = {
    account: {
      status: () => next("status"),
      waitForStatusChange: ({ afterRevision }: { afterRevision: number }) =>
        next(`waitForStatusChange(${afterRevision})`),
    },
    setup: {},
  } as unknown as AccountServices;
  const syncResults = row.syncResults;

  const current = (): AccountServices | null => {
    if (!stopped) return services;
    stopped = false;
    return null;
  };

  await watchAccount(
    {
      account: createAccountClient(current),
      log: {
        debug() {},
        info() {},
        warn() {
          warnings += 1;
        },
        error() {},
      },
      onAccount: (account) => accounts.push(account?.serverId ?? null),
      ...(syncResults === undefined
        ? {}
        : {
            sync: async (status: AccountStatus) => {
              synced.push(status.revision);
              return syncResults[synced.length - 1] ?? false;
            },
          }),
      retryMinMs: 1,
    },
    controller.signal,
  );

  expect(calls.slice(0, -1)).toEqual(row.calls);
  expect(accounts).toEqual(row.accounts);
  expect(warnings).toBe(row.warnings);
  if (syncResults !== undefined) {
    expect(new Set(synced).size).toBe(synced.length);
  }
});
