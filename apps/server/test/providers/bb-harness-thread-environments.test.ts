import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getHost, getNonDestroyedHostByLaunchKey, hosts } from "@bb/db";
import {
  completedItems,
  connectMachine,
  installBbHarness,
  loadHostHandlers,
  scriptLine,
  BB_HARNESS_PROVIDER_ID,
  toolItems,
  type ItemRow,
  type Machine,
} from "../helpers/bb-harness.js";
import { installMachineProvider } from "../helpers/machine-provider.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  send,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";
import { sweepMachineLifecycles } from "../../src/services/machines/provider-orchestration.js";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";

const SLOW = 30_000;

describe("a bb harness thread that makes its own machines", () => {
  let harness: RunningTestServer;
  let sandboxes: Machine[];
  let removed: string[];

  beforeEach(async () => {
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    await loadHostHandlers();
    await installBbHarness(harness);
    sandboxes = [];
    removed = [];
    installMachineProvider({
      id: "test-sandbox",
      displayName: "Test sandbox",
      ephemeral: true,
      create: async ({ key }) => {
        const row = getNonDestroyedHostByLaunchKey(harness.db, key);
        if (row === null) throw new Error("no host row for this launch");
        sandboxes.push(connectMachine(harness, row.name, { id: row.id }));
        return {
          status: "created" as const,
          name: `sandbox-${sandboxes.length}`,
          resource: { key },
        };
      },
      remove: async ({ hostId }) => {
        sandboxes.find((sandbox) => sandbox.hostId === hostId)?.stop();
        removed.push(hostId);
        return { status: "removed" as const };
      },
    });
  }, 60_000);

  afterEach(async () => {
    for (const sandbox of sandboxes) sandbox.stop();
    setPluginMachineProviderBridge(undefined);
    await harness.close();
  });

  async function run(prompt: string): Promise<string> {
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      prompt,
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    return thread.id;
  }

  function tools(threadId: string): ItemRow[] {
    return toolItems(completedItems(harness, threadId));
  }

  function returned<T>(threadId: string): T {
    const text = String(
      tools(threadId).find((item) => item.tool === "codemode")?.result,
    );
    const output = text.split("Output:\n")[1];
    if (output === undefined || !text.startsWith("Script completed")) {
      throw new Error(`the script did not complete: ${text}`);
    }
    return JSON.parse(output) as T;
  }

  it.skipIf(process.platform === "win32")(
    "L1: a script makes a machine from a provider without naming an owner, runs a command on it, and the machine is recorded as this thread's and as ephemeral",
    async () => {
      const code = [
        `const me = await tools.bb({ method: "self" });`,
        `const providers = await tools.bb({ method: "hosts.experimental_listProviders", args: {} });`,
        `const host = await tools.bb({ method: "hosts.experimental_create", args: { machineProviderId: providers[0].id, inputs: null } });`,
        `const ran = await tools.bash({ machine: host.id, command: "echo made-here" });`,
        `const mine = await tools.bb({ method: "hosts.list", args: { ownerThreadId: me.threadId } });`,
        `return { host: { id: host.id, name: host.name, type: host.type, status: host.status }, ran, mine: mine.map((machine) => machine.id) };`,
      ].join("\n");
      const threadId = await run(scriptLine(code));

      const result = returned<{
        host: { id: string; name: string; type: string; status: string };
        ran: { exitCode: number; output: string };
        mine: string[];
      }>(threadId);
      expect(result.host).toEqual({
        id: result.host.id,
        name: "sandbox-1",
        type: "ephemeral",
        status: "connected",
      });
      expect(result.ran).toMatchObject({ exitCode: 0, output: "made-here\n" });
      expect(result.mine).toEqual([result.host.id]);
      expect(getHost(harness.db, result.host.id)?.ownerThreadId).toBe(threadId);
      expect(sandboxes.map((sandbox) => sandbox.methods[0])).toEqual([
        "commandStart",
      ]);
    },
    60_000,
  );

  it.skipIf(process.platform === "win32")(
    "L2: in a later turn the thread asks bb which machines it made and uses the one it finds; another thread is told it has none",
    async () => {
      const made = await run(
        scriptLine(
          `const host = await tools.bb({ method: "hosts.experimental_create", args: { machineProviderId: "test-sandbox", inputs: null } }); return host.id;`,
        ),
      );
      const hostId = String(
        tools(made)
          .find((item) => item.tool === "codemode")
          ?.result?.toString()
          .split("Output:\n")[1],
      );
      const again = [
        `const me = await tools.bb({ method: "self" });`,
        `const mine = await tools.bb({ method: "hosts.list", args: { ownerThreadId: me.threadId } });`,
        `const ran = await tools.bash({ machine: mine[0].id, command: "echo found-again" });`,
        `return { mine: mine.map((machine) => machine.id), output: ran.output };`,
      ].join("\n");
      await send(harness, made, scriptLine(again));
      await waitFor("the second turn", async () =>
        completedTurns(harness, made).length === 2 ? true : null,
      );

      const scripts = tools(made).filter((item) => item.tool === "codemode");
      expect(String(scripts[1]?.result)).toContain(
        JSON.stringify({ mine: [hostId], output: "found-again\n" }),
      );

      const other = await run(
        scriptLine(
          `const me = await tools.bb({ method: "self" }); return await tools.bb({ method: "hosts.list", args: { ownerThreadId: me.threadId } });`,
        ),
      );
      expect(returned<unknown[]>(other)).toEqual([]);
    },
    90_000,
  );

  it("L3: the machine stays while its thread is live and is removed through its provider once the thread is archived; a machine made without an owner stays", async () => {
    const threadId = await run(
      scriptLine(
        `const host = await tools.bb({ method: "hosts.experimental_create", args: { machineProviderId: "test-sandbox", inputs: null } }); return host.id;`,
      ),
    );
    const owned = harness.db
      .select()
      .from(hosts)
      .where(eq(hosts.ownerThreadId, threadId))
      .get();
    const standing = await api<{ id: string; type: string }>(
      harness,
      "POST",
      "/hosts",
      { machineProviderId: "test-sandbox", inputs: null },
    );
    await waitFor("the standing machine", async () =>
      getHost(harness.db, standing.id)?.phase === "active" ? true : null,
    );
    expect(standing.type).toBe("persistent");

    await sweepMachineLifecycles(harness.deps);
    expect(getHost(harness.db, owned!.id)?.phase).toBe("active");
    expect(removed).toEqual([]);

    await api(harness, "POST", `/threads/${threadId}/archive-all`);
    await sweepMachineLifecycles(harness.deps);
    await waitFor("the owned machine to be removed", async () =>
      getHost(harness.db, owned!.id)?.phase === "destroyed" ? true : null,
    );

    expect(removed).toEqual([owned!.id]);
    expect(getHost(harness.db, standing.id)?.phase).toBe("active");
  }, 60_000);

  it("L4: a machine cannot be made for a thread that is archived or does not exist", async () => {
    const threadId = await run("hello");
    await api(harness, "POST", `/threads/${threadId}/archive-all`);

    for (const ownerThreadId of [threadId, "thr_missing"]) {
      const response = await harness.app.request("/api/v1/hosts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          machineProviderId: "test-sandbox",
          inputs: null,
          ownerThreadId,
        }),
      });
      expect(response.status).toBe(409);
    }
    expect(harness.db.select().from(hosts).all()).toEqual([]);
  }, 60_000);
});
