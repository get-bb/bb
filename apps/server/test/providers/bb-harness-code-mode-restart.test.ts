import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completedItems,
  connectMachine,
  endNaps,
  installBbHarness,
  lastAnswer,
  listen,
  loadHostHandlers,
  nap,
  scriptLine,
  scriptRow,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  sleeping,
  startedItems,
  toolItems,
  type ItemRow,
  type Machine,
} from "../helpers/bb-harness.js";
import {
  completedTurns,
  createServerPlacedThread,
  getThread,
  storedRows,
  timelineText,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const KINDS = ["a clean stop", "a crash"] as const;
type RestartKind = (typeof KINDS)[number];

function count(values: string[], wanted: string): number {
  return values.filter((value) => value === wanted).length;
}

describe.skipIf(process.platform === "win32")(
  "a script of bb harness across a server restart",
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
      directory = await mkdtemp(join(tmpdir(), "bb-code-mode-restart-"));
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

    async function stopServer(kind: RestartKind): Promise<Machine> {
      const first = machine;
      setSeam({ crashOnClose: kind === "a crash" });
      await stopListening();
      await harness.shutdown();
      first.stop();
      return first;
    }

    async function startServerAgain(): Promise<void> {
      setSeam({});
      const before = harness;
      const hostId = machine.hostId;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: before.config.dataDir, db: before.db },
      });
      stopListening = await listen(harness);
      machine = connectMachine(harness, "bee", {
        id: hostId,
        dataDir: daemonData,
      });
      await harness.pluginService.reload();
    }

    function tools(threadId: string): ItemRow[] {
      return toolItems(completedItems(harness, threadId));
    }

    function expectEveryRowOnce(threadId: string): void {
      const opened = startedItems(harness, threadId).map((item) => item.id);
      const closed = completedItems(harness, threadId).map((item) => item.id);
      expect(new Set(opened).size).toBe(opened.length);
      expect(new Set(closed).size).toBe(closed.length);
      expect([...closed].sort()).toEqual([...opened].sort());
    }

    function outputOf(threadId: string, itemId: string): string {
      return storedRows(harness, threadId)
        .filter(
          (row) =>
            row.type === "item/commandExecution/outputDelta" &&
            row.itemId === itemId,
        )
        .map((row) => String(row.data.delta))
        .join("");
    }

    for (const kind of KINDS) {
      it(`E2: ${kind} while a script is between two calls: it carries on, the call it had finished is not made again, and no row is doubled or lost`, async () => {
        const code = [
          `const stamp = [Date.now(), Math.random()];`,
          `const first = await tools.bash({ machine: "bee", command: "echo first " + stamp[1] + " >> ${log}; echo one" });`,
          `let spun = 0;`,
          `for (let i = 0; i < 60000000; i++) { spun += i % 7; }`,
          `const second = await tools.bash({ machine: "bee", command: "echo second " + stamp[1] + " >> ${log}; echo two" });`,
          `return { first: first.output, second: second.output, spun, stamp, again: [Date.now() >= stamp[0], Math.random() !== stamp[1]] };`,
        ].join("\n");
        const thread = await createServerPlacedThread(
          harness,
          BB_HARNESS_PROVIDER_ID,
          scriptLine(code),
        );
        const firstRow = await waitFor(
          "the first command's row to end",
          () =>
            tools(thread.id).find((item) => item.type === "commandExecution"),
          SLOW,
        );
        const scriptBefore = scriptRow(startedItems(harness, thread.id));
        expect(tools(thread.id)).toHaveLength(1);

        const before = await stopServer(kind);
        expect(count(before.methods, "commandStart")).toBe(1);
        expect((await readFile(log, "utf8")).split("\n")).toHaveLength(2);
        expect(completedTurns(harness, thread.id)).toEqual([]);

        await startServerAgain();
        expect(await getThread(harness, thread.id)).toMatchObject({
          status: "active",
        });
        await waitForStatus(harness, thread.id, "idle", SLOW);

        expect(count(machine.methods, "commandStart")).toBe(1);
        const lines = (await readFile(log, "utf8")).trimEnd().split("\n");
        expect(lines.map((line) => line.split(" ")[0])).toEqual([
          "first",
          "second",
        ]);
        expect(lines[0]?.split(" ")[1]).toBe(lines[1]?.split(" ")[1]);

        expectEveryRowOnce(thread.id);
        const closed = tools(thread.id);
        expect(closed.map((item) => [item.type, item.status])).toEqual([
          ["commandExecution", "completed"],
          ["commandExecution", "completed"],
          ["toolCall", "completed"],
        ]);
        expect(closed[0]?.id).toBe(firstRow.id);
        expect(closed[0]).toMatchObject({ aggregatedOutput: "one\n" });
        expect(closed[1]).toMatchObject({ aggregatedOutput: "two\n" });
        const script = closed[2];
        expect(script?.id).toBe(scriptBefore?.id);
        expect(closed[0]?.parentToolCallId).toBe(script?.id);
        expect(closed[1]?.parentToolCallId).toBe(script?.id);
        const value = JSON.parse(
          String(script?.result).split("Output:\n")[1] ?? "{}",
        ) as {
          first: string;
          second: string;
          stamp: number[];
          again: boolean[];
        };
        expect(value).toMatchObject({
          first: "one\n",
          second: "two\n",
          again: [true, true],
        });
        expect(String(value.stamp[1])).toBe(lines[0]?.split(" ")[1]);
        expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
        expect(lastAnswer(harness, thread.id)).toContain('"second":"two\\n"');
        expect(await timelineText(harness, thread.id)).not.toMatch(
          /interrupted|different path/iu,
        );
      }, 120_000);

      it(`E2: ${kind} while a script's command is running on a machine: the command keeps running, its real result is collected into the same row, and the script goes on from it`, async () => {
        const out = join(directory, "after.txt");
        const command = `echo begun | tee -a ${log}; sleep 3; echo ended | tee -a ${log}; exit 4`;
        const code = [
          `const ran = await tools.bash({ machine: "bee", command: ${JSON.stringify(command)} });`,
          `await tools.write({ machine: "bee", path: ${JSON.stringify(out)}, content: "exit " + ran.exitCode + " after " + ran.output });`,
          `return ran;`,
        ].join("\n");
        const thread = await createServerPlacedThread(
          harness,
          BB_HARNESS_PROVIDER_ID,
          scriptLine(code),
        );
        await waitFor(
          "the command's first output",
          () =>
            storedRows(harness, thread.id).some(
              (row) => row.type === "item/commandExecution/outputDelta",
            ),
          SLOW,
        );
        const opened = toolItems(startedItems(harness, thread.id));
        expect(opened.map((item) => item.type)).toEqual([
          "toolCall",
          "commandExecution",
        ]);
        const commandBefore = opened[1];
        expect(outputOf(thread.id, String(commandBefore?.id))).toBe("begun\n");

        const before = await stopServer(kind);
        expect(before.methods).not.toContain("commandKill");
        expect(await readFile(log, "utf8")).toBe("begun\n");
        expect(tools(thread.id)).toEqual([]);

        await startServerAgain();
        expect(await getThread(harness, thread.id)).toMatchObject({
          status: "active",
        });
        await waitForStatus(harness, thread.id, "idle", SLOW);

        expect(await readFile(log, "utf8")).toBe("begun\nended\n");
        expect(count(before.methods, "commandStart")).toBe(1);
        expect(count(machine.methods, "commandStart")).toBe(0);
        expect(count(machine.methods, "write")).toBe(1);
        expect(await readFile(out, "utf8")).toBe(
          "exit 4 after begun\nended\n[Exit code: 4.]\n",
        );

        expectEveryRowOnce(thread.id);
        const closed = tools(thread.id);
        expect(closed.map((item) => [item.type, item.status])).toEqual([
          ["commandExecution", "failed"],
          ["fileChange", "completed"],
          ["toolCall", "completed"],
        ]);
        const [commandRow, , script] = closed;
        expect(commandRow?.id).toBe(commandBefore?.id);
        expect(commandRow).toMatchObject({
          command,
          exitCode: 4,
          aggregatedOutput: "begun\nended\n",
          parentToolCallId: script?.id,
        });
        expect(outputOf(thread.id, String(commandRow?.id))).toBe(
          "begun\nended\n",
        );
        expect(script?.id).toBe(opened[0]?.id);
        expect(String(script?.result)).toContain(
          '{"exitCode":4,"output":"begun\\nended\\n[Exit code: 4.]\\n","timedOut":false}',
        );
        expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      }, 120_000);
    }

    it("E3: a crash after a script's call of the bb SDK: the call is not made again, so the thread it started exists once, and the script goes on with what the call returned", async () => {
      const code = [
        `const me = await tools.bb({ method: "self" });`,
        `const child = await tools.bb({ method: "threads.spawn", args: { projectId: me.projectId, providerId: "${BB_HARNESS_PROVIDER_ID}", prompt: "hello child", environment: { type: "project-default" }, parentThreadId: me.threadId, parentNotifications: "off" } });`,
        `let spun = 0;`,
        `for (let i = 0; i < 60000000; i++) { spun += i % 7; }`,
        `const children = await tools.bb({ method: "threads.list", args: { parentThreadId: me.threadId, limit: 50 } });`,
        `return { child: child.id, children: children.map((thread) => thread.id) };`,
      ].join("\n");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(code),
      );
      await waitFor(
        "the thread to be started by the script",
        () =>
          tools(thread.id).filter((item) => item.tool === "bb").length === 2,
        SLOW,
      );
      expect(completedTurns(harness, thread.id)).toEqual([]);

      await stopServer("a crash");
      await startServerAgain();
      await waitForStatus(harness, thread.id, "idle", SLOW);

      expectEveryRowOnce(thread.id);
      const closed = tools(thread.id);
      expect(closed.map((item) => [item.tool, item.status])).toEqual([
        ["bb", "completed"],
        ["bb", "completed"],
        ["bb", "completed"],
        ["codemode", "completed"],
      ]);
      const value = JSON.parse(
        String(closed[3]?.result).split("Output:\n")[1] ?? "{}",
      ) as { child: string; children: string[] };
      expect(value.children).toEqual([value.child]);
      expect(String(closed[1]?.result)).toContain(value.child);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 120_000);

    it("E2: a command that finished while no server ran is collected after the restart, and the script goes on from it", async () => {
      const command = `echo begun | tee -a ${log}; sleep 2; echo ended | tee -a ${log}`;
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(
          `const ran = await tools.bash({ machine: "bee", command: ${JSON.stringify(command)} });\nreturn "got " + ran.output;`,
        ),
      );
      await waitFor(
        "the command's first output",
        () =>
          storedRows(harness, thread.id).some(
            (row) => row.type === "item/commandExecution/outputDelta",
          ),
        SLOW,
      );
      await stopServer("a crash");
      await waitFor(
        "the command to finish with no server",
        async () => (await readFile(log, "utf8")) === "begun\nended\n",
        SLOW,
      );
      await startServerAgain();
      await waitForStatus(harness, thread.id, "idle", SLOW);
      expectEveryRowOnce(thread.id);
      const [commandRow, script] = tools(thread.id);
      expect(commandRow).toMatchObject({
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "begun\nended\n",
      });
      expect(String(script?.result)).toContain("got begun\nended\n");
      expect(count(machine.methods, "commandStart")).toBe(0);
    }, 120_000);

    it("E2: a script whose own time limit passed while the server was down ends saying so when the server is back, and its command is killed", async () => {
      const late = join(directory, "late.txt");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(
          `// @options: {"timeout_ms": 2500}\nawait tools.bash({ machine: "bee", command: "echo begun; sleep ${nap("34.01")}; echo late > ${late}" });`,
        ),
      );
      await waitFor(
        "the command's first output",
        () =>
          storedRows(harness, thread.id).some(
            (row) => row.type === "item/commandExecution/outputDelta",
          ),
        SLOW,
      );
      await stopServer("a crash");
      await new Promise((done) => setTimeout(done, 3_000));
      await startServerAgain();
      await waitForStatus(harness, thread.id, "idle", SLOW);

      expectEveryRowOnce(thread.id);
      const [commandRow, script] = tools(thread.id);
      expect(script).toMatchObject({ tool: "codemode", status: "failed" });
      expect(String(script?.error)).toContain(
        "Script timed out: its deadline passed while it was interrupted.",
      );
      expect(String(script?.error)).toContain("A script is stopped after");
      expect(commandRow).toMatchObject({
        type: "commandExecution",
        status: "interrupted",
      });
      await waitFor("the command to be gone", () => !sleeping("34.01"), SLOW);
      expect(existsSync(late)).toBe(false);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 120_000);
  },
);
