import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getExperiments } from "@bb/db";
import { defaultAppSettings, PERSONAL_PROJECT_ID } from "@bb/domain";
import { resolvePluginAgentConfiguration } from "../../src/services/plugins/plugin-agent-contributions.js";
import {
  api,
  createServerPlacedThread,
  getThread,
  send,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import {
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PROVIDER_ID,
  installAiServices,
  installBbHarnessPlugin,
  lastAnswer,
} from "../helpers/bb-harness.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 30_000;
const EXPERIMENT = "bbHarness";
const OFF_WORDS = `This thread's provider "${BB_HARNESS_PROVIDER_ID}" is not running on this bb server, so the thread can be read but not continued. The plugin that provides it is off, not installed, or behind an experiment that is off.`;

interface Answer {
  status: number;
  text: string;
}

async function call(
  harness: TestAppHarness,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown,
): Promise<Answer> {
  const response = await harness.app.request(`/api/v1${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  return { status: response.status, text: await response.text() };
}

async function setExperiment(
  harness: TestAppHarness,
  key: string,
  value: boolean,
): Promise<void> {
  const answer = await call(harness, "PUT", "/settings/experiments", {
    [key]: value,
  });
  expect(answer.status).toBe(200);
  expect(JSON.parse(answer.text)).toMatchObject({ [key]: value });
}

async function install(harness: TestAppHarness): Promise<void> {
  await installAiServices(harness);
  const entry = await installBbHarnessPlugin(harness);
  expect(entry.statusDetail ?? entry.status).toBe("running");
}

function registered(harness: TestAppHarness): string | null {
  return (
    harness.deps.providerRegistry.get(BB_HARNESS_PROVIDER_ID)?.placement ?? null
  );
}

async function listedProviderIds(harness: TestAppHarness): Promise<string[]> {
  const [providers, catalog] = await Promise.all([
    api<{ id: string }[]>(harness, "GET", "/system/providers"),
    api<{ id: string }[]>(harness, "GET", "/system/providers/catalog"),
  ]);
  return [...providers, ...catalog].map((provider) => provider.id);
}

async function aiServiceIds(harness: TestAppHarness): Promise<string> {
  return (await call(harness, "GET", "/system/ai-services")).text;
}

function signInsList(harness: TestAppHarness): Promise<Answer> {
  return call(
    harness,
    "POST",
    `/plugins/${BB_HARNESS_PLUGIN_ID}/rpc/signIns.list`,
    null,
  );
}

async function rowsOf(
  harness: TestAppHarness,
  threadId: string,
): Promise<unknown[]> {
  return (
    await api<{ rows: unknown[] }>(
      harness,
      "GET",
      `/threads/${threadId}/timeline`,
    )
  ).rows;
}

function harnessFile(harness: TestAppHarness): string {
  return join(
    harness.config.dataDir,
    "plugins",
    BB_HARNESS_PLUGIN_ID,
    "files",
    "harness.sqlite",
  );
}

async function offeredSkills(
  harness: TestAppHarness,
  threadId: string,
  providerId: string,
): Promise<string[] | "every skill"> {
  const configuration = await resolvePluginAgentConfiguration({
    context: {
      thread: {
        id: threadId,
        title: null,
        parentThreadId: null,
        sourceThreadId: null,
      },
      project: {
        id: PERSONAL_PROJECT_ID,
        kind: "personal",
        name: "Personal",
        gitRemoteUrl: null,
      },
      environment: null,
      host: null,
      provider: {
        id: providerId,
        model: "some-model",
        capabilities: { supportsNativeUserQuestion: false },
      },
      origin: { kind: null, pluginId: null },
    },
    skillIdsByPlugin: new Map([[BB_HARNESS_PLUGIN_ID, ["bb-sdk"]]]),
  });
  const selected =
    configuration.selectedSkillIdsByPlugin.get(BB_HARNESS_PLUGIN_ID);
  return selected === undefined ? "every skill" : [...selected];
}

describe("bb harness behind the bbHarness experiment", () => {
  let harness: TestAppHarness;
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-harness-experiment-"));
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
  }, 60_000);

  afterEach(async () => {
    await harness.cleanup();
    await rm(directory, { recursive: true, force: true });
  });

  it("J3: with the experiment off, which is the default, the installed plugin registers nothing: no provider, no AI service, no sign-in call, no setting, no harness file, and no thread can be started with it", async () => {
    expect(getExperiments(harness.db)).toMatchObject({ [EXPERIMENT]: false });
    await install(harness);

    expect(registered(harness)).toBeNull();
    expect(await listedProviderIds(harness)).toEqual([]);
    expect(await aiServiceIds(harness)).not.toContain(BB_HARNESS_PROVIDER_ID);
    const rpc = await signInsList(harness);
    expect(rpc.status).toBe(404);
    expect(rpc.text).toContain("signIns.list");
    const settings = await call(
      harness,
      "PUT",
      `/plugins/${BB_HARNESS_PLUGIN_ID}/settings`,
      { values: { toolMode: "direct" } },
    );
    expect(settings.status).toBe(400);
    expect(existsSync(harnessFile(harness))).toBe(false);
    const started = await call(harness, "POST", "/threads", {
      origin: "app",
      projectId: PERSONAL_PROJECT_ID,
      providerId: BB_HARNESS_PROVIDER_ID,
      input: [{ type: "text", text: "hello" }],
      environment: { type: "project-default" },
    });
    expect(started.status).toBe(400);
    expect(started.text).toContain(
      `Unknown provider \\"${BB_HARNESS_PROVIDER_ID}\\"`,
    );
  });

  it("J3: turning the experiment on makes bb harness appear at once, with no restart, and a thread runs; turning it off removes it again", async () => {
    await install(harness);
    expect(registered(harness)).toBeNull();

    await setExperiment(harness, EXPERIMENT, true);
    expect(registered(harness)).toBe("server");
    expect(await listedProviderIds(harness)).toContain(BB_HARNESS_PROVIDER_ID);
    const listed = await api<{ id: string; activeTurnDisplay?: string }[]>(
      harness,
      "GET",
      "/system/providers",
    );
    expect(
      listed.find((provider) => provider.id === BB_HARNESS_PROVIDER_ID)
        ?.activeTurnDisplay,
    ).toBe("rollup");
    expect(await aiServiceIds(harness)).toContain(BB_HARNESS_PROVIDER_ID);
    expect((await signInsList(harness)).status).toBe(200);
    await expect
      .poll(() => existsSync(harnessFile(harness)), { timeout: SLOW })
      .toBe(true);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "say this back",
      { title: "Turns only" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(lastAnswer(harness, thread.id)).toContain("say this back");

    await setExperiment(harness, EXPERIMENT, false);
    expect(registered(harness)).toBeNull();
    expect(await listedProviderIds(harness)).toEqual([]);
    expect(await aiServiceIds(harness)).not.toContain(BB_HARNESS_PROVIDER_ID);
    expect((await signInsList(harness)).status).toBe(404);
  });

  it("J3: an early adopter has bb harness on without touching the experiment, and one who turned the experiment off keeps it off", async () => {
    await install(harness);
    expect(registered(harness)).toBeNull();

    const adopted = await call(harness, "PUT", "/settings/general", {
      ...defaultAppSettings,
      earlyAdopter: true,
    });
    expect(adopted.status).toBe(200);
    expect(registered(harness)).toBe("server");

    await setExperiment(harness, EXPERIMENT, false);
    expect(registered(harness)).toBeNull();
    const left = await call(harness, "PUT", "/settings/general", {
      ...defaultAppSettings,
      earlyAdopter: false,
    });
    expect(left.status).toBe(200);
    const again = await call(harness, "PUT", "/settings/general", {
      ...defaultAppSettings,
      earlyAdopter: true,
    });
    expect(again.status).toBe(200);
    expect(registered(harness)).toBeNull();
  });

  it("J3: with the experiment off, a bb harness thread that already exists can still be read, a message to it is refused with words that say why, and turned on again it goes on with what it remembered", async () => {
    await install(harness);
    await setExperiment(harness, EXPERIMENT, true);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "remember the word heron",
      { title: "Turns only" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const rows = await rowsOf(harness, thread.id);
    expect(JSON.stringify(rows)).toContain("remember the word heron");

    await setExperiment(harness, EXPERIMENT, false);
    expect(await getThread(harness, thread.id)).toMatchObject({
      providerId: BB_HARNESS_PROVIDER_ID,
      status: "idle",
    });
    expect(await rowsOf(harness, thread.id)).toEqual(rows);
    const refused = await call(harness, "POST", `/threads/${thread.id}/send`, {
      input: [{ type: "text", text: "are you there" }],
      mode: "auto",
    });
    expect(refused.status).toBe(409);
    expect(JSON.parse(refused.text)).toEqual({
      code: "invalid_request",
      message: OFF_WORDS,
    });
    expect(await rowsOf(harness, thread.id)).toEqual(rows);
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "idle",
      queuedMessageCount: 0,
    });

    await setExperiment(harness, EXPERIMENT, true);
    await send(harness, thread.id, "/content");
    await waitForTimeline(harness, thread.id, "content: ", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(lastAnswer(harness, thread.id)).toContain("remember the word heron");
  });

  it("J3: the plugin's skill is offered to bb harness's own threads only, and to no thread while the experiment is off", async () => {
    await install(harness);
    expect(await offeredSkills(harness, "thr_a", "claude-code")).toEqual([]);
    expect(
      await offeredSkills(harness, "thr_a", BB_HARNESS_PROVIDER_ID),
    ).toEqual([]);

    await setExperiment(harness, EXPERIMENT, true);
    expect(await offeredSkills(harness, "thr_a", "claude-code")).toEqual([]);
    expect(
      await offeredSkills(harness, "thr_a", BB_HARNESS_PROVIDER_ID),
    ).toEqual(["bb-sdk"]);
  });

  it("J3: any server plugin can read an experiment: bb loads it again when a key its factory read changes value, and leaves alone a plugin that read none or whose key did not change", async () => {
    const log = join(directory, "loads.log");
    const write = async (name: string, read: string): Promise<string> => {
      const root = join(directory, `bb-plugin-${name}`);
      await mkdir(root, { recursive: true });
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: `bb-plugin-${name}`,
          version: "0.1.0",
          bb: {
            name,
            description: "Reads an experiment for bb's tests.",
            branding: { icon: "Zap" },
            server: "./server.ts",
          },
        }),
      );
      await writeFile(
        join(root, "server.ts"),
        `import { appendFileSync } from "node:fs";
         export default function plugin(bb: any) {
           appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name)} + " " + ${read} + "\\n");
         }`,
      );
      return root;
    };
    const loads = (): string[] =>
      readFileSync(log, "utf8").trim().split("\n").sort();
    for (const [name, read] of [
      ["reads-move", `bb.experimental_experiment("serverMove")`],
      ["reads-unknown", `bb.experimental_experiment("noSuchExperiment")`],
      ["reads-none", `"nothing"`],
    ] as const) {
      const entry = await harness.pluginService.installPath(
        await write(name, read),
      );
      expect(entry.statusDetail ?? entry.status).toBe("running");
    }
    expect(loads()).toEqual([
      "reads-move false",
      "reads-none nothing",
      "reads-unknown false",
    ]);

    await setExperiment(harness, "serverRoutes", true);
    expect(loads()).toHaveLength(3);

    await setExperiment(harness, "serverMove", true);
    expect(loads()).toEqual([
      "reads-move false",
      "reads-move true",
      "reads-none nothing",
      "reads-unknown false",
    ]);

    await setExperiment(harness, "serverMove", true);
    expect(loads()).toHaveLength(4);

    await setExperiment(harness, "serverMove", false);
    expect(loads().filter((line) => line.startsWith("reads-move"))).toEqual([
      "reads-move false",
      "reads-move false",
      "reads-move true",
    ]);
    expect(loads()).toHaveLength(5);
  });
});
