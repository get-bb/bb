import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listQueuedThreadMessages } from "@bb/db";
import { builtinPluginSource } from "../../src/services/plugins/builtin-registry.js";
import { requirePluginToolCallRegistry } from "../../src/services/plugins/plugin-tool-calls.js";
import { runPeriodicSweeps } from "../../src/services/system/periodic-sweeps.js";
import {
  startModelStandIn,
  type ModelStandIn,
} from "../helpers/model-stand-in.js";
import {
  FIXTURE_TOOLS,
  writeToolFixture,
} from "../helpers/plugin-tool-fixture.js";
import {
  completedItems,
  installBbHarness,
  lastAnswer,
  listen,
  scriptLine,
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  setToolMode,
  startedItems,
  toolItems,
  toolLine,
  type ItemRow,
  type ToolMode,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  send,
  storedRows,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import { acceptedAt, completedAt, requestOf } from "../helpers/steer.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const MODES: ToolMode[] = ["code-only", "both", "direct"];
const DUMP = process.env.BB_G_DUMP;
const RESTARTED =
  /was interrupted by a restart of bb\. It may or may not have taken effect, and it was not called again/u;
const KINDS = ["a clean stop", "a crash"] as const;
type RestartKind = (typeof KINDS)[number];

describe("bb harness: tools that other plugins register", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;
  let directory: string;
  let log: string;
  let logLines: string[];
  let standIn: ModelStandIn | undefined;

  beforeEach(async () => {
    setSeam({});
    logLines = [];
    directory = await mkdtemp(join(tmpdir(), "bb-plugin-tools-"));
    log = join(directory, "fixture.log");
    writeFileSync(log, "");
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      logSink: (line) => logLines.push(line),
    });
    stopListening = await listen(harness);
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    delete process.env.BB_HARNESS_STAND_IN;
    process.env.BB_HARNESS_ECHO = "1";
    await stopListening();
    await harness.cleanup();
    await standIn?.close();
    standIn = undefined;
    await rm(directory, { recursive: true, force: true });
  });

  async function installFixture(
    options: {
      description?: string;
      withExtraWhenTitled?: string;
      loadDelayMs?: number;
      configureReadsHost?: boolean;
    } = {},
  ): Promise<string> {
    const root = await writeToolFixture(directory, { log, ...options });
    const entry = await harness.pluginService.installPath(root);
    expect(entry.statusDetail ?? entry.status).toBe("running");
    return root;
  }

  function said(): string[] {
    return readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean);
  }

  function tools(threadId: string): ItemRow[] {
    return toolItems(completedItems(harness, threadId));
  }

  function expectJoinedTheTurn(threadId: string, text: string): void {
    const rows = storedRows(harness, threadId);
    const started = rows.filter((row) => row.type === "turn/started");
    expect(started).toHaveLength(1);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    const request = requestOf(rows, text);
    expect(request.data).toMatchObject({
      initiator: "system",
      systemMessageKind: "tool-result-delivered",
      target: { kind: "auto", expectedTurnId: started[0]?.turnId },
    });
    const accepted = acceptedAt(rows, request.data.requestId);
    expect(accepted).toHaveLength(1);
    expect(rows[accepted[0]!]?.turnId).toBe(started[0]?.turnId);
    expect(completedAt(rows, (item) => item.tool === "wait")).toBeLessThan(
      accepted[0]!,
    );
    expect(accepted[0]).toBeLessThan(
      rows.findIndex((row) => row.type === "turn/completed"),
    );
    expect(lastAnswer(harness, threadId)).toContain(text);
    expect(listQueuedThreadMessages(harness.db, threadId)).toEqual([]);
  }

  async function installBuiltin(name: string): Promise<void> {
    const entry = await harness.pluginService.install(
      builtinPluginSource(name),
      { kind: "root" },
    );
    expect(entry.statusDetail ?? "").toBe("");
    expect(entry.status).toBe("running");
  }

  async function stopServer(kind: RestartKind): Promise<void> {
    setSeam({ crashOnClose: kind === "a crash" });
    await stopListening();
    await harness.shutdown();
  }

  async function startServerAgain(): Promise<void> {
    setSeam({});
    const before = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: before.config.dataDir, db: before.db },
      logSink: (line) => logLines.push(line),
    });
    stopListening = await listen(harness);
    await harness.pluginService.reload();
  }

  interface Interaction {
    id: string;
    status: string;
    payload: Record<string, unknown>;
  }

  function interactions(threadId: string): Promise<Interaction[]> {
    return api<Interaction[]>(
      harness,
      "GET",
      `/threads/${threadId}/interactions`,
    );
  }

  async function shownQuestion(threadId: string): Promise<Interaction> {
    return waitFor(
      "the question to show",
      async () => (await interactions(threadId))[0],
      SLOW,
    );
  }

  function answer(
    threadId: string,
    interactionId: string,
    value: unknown,
  ): Promise<unknown> {
    return api(
      harness,
      "POST",
      `/threads/${threadId}/interactions/${interactionId}/respond`,
      { value },
    );
  }

  function turns(threadId: string, count: number): Promise<unknown> {
    return waitFor(
      `turn ${count} to end`,
      () => completedTurns(harness, threadId).length >= count,
      SLOW,
    );
  }

  function dump(name: string, value: unknown): void {
    if (DUMP !== undefined) {
      writeFileSync(join(DUMP, `${name}.json`), JSON.stringify(value, null, 2));
    }
  }

  function warned(text: string): string[] {
    return logLines.filter((entry) => entry.includes(text));
  }

  function told(at: number): {
    prompt: string;
    tools: { name: string; description: string; input_schema: unknown }[];
  } {
    const body = standIn?.requests[at]?.body as
      | {
          system?: { text: string }[];
          tools?: {
            name: string;
            description: string;
            input_schema: unknown;
          }[];
        }
      | undefined;
    return {
      prompt: (body?.system ?? []).map((block) => block.text).join("\n"),
      tools: body?.tools ?? [],
    };
  }

  function line(mode: ToolMode, name: string, input: object): string {
    return mode === "code-only"
      ? scriptLine(
          `return await tools[${JSON.stringify(name)}](${JSON.stringify(input)});`,
        )
      : toolLine(name, input as Record<string, unknown>);
  }

  async function signInToStandIn(): Promise<ModelStandIn> {
    delete process.env.BB_HARNESS_ECHO;
    standIn = await startModelStandIn();
    process.env.BB_HARNESS_STAND_IN = standIn.url;
    await harness.pluginService.reload();
    const key = "standin-key-for-plugin-tools";
    standIn.validKeys.add(key);
    const response = await harness.app.request(
      `/api/v1/plugins/${BB_HARNESS_PLUGIN_ID}/rpc/signIns.setKey`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "stand-in", key }),
      },
    );
    expect(response.ok).toBe(true);
    return standIn;
  }

  for (const mode of MODES) {
    it(`G1 (${mode}): a plugin's tool is called through bb and its result comes back to the model`, async () => {
      await installFixture();
      await installBbHarness(harness, mode);
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        line(mode, FIXTURE_TOOLS.note, { text: "milk", times: 2 }),
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expect(said().filter((entry) => entry.startsWith("note "))).toEqual([
        `note ${thread.id} milk`,
      ]);
      expect(lastAnswer(harness, thread.id)).toContain(
        "noted: milk\nnoted: milk",
      );
      const row = tools(thread.id).find(
        (item) => item.tool === FIXTURE_TOOLS.note,
      );
      expect(row).toMatchObject({
        status: "completed",
        result: "noted: milk\nnoted: milk",
        presentation: {
          label: { pending: "Taking a note", completed: "Took a note" },
          icon: { glyph: "Bookmark" },
        },
      });
      expect(row?.parentToolCallId === undefined).toBe(mode !== "code-only");
    }, 90_000);

    it(`G1 (${mode}): a plugin's tool that fails tells the model so, and a script can catch it`, async () => {
      await installFixture();
      await installBbHarness(harness, mode);
      const prompt =
        mode === "code-only"
          ? scriptLine(
              `try { await tools.${FIXTURE_TOOLS.fail}({}); return "no error"; } catch (error) { return "caught: " + error.message; }`,
            )
          : toolLine(FIXTURE_TOOLS.fail, {});
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        prompt,
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`g1-fail-${mode}`, completedItems(harness, thread.id));
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expect(said()).toContain("fail");
      const failure = `Tool "${FIXTURE_TOOLS.fail}" failed: the fixture said no`;
      expect(lastAnswer(harness, thread.id)).toContain(
        mode === "code-only" ? `caught: ${failure}` : failure,
      );
      expect(
        tools(thread.id).find((item) => item.tool === FIXTURE_TOOLS.fail),
      ).toMatchObject({ status: "failed", error: failure });
    }, 90_000);
  }

  it("G1: a script calls a plugin's tool whose name is no JavaScript identifier, and a plugin tool and one of the agent's own together", async () => {
    await installFixture();
    await installBbHarness(harness, "code-only");
    const code = [
      `const byIdentifier = await tools.fixture_dashed({ word: "one" });`,
      `const byName = await tools["${FIXTURE_TOOLS.dashed}"]({ word: "two" });`,
      `const [note, waited] = await Promise.all([tools.${FIXTURE_TOOLS.note}({ text: "together" }), tools.wait({ seconds: 1 })]);`,
      `return { byIdentifier, byName, note, waited };`,
    ].join("\n");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      scriptLine(code),
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    const answer = lastAnswer(harness, thread.id);
    expect(answer).toContain('"byIdentifier":"dashed: one"');
    expect(answer).toContain('"byName":"dashed: two"');
    expect(answer).toContain('"note":"noted: together"');
    expect(answer).toContain('"waited":"Waited 1 seconds."');
    expect(said()).toEqual(
      expect.arrayContaining([
        "dashed one",
        "dashed two",
        `note ${thread.id} together`,
      ]),
    );
    expect(tools(thread.id).map((item) => item.tool)).toEqual(
      expect.arrayContaining([
        FIXTURE_TOOLS.dashed,
        FIXTURE_TOOLS.note,
        "wait",
        "codemode",
      ]),
    );
  }, 90_000);

  it("G1: a plugin tool named like one of the agent's own is left out, the agent's own runs, and the reason is reported once", async () => {
    await installFixture();
    await installBbHarness(harness, "direct");
    const model = await signInToStandIn();
    await setToolMode(harness, "direct");
    const first = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine("bash", { machine: "nowhere", command: "true" }),
      { model: "stand-in/standin-small", title: "Turns only" },
    );
    await waitForStatus(harness, first.id, "idle", SLOW);
    await send(harness, first.id, "a second turn");
    await waitFor(
      "the second turn to end",
      () => completedTurns(harness, first.id).length === 2,
      SLOW,
    );
    const second = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "another thread",
      { model: "stand-in/standin-small", title: "Turns only" },
    );
    await waitForStatus(harness, second.id, "idle", SLOW);
    expect(model.requests.length).toBeGreaterThanOrEqual(4);
    for (const name of ["bash", "save_attachment"]) {
      for (let at = 0; at < model.requests.length; at += 1) {
        const offered = told(at).tools.filter((tool) => tool.name === name);
        expect(offered).toHaveLength(1);
        expect(offered[0]?.description).not.toContain("takes the name");
      }
      expect(
        warned(`a plugin's tool named "${name}" is not offered to bb harness`),
      ).toHaveLength(1);
    }
    expect(said()).not.toContain("the colliding tool ran");
    expect(
      tools(first.id).some((item) => item.type === "commandExecution"),
    ).toBe(true);
  }, 120_000);

  it("G1, G2: what the model is told about a plugin's tool in each mode, with what bb sends as instructions after the agent's own text", async () => {
    await installFixture();
    writeFileSync(
      join(harness.config.dataDir, "AGENTS.md"),
      "Always answer in the fixture's house style.\n",
    );
    await installBbHarness(harness, "code-only");
    await signInToStandIn();
    const seen: Record<string, ReturnType<typeof told>> = {};
    for (const mode of MODES) {
      await setToolMode(harness, mode);
      const before = standIn?.requests.length ?? 0;
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        `hello in ${mode}`,
        { model: "stand-in/standin-small", title: "Turns only" },
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
      seen[mode] = told(before);
    }
    dump("told", seen);
    const noteSchema = {
      type: "object",
      properties: {
        text: { type: "string", description: "What to note." },
        times: {
          type: "integer",
          minimum: 1,
          description: "How often to say it back.",
        },
      },
      required: ["text"],
      additionalProperties: false,
    };
    for (const mode of ["direct", "both"] as const) {
      const offered = seen[mode]?.tools.find(
        (tool) => tool.name === FIXTURE_TOOLS.note,
      );
      expect(offered, mode).toMatchObject({
        description: "Keep a note in the fixture's notebook and say it back.",
        input_schema: noteSchema,
      });
      expect(seen[mode]?.tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          FIXTURE_TOOLS.fail,
          FIXTURE_TOOLS.dashed,
          FIXTURE_TOOLS.slow,
          FIXTURE_TOOLS.ask,
        ]),
      );
    }
    expect(seen["code-only"]?.tools.map((tool) => tool.name)).toEqual([
      "codemode",
    ]);
    const pluginsLine =
      "- plugins: Tools that bb's plugins add. They run inside the bb server, not on a machine, and take no `machine`.";
    const codeOnly = seen["code-only"]?.prompt ?? "";
    expect(codeOnly).toContain(pluginsLine);
    expect(codeOnly).toContain("### `fixture_note`");
    expect(codeOnly).toContain(
      "Keep a note in the fixture's notebook and say it back.",
    );
    expect(codeOnly).toMatch(/text: string/u);
    expect(codeOnly).toMatch(/times\?: number/u);
    expect(codeOnly).toContain("What to note.");
    expect(codeOnly).toContain("### `fixture_dashed` (`fixture-dashed`)");
    // In both modes the plugin's tools are offered to the model directly, so the
    // `codemode` section names their namespace but does not repeat their declarations.
    const both = seen.both?.prompt ?? "";
    expect(both).toContain(pluginsLine);
    expect(both).not.toContain("### `fixture_note`");
    expect(seen.direct?.prompt).not.toContain("<codemode>");
    for (const mode of MODES) {
      const prompt = seen[mode]?.prompt ?? "";
      const own = prompt.indexOf("Work the way a careful engineer would");
      const toolText = prompt.indexOf(
        `The following instructions come from the BB plugin "tool-fixture" for its tool "${FIXTURE_TOOLS.note}":\n\nUse fixture_note for anything worth keeping.`,
      );
      const contributed = prompt.indexOf("The tool fixture is installed.");
      const configured = prompt.indexOf(
        "This thread runs with no environment.",
      );
      const dataDir = prompt.indexOf(
        "Always answer in the fixture's house style.",
      );
      expect(own, mode).toBeGreaterThan(0);
      expect(prompt, mode).toContain(
        "Some of your tools are added by bb's plugins",
      );
      expect(toolText, mode).toBeGreaterThan(own);
      expect(contributed, mode).toBeGreaterThan(toolText);
      expect(configured, mode).toBeGreaterThan(contributed);
      expect(dataDir, mode).toBeGreaterThan(configured);
    }
  }, 120_000);

  it("G1: a list that changes reaches a thread that is already open at its next turn, with no restart", async () => {
    await installBbHarness(harness, "direct");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine(FIXTURE_TOOLS.note, { text: "too early" }),
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(lastAnswer(harness, thread.id)).toContain(
      `Tool ${FIXTURE_TOOLS.note} is not available`,
    );
    expect(said()).toEqual([]);

    const root = await installFixture();
    await send(
      harness,
      thread.id,
      toolLine(FIXTURE_TOOLS.note, { text: "now it is there" }),
    );
    await waitFor(
      "the second turn to end",
      () => completedTurns(harness, thread.id).length === 2,
      SLOW,
    );
    expect(lastAnswer(harness, thread.id)).toContain("noted: now it is there");

    const entry = await harness.pluginService.installPath(root);
    await harness.pluginService.setEnabled(entry.id, false);
    await send(
      harness,
      thread.id,
      toolLine(FIXTURE_TOOLS.note, { text: "after it was disabled" }),
    );
    await waitFor(
      "the third turn to end",
      () => completedTurns(harness, thread.id).length === 3,
      SLOW,
    );
    expect(lastAnswer(harness, thread.id)).toContain(
      `Tool ${FIXTURE_TOOLS.note} is not available`,
    );
    expect(said().filter((entry) => entry.startsWith("note "))).toEqual([
      `note ${thread.id} now it is there`,
    ]);
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
  }, 120_000);

  it("G1: the plugins' configure selection is honoured for a thread with no environment, so two threads on the one harness get different lists", async () => {
    await installFixture({ withExtraWhenTitled: "the chosen one" });
    await installBbHarness(harness, "direct");
    const chosen = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine(FIXTURE_TOOLS.extra, {}),
      { title: "the chosen one" },
    );
    const other = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine(FIXTURE_TOOLS.extra, {}),
      { title: "another one" },
    );
    await waitForStatus(harness, chosen.id, "idle", SLOW);
    await waitForStatus(harness, other.id, "idle", SLOW);
    expect(lastAnswer(harness, chosen.id)).toContain("extra ran");
    expect(lastAnswer(harness, other.id)).toContain(
      `Tool ${FIXTURE_TOOLS.extra} is not available`,
    );
    expect(said().filter((entry) => entry === "extra")).toHaveLength(1);
    const contexts = said()
      .filter((entry) => entry.startsWith("configure "))
      .map(
        (entry) =>
          JSON.parse(entry.slice("configure ".length)) as Record<
            string,
            unknown
          >,
      );
    expect(contexts.map((context) => context.thread).sort()).toEqual(
      [chosen.id, other.id].sort(),
    );
    for (const context of contexts) {
      expect(context).toMatchObject({
        environment: null,
        host: null,
        provider: {
          id: BB_HARNESS_PROVIDER_ID,
          capabilities: { supportsNativeUserQuestion: false },
        },
      });
    }
  }, 120_000);

  it("G1: a plugin whose configure reads the host without a check contributes nothing to a thread with no host, and the thread still works", async () => {
    await installFixture({ configureReadsHost: true });
    await installBbHarness(harness, "direct");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      [
        toolLine(FIXTURE_TOOLS.note, { text: "not offered" }),
        toolLine("wait", { seconds: 1 }),
      ].join("\n"),
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    expect(said().filter((entry) => !entry.startsWith("configure "))).toEqual(
      [],
    );
    dump("g1-configure-reads-host", {
      rows: completedItems(harness, thread.id),
      logLines,
    });
    expect(
      tools(thread.id).find((item) => item.tool === FIXTURE_TOOLS.note),
    ).toMatchObject({
      status: "failed",
      error: `Tool ${FIXTURE_TOOLS.note} is not available`,
    });
    expect(tools(thread.id).find((item) => item.tool === "wait")).toMatchObject(
      { status: "completed" },
    );
    expect(warned("agent configure").length).toBeGreaterThan(0);
  }, 90_000);

  it("G1: the real ask-user-question and workflows plugins load beside bb harness and their tools are offered, as their configure selects them", async () => {
    await installBuiltin("ask-user-question");
    await installBuiltin("workflows");
    await installBbHarness(harness, "both");
    await signInToStandIn();
    await setToolMode(harness, "both");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "hello with the real plugins",
      { model: "stand-in/standin-small", title: "Turns only" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const seen = told(0);
    dump("told-real", seen);
    const names = seen.tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(["AskUserQuestion", "bb_workflow_run"]),
    );
    expect(names).not.toContain("bb_workflow_result");
    expect(
      seen.tools.find((tool) => tool.name === "AskUserQuestion")?.description,
    ).toContain("genuinely the user's to make");
    // Offered directly, so the `codemode` section names their namespace only.
    expect(seen.prompt).toContain("- plugins: Tools that bb's plugins add.");
    expect(seen.prompt).not.toContain("### `AskUserQuestion`");
  }, 120_000);

  for (const kind of KINDS) {
    it(`G3: ${kind} while a plugin's tool is being called directly: the call is not made again and ends as failed, saying a restart interrupted it`, async () => {
      await installFixture();
      await installBbHarness(harness, "direct");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        toolLine(FIXTURE_TOOLS.slow, { ms: 600_000, tag: "direct" }),
      );
      await waitFor(
        "the slow tool to start",
        () => said().includes("slow-started direct"),
        SLOW,
      );
      await stopServer(kind);
      await startServerAgain();
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`g3-direct-${kind.replaceAll(" ", "-")}`, {
        rows: completedItems(harness, thread.id),
        said: said(),
      });
      expect(
        said().filter((entry) => entry.startsWith("slow-started")),
      ).toEqual(["slow-started direct"]);
      expect(said()).not.toContain("slow-finished direct");
      const row = tools(thread.id).find(
        (item) => item.tool === FIXTURE_TOOLS.slow,
      );
      expect(row).toMatchObject({ status: "failed" });
      expect(String(row?.error)).toMatch(RESTARTED);
      expect(lastAnswer(harness, thread.id)).toMatch(RESTARTED);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    }, 120_000);

    it(`G3: ${kind} while a script waits for a plugin's tool: the call it had finished keeps its result, the one in flight is not made again, and the script is told`, async () => {
      await installFixture();
      await installBbHarness(harness, "code-only");
      const code = [
        `const first = await tools.${FIXTURE_TOOLS.note}({ text: "before the restart" });`,
        `let second;`,
        `try { second = await tools.${FIXTURE_TOOLS.slow}({ ms: 600000, tag: "script" }); } catch (error) { second = "caught: " + error.message; }`,
        `const third = await tools.${FIXTURE_TOOLS.note}({ text: "after the restart" });`,
        `return { first, second, third };`,
      ].join("\n");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        scriptLine(code),
      );
      await waitFor(
        "the slow tool to start",
        () => said().includes("slow-started script"),
        SLOW,
      );
      await stopServer(kind);
      await startServerAgain();
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`g3-script-${kind.replaceAll(" ", "-")}`, {
        rows: completedItems(harness, thread.id),
        said: said(),
      });
      expect(
        said().filter(
          (entry) =>
            !entry.startsWith("configure ") &&
            !entry.startsWith("slow-aborted "),
        ),
      ).toEqual([
        `note ${thread.id} before the restart`,
        "slow-started script",
        `note ${thread.id} after the restart`,
      ]);
      const answerText = lastAnswer(harness, thread.id);
      expect(answerText).toContain('"first":"noted: before the restart"');
      expect(answerText).toContain('"third":"noted: after the restart"');
      expect(answerText).toMatch(RESTARTED);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      const rows = tools(thread.id);
      expect(
        rows.filter((item) => item.tool === FIXTURE_TOOLS.note),
      ).toHaveLength(2);
      expect(
        rows.find((item) => item.tool === FIXTURE_TOOLS.slow),
      ).toMatchObject({ status: "failed" });
    }, 120_000);
  }

  it("G3: a turn cut off by a restart is taken up again only when every plugin has loaded, so a tool of a plugin that loads later is there", async () => {
    await installFixture({ loadDelayMs: 2500 });
    await installBbHarness(harness, "code-only");
    const code = [
      `let second;`,
      `try { second = await tools.${FIXTURE_TOOLS.slow}({ ms: 600000, tag: "late" }); } catch (error) { second = "caught: " + error.message; }`,
      `const third = await tools.${FIXTURE_TOOLS.note}({ text: "from a plugin that loads late" });`,
      `return { second, third };`,
    ].join("\n");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      scriptLine(code),
    );
    await waitFor(
      "the slow tool to start",
      () => said().includes("slow-started late"),
      SLOW,
    );
    await stopServer("a crash");
    await startServerAgain();
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const reply = lastAnswer(harness, thread.id);
    expect(reply).not.toContain("Unsupported tool");
    expect(reply).toContain('"third":"noted: from a plugin that loads late"');
    expect(reply).toMatch(RESTARTED);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
  }, 120_000);

  for (const mode of ["direct", "code-only"] as const) {
    it(`G3 (${mode}): stopping the thread aborts a plugin's tool call in flight`, async () => {
      await installFixture();
      await installBbHarness(harness, mode);
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        line(mode, FIXTURE_TOOLS.slow, { ms: 600_000, tag: "stop" }),
      );
      await waitFor(
        "the slow tool to start",
        () => said().includes("slow-started stop"),
        SLOW,
      );
      await api(harness, "POST", `/threads/${thread.id}/stop`, {});
      await waitForStatus(harness, thread.id, "idle", SLOW);
      await waitFor(
        "the plugin to see the abort",
        () => said().some((entry) => entry.startsWith("slow-aborted stop")),
        SLOW,
      );
      expect(said()).not.toContain("slow-finished stop");
      expect(completedTurns(harness, thread.id)).toEqual(["interrupted"]);
    }, 90_000);
  }

  it("G3: a plugin's tool call a script leaves running is aborted when the script ends, while the turn goes on", async () => {
    await installFixture();
    await installBbHarness(harness, "code-only");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      [
        scriptLine(
          `tools.${FIXTURE_TOOLS.slow}({ ms: 600000, tag: "left" }); await tools.${FIXTURE_TOOLS.note}({ text: "going" }); return "left it running";`,
        ),
        scriptLine(`await tools.wait({ seconds: 5 }); return "waited";`),
      ].join("\n"),
    );
    await waitFor(
      "the plugin to see the abort",
      () => said().some((entry) => entry.startsWith("slow-aborted left")),
      SLOW,
    );
    expect(completedTurns(harness, thread.id)).toEqual([]);
    expect(
      startedItems(harness, thread.id).filter(
        (item) => item.tool === "codemode",
      ).length,
    ).toBeLessThanOrEqual(2);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(said()).not.toContain("slow-finished left");
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    expect(lastAnswer(harness, thread.id)).toContain("waited");
  }, 90_000);

  for (const mode of ["direct", "code-only"] as const) {
    it(`G3 (${mode}): a tool that opens a form detaches: the question shows, the agent is told to wait, and the answer starts a new turn that reaches the model`, async () => {
      await installFixture();
      await installBbHarness(harness, mode);
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        line(mode, FIXTURE_TOOLS.ask, { question: "Tea or coffee?" }),
      );
      const question = await shownQuestion(thread.id);
      dump(`g3-ask-${mode}-question`, question);
      await turns(thread.id, 1);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      expect(lastAnswer(harness, thread.id)).toContain(
        "The request is shown to the user. A successful result will arrive separately.",
      );
      expect(said().filter((entry) => entry.startsWith("ask-ended"))).toEqual(
        [],
      );
      await answer(thread.id, question.id, { drink: "tea" });
      await turns(thread.id, 2);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`g3-ask-${mode}`, {
        rows: storedRows(harness, thread.id).map((row) => [row.type, row.data]),
        said: said(),
      });
      expect(lastAnswer(harness, thread.id)).toContain(
        `Your earlier ${FIXTURE_TOOLS.ask} tool call has finished. Its result:`,
      );
      expect(lastAnswer(harness, thread.id)).toContain(
        'the person answered: {\\"drink\\":\\"tea\\"}'.replaceAll("\\", ""),
      );
      expect(completedTurns(harness, thread.id)).toEqual([
        "completed",
        "completed",
      ]);
      expect(await interactions(thread.id)).toEqual([]);
    }, 90_000);
  }

  it("G3: an answer given while the turn is still running joins that turn as a steer", async () => {
    await installFixture();
    await installBbHarness(harness, "direct");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      [
        toolLine(FIXTURE_TOOLS.ask, { question: "Now or later?" }),
        toolLine("wait", { seconds: 4 }),
      ].join("\n"),
    );
    const question = await shownQuestion(thread.id);
    await waitFor(
      "the turn to go on to the next tool",
      () =>
        startedItems(harness, thread.id).some((item) => item.tool === "wait"),
      SLOW,
    );
    expect(completedTurns(harness, thread.id)).toEqual([]);
    await answer(thread.id, question.id, { when: "now" });
    await waitFor(
      "the plugin to get the answer",
      () => said().some((entry) => entry.startsWith("ask-ended")),
      SLOW,
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expectJoinedTheTurn(
      thread.id,
      `Your earlier ${FIXTURE_TOOLS.ask} tool call has finished. Its result:`,
    );
    expect(lastAnswer(harness, thread.id)).toContain('"when":"now"');
  }, 90_000);

  it("G3: the plugin is disposed while its tool is being called: the agent is told the call failed", async () => {
    const root = await installFixture();
    await installBbHarness(harness, "direct");
    const entry = await harness.pluginService.installPath(root);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine(FIXTURE_TOOLS.slow, { ms: 600_000, tag: "disposed" }),
    );
    await waitFor(
      "the slow tool to start",
      () => said().includes("slow-started disposed"),
      SLOW,
    );
    await harness.pluginService.setEnabled(entry.id, false);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const row = tools(thread.id).find(
      (item) => item.tool === FIXTURE_TOOLS.slow,
    );
    expect(row).toMatchObject({ status: "failed" });
    expect(String(row?.error)).toContain(
      `the "${entry.id}" plugin stopped before the call finished`,
    );
    expect(lastAnswer(harness, thread.id)).toContain(
      "plugin stopped before the call finished",
    );
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
  }, 90_000);

  it("G3: the plugin is disposed while its form is open: the agent is told in a new turn that the call failed", async () => {
    const root = await installFixture();
    await installBbHarness(harness, "direct");
    const entry = await harness.pluginService.installPath(root);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine(FIXTURE_TOOLS.ask, { question: "Still there?" }),
    );
    await shownQuestion(thread.id);
    await turns(thread.id, 1);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    await harness.pluginService.reload(entry.id);
    await turns(thread.id, 2);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(lastAnswer(harness, thread.id)).toContain(
      `Your earlier ${FIXTURE_TOOLS.ask} tool call failed:`,
    );
    expect(lastAnswer(harness, thread.id)).toContain(
      `the "${entry.id}" plugin stopped before the call finished`,
    );
    expect(await interactions(thread.id)).toEqual([]);
  }, 90_000);

  const ASKED = {
    questions: [
      {
        question: "Which drink should the fixture order?",
        header: "Drink",
        options: [
          { label: "Tea", description: "A pot of tea." },
          { label: "Coffee", description: "A pot of coffee." },
        ],
        multiSelect: false,
      },
    ],
  };

  interface AskedPayload {
    questions: {
      id: string;
      prompt: string;
      options: { value: string; label: string }[];
    }[];
  }

  async function answerTea(threadId: string): Promise<Interaction> {
    const question = await shownQuestion(threadId);
    const payload = question.payload as unknown as { data: AskedPayload };
    const asked = payload.data.questions[0];
    const tea = asked?.options.find((option) => option.label === "Tea");
    expect(asked?.prompt).toBe("Which drink should the fixture order?");
    await answer(threadId, question.id, {
      answers: { [asked?.id ?? ""]: { selected: [tea?.value ?? ""] } },
    });
    return question;
  }

  const ANSWERED = String.raw`\"answers\":{\"Which drink should the fixture order?\":\"Tea\"}`;

  for (const mode of ["direct", "code-only"] as const) {
    it(`G3 (${mode}): the real ask-user-question plugin: the question shows, the turn ends on the waiting notice, and the answer reaches the model in a new turn`, async () => {
      await installBuiltin("ask-user-question");
      await installBbHarness(harness, mode);
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        line(mode, "AskUserQuestion", ASKED),
      );
      const question = await shownQuestion(thread.id);
      dump(`g3-real-ask-${mode}-question`, question);
      await turns(thread.id, 1);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      expect(lastAnswer(harness, thread.id)).toContain(
        "The request is shown to the user. A successful result will arrive separately.",
      );
      await answerTea(thread.id);
      await turns(thread.id, 2);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`g3-real-ask-${mode}`, {
        rows: storedRows(harness, thread.id).map((row) => [row.type, row.data]),
      });
      const reply = lastAnswer(harness, thread.id);
      expect(reply).toContain(
        "Your earlier AskUserQuestion tool call has finished. Its result:",
      );
      expect(reply.replaceAll("\\", "")).toContain(
        ANSWERED.replaceAll("\\", ""),
      );
      expect(completedTurns(harness, thread.id)).toEqual([
        "completed",
        "completed",
      ]);
      const row = tools(thread.id).find(
        (item) => item.tool === "AskUserQuestion",
      );
      expect(row).toMatchObject({
        status: "completed",
        presentation: {
          label: {
            pending: "Asking a question",
            completed: "Asked a question",
          },
          icon: { glyph: "MessageQuestion" },
        },
      });
      expect(
        row?.parentToolCallId === undefined || row.parentToolCallId === null,
      ).toBe(mode === "direct");
    }, 90_000);
  }

  for (const mode of ["direct", "both", "code-only"] as const) {
    it(`G3 (${mode}): the real ask-user-question plugin answered while the turn is still running: the answer joins that turn as a steer`, async () => {
      await installBuiltin("ask-user-question");
      await installBbHarness(harness, mode);
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        mode === "code-only"
          ? scriptLine(
              `await tools.AskUserQuestion(${JSON.stringify(ASKED)});\nawait tools.wait({ seconds: 4 });\nreturn "the script went on";`,
            )
          : [
              toolLine("AskUserQuestion", ASKED),
              toolLine("wait", { seconds: 4 }),
            ].join("\n"),
      );
      await shownQuestion(thread.id);
      await waitFor(
        "the turn to go on to the next tool",
        () =>
          startedItems(harness, thread.id).some((item) => item.tool === "wait"),
        SLOW,
      );
      await answerTea(thread.id);
      expect(completedTurns(harness, thread.id)).toEqual([]);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`j1-real-ask-steer-${mode}`, {
        rows: storedRows(harness, thread.id).map((row) => [row.type, row.data]),
      });
      expectJoinedTheTurn(
        thread.id,
        "Your earlier AskUserQuestion tool call has finished. Its result:",
      );
      expect(lastAnswer(harness, thread.id).replaceAll("\\", "")).toContain(
        ANSWERED.replaceAll("\\", ""),
      );
      expect(await interactions(thread.id)).toEqual([]);
    }, 90_000);
  }

  it("G1: the real ask-user-question plugin's tool called with arguments its schema refuses never reaches the plugin, and the model is told why", async () => {
    await installBuiltin("ask-user-question");
    await installBbHarness(harness, "direct");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      toolLine("AskUserQuestion", { questions: "not a list" }),
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    dump("g1-real-ask-invalid", completedItems(harness, thread.id));
    expect(await interactions(thread.id)).toEqual([]);
    expect(
      tools(thread.id).find((item) => item.tool === "AskUserQuestion"),
    ).toMatchObject({ status: "failed" });
    expect(lastAnswer(harness, thread.id)).toMatch(/questions/u);
  }, 90_000);

  for (const kind of KINDS) {
    it(`G3: ${kind} while the real ask-user-question form is open: the question closes, and the agent is told in a turn that starts by itself at the first sweep after the restart`, async () => {
      await installBuiltin("ask-user-question");
      await installBbHarness(harness, "direct");
      const thread = await createServerPlacedThread(
        harness,
        BB_HARNESS_PROVIDER_ID,
        toolLine("AskUserQuestion", ASKED),
      );
      await shownQuestion(thread.id);
      await turns(thread.id, 1);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      const registry = requirePluginToolCallRegistry();
      registry.deferDeliveriesToRestart();
      await stopServer(kind);
      await registry.settleDeliveries();
      await startServerAgain();
      expect(await interactions(thread.id)).toEqual([]);
      await runPeriodicSweeps({
        ...harness.deps,
        pluginSchedules: harness.pluginService,
        plugins: harness.pluginService,
      });
      await turns(thread.id, 2);
      await waitForStatus(harness, thread.id, "idle", SLOW);
      dump(`j1-real-ask-restart-${kind.replaceAll(" ", "-")}`, {
        rows: storedRows(harness, thread.id).map((row) => [row.type, row.data]),
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toEqual([]);
      expect(completedTurns(harness, thread.id)).toEqual([
        "completed",
        "completed",
      ]);
      const told = lastAnswer(harness, thread.id);
      expect(told).toContain("Your earlier AskUserQuestion tool call failed:");
      expect(told).toContain(
        "(it was reloaded, updated or disabled, or bb restarted)",
      );
      expect(
        requestOf(
          storedRows(harness, thread.id),
          "Your earlier AskUserQuestion tool call failed:",
        ).data,
      ).toMatchObject({
        initiator: "system",
        systemMessageKind: "tool-result-delivered",
        target: { kind: "new-turn" },
      });
    }, 120_000);
  }
});
