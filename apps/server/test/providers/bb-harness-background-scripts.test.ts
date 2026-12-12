import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadBackgroundTask } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectMachine,
  endNaps,
  installBbHarness,
  lastAnswer,
  listen,
  loadHostHandlers,
  nap,
  scriptLine,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  sleeping,
  type Machine,
} from "../helpers/bb-harness.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  api,
  send,
  completedTurns,
  createServerPlacedThread,
  getThread,
  send,
  storedRows,
  waitFor,
  waitForStatus,
  type StoredRow,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const AT_ONCE = `// @options: {"yield_after_ms": 0}`;

interface TimelineBody {
  activeBackgroundCommands: {
    itemId: string;
    taskType: string;
    description: string;
    taskStatus: string;
    stoppable: boolean;
    script: { jobId: string; currentCall: string | null } | null;
  }[];
}

describe.skipIf(process.platform === "win32")(
  "a background script of bb harness, as its thread shows it",
  () => {
    let harness: TestAppHarness;
    let stopListening: () => Promise<void>;
    let directory: string;
    let daemonData: string;
    let machine: Machine;
    let log: string;

    beforeEach(async () => {
      await loadHostHandlers();
      setSeam({});
      directory = await mkdtemp(join(tmpdir(), "bb-background-scripts-"));
      daemonData = join(directory, "daemon");
      log = join(directory, "log.txt");
      harness = await createTestAppHarness({ seedFirstPartyProviders: false });
      stopListening = await listen(harness);
      await installBbHarness(harness);
      machine = connectMachine(harness, "bee", { dataDir: daemonData });
    }, 60_000);

    afterEach(async () => {
      setSeam({});
      machine.stop();
      await stopListening();
      await harness.cleanup();
      endNaps();
      await rm(directory, { recursive: true, force: true });
    });

    async function crashAndStartAgain(): Promise<void> {
      const first = machine;
      setSeam({ crashOnClose: true });
      await stopListening();
      await harness.shutdown();
      first.stop();
      setSeam({});
      const before = harness;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: before.config.dataDir, db: before.db },
      });
      stopListening = await listen(harness);
      machine = connectMachine(harness, "bee", {
        id: first.hostId,
        dataDir: daemonData,
      });
      await harness.pluginService.reload();
    }

    async function tasksOf(threadId: string): Promise<ThreadBackgroundTask[]> {
      const body = await api<{ backgroundTasks: ThreadBackgroundTask[] }>(
        harness,
        "GET",
        `/threads/${threadId}/background-tasks`,
      );
      return body.backgroundTasks;
    }

    function taskRows(threadId: string, type: string): StoredRow[] {
      return storedRows(harness, threadId).filter((row) => row.type === type);
    }

    function providerInputs(threadId: string): string[] {
      return storedRows(harness, threadId).flatMap((row) => {
        const item = row.data.item as
          | { type?: string; content?: { text?: string }[] }
          | undefined;
        return row.type === "item/completed" && item?.type === "userMessage"
          ? [(item.content ?? []).map((part) => part.text ?? "").join("")]
          : [];
      });
    }

    it("is a background task of its thread while the thread rests, survives a crash of the server as the same task, finishes without repeating a finished command, and tells the thread once", async () => {
      const code = [
        AT_ONCE,
        "// Run the two steps",
        `await tools.bash({ machine: "bee", command: "echo first >> ${log}" });`,
        `await tools.bash({ machine: "bee", command: "sleep 4; echo second >> ${log}" });`,
        `return "survived";`,
      ].join("\n");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(code),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      const [task] = await waitFor(
        "the script to be a background task",
        async () => {
          const tasks = await tasksOf(thread.id);
          return tasks.length > 0 ? tasks : null;
        },
        SLOW,
      );
      expect(task).toMatchObject({
        taskType: "local_script",
        description: "Run the two steps",
        taskStatus: "running",
        stoppable: true,
      });
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      await waitFor(
        "the second command to start",
        async () => {
          const timeline = await api<TimelineBody>(
            harness,
            "GET",
            `/threads/${thread.id}/timeline`,
          );
          return timeline.activeBackgroundCommands.some((row) =>
            row.script?.currentCall?.includes("sleep 4"),
          );
        },
        SLOW,
      );
      expect((await readFile(log, "utf8")).trim()).toBe("first");

      await crashAndStartAgain();
      expect(await getThread(harness, thread.id)).toMatchObject({
        status: "idle",
      });
      expect(await tasksOf(thread.id)).toEqual([task]);

      await waitFor(
        "the script to end",
        async () => (await tasksOf(thread.id)).length === 0,
        SLOW,
      );
      const ended = taskRows(thread.id, "item/backgroundTask/completed");
      expect(ended).toHaveLength(1);
      expect(ended[0]?.itemId).toBe(task?.itemId);
      expect(
        String(
          (ended[0]?.data.item as { script?: { result?: string } }).script
            ?.result,
        ),
      ).toContain("survived");
      expect(ended[0]?.data.item).toMatchObject({
        taskStatus: "completed",
        status: "completed",
      });
      expect((await readFile(log, "utf8")).trim().split("\n")).toEqual([
        "first",
        "second",
      ]);

      await waitFor(
        "the turn the notice opened to end",
        () => completedTurns(harness, thread.id).length === 2,
        SLOW,
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      const told = providerInputs(thread.id).filter((text) =>
        text.startsWith("[bb background script"),
      );
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("survived");
      await new Promise((done) => setTimeout(done, 3_000));
      expect(completedTurns(harness, thread.id)).toEqual([
        "completed",
        "completed",
      ]);
      expect(taskRows(thread.id, "item/backgroundTask/completed")).toHaveLength(
        1,
      );
    }, 180_000);

    it("is stopped by the thread's stop of one background task, also on a thread that has had no turn since the server started: its command is killed, the task ends as stopped and the thread is told nothing", async () => {
      const code = [
        AT_ONCE,
        `await tools.bash({ machine: "bee", command: "echo begun >> ${log}; sleep ${nap("47.03")}; echo late >> ${log}", timeout_seconds: 900 });`,
        `return "never";`,
      ].join("\n");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(code),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      await waitFor(
        "the command to begin",
        async () => (await readFile(log, "utf8").catch(() => "")) !== "",
        SLOW,
      );
      const [task] = await waitFor(
        "the script to be a background task",
        async () => {
          const tasks = await tasksOf(thread.id);
          return tasks.length > 0 ? tasks : null;
        },
        SLOW,
      );

      await crashAndStartAgain();
      expect(await tasksOf(thread.id)).toEqual([task]);
      await api<unknown>(
        harness,
        "POST",
        `/threads/${thread.id}/background-tasks/${task?.itemId}/stop`,
      );
      expect(await tasksOf(thread.id)).toEqual([]);
      await waitFor("the command to be gone", () => !sleeping("47.03"), SLOW);
      const [ended] = taskRows(thread.id, "item/backgroundTask/completed");
      expect(ended?.data.item).toMatchObject({
        taskStatus: "stopped",
        status: "interrupted",
      });
      await expect(
        api<unknown>(
          harness,
          "POST",
          `/threads/${thread.id}/background-tasks/${task?.itemId}/stop`,
        ),
      ).rejects.toThrow(/404/u);
      await new Promise((done) => setTimeout(done, 3_000));
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expect(await getThread(harness, thread.id)).toMatchObject({
        status: "idle",
      });
      expect((await readFile(log, "utf8")).trim()).toBe("begun");
    }, 180_000);

    it("opens no turn while its thread is archived, and tells the thread once after it is back", async () => {
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(
          `${AT_ONCE}\nawait tools.wait({ seconds: 3 });\nreturn "kept for later";`,
        ),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      await waitFor(
        "the script to be a background task",
        async () => (await tasksOf(thread.id)).length === 1,
        SLOW,
      );
      await api<unknown>(
        harness,
        "POST",
        `/threads/${thread.id}/archive-all`,
        {},
      );
      await waitFor(
        "the script to end",
        () => taskRows(thread.id, "item/backgroundTask/completed").length === 1,
        SLOW,
      );
      await new Promise((done) => setTimeout(done, 4_000));
      expect(taskRows(thread.id, "turn/started")).toHaveLength(1);
      expect(providerInputs(thread.id)).toEqual([]);

      await api<unknown>(
        harness,
        "POST",
        `/threads/${thread.id}/unarchive`,
        {},
      );
      await waitFor(
        "the turn the notice opened to end",
        () => completedTurns(harness, thread.id).length === 2,
        SLOW,
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      expect(providerInputs(thread.id)).toEqual([
        expect.stringContaining("kept for later"),
      ]);
    }, 120_000);

    it("settles a retained background script before editing a later message", async () => {
      const { id } = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine([AT_ONCE, "await tools.wait({seconds:60});"].join("\n")),
      );
      await waitForStatus(harness, id, "idle", SLOW);
      const task = await waitFor(
        "the background script",
        async () => (await tasksOf(id))[0],
        SLOW,
      );
      await send(harness, id, "replace this");
      await waitForStatus(harness, id, "idle", SLOW);
      await api(harness, "POST", `/threads/${id}/edit-message`, {
        operationId: "edit-after-script",
        input: textInput("replacement"),
      });
      await waitForStatus(harness, id, "idle", SLOW);
      expect(await tasksOf(id)).toEqual([]);
      expect(taskRows(id, "item/backgroundTask/completed")).toMatchObject([
        { itemId: task.itemId, data: { item: { taskStatus: "stopped" } } },
      ]);
      expect(completedTurns(harness, id)).toEqual(["completed", "completed"]);
    }, 60_000);

    it("goes on when the person stops the thread's turn, which is not the script's", async () => {
      const code = [
        AT_ONCE,
        `await tools.bash({ machine: "bee", command: "sleep 3; echo done >> ${log}" });`,
        `return "went on";`,
      ].join("\n");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(code),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      await waitFor(
        "the script to be a background task",
        async () => (await tasksOf(thread.id)).length === 1,
        SLOW,
      );
      await api<unknown>(harness, "POST", `/threads/${thread.id}/stop`, {});
      expect(await tasksOf(thread.id)).toHaveLength(1);
      await waitFor(
        "the script to end",
        async () => (await tasksOf(thread.id)).length === 0,
        SLOW,
      );
      expect((await readFile(log, "utf8")).trim()).toBe("done");
      const [ended] = taskRows(thread.id, "item/backgroundTask/completed");
      expect(ended?.data.item).toMatchObject({ taskStatus: "completed" });
    }, 120_000);

    it("records to its end the turn a script's end opens after a stop, when a message joins it", async () => {
      setSeam({
        echo: {
          answer: ({ messages }) => {
            const last = messages.at(-1);
            return last?.role === "user" &&
              JSON.stringify(last.content).includes("[bb background script")
              ? {
                  toolCall: {
                    name: "codemode",
                    arguments: {
                      code: `await tools.wait({ seconds: 4 }); return "looked into it";`,
                    },
                  },
                }
              : undefined;
          },
        },
      });
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        [
          scriptLine(
            `${AT_ONCE}\nawait tools.wait({ seconds: 3 });\nreturn "ended";`,
          ),
          scriptLine(`await tools.wait({ seconds: 60 });`),
        ].join("\n"),
      );
      await waitFor(
        "the turn to go on beside its background script",
        async () =>
          (await tasksOf(thread.id)).length === 1 &&
          taskRows(thread.id, "item/started").filter(
            (row) => (row.data.item as { tool?: string }).tool === "codemode",
          ).length === 2,
        SLOW,
      );
      await api<unknown>(harness, "POST", `/threads/${thread.id}/stop`, {});
      await waitForStatus(harness, thread.id, "idle", SLOW);
      const opened = await waitFor(
        "the end of the script to open a turn that works",
        () => {
          const turnId = taskRows(thread.id, "turn/started")[1]?.turnId;
          return taskRows(thread.id, "item/started").find(
            (row) =>
              row.turnId === turnId &&
              (row.data.item as { tool?: string }).tool === "codemode",
          )?.turnId;
        },
        SLOW,
      );
      await send(harness, thread.id, "carry on");

      await waitFor(
        "the turn to end",
        () => completedTurns(harness, thread.id).length === 2,
        SLOW,
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      expect(completedTurns(harness, thread.id)).toEqual([
        "interrupted",
        "completed",
      ]);
      expect(taskRows(thread.id, "turn/started")).toHaveLength(2);
      expect(
        taskRows(thread.id, "turn/input/accepted").map((row) => row.turnId),
      ).toContain(opened);
      expect(taskRows(thread.id, "client/turn/rejected")).toEqual([]);
      expect(lastAnswer(harness, thread.id)).toBe("echo: carry on");
    }, 120_000);
  },
);
