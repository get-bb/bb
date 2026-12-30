import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  FIXTURE_TOOLS,
  writeToolFixture,
} from "../helpers/plugin-tool-fixture.js";
import { it, expect, vi } from "vitest";
import {
  installAiServices,
  installBbHarness,
  connectMachine,
  loadHostHandlers,
  type Machine,
  installBbHarnessPlugin,
  lastAnswer,
  setSeam,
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
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import { createTestAppHarness } from "../helpers/test-app.js";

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
            JSON.stringify(request.messages).includes("You are a personal bot")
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
    const enable = async (bbHarness: boolean) => {
      const answer = await harness.app.request("/api/v1/settings/experiments", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bbHarness }),
      });
      expect(answer.status).toBe(200);
    };
    expect(harness.deps.providerRegistry.get("bots")).toBeFalsy();
    await enable(true);
    const thread = await createServerPlacedThread(
      harness,
      "bots",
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
        service: "bots",
        member,
        id: thread.id,
        input,
      });
    const look = [0, 0, 0, 2];
    await call("update", { memory: "tea", look });
    expect((await call("profile")).result).toMatchObject({
      memory: "tea",
      look,
    });
    await send(
      harness,
      thread.id,
      toolLine("configure_bot", {
        change: { remember: "Earl Grey" },
      }),
    );
    const pending = await waitFor("approval", async () => {
      const list = await api<{ id: string; status: string }[]>(
        harness,
        "GET",
        "/threads/" + thread.id + "/interactions",
      );
      return list.find((question) => question.status === "pending");
    });
    const second = requests.at(-1)!;
    expect(second.options).toEqual(first.options);
    expect(system(second)).toEqual(system(first));
    expect(second.messages.slice(0, first.messages.length)).toEqual(
      first.messages,
    );
    expect(JSON.stringify(second.messages.at(-1))).toContain("tea");
    expect(JSON.stringify(second.messages.at(-1))).toContain(
      "Current UTC time:",
    );
    expect((await call("profile")).result).toMatchObject({ memory: "tea" });
    await api(
      harness,
      "POST",
      "/threads/" + thread.id + "/interactions/" + pending.id + "/resolve",
      { kind: "user_answer", answers: { save: { selected: ["yes"] } } },
    );
    await waitForStatus(harness, thread.id, "idle");
    expect((await call("profile")).result).toMatchObject({
      memory: "tea\nEarl Grey",
    });
    const now = Date.now;
    await call("update", {
      schedule: {
        minutes: 1,
        prompt: "check the garden " + "water ".repeat(120),
      },
    });
    vi.spyOn(Date, "now").mockImplementation(() => now() + 61000);
    await waitForStatus(harness, thread.id, "active", 22000);
    expect((await send(harness, thread.id, "another turn")).delivery).toBe(
      "queued",
    );
    await waitForTimeline(harness, thread.id, "echo: another turn", 20000);
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect((await call("profile")).result).toMatchObject({
      lastResult: "Submitted",
    });
    await call("update", { paused: true });
    vi.restoreAllMocks();
    await enable(false);
    expect(harness.deps.providerRegistry.get("bots")).toBeFalsy();
    await enable(true);
    expect((await call("profile")).result).toMatchObject({
      paused: true,
      memory: "tea\nEarl Grey",
      look,
    });
    await send(harness, thread.id, "/content");
    await waitForTimeline(harness, thread.id, "content: ", 20000);
    await waitForStatus(harness, thread.id, "idle", 20000);
    const resumed = requests.at(-1)!;
    expect(system(resumed)).toEqual(system(first));
    expect(JSON.stringify(resumed.messages.at(-1))).toContain("(paused)");
    expect(JSON.stringify(resumed.messages.at(-1))).not.toContain("Earl Grey");
    const history = lastAnswer(harness, thread.id);
    expect(history).toContain("hello Moss");
    expect(history).toContain("Scheduled check-in");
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

it("offers toolsets by default, isolates opt-outs, asks before each call and receives child reports", async () => {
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
    await installBbHarness(harness, "direct");
    const bots = await harness.pluginService.install("builtin:bots", {
      kind: "root",
    });
    expect(bots.statusDetail ?? bots.status).toBe("running");
    await loadHostHandlers();
    machine = connectMachine(harness, "orchard", {
      dataDir: join(dir, "machine"),
    });
    const args = { machine: "orchard", command: "printf ripe" };
    const { id } = await createServerPlacedThread(harness, "bots", "Hello");
    await waitForStatus(harness, id, "idle", 10000);
    expect(machine.methods).not.toContain("commandStart");
    const update = (capabilities: Record<string, boolean>, threadId = id) =>
      api(harness, "POST", "/plugins/services/call", {
        service: "bots",
        member: "update",
        id: threadId,
        input: { capabilities },
      });
    async function ask(
      name: string,
      input: Record<string, unknown>,
      allow = true,
      whilePending?: () => Promise<unknown>,
    ) {
      await send(harness, id, toolLine(name, input));
      const pending = await waitFor(
        "permission to use " + name,
        async () => {
          const list = await api<
            {
              id: string;
              status: string;
              payload: { questions: { prompt: string }[] };
            }[]
          >(harness, "GET", "/threads/" + id + "/interactions");
          return list.find((q) => q.status === "pending");
        },
        10000,
      );
      expect(pending.payload.questions[0]?.prompt).toContain(name);
      await whilePending?.();
      await api(
        harness,
        "POST",
        "/threads/" + id + "/interactions/" + pending.id + "/resolve",
        {
          kind: "user_answer",
          answers: { authorize: { selected: [allow ? "allow" : "deny"] } },
        },
      );
      await waitForStatus(harness, id, "idle", 12000);
      return lastAnswer(harness, id);
    }
    const second = await createServerPlacedThread(harness, "bots", "Hello");
    await waitForStatus(harness, second.id, "idle", 10000);
    await update({ shell: false }, second.id);
    await send(harness, second.id, toolLine("bash", args));
    await waitForStatus(harness, second.id, "idle", 10000);
    expect(await ask("machines", {}, false)).toContain("declined");
    expect(
      await ask("read", { machine: "orchard", path: log }, false),
    ).toContain("declined");
    expect(await ask("skill", {}, false)).toContain("declined");
    expect(
      await ask(
        "browser",
        { request: { action: "open", machine: "orchard" } },
        false,
      ),
    ).toContain("declined");
    expect(await ask("bash", args, false)).toContain("declined");
    expect(
      await ask("bash", args, true, () => update({ shell: false })),
    ).toContain("disabled");
    expect(machine.methods).not.toContain("commandStart");
    await update({ shell: true });
    expect(await ask("bash", args)).toContain("ripe");
    expect(
      machine.methods.filter((name) => name === "commandStart"),
    ).toHaveLength(1);
    expect(await ask(FIXTURE_TOOLS.note, { text: "pears" })).toContain(
      "noted: pears",
    );
    expect(await readFile(log, "utf8")).toContain("note " + id + " pears");
    await ask("delegate", { title: "Garden helper", prompt: "pick a pear" });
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
    expect(await ask("delegated_work", {})).toContain(child!.id);
  } finally {
    setSeam({});
    machine?.stop();
    await stop();
    await harness.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
}, 90000);
