import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import {
  completedItems,
  connectMachine,
  endNaps,
  installBbHarness,
  lastAnswer,
  loadHostHandlers,
  nap,
  scriptLine,
  scriptRow,
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PLUGIN_ROOT,
  BB_HARNESS_PROVIDER_ID,
  setToolMode,
  sleeping,
  startedItems,
  toolItems,
  toolLine,
  type ItemRow,
  type Machine,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  storedRows,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const SLOW = 30_000;

describe("bb harness's code mode", () => {
  let harness: RunningTestServer;
  let directory: string;
  let machines: Machine[];

  beforeEach(async () => {
    await loadHostHandlers();
    machines = [];
    directory = await mkdtemp(join(tmpdir(), "bb-code-mode-"));
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    await installBbHarness(harness);
  }, 60_000);

  afterEach(async () => {
    for (const machine of machines) {
      machine.stop();
    }
    await harness.close();
    endNaps();
    expect(harness.db.select().from(environments).all()).toEqual([]);
    await rm(directory, { recursive: true, force: true });
  });

  function connect(name: string): Machine {
    const machine = connectMachine(harness, name, {
      dataDir: join(directory, `daemon-${name}`),
    });
    machines.push(machine);
    return machine;
  }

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

  it("E1: with no machine at all a script runs, and its call of the machine list is a row under it", async () => {
    const code = `const listed = await tools.machines({});\nreturn { sum: 1 + 2, listed };`;
    const threadId = await run(scriptLine(code));
    expect(harness.db.select().from(hosts).all()).toEqual([]);

    const [list, script, ...others] = tools(threadId);
    expect(others).toEqual([]);
    expect(script).toMatchObject({
      type: "toolCall",
      tool: "codemode",
      arguments: { code },
      status: "completed",
    });
    expect(String(script?.result)).toContain("Script completed");
    expect(String(script?.result)).toContain('"sum":3');
    expect(list).toMatchObject({
      type: "toolCall",
      tool: "machines",
      status: "completed",
      parentToolCallId: script?.id,
    });
    expect(String(list?.result)).toContain(
      "No machine is connected to this bb server.",
    );
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
  }, 60_000);

  it("E1: the three settings: code mode only (the default) offers the model nothing but scripts, both offers scripts and the tools, direct offers the tools and no scripts", async () => {
    const direct = toolLine("wait", { seconds: 0 });
    const script = scriptLine(`return await tools.wait({ seconds: 0 });`);

    const codeOnlyDirect = tools(await run(direct));
    expect(codeOnlyDirect).toEqual([
      expect.objectContaining({ tool: "wait", status: "failed" }),
    ]);
    expect(String(codeOnlyDirect[0]?.error)).toMatch(/not available/iu);
    expect(tools(await run(script))).toEqual([
      expect.objectContaining({ tool: "wait", status: "completed" }),
      expect.objectContaining({ tool: "codemode", status: "completed" }),
    ]);

    await setToolMode(harness, "both");
    expect(tools(await run(direct))).toEqual([
      expect.objectContaining({ tool: "wait", status: "completed" }),
    ]);
    expect(tools(await run(script))).toEqual([
      expect.objectContaining({ tool: "wait", status: "completed" }),
      expect.objectContaining({ tool: "codemode", status: "completed" }),
    ]);

    await setToolMode(harness, "direct");
    expect(tools(await run(direct))).toEqual([
      expect.objectContaining({ tool: "wait", status: "completed" }),
    ]);
    const directScript = tools(await run(script));
    expect(directScript).toEqual([
      expect.objectContaining({ tool: "codemode", status: "failed" }),
    ]);
    expect(String(directScript[0]?.error)).toMatch(/not available/iu);

    await setToolMode(harness, "code-only");
    const sameThread = await run(script);
    await setToolMode(harness, "direct");
    await api(harness, "POST", `/threads/${sameThread}/send`, {
      input: [{ type: "text", text: direct, mentions: [] }],
      mode: "auto",
    });
    await waitFor(
      "the second turn",
      () => completedTurns(harness, sameThread).length === 2,
      SLOW,
    );
    expect(tools(sameThread).map((item) => [item.tool, item.status])).toEqual([
      ["wait", "completed"],
      ["codemode", "completed"],
      ["wait", "completed"],
    ]);
  }, 120_000);

  it.skipIf(process.platform === "win32")(
    "E1: a script is one row with its source, and each call it makes is a row of its own under it: a read, a command with live output, a write and an edit",
    async () => {
      const machine = connect("bee");
      const file = join(directory, "note.txt");
      await writeFile(join(directory, "in.txt"), "alpha\n");
      const code = [
        `const read = await tools.read({ machine: "bee", path: ${JSON.stringify(join(directory, "in.txt"))} });`,
        `const ran = await tools.bash({ machine: "bee", command: "echo one; sleep 1; echo two", cwd: ${JSON.stringify(directory)} });`,
        `await tools.write({ machine: "bee", path: ${JSON.stringify(file)}, content: read.content + ran.output });`,
        `await tools.edit({ machine: "bee", path: ${JSON.stringify(file)}, old_text: "one", new_text: "ONE" });`,
        `text("done with " + ran.exitCode);`,
      ].join("\n");
      const threadId = await run(scriptLine(code));

      expect(await readFile(file, "utf8")).toBe("alpha\nONE\ntwo\n");
      const opened = toolItems(startedItems(harness, threadId));
      const closed = tools(threadId);
      const script = scriptRow(closed);
      expect(opened.map((item) => item.type)).toEqual([
        "toolCall",
        "fileRead",
        "commandExecution",
        "fileChange",
        "fileChange",
      ]);
      expect(opened[0]).toMatchObject({
        tool: "codemode",
        arguments: { code },
        status: "pending",
      });
      expect(closed.map((item) => item.type)).toEqual([
        "fileRead",
        "commandExecution",
        "fileChange",
        "fileChange",
        "toolCall",
      ]);
      expect(closed.map((item) => item.id)).toEqual([
        ...opened.slice(1).map((item) => item.id),
        opened[0]?.id,
      ]);
      const [read, command, write, edit] = closed;
      for (const nested of [read, command, write, edit]) {
        expect(nested?.parentToolCallId).toBe(script?.id);
      }
      expect(read).toMatchObject({
        path: `bee:${join(directory, "in.txt")}`,
        status: "completed",
      });
      expect(command).toMatchObject({
        command: "echo one; sleep 1; echo two",
        cwd: `bee:${directory}`,
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "one\ntwo\n",
      });
      const output = storedRows(harness, threadId).filter(
        (row) => row.type === "item/commandExecution/outputDelta",
      );
      expect(output.map((row) => row.data.delta)).toEqual(["one\n", "two\n"]);
      expect(output.map((row) => row.itemId)).toEqual([
        command?.id,
        command?.id,
      ]);
      expect(write).toMatchObject({ status: "completed" });
      expect(JSON.stringify(write)).toContain(`bee:${file}`);
      expect(edit).toMatchObject({ status: "completed" });
      expect(JSON.stringify(edit)).toContain("ONE");
      expect(script).toMatchObject({
        tool: "codemode",
        arguments: { code },
        status: "completed",
      });
      expect(String(script?.result)).toMatch(
        /^Script completed\nWall time [\d.]+ seconds\nOutput:\ndone with 0$/u,
      );
      expect(
        machine.methods.filter((method) => method !== "commandRead"),
      ).toEqual(["read", "commandStart", "write", "edit"]);
      expect(lastAnswer(harness, threadId)).toContain("done with 0");
    },
    60_000,
  );

  it.skipIf(process.platform === "win32")(
    "E1: errors a model can act on: a script that throws, a call that fails, one that names no machine, one that names an unknown machine, a tool that does not exist, and a command that exits with an error",
    async () => {
      connect("bee");
      const outcome = async (code: string) => {
        const threadId = await run(scriptLine(code));
        const closed = tools(threadId);
        return { script: scriptRow(closed), nested: closed.slice(0, -1) };
      };

      const thrown = await outcome(`const config = null;\nreturn config.name;`);
      expect(thrown.script).toMatchObject({ status: "failed" });
      expect(String(thrown.script?.error)).toMatch(
        /^Script failed\nWall time [\d.]+ seconds\nOutput:\nScript error:\nTypeError: cannot read property 'name' of null\n    at <anonymous> \(codemode\.js:2:\d+\)\n\nNo tool calls were made\.$/u,
      );

      const failed = await outcome(
        `return await tools.read({ machine: "bee", path: "/nonexistent/file.txt" });`,
      );
      expect(failed.nested).toEqual([
        expect.objectContaining({
          type: "fileRead",
          path: "bee:/nonexistent/file.txt",
          status: "failed",
        }),
      ]);
      expect(String(failed.script?.error)).toContain(
        "Script error:\nError: ENOENT: no such file or directory, open '/nonexistent/file.txt'\n\nTool calls made before the failure (they are not undone): read (error)",
      );

      const caught = await outcome(
        `try { await tools.read({ machine: "bee", path: "/nonexistent/file.txt" }); } catch (error) { return "caught: " + error.message; }`,
      );
      expect(caught.script).toMatchObject({ status: "completed" });
      expect(String(caught.script?.result)).toContain(
        "caught: ENOENT: no such file or directory",
      );

      const unnamed = await outcome(
        `return await tools.read({ path: "/etc/hostname" });`,
      );
      expect(unnamed.nested).toEqual([
        expect.objectContaining({ type: "fileRead", status: "failed" }),
      ]);
      expect(String(unnamed.script?.error)).toContain(
        'Error: Validation failed for tool "read":\n  - machine: missing',
      );

      const unknown = await outcome(
        `return await tools.bash({ machine: "nowhere", command: "echo hi" });`,
      );
      expect(unknown.nested).toEqual([
        expect.objectContaining({ type: "commandExecution", status: "failed" }),
      ]);
      expect(String(unknown.script?.error)).toMatch(
        /Error: There is no machine "nowhere"\. The machines are: bee \(id host_\w+, online\)\./u,
      );

      const missing = await outcome(`return await tools.shell({});`);
      expect(missing.nested).toEqual([]);
      expect(String(missing.script?.error)).toContain(
        "TypeError: tools.shell does not exist. Available: wait, web_search, machines, thread_environments, bash, read, write, edit, save_attachment, jobs_list, jobs_output, jobs_stop, bb, skill.",
      );

      const exited = await outcome(
        `const ran = await tools.bash({ machine: "bee", command: "echo out; exit 3" });\nreturn ran;`,
      );
      expect(exited.nested).toEqual([
        expect.objectContaining({
          type: "commandExecution",
          status: "failed",
          exitCode: 3,
          aggregatedOutput: "out\n",
        }),
      ]);
      expect(exited.script).toMatchObject({ status: "completed" });
      expect(String(exited.script?.result)).toContain(
        '{"exitCode":3,"output":"out\\n[Exit code: 3.]\\n","timedOut":false}',
      );

      const long = await outcome(
        `return await tools.bash({ machine: "bee", command: "echo long", timeout_seconds: 900 });`,
      );
      expect(long.nested).toEqual([
        expect.objectContaining({
          type: "commandExecution",
          status: "completed",
          aggregatedOutput: "long\n",
        }),
      ]);
      expect(long.script).toMatchObject({ status: "completed" });

      const tooLong = await outcome(
        `return await tools.bash({ machine: "bee", command: "echo never", timeout_seconds: 99999 });`,
      );
      expect(tooLong.nested).toEqual([
        expect.objectContaining({ type: "commandExecution", status: "failed" }),
      ]);
      expect(String(tooLong.script?.error)).toMatch(
        /Error: timeout_seconds is at most 3[56]\d\d here, so the command was not run: that is the time this script has left\./u,
      );
    },
    120_000,
  );

  it.skipIf(process.platform === "win32")(
    "E1: a script past its time limit is stopped and says how to ask for more, and the command it was waiting for is killed on the machine",
    async () => {
      const machine = connect("bee");
      const marker = join(directory, "after.txt");
      const threadId = await run(
        scriptLine(
          `// @options: {"timeout_ms": 1500}\nawait tools.bash({ machine: "bee", command: "echo begun; sleep ${nap("33.01")}; echo late > ${marker}" });`,
        ),
      );
      const [command, script] = tools(threadId);
      expect(script).toMatchObject({ tool: "codemode", status: "failed" });
      expect(String(script?.error)).toMatch(
        /Script error:\nScript timed out: Execution timed out after \d+ ms\n\nTool calls made before the failure \(they are not undone\): bash \(cancelled\)\n\nA script is stopped after 1 hour unless its first line asks for another limit, at most 4 hours: \/\/ @options: \{"timeout_ms": 7200000\}\./u,
      );
      expect(command).toMatchObject({
        type: "commandExecution",
        status: "interrupted",
        parentToolCallId: script?.id,
      });
      await waitFor("the command to be gone", () => !sleeping("33.01"));
      expect(machine.methods).toContain("commandKill");
      expect(existsSync(marker)).toBe(false);
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    },
    60_000,
  );

  it.skipIf(process.platform === "win32")(
    "E1: reads on two machines at the same time in one script both run, each as its own row naming its machine",
    async () => {
      const bee = connect("bee");
      const ant = connect("ant");
      await writeFile(join(directory, "bee.txt"), "from bee\n");
      await writeFile(join(directory, "ant.txt"), "from ant\n");
      const threadId = await run(
        scriptLine(
          [
            `const here = (machine) => ${JSON.stringify(directory)} + "/" + machine + ".here";`,
            `const meet = (machine, other) => tools.bash({ machine, command: "touch " + here(machine) + "; end=$((SECONDS + 15)); until [ -e " + here(other) + " ] || [ $SECONDS -ge $end ]; do sleep 0.05; done; [ -e " + here(other) + " ] && echo " + machine + " met " + other });`,
            `const [a, b, met] = await Promise.all([`,
            `  tools.read({ machine: "bee", path: ${JSON.stringify(join(directory, "bee.txt"))} }),`,
            `  tools.read({ machine: "ant", path: ${JSON.stringify(join(directory, "ant.txt"))} }),`,
            `  Promise.all([meet("bee", "ant"), meet("ant", "bee")]),`,
            `]);`,
            `return { a: a.content, b: b.content, met: met.map((ran) => ran.output) };`,
          ].join("\n"),
        ),
      );
      const closed = tools(threadId);
      const script = scriptRow(closed);
      expect(script).toMatchObject({ status: "completed" });
      const value = JSON.parse(
        String(script?.result).split("Output:\n")[1] ?? "{}",
      ) as { a: string; b: string; met: string[] };
      expect(value).toMatchObject({
        a: "from bee\n",
        b: "from ant\n",
        met: ["bee met ant\n", "ant met bee\n"],
      });
      const nested = closed.filter(
        (item) => item.parentToolCallId === script?.id,
      );
      expect(
        nested
          .map((item) => `${item.type} ${String(item.path ?? item.cwd)}`)
          .sort(),
      ).toEqual(
        [
          "commandExecution ant:~",
          "commandExecution bee:~",
          `fileRead ant:${join(directory, "ant.txt")}`,
          `fileRead bee:${join(directory, "bee.txt")}`,
        ]
          .map((line) => line.replace(/:~$/u, `:${process.env.HOME ?? "~"}`))
          .sort(),
      );
      expect(nested.every((item) => item.status === "completed")).toBe(true);
      expect(bee.methods).toContain("read");
      expect(ant.methods).toContain("read");
      expect(bee.methods).toContain("commandStart");
      expect(ant.methods).toContain("commandStart");
    },
    60_000,
  );

  it.skipIf(process.platform === "win32")(
    "E1: stopping the thread stops the script and kills the command it was running on a machine, and a script that spins without calling anything is stopped too",
    async () => {
      const machine = connect("bee");
      const marker = join(directory, "after.txt");
      const running = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(
          `await tools.bash({ machine: "bee", command: "echo begun; sleep ${nap("33.02")}; echo late > ${marker}" });\nawait tools.write({ machine: "bee", path: ${JSON.stringify(marker)}, content: "the script went on" });`,
        ),
      );
      await waitFor(
        "the command's first output",
        () =>
          storedRows(harness, running.id).some(
            (row) => row.type === "item/commandExecution/outputDelta",
          ),
        SLOW,
      );
      expect(sleeping("33.02")).toBe(true);
      await api(harness, "POST", `/threads/${running.id}/stop`);
      await waitForStatus(harness, running.id, "idle", SLOW);
      await waitFor("the command to be gone", () => !sleeping("33.02"));
      expect(machine.methods).toContain("commandKill");
      expect(machine.methods).not.toContain("write");
      expect(existsSync(marker)).toBe(false);
      expect(tools(running.id).map((item) => [item.type, item.status])).toEqual(
        [
          ["commandExecution", "interrupted"],
          ["toolCall", "interrupted"],
        ],
      );
      expect(completedTurns(harness, running.id)).toEqual(["interrupted"]);

      const spinning = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(`while (true) {}`),
      );
      await waitFor(
        "the script's row",
        () => scriptRow(startedItems(harness, spinning.id)),
        SLOW,
      );
      await new Promise((done) => setTimeout(done, 500));
      await api(harness, "POST", `/threads/${spinning.id}/stop`);
      await waitForStatus(harness, spinning.id, "idle", SLOW);
      expect(
        tools(spinning.id).map((item) => [item.type, item.status]),
      ).toEqual([["toolCall", "interrupted"]]);
      expect(completedTurns(harness, spinning.id)).toEqual(["interrupted"]);

      const after = await run(scriptLine(`return "still working";`));
      expect(String(scriptRow(tools(after))?.result)).toContain(
        "still working",
      );
    },
    90_000,
  );

  it.skipIf(process.platform === "win32")(
    "E1: the plugin's bundle carries the script engine and its worker: built, copied away from the repository and installed, it runs a script",
    async () => {
      const built = spawnSync("pnpm", ["run", "prepare:bundled"], {
        cwd: BB_HARNESS_PLUGIN_ROOT,
        encoding: "utf8",
      });
      expect(built.status, built.stderr).toBe(0);
      const bundle = join(directory, "bundle");
      await cp(join(BB_HARNESS_PLUGIN_ROOT, ".bundled-runtime"), bundle, {
        recursive: true,
      });
      expect(existsSync(join(bundle, "dist", "codemode-worker.js"))).toBe(true);
      expect(existsSync(join(bundle, "dist", "quickjs.wasm"))).toBe(true);
      expect(existsSync(join(bundle, "node_modules"))).toBe(false);
      const manifestPath = join(bundle, "package.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
        name: string;
      };
      manifest.name = "bb-plugin-harness-bundle-copy";
      await writeFile(manifestPath, JSON.stringify(manifest));

      await harness.pluginService.setEnabled(BB_HARNESS_PLUGIN_ID, false);
      const entry = await harness.pluginService.installPath(bundle);
      expect(entry.statusDetail ?? entry.status).toBe("running");
      expect(entry.rootDir).toBe(bundle);
      const threadId = await run(
        scriptLine(
          `const waited = await tools.wait({ seconds: 0 });\nreturn [waited, [1, 2, 3].map((n) => n * 2)];`,
        ),
      );
      const [wait, script] = tools(threadId);
      expect(wait).toMatchObject({ tool: "wait", status: "completed" });
      expect(script).toMatchObject({ tool: "codemode", status: "completed" });
      expect(String(script?.result)).toContain('["Waited 0 seconds.",[2,4,6]]');
    },
    120_000,
  );
});
