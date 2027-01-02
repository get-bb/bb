import { deleteGrant, setExperiments } from "@bb/db";
import { addPerson, give, type TestCaller } from "../helpers/people.js";
import { requestOf } from "../helpers/steer.js";
import { latestIdleReply } from "../../src/services/threads/thread-data.js";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  FIXTURE_TOOLS,
  writeToolFixture,
} from "../helpers/plugin-tool-fixture.js";
import { it, expect, vi } from "vitest";
import {
  completedItems,
  installAiServices,
  installBbHarness,
  connectMachine,
  loadHostHandlers,
  type Machine,
  installBbHarnessPlugin,
  lastAnswer,
  setSeam,
  setToolMode,
  scriptLine,
  type EchoAsked,
  listen,
  toolLine,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  waitFor,
  createServerPlacedThread,
  send,
  storedRows,
  timelineText,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import { createTestAppHarness, startTestServer } from "../helpers/test-app.js";

function callCode(name: string, args: object) {
  return "return await tools." + name + "(" + JSON.stringify(args) + ");";
}
function invoke(name: string, args: object) {
  return scriptLine(callCode(name, args));
}
function learn(note: string) {
  return {
    toolCall: {
      name: "codemode",
      arguments: { code: callCode("learn_preference", { note }) },
    },
  };
}

it("runs Bot as a server-side harness agent in one ordinary bb thread", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    const requests: EchoAsked[] = [];
    setSeam({
      echo: {
        answer(request) {
          if (
            JSON.stringify(request.messages).includes(
              "You are a bot in a persistent bb thread",
            )
          )
            requests.push(request);
          return undefined;
        },
      },
    });
    await installAiServices(harness);
    await installBbHarnessPlugin(harness);
    const bots = await harness.pluginService.install("builtin:bots", {
      kind: "root",
    });
    expect([bots.status, bots.statusDetail]).toEqual(["running", null]);
    const plugin = () =>
      harness.pluginService.list().find((p) => p.id === "bb--bots");
    const off = { providerIds: [], services: [], cliCommand: null };
    const enable = async (changes: { bbHarness?: boolean; bots?: boolean }) => {
      const answer = await harness.app.request("/api/v1/settings/experiments", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(changes),
      });
      expect(answer.status).toBe(200);
    };
    expect(harness.deps.providerRegistry.get("bb--bots")).toBeFalsy();
    await enable({ bbHarness: true });
    expect(harness.deps.providerRegistry.get("bb-harness")).toBeTruthy();
    expect(plugin()).toMatchObject(off);
    await enable({ bots: true });
    expect(plugin()).toMatchObject({
      providerIds: ["bb--bots"],
      services: [{ name: "programs" }],
      cliCommand: { name: "bots" },
    });
    const thread = await createServerPlacedThread(
      harness,
      "bb--bots",
      "hello Moss",
    );
    await waitForTimeline(harness, thread.id, "echo: hello Moss", 10000);
    await waitForStatus(harness, thread.id, "idle");
    const first = requests.at(-1)!;
    const system = (request: EchoAsked) =>
      request.messages.filter((m) => m.role === "system");
    expect(system(first)).toHaveLength(1);
    expect(JSON.stringify(system(first))).not.toContain("Current UTC time:");
    expect(JSON.stringify(first.messages.at(-1))).toContain(
      "Current UTC time:",
    );
    expect(first.options?.cacheRetention).toBe("long");
    expect(first.options?.sessionId).toBeTruthy();
    const call = (member: string, input?: object) =>
      api<{ result: unknown }>(harness, "POST", "/plugins/services/call", {
        service: "bb--bots",
        member,
        id: thread.id,
        input,
      });
    const nextRequest = requests.length;
    const look = [0, 0, 0, 2];
    await call("update", { memory: "tea", look });
    expect((await call("profile")).result).toMatchObject({
      memory: "tea",
      look,
    });
    await send(
      harness,
      thread.id,
      invoke("configure_bot", {
        change: { remember: "Earl Grey" },
      }),
    );
    await waitForStatus(harness, thread.id, "idle", 10000);
    expect(
      await api(harness, "GET", "/threads/" + thread.id + "/interactions"),
    ).toEqual([]);
    const second = requests[nextRequest]!;
    expect(second.options).toEqual(first.options);
    expect(system(second)).toEqual(system(first));
    expect(second.messages.slice(0, first.messages.length)).toEqual(
      first.messages,
    );
    expect(JSON.stringify(second.messages.at(-1))).toContain("tea");
    expect(JSON.stringify(second.messages.at(-1))).toContain(
      "Current UTC time:",
    );
    expect((await call("profile")).result).toMatchObject({
      memory: "tea\nEarl Grey",
    });
    const now = Date.now;
    await expect(
      call("update", { schedule: { minutes: 1, prompt: "repeat" } }),
    ).rejects.toThrow();
    expect((await call("profile")).result).not.toHaveProperty("schedule");
    await call("task", {
      action: "create",
      title: "Garden",
      description: "Care for the garden",
      at: now() + 360000,
      code: 'return wake("check the garden ' + "water ".repeat(120) + '");',
    });
    vi.spyOn(Date, "now").mockImplementation(() => now() + 361000);
    await waitForStatus(harness, thread.id, "active", 22000);
    expect((await send(harness, thread.id, "another turn")).delivery).toBe(
      "queued",
    );
    await waitForTimeline(harness, thread.id, "echo: another turn", 20000);
    await waitForStatus(harness, thread.id, "idle");
    expect(
      requestOf(storedRows(harness, thread.id), "another turn").data,
    ).toMatchObject({
      target: { kind: "auto", expectedTurnId: expect.any(String) },
    });
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    vi.restoreAllMocks();
    await enable({ bots: false });
    expect(plugin()).toMatchObject(off);
    expect(harness.deps.providerRegistry.get("bb--bots")).toBeFalsy();
    expect(harness.deps.providerRegistry.get("bb-harness")).toBeTruthy();
    await expect(call("profile")).rejects.toThrow();
    await enable({ bbHarness: false });
    await enable({ bots: true });
    expect(plugin()).toMatchObject(off);
    await enable({ bbHarness: true });
    await waitFor(
      "Bots to start with the harness",
      () => plugin()?.status === "running",
    );
    expect((await call("profile")).result).toMatchObject({
      memory: "tea\nEarl Grey",
      look,
    });
    await send(harness, thread.id, "/content");
    await waitForTimeline(harness, thread.id, "content: ", 20000);
    await waitForStatus(harness, thread.id, "idle", 20000);
    const resumed = requests.at(-1)!;
    expect(system(resumed)).toEqual(system(first));
    expect(JSON.stringify(resumed.messages.at(-1))).not.toContain("Earl Grey");
    const history = lastAnswer(harness, thread.id);
    expect(history).toContain("hello Moss");
    expect(history).toContain("Bot task run:");
    expect(history.indexOf("another turn")).toBeGreaterThan(
      history.indexOf("check the garden"),
    );
  } finally {
    setSeam({});
    vi.restoreAllMocks();
    await stop();
    await harness.cleanup();
  }
}, 60000);

it("uses a Bot memory home without a machine and checks live access for every entry point", async () => {
  let harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  let stop = await listen(harness);
  try {
    setSeam({ echo: { tokensPerSecond: 5000 } });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const { id } = await createServerPlacedThread(harness, "bb--bots", "Hello");
    await waitForStatus(harness, id, "idle", 10000);
    const call = (member: string, input: object) =>
      api<{ result: unknown }>(harness, "POST", "/plugins/services/call", {
        service: "bb--bots",
        member,
        id,
        input,
      });
    const read = () => call("memoryBash", { command: "cat work/brief.md" });
    await send(
      harness,
      id,
      invoke("memory_bash", {
        command: "mkdir work && echo launch > work/brief.md && pwd",
      }),
    );
    await waitForStatus(harness, id, "idle", 12000);
    expect(lastAnswer(harness, id)).toContain("/home/bot");
    await stop();
    await harness.shutdown();
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: harness.config.dataDir, db: harness.db },
    });
    stop = await listen(harness);
    await harness.pluginService.reload();
    await waitFor(
      "Bots to restart with the harness",
      () =>
        harness.pluginService
          .list()
          .some((p) => p.id === "bb--bots" && p.status === "running"),
      15000,
    );
    expect((await read()).result).toMatchObject({
      stdout: "launch\n",
      exitCode: 0,
    });
    expect(
      await api(harness, "POST", "/plugins/bb--bots/cli", {
        argv: ["memory-bash", id, "rg launch work"],
      }),
    ).toMatchObject({
      exitCode: 0,
      stderr: "",
      stdout: expect.stringContaining("brief.md"),
    });
    await call("update", { capabilities: { filesystem: false } });
    await expect(read()).rejects.toThrow();
    await call("update", { capabilities: { filesystem: true, shell: false } });
    await send(
      harness,
      id,
      invoke("memory_bash", { command: "rm work/brief.md" }),
    );
    await waitForStatus(harness, id, "idle", 12000);
    expect(lastAnswer(harness, id)).toContain("Memory computer requires");
    await call("update", { capabilities: { shell: true }, autoMemory: false });
    await expect(read()).rejects.toThrow();
    await call("update", { autoMemory: true });
    expect((await read()).result).toMatchObject({ stdout: "launch\n" });
    await api(harness, "POST", "/threads/" + id + "/archive-all");
    await expect(read()).rejects.toThrow();
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 45000);

it("refreshes only the two working files on submission across corrections, compaction and restart", async () => {
  let harness = await createTestAppHarness({ seedFirstPartyProviders: false });
  let stop = await listen(harness);
  try {
    const requests: EchoAsked[] = [];
    const original = "Default to drafts.";
    const correction = "Only draft code changes.";
    const other = "Keep reviews short.";
    const script = (command: string) => ({
      toolCall: {
        name: "codemode",
        arguments: { code: callCode("memory_bash", { command }) },
      },
    });
    setSeam({
      echo: {
        tokensPerSecond: 5000,
        answer(request) {
          if (
            !JSON.stringify(request.messages).includes(
              "You are a bot in a persistent bb thread",
            )
          )
            return;
          requests.push(request);
          const last = request.messages.at(-1);
          if (last?.role !== "user") return;
          const input = JSON.stringify(last.content);
          if (input.includes("Long report:")) return { text: "Read." };
          if (input.includes("My defaults:"))
            return script(
              "printf '%s\\n' '" +
                original +
                "' '" +
                other +
                "' > USER.md; echo 'Launch: work/decision.md' > MEMORY.md",
            );
          if (input.includes("Correction:"))
            return script("sed -i '1s/.*/" + correction + "/' USER.md");
          if (input.includes("Forget the draft rule"))
            return script("sed -i '/draft/d' USER.md");
          if (input.includes("Invent a preference"))
            return script("echo fabricated > USER.md");
        },
      },
    });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const { id } = await createServerPlacedThread(
      harness,
      "bb--bots",
      "My defaults: " + original + " " + other,
    );
    const idle = () => waitForStatus(harness, id, "idle", 12000);
    await idle();
    const call = async (member: string, input?: object) =>
      (
        await api<{ result: unknown }>(
          harness,
          "POST",
          "/plugins/services/call",
          { service: "bb--bots", member, id, input },
        )
      ).result;
    const next = async (text: string) => {
      requests.length = 0;
      await send(harness, id, text);
      await idle();
      expect(requests.length).toBeGreaterThan(0);
      return JSON.stringify(requests[0].messages.at(-1));
    };
    expect(await call("profile")).toMatchObject({
      learned: original + "\n" + other + "\n",
    });
    const delta = await next("Correction: " + correction);
    expect(delta).toContain("Launch: work/decision.md");
    expect(delta).toContain(original);
    const corrected = await next("What are my defaults?");
    expect(corrected).toContain(correction);
    expect(corrected).not.toContain(original);
    expect(corrected).not.toContain("Launch: work/decision.md");
    await next("Invent a preference");
    expect(JSON.stringify(requests.at(-1)?.messages.at(-1))).toContain(
      "exact quotes",
    );
    expect(await call("profile")).toMatchObject({
      learned: correction + "\n" + other + "\n",
    });
    await call("memoryBash", {
      command: "mkdir work; echo HIDDEN_DETAIL > work/decision.md",
    });
    await next("Long report: " + "A short daily update. ".repeat(5000));
    await api(harness, "POST", "/threads/" + id + "/compact");
    await waitFor(
      "the compacted thread",
      () =>
        storedRows(harness, id).some((row) => row.type === "thread/compacted"),
      15000,
    );
    await idle();
    await stop();
    await harness.shutdown();
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: harness.config.dataDir, db: harness.db },
    });
    stop = await listen(harness);
    await harness.pluginService.reload();
    await waitFor(
      "Bots restart",
      () =>
        harness.pluginService
          .list()
          .some((p) => p.id === "bb--bots" && p.status === "running"),
      15000,
    );
    await call("memoryBash", {
      command: "echo 'After reboot: work/decision.md' > MEMORY.md",
    });
    await next("After restart");
    const context = JSON.stringify(requests[0].messages);
    expect(context).toContain(correction);
    expect(context).toContain("After reboot: work/decision.md");
    expect(context).not.toContain("HIDDEN_DETAIL");
    await next("Forget the draft rule");
    const cleared = await next("List the remaining rules");
    expect(cleared).not.toContain(correction);
    expect(cleared).toContain(other);
    expect(await call("profile")).toMatchObject({ learned: other + "\n" });
    await call("update", { autoMemory: false });
    expect(await next("Now with learning disabled")).toContain("Learning off");
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 60000);

it("inherits harness permissions and live tool mode, respects opt-outs and host ceilings and receives child reports", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  const dir = await mkdtemp(join(tmpdir(), "bots-tools-"));
  let machine: Machine | undefined;
  try {
    setSeam({ echo: { tokensPerSecond: 5000 } });
    const log = join(dir, "fixture.log");
    await writeFile(log, "");
    const fixture = await harness.pluginService.installPath(
      await writeToolFixture(dir, { log }),
    );
    expect(fixture.statusDetail ?? fixture.status).toBe("running");
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    const bots = await harness.pluginService.install("builtin:bots", {
      kind: "root",
    });
    expect(bots.statusDetail ?? bots.status).toBe("running");
    await loadHostHandlers();
    machine = connectMachine(harness, "orchard", {
      dataDir: join(dir, "machine"),
    });
    const args = { machine: "orchard", command: "printf ripe" };
    const { id } = await createServerPlacedThread(harness, "bb--bots", "Hello");
    await waitForStatus(harness, id, "idle", 10000);
    expect(machine.methods).not.toContain("commandStart");
    const update = (capabilities: Record<string, boolean>, threadId = id) =>
      api(harness, "POST", "/plugins/services/call", {
        service: "bb--bots",
        member: "update",
        id: threadId,
        input: { capabilities },
      });
    async function run(line: string, threadId = id) {
      await send(harness, threadId, line);
      await waitForStatus(harness, threadId, "idle", 12000);
      return lastAnswer(harness, threadId);
    }
    const second = await createServerPlacedThread(harness, "bb--bots", "Hello");
    await waitForStatus(harness, second.id, "idle", 10000);
    await update({ shell: false }, second.id);
    expect(await run(invoke("bash", args), second.id)).not.toContain("ripe");
    expect(machine.methods).not.toContain("commandStart");
    expect(await run(invoke("machines", {}))).toContain("orchard");
    expect(await run(invoke("bash", args))).toContain("ripe");
    const marker = join(dir, "output.txt");
    expect(
      await run(
        scriptLine(
          "await tools.write(" +
            JSON.stringify({
              machine: "orchard",
              path: marker,
              content: "tomatoes",
            }) +
            ");return await tools.read(" +
            JSON.stringify({ machine: "orchard", path: marker }) +
            ");",
        ),
      ),
    ).toContain("tomatoes");
    expect(await readFile(marker, "utf8")).toBe("tomatoes");
    await api(
      harness,
      "PATCH",
      "/hosts/" + machine.hostId + "/permission-ceiling",
      { maxPermissionMode: "auto" },
    );
    expect(await run(invoke("bash", args))).toContain("limits permission mode");
    expect(
      await run(
        invoke("write", {
          machine: "orchard",
          path: marker,
          content: "overwritten",
        }),
      ),
    ).toContain("limits permission mode");
    expect(await readFile(marker, "utf8")).toBe("tomatoes");
    expect(
      await run(invoke("read", { machine: "orchard", path: marker })),
    ).toContain("tomatoes");
    expect(
      machine.methods.filter((name) => name === "commandStart"),
    ).toHaveLength(1);
    expect(await run(invoke(FIXTURE_TOOLS.note, { text: "pears" }))).toContain(
      "noted: pears",
    );
    expect(await readFile(log, "utf8")).toContain("note " + id + " pears");
    expect(
      await run(
        invoke("bb", { method: "threads.get", args: { threadId: second.id } }),
      ),
    ).toContain(second.id);
    expect(
      await run(invoke("bb", { method: "help", args: "threads.spawn" })),
    ).toContain("parentThreadId");
    expect(await run(invoke("bb", { method: "self" }))).toContain(id);
    await update({ bbSdk: false });
    expect(await run(invoke("bb", { method: "self" }))).not.toContain(id);
    await setToolMode(harness, "direct");
    expect(await run(toolLine("machines", {}))).toContain("orchard");
    expect(await run(scriptLine("return 814+1;"))).not.toContain("815");
    await setToolMode(harness, "both");
    expect(await run(scriptLine("return 814+1;"))).toContain("815");
    await run(
      toolLine("delegate", { title: "Garden helper", prompt: "pick a pear" }),
    );
    const notice = await waitFor(
      "child report",
      () =>
        storedRows(harness, id).find(
          (row) => row.data.systemMessageKind === "child-completed",
        ),
      20000,
    );
    expect(JSON.stringify(notice.data)).toContain("pick a pear");
    await waitForStatus(harness, id, "idle", 10000);
    const children = await api<
      { id: string; parentThreadId: string; providerId: string }[]
    >(harness, "GET", "/threads?parentThreadId=" + id);
    const child = children.find((t) => t.parentThreadId === id);
    expect(child?.providerId).toBe("bb-harness");
    expect(await run(invoke("delegated_work", {}))).toContain(child!.id);
    expect(
      await api(harness, "GET", "/threads/" + id + "/interactions"),
    ).toEqual([]);
  } finally {
    setSeam({});
    machine?.stop();
    await stop();
    await harness.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
}, 90000);

it("posts progress before a script returns, once per update, and keeps the final reply", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    setSeam({ echo: { tokensPerSecond: 5000 } });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const first = "The seedlings have sprouted.";
    const update =
      "await tools.send_update({text:" + JSON.stringify(first) + "});";
    const { id } = await createServerPlacedThread(
      harness,
      "bb--bots",
      scriptLine(
        update +
          update +
          'await tools.wait({seconds:2});return "Six are ready.";',
      ),
    );
    const replies = () =>
      completedItems(harness, id)
        .filter((item) => item.type === "agentMessage")
        .map((item) => item.text);
    await waitFor("an early finding", () => replies().length > 0, 12000);
    expect(replies()).toEqual([first]);
    expect(completedTurns(harness, id)).toHaveLength(0);
    await waitForStatus(harness, id, "idle", 12000);
    expect(replies()).toEqual([
      first,
      expect.stringContaining("Six are ready."),
    ]);
    expect(latestIdleReply(harness.db, id).lastAssistantText).toContain(
      "Six are ready.",
    );
    await setToolMode(harness, "direct");
    await send(harness, id, toolLine("send_update", { text: first }));
    await waitForStatus(harness, id, "idle", 12000);
    expect(replies().slice(2)).toEqual([
      first,
      expect.stringContaining("Update delivered"),
    ]);
    await setToolMode(harness, "code-only");
    await send(
      harness,
      id,
      scriptLine(
        'for(const text of ["First","Second","Third","Fourth","First","Fifth"])await tools.send_update({text});return "Done";',
      ),
    );
    await waitForStatus(harness, id, "idle", 12000);
    expect(replies().slice(4)).toEqual([
      "First",
      "Second",
      "Third",
      "Fourth",
      "Fifth",
      expect.stringContaining("Done"),
    ]);
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 45000);

it("keeps a script in the background while the Bot answers the owner and reports back once", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    setSeam({ echo: { tokensPerSecond: 5000 } });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    const bot = await harness.pluginService.install("builtin:bots", {
      kind: "root",
    });
    expect(bot.statusDetail ?? bot.status).toBe("running");
    const { id } = await createServerPlacedThread(
      harness,
      "bb--bots",
      scriptLine(
        '// @options: {"yield_after_ms":0}\n// Count the seedlings\nawait tools.wait({seconds:4});await tools.send_update({text:"Detached progress"});return "six seedlings";',
      ),
    );
    await waitForStatus(harness, id, "idle", 15000);
    const tasks = async () =>
      (
        await api<{
          backgroundTasks: { taskType: string; stoppable: boolean }[];
        }>(harness, "GET", "/threads/" + id + "/background-tasks")
      ).backgroundTasks;
    await waitFor("stoppable job", async () =>
      (await tasks()).some((t) => t.taskType === "local_script" && t.stoppable),
    );
    await send(harness, id, "still there?");
    await waitForStatus(harness, id, "idle", 8000);
    expect(lastAnswer(harness, id)).toContain("still there?");
    expect(await tasks()).toHaveLength(1);
    await waitFor(
      "the report",
      () => completedTurns(harness, id).length === 3,
      18000,
    );
    await waitForStatus(harness, id, "idle", 8000);
    expect(await tasks()).toHaveLength(0);
    expect(lastAnswer(harness, id)).toContain("six seedlings");
    expect(
      completedItems(harness, id)
        .filter((item) => item.type === "agentMessage")
        .map((item) => item.text),
    ).not.toContain("Detached progress");
    const rows = storedRows(harness, id);
    expect(
      rows.filter((row) => row.type === "item/backgroundTask/completed"),
    ).toHaveLength(1);
    expect(
      rows.filter(
        (row) =>
          row.type === "item/completed" &&
          JSON.stringify(row.data.item).includes('"type":"userMessage"'),
      ),
    ).toHaveLength(0);
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 45000);

it("learns a direct quote, rejects scheduled learning and keeps a no-news check out of chat and completion pushes", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    const note = "I prefer morning updates.";
    const external = "I prefer evening updates.";
    const alert = "Frost tonight. Bring the tomatoes inside.";
    setSeam({
      echo: {
        tokensPerSecond: 5000,
        answer({ messages }) {
          const last = messages.at(-1);
          if (messages.length < 2) return;
          if (last?.role === "toolResult") {
            const body = JSON.stringify(last.content);
            if (body.includes("No progress updates for quiet work"))
              return { text: "NO_UPDATE" };
            const previous = messages.filter((m) => m.role === "user").at(-1);
            if (
              JSON.stringify(previous?.content)?.includes(external) &&
              body.includes("latest direct message")
            )
              return {
                toolCall: {
                  name: "codemode",
                  arguments: {
                    code: callCode("memory_bash", {
                      command: "echo scheduled > MEMORY.md",
                    }),
                  },
                },
              };
            if (body.includes("person's direct message"))
              return {
                toolCall: {
                  name: "codemode",
                  arguments: {
                    code: callCode("configure_bot", {
                      change: { remember: external },
                    }),
                  },
                },
              };
            if (
              body.includes(
                "Only a direct message from a person can request a settings change",
              )
            )
              return {
                toolCall: {
                  name: "codemode",
                  arguments: {
                    code: callCode("manage_task", {
                      change: {
                        action: "create",
                        title: "Unauthorized",
                        description: external,
                        code: "return complete();",
                      },
                      checks: [{ expect: "complete" }],
                    }),
                  },
                },
              };
            if (
              body.includes(
                "Only a direct message from a person can request a task change",
              )
            )
              return { text: alert };
            return { text: body };
          }
          if (last?.role !== "user") return;
          const input = JSON.stringify(last.content);
          if (
            input.includes("Quiet scheduled work.") &&
            input.includes(external)
          )
            return learn(external);
          if (input.includes("Quiet scheduled work."))
            return {
              toolCall: {
                name: "codemode",
                arguments: {
                  code: callCode("send_update", { text: "Quiet progress" }),
                },
              },
            };
          if (input.includes("Learn a made-up fact"))
            return learn("I prefer midnight updates.");
          if (input.includes("garden plan please")) return learn(note);
        },
      },
    });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    const bot = await harness.pluginService.install("builtin:bots", {
      kind: "root",
    });
    expect(bot.statusDetail ?? bot.status).toBe("running");
    const { id } = await createServerPlacedThread(
      harness,
      "bb--bots",
      note + " A garden plan please.",
    );
    await waitForStatus(harness, id, "idle", 12000);
    const profile = async (input?: object) =>
      (
        await api<{ result: unknown }>(
          harness,
          "POST",
          "/plugins/services/call",
          {
            service: "bb--bots",
            member: input ? "update" : "profile",
            id,
            input,
          },
        )
      ).result;
    expect(lastAnswer(harness, id)).toContain("Saved in learned notes.");
    expect(await profile()).toMatchObject({
      learned: note,
      memory: "",
    });
    await send(harness, id, "Learn a made-up fact");
    await waitForStatus(harness, id, "idle", 10000);
    expect(await profile()).toMatchObject({ learned: note });
    const schedule = (message: string) =>
      api(harness, "POST", "/plugins/services/call", {
        service: "bb--bots",
        member: "task",
        id,
        input: {
          action: "create",
          title: "Tomatoes",
          description: "Check for frost",
          code: "return wake(" + JSON.stringify(message) + ");",
        },
      });
    await schedule("Check the tomatoes");
    await waitFor(
      "quiet check",
      () => completedTurns(harness, id).length === 3,
      22000,
    );
    await waitForStatus(harness, id, "idle", 5000);
    expect(latestIdleReply(harness.db, id)).toEqual({
      lastAssistantText: null,
      quiet: true,
    });
    const history = await timelineText(harness, id);
    expect(history).not.toContain("NO_UPDATE");
    expect(lastAnswer(harness, id)).not.toBe("Quiet progress");
    expect(history).not.toContain("Quiet scheduled work.");
    await schedule(external);
    await waitFor(
      "actionable check",
      () => completedTurns(harness, id).length === 4,
      22000,
    );
    await waitForStatus(harness, id, "idle", 5000);
    expect(await profile()).toMatchObject({ learned: note, memory: "" });
    expect(latestIdleReply(harness.db, id)).toEqual({
      lastAssistantText: alert,
    });
    expect(await timelineText(harness, id)).toContain(alert);
    vi.restoreAllMocks();
    await send(harness, id, "hello again");
    await waitForStatus(harness, id, "idle", 10000);
    expect(latestIdleReply(harness.db, id)).toEqual({
      lastAssistantText: "echo: hello again",
    });
  } finally {
    vi.restoreAllMocks();
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 72000);

it("stays silent about child reports and other agents' messages, but never to a person", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    setSeam({
      echo: {
        tokensPerSecond: 5000,
        answer(request) {
          const last = request.messages.at(-1);
          const said = JSON.stringify(last?.content ?? "");
          if (last?.role === "user" && said.includes("Scheduled check"))
            return {
              toolCall: {
                name: "codemode",
                arguments: { code: callCode("wait", { seconds: 3 }) },
              },
            };
          return said.includes("hello") ? undefined : { text: "NO_UPDATE" };
        },
      },
    });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const { id } = await createServerPlacedThread(harness, "bb--bots", "hello");
    await waitForStatus(harness, id, "idle", 12000);
    const report = () =>
      queueParentSystemMessage(harness.deps, {
        parentThreadId: id,
        input: [
          {
            type: "text",
            text: "[bb system]\n\nA child thread completed:\n\nStill setting up.",
            mentions: [],
          },
        ],
        systemMessageKind: "child-completed",
        systemMessageSubject: null,
      });
    const quiet = { lastAssistantText: null, quiet: true };
    const turns = (count: number) =>
      waitFor(
        "turn " + count,
        () => completedTurns(harness, id).length === count,
        15000,
      );
    await report();
    await turns(2);
    expect(latestIdleReply(harness.db, id)).toEqual(quiet);
    await api(harness, "POST", "/threads/" + id + "/send", {
      mode: "auto",
      input: [
        {
          type: "text",
          text: "Scheduled check",
          mentions: [],
          visibility: "agent-only",
        },
      ],
    });
    await waitForStatus(harness, id, "active", 5000);
    await report();
    await turns(3);
    expect(latestIdleReply(harness.db, id)).toEqual(quiet);
    expect(await timelineText(harness, id)).not.toContain("NO_UPDATE");
    const helper = await createServerPlacedThread(harness, "bb--bots", "hello");
    await waitForStatus(harness, helper.id, "idle", 12000);
    await api(harness, "POST", "/threads/" + id + "/send", {
      mode: "auto",
      senderThreadId: helper.id,
      input: [{ type: "text", text: "Files received.", mentions: [] }],
    });
    await turns(4);
    expect(
      requestOf(storedRows(harness, id), "Files received.").data,
    ).toMatchObject({ initiator: "agent" });
    expect(latestIdleReply(harness.db, id)).toEqual(quiet);
    await send(harness, id, "Anything new?");
    await turns(5);
    expect(latestIdleReply(harness.db, id)).toEqual({
      lastAssistantText: "NO_UPDATE",
    });
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 60000);

it("tests and saves a requested task without an approval prompt and runs its tool silently", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    setSeam({
      echo: {
        tokensPerSecond: 5000,
        answer({ messages }) {
          const last = messages.at(-1);
          if (
            !JSON.stringify(messages).includes(
              "You are a bot in a persistent bb thread",
            )
          )
            return;
          if (last?.role === "toolResult") return { text: "NO_UPDATE" };
          if (last?.role !== "user") return;
        },
      },
    });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const { id } = await createServerPlacedThread(harness, "bb--bots", "Hello");
    await waitForStatus(harness, id, "idle", 10000);
    const call = async <T>(member: string, input?: object) =>
      (
        await api<{ result: T }>(harness, "POST", "/plugins/services/call", {
          service: "bb--bots",
          member,
          id,
          input,
        })
      ).result;
    const code =
      'const n=await tools.wait({seconds:30}); if (n===load("n")) return; store("n",n); return wake("new",{complete:true});';
    const fixtures = JSON.stringify({ wait: 1 });
    const checks = [
      { expect: "silent", state: '{"n":1}', fixtures },
      { expect: "final wake", fixtures },
    ];
    const dryRun = await api<{ stdout: string }>(
      harness,
      "POST",
      "/plugins/bb--bots/cli",
      {
        argv: [
          "test-task",
          id,
          JSON.stringify({
            code: "return complete();",
            checks: [{ expect: "complete" }],
          }),
        ],
      },
    );
    expect(JSON.parse(dryRun.stdout)).toEqual(["complete"]);
    expect(await call("testTask", { code, checks })).toEqual([
      "silent",
      "final wake",
    ]);
    await expect(
      call("testTask", { code, checks: [{ expect: "silent", fixtures }] }),
    ).rejects.toThrow();
    await expect(
      call("testTask", { code, checks: [{ expect: "silent" }] }),
    ).rejects.toThrow();
    expect(await call("activity")).toEqual([]);
    const later = await call<{ id: string; revision: number }>("task", {
      action: "create",
      title: "Basil",
      description: "Check soil",
      code: 'return wake("Check soil");',
      at: Date.now() + 600000,
    });
    expect(later).not.toHaveProperty("code");
    await call("task", {
      action: "pause",
      id: later.id,
      revision: later.revision,
    });
    await send(
      harness,
      id,
      invoke("manage_task", {
        change: {
          action: "create",
          title: "Invalid",
          description: "Mismatch",
          code: 'await tools.memory_bash({command:"echo frost > garden.txt"});return complete();',
        },
        checks: [
          { expect: "silent", fixtures: JSON.stringify({ memory_bash: "OK" }) },
        ],
      }),
    );
    await waitForStatus(harness, id, "idle", 10000);
    expect(await call("activity")).toHaveLength(1);
    expect(
      await call("memoryBash", { command: "test ! -e garden.txt" }),
    ).toMatchObject({ exitCode: 0 });
    await send(
      harness,
      id,
      invoke("manage_task", {
        checks: [
          { fixtures: JSON.stringify({ memory_bash: "OK" }), expect: "silent" },
        ],
        change: {
          action: "create",
          title: "Weather",
          description: "Check for frost",
          code: 'await tools.memory_bash({command:"echo frost > garden.txt"}); store("seen",1);',
          everyMinutes: 60,
        },
      }),
    );
    await waitForStatus(harness, id, "idle", 10000);
    expect(
      await api(harness, "GET", "/threads/" + id + "/interactions"),
    ).toEqual([]);
    expect(await call("activity")).toHaveLength(2);
    const tasks = await waitFor(
      "task report",
      async () => {
        const rows =
          await call<
            { status: string; history: { text: string; result?: boolean }[] }[]
          >("activity");
        return rows.length === 2 && rows[0].history[0].result && rows;
      },
      26000,
    );
    expect(tasks).toMatchObject([
      { title: "Weather", status: "active", run: null },
      { title: "Basil", status: "paused" },
    ]);
    expect(tasks[0].history[0].text).toBe("No update needed");
    for (const item of tasks) expect(item).not.toHaveProperty("code");
    const activity = await api<{ stdout: string }>(
      harness,
      "POST",
      "/plugins/bb--bots/cli",
      { argv: ["activity", id] },
    );
    expect(JSON.parse(activity.stdout)).toEqual(tasks);
    expect(activity.stdout).not.toContain("garden.txt");
    expect(tasks[0]).not.toHaveProperty("state");
    expect(
      await call("memoryBash", { command: "cat garden.txt" }),
    ).toMatchObject({ stdout: "frost\n" });
    expect(completedTurns(harness, id)).toHaveLength(3);
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
  }
}, 45000);

it("runs a scheduled program after restart without a new conversation turn and honors live opt-outs", async () => {
  let harness = await createTestAppHarness({ seedFirstPartyProviders: false });
  let stop = await listen(harness);
  const dir = await mkdtemp(join(tmpdir(), "bot-program-"));
  try {
    const requests: EchoAsked[] = [];
    setSeam({
      echo: {
        answer(request) {
          requests.push(request);
          return { text: "Ready" };
        },
      },
    });
    const log = join(dir, "fixture.log");
    await writeFile(log, "");
    await harness.pluginService.installPath(
      await writeToolFixture(dir, { log }),
    );
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const { id } = await createServerPlacedThread(harness, "bb--bots", "Hello");
    await waitForStatus(harness, id, "idle", 10000);
    const call = async <T>(member: string, input?: object) =>
      (
        await api<{ result: T }>(harness, "POST", "/plugins/services/call", {
          service: "bb--bots",
          member,
          id,
          input,
        })
      ).result;
    const schedule = (title: string, code: string) =>
      call("task", { action: "create", title, description: title, code });
    const result = (title: string) =>
      waitFor(
        title,
        async () =>
          (
            await call<
              {
                title: string;
                status: string;
                history: { result?: boolean }[];
              }[]
            >("activity")
          ).find((t) => t.title === title && t.history[0].result),
        23000,
      );
    const body = callCode(FIXTURE_TOOLS.note, { text: "orchard" });
    await schedule("Once", body);
    await stop();
    await harness.shutdown();
    requests.length = 0;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: harness.config.dataDir, db: harness.db },
    });
    stop = await listen(harness);
    await harness.pluginService.reload();
    await waitFor(
      "Bots restart",
      () =>
        harness.pluginService
          .list()
          .some((p) => p.id === "bb--bots" && p.status === "running"),
      15000,
    );
    const once = await result("Once");
    expect(once, JSON.stringify(once)).toMatchObject({ status: "completed" });
    expect(await readFile(log, "utf8")).toContain("note " + id + " orchard");
    await call("update", { capabilities: { pluginTools: false } });
    await schedule("Revoked", body);
    expect(await result("Revoked")).toMatchObject({ status: "blocked" });
    expect((await readFile(log, "utf8")).split(" orchard")).toHaveLength(2);
    await setToolMode(harness, "direct");
    await schedule("Direct", 'return wake("not sent");');
    expect(await result("Direct")).toMatchObject({ status: "blocked" });
    expect(requests).toHaveLength(0);
  } finally {
    setSeam({});
    await stop();
    await harness.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
}, 85000);

it("shares a Bot by thread role, and stops a removed person's task", async () => {
  const harness = await startTestServer({ seedFirstPartyProviders: false });
  harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
  try {
    setSeam({ echo: { tokensPerSecond: 5000 } });
    await installAiServices(harness);
    setExperiments(harness.db, { bots: true });
    await installBbHarness(harness);
    await harness.pluginService.install("builtin:bots", { kind: "root" });
    const guest = addPerson(harness, "Guest");
    const { id } = await createServerPlacedThread(harness, "bb--bots", "Hello");
    await waitForStatus(harness, id, "idle", 10000);
    const hidden = await createServerPlacedThread(harness, "bb--bots", "Mine");
    await waitForStatus(harness, hidden.id, "idle", 10000);
    const call = (who: TestCaller, member: string, input?: object) =>
      who.call("POST", "/plugins/services/call", {
        service: "bb--bots",
        member,
        ...(member === "appearances" ? {} : { id }),
        input,
      });
    const looks = async () =>
      Object.keys((await call(guest, "appearances")).body.result);
    const say = async (text: string) => {
      const sent = await guest.call("POST", "/threads/" + id + "/send", {
        mode: "auto",
        input: [{ type: "text", text }],
      });
      expect(sent.status).toBe(200);
      await waitFor("the guest's turn", () =>
        storedRows(harness, id).some(
          (row) =>
            row.type === "client/turn/requested" &&
            row.data.senderUserId === guest.id,
        ),
      );
      await waitForStatus(harness, id, "idle", 12000);
      return lastAnswer(harness, id);
    };
    for (const thread of [id, hidden.id])
      await api(harness, "POST", "/plugins/services/call", {
        service: "bb--bots",
        member: "update",
        id: thread,
        input: { look: [1, 1, 1, 1] },
      });

    expect((await call(guest, "profile")).status).not.toBe(200);
    expect(await looks()).toEqual([]);

    give(harness.db, guest.id, "thread", id, "viewer");
    expect((await call(guest, "profile")).body.result).toMatchObject({
      look: [1, 1, 1, 1],
    });
    expect(await looks()).toEqual([id]);
    expect((await call(guest, "mayEdit")).body.result).toBe(false);
    expect((await call(guest, "update", { memory: "no" })).status).toBe(403);
    const task = {
      action: "create",
      title: "Frost",
      description: "Check for frost",
      code: 'await tools.memory_bash({command:"echo ran >> runs.txt"});',
      everyMinutes: 5,
    };
    expect((await call(guest, "task", task)).status).toBe(403);

    give(harness.db, guest.id, "thread", id, "editor");
    expect((await call(guest, "mayEdit")).body.result).toBe(true);
    expect((await call(guest, "update", { persona: "Brief" })).status).toBe(
      200,
    );
    expect(
      await say(invoke("configure_bot", { change: { remember: "Plums" } })),
    ).toContain("Saved.");
    expect((await call(guest, "profile")).body.result).toMatchObject({
      memory: "Plums",
      persona: "Brief",
    });
    expect(
      await say(
        invoke("bb", { method: "threads.get", args: { threadId: hidden.id } }),
      ),
    ).toContain("not found");

    const cli = await guest.call("POST", "/plugins/bb--bots/cli", {
      argv: ["task", id, JSON.stringify(task)],
    });
    expect(cli.body).toMatchObject({ exitCode: 0 });
    const activity = async () =>
      (await call(guest, "activity")).body.result as {
        id: string;
        revision: number;
        status: string;
        history: { text: string; result?: boolean }[];
      }[];
    const [ran] = await waitFor(
      "the guest's task",
      async () => {
        const tasks = await activity();
        return tasks[0]?.history[0].result && tasks;
      },
      25000,
    );
    expect(ran).toMatchObject({ status: "active" });
    expect(ran).not.toHaveProperty("by");
    const again = await call(guest, "task", {
      action: "run",
      id: ran.id,
      revision: ran.revision,
    });
    expect(again.status).toBe(200);
    deleteGrant(harness.db, {
      userId: guest.id,
      target: { level: "thread", id },
    });
    await waitFor(
      "the task to stop",
      async () => {
        const { result } = await api<{
          result: Awaited<ReturnType<typeof activity>>;
        }>(harness, "POST", "/plugins/services/call", {
          service: "bb--bots",
          member: "activity",
          id,
        });
        return (
          result[0].status === "blocked" &&
          result[0].history[0].text.includes("can no longer write")
        );
      },
      25000,
    );
    expect(
      await api(harness, "POST", "/plugins/bb--bots/cli", {
        argv: ["memory-bash", id, "cat runs.txt"],
      }),
    ).toMatchObject({ stdout: "ran\n" });
  } finally {
    setSeam({});
    await harness.close();
  }
}, 90000);
