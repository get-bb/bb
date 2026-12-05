import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  environments,
  getEnvironment,
  getHost,
  getNonDestroyedHostByLaunchKey,
  hosts,
  projects,
  threads,
} from "@bb/db";
import {
  validatePluginEnvironmentProviderDeclaration,
  type NormalizedPluginEnvironmentComposition,
} from "@get-bb/plugin-sdk/internal/host-policy";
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
  seedEnvironment,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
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
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../../src/services/environments/environment-provider-ids.js";
import { sweepProviderLifecycles } from "../../src/services/environments/environment-engine.js";
import {
  askMachineLaunch,
  sweepMachineLifecycles,
} from "../../src/services/machines/provider-orchestration.js";
import { invokePluginInline } from "../../src/services/plugins/plugin-hook-registry.js";
import {
  setPluginEnvironmentProviderBridge,
  type PluginEnvironmentProviderRecord,
} from "../../src/services/plugins/plugin-environment-provider-registry.js";
import {
  getMachineProvider,
  setPluginMachineProviderBridge,
} from "../../src/services/plugins/plugin-machine-provider-registry.js";

const SLOW = 30_000;
const GRACE_MS = 60_000;
const PLUGIN = "test-environments";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  }).trim();
}

describe("a bb harness thread that makes its own environments", () => {
  let harness: RunningTestServer;
  let scratch: string;
  let repo: string;
  let projectId: string;
  let devbox: Machine;
  let sandboxes: Machine[];
  let removedMachines: string[];
  let removedEnvironments: string[];
  let holdMachineCreate: Promise<void> | null;

  beforeEach(async () => {
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    await loadHostHandlers();
    await installBbHarness(harness);
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "bb-thread-made-")));
    repo = join(scratch, "app");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    devbox = connectMachine(harness, "devbox");
    const seeded = seedProjectWithSource(harness.deps, {
      hostId: devbox.hostId,
      name: "App",
      path: repo,
    });
    projectId = seeded.project.id;
    harness.db
      .update(projects)
      .set({ gitRemoteUrl: repo })
      .where(eq(projects.id, projectId))
      .run();
    sandboxes = [];
    removedMachines = [];
    removedEnvironments = [];
    holdMachineCreate = null;

    installMachineProvider({
      id: "test-sandbox",
      displayName: "Test sandbox",
      ephemeral: true,
      create: async ({ key }) => {
        if (holdMachineCreate !== null) await holdMachineCreate;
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
        removedMachines.push(hostId);
        return { status: "removed" as const };
      },
    });

    const worktree: PluginEnvironmentProviderRecord = {
      pluginId: PLUGIN,
      provider: validatePluginEnvironmentProviderDeclaration({
        apiVersion: 2,
        id: "test-worktree",
        displayName: "Test worktree",
        description: "A git worktree of the project's checkout.",
        icon: "Folder",
        requires: { projectCheckout: true },
        policy: { retireGraceMs: GRACE_MS },
        async create(context) {
          const path = join(scratch, "worktrees", context.pathKey);
          if (context.projectCheckout === null)
            return { status: "failed", message: "no checkout" };
          git(
            context.projectCheckout.path,
            "worktree",
            "add",
            "-q",
            "-b",
            `made/${context.pathKey}`,
            path,
          );
          return { status: "created", path, ownsPath: true };
        },
        async remove(context) {
          if (context.path !== null && existsSync(context.path))
            git(repo, "worktree", "remove", "--force", context.path);
          if (context.environment !== null)
            removedEnvironments.push(context.environment.id);
          return { status: "removed" };
        },
      }),
    };
    const clone: PluginEnvironmentProviderRecord = {
      pluginId: PLUGIN,
      provider: validatePluginEnvironmentProviderDeclaration({
        apiVersion: 2,
        id: "test-clone",
        displayName: "Test clone",
        description: "A clone of the project's remote.",
        icon: "Folder",
        requires: { gitRemote: true },
        policy: { retireGraceMs: GRACE_MS },
        async create(context) {
          const path = join(scratch, "clones", context.pathKey);
          if (context.gitRemote === null)
            return { status: "failed", message: "no remote" };
          execFileSync("git", ["clone", "-q", context.gitRemote, path]);
          return { status: "created", path, ownsPath: true };
        },
        async remove(context) {
          if (context.path !== null)
            rmSync(context.path, { recursive: true, force: true });
          if (context.environment !== null)
            removedEnvironments.push(context.environment.id);
          return { status: "removed" };
        },
      }),
    };
    const personal: PluginEnvironmentProviderRecord = {
      pluginId: PLUGIN,
      provider: validatePluginEnvironmentProviderDeclaration({
        apiVersion: 2,
        id: DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
        displayName: "Personal workspace",
        description: "A folder of its own.",
        icon: "Folder",
        requires: { projectless: true },
        policy: { retireGraceMs: GRACE_MS },
        async create(context) {
          const path = join(scratch, "personal", context.pathKey);
          mkdirSync(path, { recursive: true });
          return { status: "created", path, ownsPath: true };
        },
        async remove(context) {
          if (context.path !== null)
            rmSync(context.path, { recursive: true, force: true });
          return { status: "removed" };
        },
      }),
    };
    const records = [worktree, clone, personal];
    const composition: NormalizedPluginEnvironmentComposition = {
      id: "test-sandbox-clone",
      displayName: "Test sandbox with a clone",
      description: null,
      icon: null,
      machineProviderId: "test-sandbox",
      environmentProviderId: "test-clone",
    };
    setPluginEnvironmentProviderBridge({
      listEnvironmentCompositions: () => [{ pluginId: PLUGIN, composition }],
      listEnvironmentProviders: () => records,
      getEnvironmentProvider: (id) =>
        records.find((record) => record.provider.id === id),
      invokeProvider: (_pluginId, _label, run) => invokePluginInline(run),
      decisionTimeoutMs: 10_000,
    });
  }, 60_000);

  afterEach(async () => {
    devbox.stop();
    for (const sandbox of sandboxes) sandbox.stop();
    setPluginMachineProviderBridge(undefined);
    setPluginEnvironmentProviderBridge(undefined);
    await harness.close();
    rmSync(scratch, { recursive: true, force: true });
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

  async function again(threadId: string, prompt: string): Promise<void> {
    const before = completedTurns(harness, threadId).length;
    await send(harness, threadId, prompt);
    await waitFor(
      "the next turn",
      async () =>
        completedTurns(harness, threadId).length === before + 1 ? true : null,
      SLOW,
    );
  }

  function scripts(threadId: string): ItemRow[] {
    return toolItems(completedItems(harness, threadId)).filter(
      (item) => item.tool === "codemode",
    );
  }

  function returned<T>(threadId: string, index = 0): T {
    const text = String(scripts(threadId)[index]?.result);
    const output = text.split("Output:\n")[1];
    if (output === undefined || !text.startsWith("Script completed")) {
      throw new Error(`the script did not complete: ${text}`);
    }
    return JSON.parse(output) as T;
  }

  function heldBy(threadId: string) {
    return harness.db
      .select()
      .from(environments)
      .where(eq(environments.heldBy, `thread:${threadId}`))
      .all();
  }

  function ownedBy(threadId: string) {
    return harness.db
      .select()
      .from(hosts)
      .where(eq(hosts.ownerThreadId, threadId))
      .all();
  }

  const archive = (threadId: string) =>
    api(harness, "POST", `/threads/${threadId}/archive-all`);
  const unarchive = (threadId: string) =>
    api(harness, "POST", `/threads/${threadId}/unarchive`);

  async function sweep(): Promise<void> {
    await sweepProviderLifecycles(harness.deps);
    await sweepMachineLifecycles(harness.deps);
  }

  function graceOver(environmentId: string): void {
    harness.db
      .update(environments)
      .set({ retireAt: Date.now() - 1 })
      .where(eq(environments.id, environmentId))
      .run();
  }

  const WORKTREE = (extra = "") =>
    `await tools.bb({ method: "environments.experimental_create", args: { projectId: ${JSON.stringify("PROJECT")}, hostId: ${JSON.stringify("HOST")}, provider: { id: "test-worktree" }${extra} } })`;

  function worktreeCall(extra = ""): string {
    return WORKTREE(extra)
      .replace("PROJECT", projectId)
      .replace("HOST", devbox.hostId);
  }

  it.skipIf(process.platform === "win32")(
    "M1: a script makes a worktree of a project on a machine, runs a command in it, and a later turn finds it again",
    async () => {
      const code = [
        `const env = ${worktreeCall(`, name: "tests"`)};`,
        `const ran = await tools.bash({ machine: env.hostId, cwd: env.path, command: "git rev-parse --show-toplevel && git branch --show-current" });`,
        `return { id: env.id, status: env.status, path: env.path, heldBy: env.heldBy, output: ran.output };`,
      ].join("\n");
      const threadId = await run(scriptLine(code));
      const made = returned<{
        id: string;
        status: string;
        path: string;
        heldBy: string;
        output: string;
      }>(threadId);

      expect(made.status).toBe("ready");
      expect(made.heldBy).toBe(`thread:${threadId}`);
      expect(made.path.startsWith(join(scratch, "worktrees"))).toBe(true);
      expect(made.output.split("\n")[0]).toBe(made.path);
      expect(made.output.split("\n")[1]).toMatch(/^made\//u);
      expect(harness.db.select().from(hosts).all()).toHaveLength(1);

      await again(
        threadId,
        scriptLine(
          [
            `const me = await tools.bb({ method: "self" });`,
            `const mine = await tools.bb({ method: "environments.list", args: { heldBy: "thread:" + me.threadId, limit: 10 } });`,
            `const ran = await tools.bash({ machine: mine[0].hostId, cwd: mine[0].path, command: "pwd" });`,
            `return { ids: mine.map((env) => env.id), pwd: ran.output.trim() };`,
          ].join("\n"),
        ),
      );
      expect(returned(threadId, 1)).toEqual({ ids: [made.id], pwd: made.path });

      const other = await run(
        scriptLine(
          `const me = await tools.bb({ method: "self" }); return await tools.bb({ method: "environments.list", args: { heldBy: "thread:" + me.threadId, limit: 10 } });`,
        ),
      );
      expect(returned<unknown[]>(other)).toEqual([]);
    },
    120_000,
  );

  it("M2: one call makes a new machine and a clone of the project on it, by the picker's composition id or by naming the machine provider, and both belong to the thread", async () => {
    const code = [
      `const byComposition = await tools.bb({ method: "environments.experimental_create", args: { projectId: ${JSON.stringify(projectId)}, provider: { id: "test-sandbox-clone" } } });`,
      `const byMachine = await tools.bb({ method: "environments.experimental_create", args: { projectId: ${JSON.stringify(projectId)}, machine: { type: "new", machineProviderId: "test-sandbox" }, provider: { id: "test-clone" } } });`,
      `const ran = await tools.bash({ machine: byComposition.hostId, cwd: byComposition.path, command: "git log --format=%s" });`,
      `const machines = await tools.machines({});`,
      `return { envs: [byComposition, byMachine].map((env) => ({ id: env.id, hostId: env.hostId, status: env.status, provider: env.environmentProviderId })), output: ran.output, made: machines.machines.filter((machine) => machine.madeByThisThread).map((machine) => machine.id) };`,
    ].join("\n");
    const threadId = await run(scriptLine(code));
    const result = returned<{
      envs: { id: string; hostId: string; status: string; provider: string }[];
      output: string;
      made: string[];
    }>(threadId);

    expect(result.envs.map((env) => [env.status, env.provider])).toEqual([
      ["ready", "test-clone"],
      ["ready", "test-clone"],
    ]);
    expect(result.output).toBe("first\n");
    const machines = ownedBy(threadId);
    expect(machines.map((machine) => [machine.type, machine.phase])).toEqual([
      ["ephemeral", "active"],
      ["ephemeral", "active"],
    ]);
    expect(machines.map((machine) => machine.id).sort()).toEqual(
      result.envs.map((env) => env.hostId).sort(),
    );
    expect(result.made.sort()).toEqual(
      machines.map((machine) => machine.id).sort(),
    );
    expect(
      heldBy(threadId)
        .map((env) => env.id)
        .sort(),
    ).toEqual(result.envs.map((env) => env.id).sort());
  }, 120_000);

  async function deleteThread(threadId: string): Promise<void> {
    const deleted = await harness.app.request(`/api/v1/threads/${threadId}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ childThreadsConfirmed: true }),
    });
    expect(deleted.status).toBe(200);
  }

  describe.each(["made by a script", "from the picker"] as const)(
    "M3: what a thread has, %s",
    (maker) => {
      async function makeEnvironment(): Promise<{
        threadId: string;
        environmentId: string;
      }> {
        if (maker === "made by a script") {
          const threadId = await run(
            scriptLine(
              `const env = ${worktreeCall()}; return { environmentId: env.id };`,
            ),
          );
          return {
            threadId,
            ...returned<{ environmentId: string }>(threadId),
          };
        }
        const path = join(scratch, "worktrees", "picked");
        git(repo, "worktree", "add", "-q", "-b", "made/picked", path);
        const environment = seedEnvironment(harness.deps, {
          hostId: devbox.hostId,
          projectId,
          path,
          status: "ready",
          environmentProviderId: "test-worktree",
          environmentProviderPluginId: PLUGIN,
          environmentProviderInstanceKey: "picked",
          environmentProviderSelection: {
            machine: { type: "existing", hostId: devbox.hostId },
            inputs: null,
          },
          providerOwnsPath: true,
        });
        const thread = seedThread(harness.deps, {
          projectId,
          environmentId: environment.id,
        });
        return { threadId: thread.id, environmentId: environment.id };
      }

      async function makeMachine(): Promise<{
        threadId: string;
        machineId: string;
        environmentId: string;
      }> {
        if (maker === "made by a script") {
          const threadId = await run(
            scriptLine(
              `const env = await tools.bb({ method: "environments.experimental_create", args: { projectId: ${JSON.stringify(projectId)}, provider: { id: "test-sandbox-clone" } } }); return { environmentId: env.id, machineId: env.hostId };`,
            ),
          );
          return {
            threadId,
            ...returned<{ environmentId: string; machineId: string }>(threadId),
          };
        }
        const thread = seedThread(harness.deps, { projectId });
        const record = getMachineProvider("test-sandbox");
        if (record === undefined) throw new Error("no machine provider");
        askMachineLaunch(harness.deps, {
          key: thread.id,
          lifetime: "thread",
          record,
          inputs: null,
        });
        const machineId = await waitFor("the picker's machine", async () => {
          const row = getNonDestroyedHostByLaunchKey(harness.db, thread.id);
          return row?.phase === "active" ? row.id : null;
        });
        const path = join(scratch, "clones", "picked");
        execFileSync("git", ["clone", "-q", repo, path]);
        const environment = seedEnvironment(harness.deps, {
          hostId: machineId,
          projectId,
          path,
          status: "ready",
          environmentProviderId: "test-clone",
          environmentProviderPluginId: PLUGIN,
          environmentProviderInstanceKey: "picked",
          environmentProviderSelection: {
            machine: {
              type: "new",
              machineProviderId: "test-sandbox",
              inputs: null,
            },
            inputs: null,
          },
          providerOwnsPath: true,
        });
        harness.db
          .update(threads)
          .set({ environmentId: environment.id })
          .where(eq(threads.id, thread.id))
          .run();
        return {
          threadId: thread.id,
          machineId,
          environmentId: environment.id,
        };
      }

      it("an environment on a standing machine stays while the thread is live, gets the provider's grace when the thread is archived, is kept by an unarchive inside the grace, and is removed after it", async () => {
        const made = await makeEnvironment();
        await sweep();
        expect(getEnvironment(harness.db, made.environmentId)).toMatchObject({
          status: "ready",
          retireAt: null,
        });

        const archivedAt = Date.now();
        await archive(made.threadId);
        const retiring = await waitFor("a retire time", async () => {
          const row = getEnvironment(harness.db, made.environmentId);
          return row?.retireAt == null ? null : row;
        });
        expect(retiring.status).toBe("ready");
        expect(retiring.retireAt).toBeGreaterThanOrEqual(archivedAt + GRACE_MS);
        await sweep();
        expect(removedEnvironments).toEqual([]);

        await unarchive(made.threadId);
        expect(getEnvironment(harness.db, made.environmentId)).toMatchObject({
          status: "ready",
          retireAt: null,
        });
        await sweep();
        expect(removedEnvironments).toEqual([]);

        await archive(made.threadId);
        await waitFor("a retire time", async () =>
          getEnvironment(harness.db, made.environmentId)?.retireAt == null
            ? null
            : true,
        );
        graceOver(made.environmentId);
        await sweep();
        await waitFor("the environment to be removed", async () =>
          getEnvironment(harness.db, made.environmentId)?.status === "destroyed"
            ? true
            : null,
        );
        expect(removedEnvironments).toEqual([made.environmentId]);
        expect(getHost(harness.db, devbox.hostId)?.phase).toBe("active");
      }, 120_000);

      it("an environment on a standing machine is removed after the thread is deleted", async () => {
        const made = await makeEnvironment();
        await deleteThread(made.threadId);
        await waitFor("a retire time", async () => {
          await sweep();
          return getEnvironment(harness.db, made.environmentId)?.retireAt ==
            null
            ? null
            : true;
        });
        graceOver(made.environmentId);
        await sweep();
        await waitFor("the environment to be removed", async () =>
          getEnvironment(harness.db, made.environmentId)?.status === "destroyed"
            ? true
            : null,
        );
        expect(removedEnvironments).toEqual([made.environmentId]);
      }, 120_000);

      it("a machine started for the thread stays while the thread is live and is removed at once when the thread is archived, with the environment on it; an unarchive does not bring it back", async () => {
        const made = await makeMachine();
        await sweep();
        expect(getHost(harness.db, made.machineId)?.phase).toBe("active");
        expect(getEnvironment(harness.db, made.environmentId)?.status).toBe(
          "ready",
        );

        await archive(made.threadId);
        await waitFor("the machine to be removed", async () =>
          getHost(harness.db, made.machineId)?.phase === "destroyed"
            ? true
            : null,
        );
        expect(removedMachines).toEqual([made.machineId]);
        await waitFor("the environment to go with it", async () => {
          await sweep();
          return getEnvironment(harness.db, made.environmentId)?.status ===
            "destroyed"
            ? true
            : null;
        });

        await unarchive(made.threadId);
        await sweep();
        expect(getHost(harness.db, made.machineId)?.phase).toBe("destroyed");
        expect(getEnvironment(harness.db, made.environmentId)?.status).toBe(
          "destroyed",
        );
      }, 120_000);

      it("a machine started for the thread is removed when the thread is deleted", async () => {
        const made = await makeMachine();
        await deleteThread(made.threadId);
        await waitFor("the machine to be removed", async () => {
          await sweep();
          return getHost(harness.db, made.machineId)?.phase === "destroyed"
            ? true
            : null;
        });
        expect(removedMachines).toEqual([made.machineId]);
      }, 120_000);
    },
  );

  it("M4: a machine still being created when its thread is archived is cancelled, with the environment waiting for it", async () => {
    let release = (): void => {};
    holdMachineCreate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      scriptLine(
        `return await tools.bb({ method: "environments.experimental_create", args: { projectId: ${JSON.stringify(projectId)}, provider: { id: "test-sandbox-clone" } } });`,
      ),
    );
    const environment = await waitFor(
      "the environment row",
      async () => heldBy(thread.id)[0] ?? null,
    );
    expect(environment.status).toBe("creating");
    const machine = ownedBy(thread.id)[0];
    expect(machine?.phase).toBe("creating");

    await archive(thread.id);
    release();
    await waitFor("the machine to be removed", async () =>
      getHost(harness.db, machine!.id)?.phase === "destroyed" ? true : null,
    );
    await waitFor("the environment to be removed", async () => {
      await sweep();
      return getEnvironment(harness.db, environment.id)?.status === "destroyed"
        ? true
        : null;
    });
    expect(removedMachines).toEqual([machine!.id]);
    expect(existsSync(join(scratch, "clones"))).toBe(false);
  }, 120_000);

  it("M5: a machine and an environment made to be kept survive the archive of the thread that made them", async () => {
    const code = [
      `const host = await tools.bb({ method: "hosts.experimental_create", args: { machineProviderId: "test-sandbox", inputs: null, ownerThreadId: null } });`,
      `const env = ${worktreeCall(`, hold: "user"`)};`,
      `return { machine: { id: host.id, type: host.type, ownerThreadId: host.ownerThreadId }, environment: { id: env.id, heldBy: env.heldBy, status: env.status } };`,
    ].join("\n");
    const threadId = await run(scriptLine(code));
    const kept = returned<{
      machine: { id: string; type: string; ownerThreadId: string | null };
      environment: { id: string; heldBy: string; status: string };
    }>(threadId);
    expect(kept.machine).toMatchObject({
      type: "persistent",
      ownerThreadId: null,
    });
    expect(kept.environment).toMatchObject({ heldBy: "user", status: "ready" });

    await archive(threadId);
    await sweep();
    await sweep();
    expect(getHost(harness.db, kept.machine.id)?.phase).toBe("active");
    expect(getEnvironment(harness.db, kept.environment.id)).toMatchObject({
      status: "ready",
      retireAt: null,
    });
    expect(removedMachines).toEqual([]);
    expect(removedEnvironments).toEqual([]);
  }, 120_000);

  it("M6: the thread_environments tool tells a later turn which machines and environments the thread made, and another thread nothing", async () => {
    interface Listed {
      machines: { id: string; name: string; state: string }[];
      environments: {
        id: string;
        name: string | null;
        provider: string | null;
        machine: string;
        machineId: string;
        path: string | null;
        status: string;
      }[];
    }
    const ask = scriptLine("return await tools.thread_environments({});");
    const threadId = await run(ask);
    expect(returned<Listed>(threadId)).toEqual({
      machines: [],
      environments: [],
    });

    await again(
      threadId,
      scriptLine(
        [
          `const host = await tools.bb({ method: "hosts.experimental_create", args: { machineProviderId: "test-sandbox", inputs: null } });`,
          `const env = ${worktreeCall(`, name: "tests"`)};`,
          `return { machineId: host.id, environmentId: env.id, path: env.path };`,
        ].join("\n"),
      ),
    );
    const made = returned<{
      machineId: string;
      environmentId: string;
      path: string;
    }>(threadId, 1);
    await again(threadId, ask);

    expect(returned<Listed>(threadId, 2)).toEqual({
      machines: [{ id: made.machineId, name: "sandbox-1", state: "online" }],
      environments: [
        {
          id: made.environmentId,
          name: "tests",
          provider: "test-worktree",
          machine: "devbox",
          machineId: devbox.hostId,
          path: made.path,
          status: "ready",
        },
      ],
    });

    const other = await run(ask);
    expect(returned<Listed>(other)).toEqual({ machines: [], environments: [] });
  }, 120_000);

  it.skipIf(process.platform === "win32")(
    "M8: a thread with no project of its own gets a workspace folder on a machine by naming only the machine",
    async () => {
      const code = [
        `const env = await tools.bb({ method: "environments.experimental_create", args: { hostId: ${JSON.stringify("HOST")} } });`,
        `const ran = await tools.bash({ machine: env.hostId, cwd: env.path, command: "pwd" });`,
        `return { provider: env.environmentProviderId, heldBy: env.heldBy, path: env.path, pwd: ran.output.trim() };`,
      ]
        .join("\n")
        .replace("HOST", devbox.hostId);
      const threadId = await run(scriptLine(code));
      const made = returned<{
        provider: string;
        heldBy: string;
        path: string;
        pwd: string;
      }>(threadId);
      expect(made).toEqual({
        provider: DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
        heldBy: `thread:${threadId}`,
        path: made.path,
        pwd: made.path,
      });
      expect(made.path.startsWith(join(scratch, "personal"))).toBe(true);
    },
    60_000,
  );

  describe("M8: an environment that several threads link", () => {
    const attach = (threadId: string, environmentId: string) =>
      api(harness, "POST", `/threads/${threadId}/environments`, {
        environmentId,
      });
    async function detach(
      threadId: string,
      environmentId: string,
    ): Promise<void> {
      const response = await harness.app.request(
        `/api/v1/threads/${threadId}/environments/${environmentId}`,
        { method: "DELETE" },
      );
      expect(response.status).toBe(200);
    }
    const workEnvironmentIds = async (threadId: string) =>
      (
        await api<{ workEnvironmentIds: string[] }>(
          harness,
          "GET",
          `/threads/${threadId}`,
        )
      ).workEnvironmentIds;
    const retireAt = (environmentId: string) =>
      getEnvironment(harness.db, environmentId)?.retireAt ?? null;
    const retiring = (environmentId: string) =>
      waitFor("a retire time", async () => {
        await sweep();
        return retireAt(environmentId) === null ? null : true;
      });
    const removed = (environmentId: string) =>
      waitFor("the environment to be removed", async () => {
        await sweep();
        return getEnvironment(harness.db, environmentId)?.status === "destroyed"
          ? true
          : null;
      });

    async function madeByScript(): Promise<{
      threadId: string;
      environmentId: string;
    }> {
      const threadId = await run(
        scriptLine(
          `const env = ${worktreeCall()}; return { environmentId: env.id };`,
        ),
      );
      return { threadId, ...returned<{ environmentId: string }>(threadId) };
    }

    function runIn(name: string): { threadId: string; environmentId: string } {
      const path = join(scratch, "worktrees", name);
      git(repo, "worktree", "add", "-q", "-b", `made/${name}`, path);
      const environment = seedEnvironment(harness.deps, {
        hostId: devbox.hostId,
        projectId,
        path,
        status: "ready",
        environmentProviderId: "test-worktree",
        environmentProviderPluginId: PLUGIN,
        environmentProviderInstanceKey: name,
        environmentProviderSelection: {
          machine: { type: "existing", hostId: devbox.hostId },
          inputs: null,
        },
        providerOwnsPath: true,
      });
      const thread = seedThread(harness.deps, {
        projectId,
        environmentId: environment.id,
      });
      return { threadId: thread.id, environmentId: environment.id };
    }

    it("stays when one of two threads that link it is archived, gets the grace when the last one is, is kept by an unarchive inside the grace, and is removed after it", async () => {
      const made = await madeByScript();
      const second = seedThread(harness.deps, { projectId }).id;
      await attach(second, made.environmentId);
      expect(await workEnvironmentIds(second)).toEqual([made.environmentId]);

      await archive(made.threadId);
      await sweep();
      await sweep();
      expect(getEnvironment(harness.db, made.environmentId)).toMatchObject({
        status: "ready",
        retireAt: null,
      });
      expect(removedEnvironments).toEqual([]);

      const archivedAt = Date.now();
      await archive(second);
      await retiring(made.environmentId);
      expect(retireAt(made.environmentId)).toBeGreaterThanOrEqual(
        archivedAt + GRACE_MS,
      );

      await unarchive(second);
      expect(retireAt(made.environmentId)).toBeNull();
      await sweep();
      expect(removedEnvironments).toEqual([]);

      await archive(second);
      await retiring(made.environmentId);
      graceOver(made.environmentId);
      await removed(made.environmentId);
      expect(removedEnvironments).toEqual([made.environmentId]);
    }, 120_000);

    it("a thread on the server attaches the environment another thread runs in, keeps it after that thread is archived, and lets it go by detaching", async () => {
      const running = runIn("shared");
      const serverThread = await run("hello");
      await attach(serverThread, running.environmentId);
      expect(await workEnvironmentIds(serverThread)).toEqual([
        running.environmentId,
      ]);
      expect(await workEnvironmentIds(running.threadId)).toEqual([]);

      await archive(running.threadId);
      await sweep();
      await sweep();
      expect(getEnvironment(harness.db, running.environmentId)).toMatchObject({
        status: "ready",
        retireAt: null,
      });

      await detach(serverThread, running.environmentId);
      expect(await workEnvironmentIds(serverThread)).toEqual([]);
      expect(retireAt(running.environmentId)).not.toBeNull();
      expect(removedEnvironments).toEqual([]);
      graceOver(running.environmentId);
      await removed(running.environmentId);
      expect(removedEnvironments).toEqual([running.environmentId]);
    }, 120_000);

    it("an environment made to be kept is not removed when every thread that linked it has detached or been archived", async () => {
      const threadId = await run(
        scriptLine(
          `const env = ${worktreeCall(`, hold: "user"`)}; return { environmentId: env.id };`,
        ),
      );
      const { environmentId } = returned<{ environmentId: string }>(threadId);
      const second = seedThread(harness.deps, { projectId }).id;
      expect(await workEnvironmentIds(threadId)).toEqual([]);
      await attach(threadId, environmentId);
      await attach(second, environmentId);

      await detach(threadId, environmentId);
      await archive(second);
      await sweep();
      await sweep();
      expect(getEnvironment(harness.db, environmentId)).toMatchObject({
        status: "ready",
        retireAt: null,
      });
      expect(removedEnvironments).toEqual([]);
    }, 120_000);

    it("a machine started for one thread stays while another thread links the environment on it, and goes when that thread is archived too", async () => {
      const threadId = await run(
        scriptLine(
          `const env = await tools.bb({ method: "environments.experimental_create", args: { projectId: ${JSON.stringify(projectId)}, provider: { id: "test-sandbox-clone" } } }); return { environmentId: env.id, machineId: env.hostId };`,
        ),
      );
      const made = returned<{ environmentId: string; machineId: string }>(
        threadId,
      );
      const second = seedThread(harness.deps, { projectId }).id;
      await attach(second, made.environmentId);

      await archive(threadId);
      await sweep();
      await sweep();
      expect(getHost(harness.db, made.machineId)?.phase).toBe("active");
      expect(getEnvironment(harness.db, made.environmentId)?.status).toBe(
        "ready",
      );
      expect(removedMachines).toEqual([]);

      await archive(second);
      await waitFor("the machine to be removed", async () => {
        await sweep();
        return getHost(harness.db, made.machineId)?.phase === "destroyed"
          ? true
          : null;
      });
      expect(removedMachines).toEqual([made.machineId]);
    }, 120_000);
  });

  it("M7: an environment cannot be held by a thread that is archived or does not exist", async () => {
    const threadId = await run("hello");
    await archive(threadId);
    for (const holder of [threadId, "thr_missing"]) {
      const response = await harness.app.request("/api/v1/environments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          hostId: devbox.hostId,
          provider: { id: "test-worktree" },
          heldBy: `thread:${holder}`,
        }),
      });
      expect(response.status).toBe(409);
    }
    expect(harness.db.select().from(environments).all()).toEqual([]);
  }, 60_000);
});
