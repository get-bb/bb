import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  startPlugin,
  type FakePluginHost,
} from "@get-bb/plugin/bb-only/testing";
import { type StartedPlugin } from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { isAllowedBaseUrl } from "bb-plugin-bb-account/src/base-url";
import { Account, AccountSetup } from "bb-plugin-bb-account/src/contract";
import { createBbAccountPlugin } from "bb-plugin-bb-account/src/plugin";
import { StubGetbb } from "bb-plugin-bb-account/src/testing/stub-getbb";
import {
  COPY_MARKER_KV_KEY,
  CREDENTIAL_COPY_KV_KEY,
  credentialMarker,
} from "./credential-copy.js";
import { createConnectPlugin } from "./plugin.js";
import type { ConnectStatus } from "./types.js";

const ACCOUNT_OPTIONS = {
  timing: {
    minIntervalMs: 0,
    maxIntervalMs: 1_000,
    slowDownStepMs: 50,
    marginMs: 0,
  },
  allowedBaseUrl: (origin: string) => origin.startsWith("http://127.0.0.1:"),
};

let stub: StubGetbb;
let accountHost: FakePluginHost;
let connectHost: FakePluginHost;
let accountPlugin: StartedPlugin;
let connectPlugin: StartedPlugin;
let serverMoving = false;
let blockedAccountReads = 0;
let successfulAccountReads = 0;
let credentialReads = 0;
let failCredentialRead: number | null = null;
let accountPollGate: Promise<void> | null = null;
let tunnelService: { controller: AbortController; done: Promise<void> } | null =
  null;

async function readAccount<T>(read: () => Promise<T>): Promise<T> {
  if (serverMoving) {
    blockedAccountReads += 1;
    throw new Error("Changes are paused");
  }
  const result = await read();
  successfulAccountReads += 1;
  return result;
}

const accountServices = [
  fakeService(Account, {
    status: () =>
      readAccount(() => accountPlugin.service(Account, "connect").status()),
    async waitForStatusChange(input) {
      const gate = accountPollGate;
      accountPollGate = null;
      await gate;
      return readAccount(() =>
        accountPlugin.service(Account, "connect").waitForStatusChange(input),
      );
    },
    fetch: (input) =>
      readAccount(() => accountPlugin.service(Account, "connect").fetch(input)),
  }),
  fakeService(AccountSetup, {
    connectCredential: () => {
      credentialReads += 1;
      if (credentialReads === failCredentialRead) {
        throw new Error("bb account isn't running (it is restarting)");
      }
      return readAccount(() =>
        accountPlugin.service(AccountSetup, "connect").connectCredential(),
      );
    },
    adoptConnectCredential: (input) =>
      readAccount(() =>
        accountPlugin
          .service(AccountSetup, "connect")
          .adoptConnectCredential(input),
      ),
    confirmRefusedCredential: (input) =>
      readAccount(() =>
        accountPlugin
          .service(AccountSetup, "connect")
          .confirmRefusedCredential(input),
      ),
    redeemCode: (input) =>
      readAccount(() =>
        accountPlugin.service(AccountSetup, "connect").redeemCode(input),
      ),
  }),
];

function startAccount(): void {
  for (const service of accountServices) connectPlugin.offer(service);
}

function stopAccount(): void {
  connectPlugin.withdraw(Account);
  connectPlugin.withdraw(AccountSetup);
}

async function loadBoth(
  seedConnect?: (host: FakePluginHost) => Promise<void>,
  accountOptions: Parameters<typeof createBbAccountPlugin>[0] = ACCOUNT_OPTIONS,
): Promise<void> {
  accountHost = createFakePluginHost({ pluginId: "bb-account" });
  accountPlugin = await startPlugin(createBbAccountPlugin(accountOptions), {
    bb: accountHost.bb,
  });
  connectHost = createFakePluginHost({
    pluginId: "connect",
    sdk: {
      subscribe: () => () => {},
      system: {
        config: async () =>
          ({
            primaryHostId: "host-server",
          }) as never,
      },
      hosts: {
        get: async () => ({ id: "host-server", name: "Server" }) as never,
      },
    },
  });
  await seedConnect?.(connectHost);
  connectPlugin = await startPlugin(
    createConnectPlugin({ accountRetryMinMs: 20 }),
    { bb: connectHost.bb, services: accountServices },
  );
}

function startTunnel(): void {
  tunnelService ??= connectHost.harness.runService("tunnel");
}

async function connectStatus(): Promise<ConnectStatus> {
  return (await connectHost.harness.callRpc("status")) as ConnectStatus;
}

async function accountState(): Promise<string> {
  return (
    (await accountHost.harness.callRpc("bb-account.v1.status", {})) as {
      state: string;
    }
  ).state;
}

async function signInAccount(): Promise<void> {
  stub.issueRedeemCode("ABCD-EFGH");
  await accountHost.harness.callRpc("redeemCode", {
    code: "ABCD-EFGH",
    baseUrl: stub.apexUrl,
  });
}

async function waitForConnected(dials: number): Promise<void> {
  await vi.waitFor(
    async () => {
      expect(stub.tunnelDials).toHaveLength(dials);
      expect((await connectStatus()).state).toBe("connected");
    },
    { timeout: 8_000 },
  );
}

async function storedCredential(): Promise<string> {
  return (
    (await accountHost.bb.storage.kv.get("credential")) as {
      credential: string;
    }
  ).credential;
}

beforeEach(async () => {
  stub = await StubGetbb.start();
  serverMoving = false;
  blockedAccountReads = 0;
  successfulAccountReads = 0;
  credentialReads = 0;
  failCredentialRead = null;
  accountPollGate = null;
});

afterEach(async () => {
  if (tunnelService !== null) {
    tunnelService.controller.abort();
    await tunnelService.done;
    tunnelService = null;
  }
  await connectHost.harness.dispose();
  await accountHost.harness.dispose();
  await stub.close();
});

describe("connect on top of bb account", () => {
  it("keeps the live tunnel through a server move freeze and resumes account polling", async () => {
    await loadBoth();
    await signInAccount();
    let resumeAccountPoll = () => {};
    accountPollGate = new Promise<void>((resolve) => {
      resumeAccountPoll = resolve;
    });
    startTunnel();
    try {
      await waitForConnected(1);
      serverMoving = true;
    } finally {
      resumeAccountPoll();
    }
    const socket = stub.tunnelDials[0]!.socket!;
    await vi.waitFor(
      () => expect(blockedAccountReads).toBeGreaterThanOrEqual(2),
      { timeout: 30_000 },
    );

    expect(await connectStatus()).toMatchObject({
      paired: true,
      state: "connected",
    });
    expect(socket.readyState).toBe(1);

    const readsBeforeResume = successfulAccountReads;
    serverMoving = false;
    await vi.waitFor(() =>
      expect(successfulAccountReads).toBeGreaterThan(readsBeforeResume),
    );
    expect(await connectStatus()).toMatchObject({
      paired: true,
      state: "connected",
    });
    expect(stub.tunnelDials).toHaveLength(1);
    expect(socket.readyState).toBe(1);
  }, 35_000);

  it("waits while signed out, then dials the gate with the account's credential the moment it signs in", async () => {
    await loadBoth();
    startTunnel();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await connectStatus()).toMatchObject({
      paired: false,
      state: "disconnected",
    });
    expect(stub.tunnelDials).toEqual([]);

    await signInAccount();
    await waitForConnected(1);

    expect(stub.tunnelDials[0]?.authorization).toBe(
      `Bearer ${await storedCredential()}`,
    );
    expect(await connectStatus()).toMatchObject({
      paired: true,
      handle: "sawyer-desktop",
      url: stub.gateUrl,
    });
  });

  it("redials with the credential after the gate drops the tunnel", async () => {
    await loadBoth();
    await signInAccount();
    startTunnel();
    await waitForConnected(1);

    stub.tunnelDials[0]!.socket!.terminate();
    await waitForConnected(2);

    expect(stub.tunnelDials[1]?.authorization).toBe(
      `Bearer ${await storedCredential()}`,
    );
  });

  it("copies the legacy connect credential on upgrade and keeps connect's copy for older builds", async () => {
    const legacy = stub.issueCredential();
    const apexPort = new URL(stub.apexUrl).port;
    const copy = {
      serverUrl: `http://sawyer-desktop.localhost:${apexPort}`,
      handle: "sawyer-desktop",
      credential: legacy,
    };
    await loadBoth((seeded) =>
      seeded.bb.storage.kv.set(CREDENTIAL_COPY_KV_KEY, copy),
    );
    startTunnel();

    await waitForConnected(1);
    expect(await accountState()).toBe("signed-in");
    expect(await storedCredential()).toBe(legacy);
    expect(await connectHost.bb.storage.kv.get(CREDENTIAL_COPY_KV_KEY)).toEqual(
      copy,
    );
    expect(await connectHost.bb.storage.kv.get(COPY_MARKER_KV_KEY)).toBe(
      credentialMarker(legacy),
    );
    expect(stub.revokedCredentials).toEqual([]);
    expect(stub.tunnelDials[0]?.authorization).toBe(`Bearer ${legacy}`);
  });

  it("tears the tunnel down when the account signs out", async () => {
    await loadBoth();
    await signInAccount();
    startTunnel();
    await waitForConnected(1);
    const serverSide = stub.tunnelDials[0]!.socket!;
    const closed = new Promise<void>((resolve) =>
      serverSide.once("close", () => resolve()),
    );

    await accountHost.harness.callRpc("signOut", null);

    await closed;
    await vi.waitFor(async () => {
      expect(await connectStatus()).toMatchObject({
        paired: false,
        state: "disconnected",
      });
    });
  });

  it("signs out everywhere when getbb.app rejects the credential", async () => {
    await loadBoth();
    await signInAccount();
    startTunnel();
    await waitForConnected(1);

    stub.revoke(await storedCredential());
    stub.tunnelDials[0]!.socket!.terminate();

    await vi.waitFor(
      async () => {
        expect(await accountState()).toBe("signed-out");
        expect((await connectStatus()).paired).toBe(false);
      },
      { timeout: 8_000 },
    );
    expect(await accountHost.bb.storage.kv.get("credential")).toBeUndefined();
  });

  it("`bb connect off` closes the tunnel and keeps the account; `on` redials", async () => {
    await loadBoth();
    await signInAccount();
    startTunnel();
    await waitForConnected(1);

    const off = await connectHost.harness.runCli(["off", "--json"]);
    expect(JSON.parse(off.stdout ?? "")).toMatchObject({
      paired: true,
      enabled: false,
      state: "disconnected",
    });
    expect(await accountState()).toBe("signed-in");

    await connectHost.harness.runCli(["on"]);
    await waitForConnected(2);
    expect(stub.tunnelDials[1]?.authorization).toBe(
      `Bearer ${await storedCredential()}`,
    );
  });

  it("`bb connect --code` signs in through bb account", async () => {
    await loadBoth();
    startTunnel();
    stub.issueRedeemCode("WXYZ-2345");

    const result = await connectHost.harness.runCli([
      "--code",
      "WXYZ-2345",
      "--base-url",
      stub.apexUrl,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Paired as sawyer-desktop — reachable at ${stub.gateUrl}`,
    );
    expect(await accountState()).toBe("signed-in");
    await waitForConnected(1);
  });

  it("treats a stopped bb account as signed out", async () => {
    await loadBoth();
    await signInAccount();
    startTunnel();
    await waitForConnected(1);

    stopAccount();
    accountHost = await accountHost.harness.reload(async (bb) => {
      accountPlugin = await startPlugin(
        createBbAccountPlugin(ACCOUNT_OPTIONS),
        {
          bb,
        },
      );
    });
    await vi.waitFor(
      async () => {
        expect((await connectStatus()).paired).toBe(false);
      },
      { timeout: 8_000 },
    );

    startAccount();
    await waitForConnected(2);
  });
  it("retries when bb account is briefly unavailable while handing over the credential", async () => {
    await loadBoth();
    await signInAccount();
    failCredentialRead = 2;
    startTunnel();

    await vi.waitFor(async () => {
      expect(await connectStatus()).toMatchObject({
        state: "reconnecting",
        nextRetryAt: expect.any(Number),
        lastError: expect.stringContaining("bb account isn't running"),
      });
    });
    await waitForConnected(1);
  });

  it("prefers a pairing an older build made over a stale bb account sign-in, and revokes neither", async () => {
    const legacy = stub.issueCredential({
      serverId: "srv_old",
      serverLabel: "old-desktop",
    });
    await loadBoth(async (seeded) => {
      stub.issueRedeemCode("ABCD-EFGH");
      await accountHost.harness.callRpc("redeemCode", {
        code: "ABCD-EFGH",
        baseUrl: stub.apexUrl,
      });
      const apexPort = new URL(stub.apexUrl).port;
      await seeded.bb.storage.kv.set(CREDENTIAL_COPY_KV_KEY, {
        serverUrl: `http://old-desktop.localhost:${apexPort}`,
        handle: "old-desktop",
        credential: legacy,
      });
    });
    const stale = await storedCredential();
    startTunnel();

    await vi.waitFor(async () => {
      expect(await storedCredential()).toBe(legacy);
    });
    expect(await connectHost.bb.storage.kv.get(CREDENTIAL_COPY_KV_KEY)).toEqual(
      expect.objectContaining({ credential: legacy }),
    );
    expect(stub.isValid(legacy)).toBe(true);
    expect(stub.isValid(stale)).toBe(true);
    expect(stub.revokedCredentials).toEqual([]);
    await waitForConnected(1);
  });

  it("refuses a dashboard --server outside getbb.app before any request", async () => {
    await loadBoth(undefined, {
      timing: ACCOUNT_OPTIONS.timing,
      allowedBaseUrl: (origin) => isAllowedBaseUrl(origin, process.env),
    });
    stub.issueRedeemCode("WXYZ-2345");

    const result = await connectHost.harness.runCli([
      "--code",
      "WXYZ-2345",
      "--server",
      "https://sawyer.evil.test",
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "https://getbb.app or https://vibecodethis.site",
    );
    expect(stub.requests).toEqual([]);
    expect(await accountState()).toBe("signed-out");
  });
});
