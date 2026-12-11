import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import {
  createCodeMode,
  createScriptLedger,
  savedOutputAdvice,
  SCRIPT_PRESENTER,
  SCRIPT_TOOL_NAME,
  type CodeModeParts,
} from "./code-mode.js";
import { createEchoModels } from "./echo-model.js";
import { createServerHarness } from "./harness.js";
import { createStopLedger } from "./machine-tools.js";
import { createNestedCalls } from "./nested-calls.js";
import {
  createScriptOutputs,
  noScriptOutputText,
  savedOutputIdOf,
  SCRIPT_OUTPUT_TOOL_NAME,
  scriptOutputId,
  type ScriptOutputs,
} from "./script-outputs.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

const CONV_1 = 1 as ConversationId;
const CONV_2 = 2 as ConversationId;

describe("script outputs storage and paging", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-pi-script-outputs-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("saves cut text under an opaque id and pages across multibyte UTF-8 boundaries", async () => {
    const outputs = createScriptOutputs({ directory });
    const env = outputs.envFor(CONV_1, 42 as TaskId);
    const created = await env.createTempDir("pi-codemode-", BACKGROUND_CONTEXT);
    expect(created).toEqual({ ok: true, value: "o_42" });

    const body = "alpha-🚀-beta-🚀-gamma";
    const written = await env.writeFile(
      "o_42/output.txt",
      body,
      BACKGROUND_CONTEXT,
    );
    expect(written).toEqual({ ok: true, value: undefined });

    const chunks: string[] = [];
    let offset = 0;
    for (;;) {
      const page = await outputs.read(CONV_1, "o_42", { offset, maxBytes: 8 });
      expect(page).toBeDefined();
      chunks.push(page!.output);
      expect(page!.matchedLines).toBeNull();
      expect(page!.nextOffset).toBeGreaterThan(offset);
      offset = page!.nextOffset;
      if (!page!.more) {
        break;
      }
    }
    expect(chunks.join("")).toBe(body);

    expect(
      await outputs.read(CONV_2, "o_42", { offset: 0, maxBytes: 1024 }),
    ).toBeUndefined();
    expect(
      await outputs.read(CONV_1, "../o_42", { offset: 0, maxBytes: 1024 }),
    ).toBeUndefined();
  });

  it("searches saved output with grep, line numbers, case sensitivity, and byte paging", async () => {
    const outputs = createScriptOutputs({ directory });
    const env = outputs.envFor(CONV_1, 7 as TaskId);
    await env.writeFile(
      "o_7/output.txt",
      [
        "first line",
        "ERROR: disk full",
        "middle",
        "error: timeout",
        "done",
      ].join("\n") + "\n",
      BACKGROUND_CONTEXT,
    );

    const sensitive = await outputs.read(CONV_1, "o_7", {
      offset: 0,
      maxBytes: 1024,
      grep: "ERROR",
    });
    expect(sensitive).toEqual({
      id: "o_7",
      output: "2: ERROR: disk full",
      offset: 0,
      nextOffset: Buffer.byteLength("2: ERROR: disk full"),
      totalBytes: Buffer.byteLength("2: ERROR: disk full"),
      more: false,
      matchedLines: 1,
    });

    const insensitive = await outputs.read(CONV_1, "o_7", {
      offset: 0,
      maxBytes: 10,
      grep: "error",
      ignoreCase: true,
    });
    expect(insensitive?.matchedLines).toBe(2);
    expect(insensitive?.more).toBe(true);
    const second = await outputs.read(CONV_1, "o_7", {
      offset: insensitive!.nextOffset,
      maxBytes: 1024,
      grep: "error",
      ignoreCase: true,
    });
    expect((insensitive?.output ?? "") + (second?.output ?? "")).toBe(
      "2: ERROR: disk full\n4: error: timeout",
    );
    expect(second?.more).toBe(false);

    const none = await outputs.read(CONV_1, "o_7", {
      offset: 0,
      maxBytes: 1024,
      grep: "nothing-here",
    });
    expect(none).toMatchObject({ matchedLines: 0, output: "", more: false });

    await expect(
      outputs.read(CONV_1, "o_7", { offset: 0, maxBytes: 1024, grep: "" }),
    ).rejects.toThrow("grep must not be empty");
    await expect(
      outputs.read(CONV_1, "o_7", { offset: 0, maxBytes: 1024, grep: "[" }),
    ).rejects.toThrow("Invalid grep pattern");
  });

  it("caps saved size, rejects non-output files, and prunes past the retention limit", async () => {
    const outputs = createScriptOutputs({
      directory,
      maxBytes: 10,
      maxKept: 2,
    });
    const env1 = outputs.envFor(CONV_1, 1 as TaskId);
    const imageWrite = await env1.writeFile(
      "o_1/image-1.png",
      new Uint8Array([1, 2, 3]),
      BACKGROUND_CONTEXT,
    );
    expect(imageWrite.ok).toBe(false);

    await env1.writeFile(
      "o_1/output.txt",
      "0123456789abcdef",
      BACKGROUND_CONTEXT,
    );
    const capped = await outputs.read(CONV_1, "o_1", {
      offset: 0,
      maxBytes: 100,
    });
    expect(capped?.output).toBe("0123456789");

    await new Promise((done) => setTimeout(done, 15));
    await outputs
      .envFor(CONV_1, 2 as TaskId)
      .writeFile("o_2/output.txt", "second", BACKGROUND_CONTEXT);
    await new Promise((done) => setTimeout(done, 15));
    await outputs
      .envFor(CONV_1, 3 as TaskId)
      .writeFile("o_3/output.txt", "third", BACKGROUND_CONTEXT);

    expect(
      await outputs.read(CONV_1, "o_1", { offset: 0, maxBytes: 100 }),
    ).toBeUndefined();
    expect(
      (await outputs.read(CONV_1, "o_2", { offset: 0, maxBytes: 100 }))?.output,
    ).toBe("second");
    expect(
      (await outputs.read(CONV_1, "o_3", { offset: 0, maxBytes: 100 }))?.output,
    ).toBe("third");

    expect(scriptOutputId(5 as TaskId)).toBe("o_5");
    expect(savedOutputIdOf("o_5/output.txt")).toBe("o_5");
    expect(savedOutputIdOf("/tmp/x/output.txt")).toBeUndefined();
    expect(noScriptOutputText("o_9", 2)).toContain("last 2");
  });
});

interface TestServer {
  bridge: PiBridge;
  codeMode: CodeModeParts;
  outputs: ScriptOutputs;
  deltas: ThreadDelta[];
}

function startServer(directory: string, outputsDir: string): TestServer {
  const deltas: ThreadDelta[] = [];
  const log = (): void => undefined;
  const echo = createEchoModels();
  const nested = createNestedCalls();
  const outputs = createScriptOutputs({ directory: outputsDir });
  const toolsExtension = { name: "bb.tools", tools: [outputs.tool.tool] };
  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts: createScriptLedger(),
    outputs,
  });
  const harness = createServerHarness({
    directory,
    extensions: [toolsExtension, ...codeMode.extensions],
    resolveModels: () => echo.models,
    onReport: reportProblem(log),
    onReopenedLate: () => undefined,
    log,
  });
  const bridge = createPiBridge({
    harness,
    host: {
      emit: (_threadId, batch) => {
        deltas.push(...batch);
      },
      requestInteraction: () => Promise.reject(new Error("not asked here")),
      callTool: () => Promise.reject(new Error("not called here")),
      modelsChanged: () => {},
      readAttachment: () => Promise.reject(new Error("no attachments")),
      writeAttachment: () => Promise.reject(new Error("no attachments")),
    },
    log,
    presenters: new Map([
      [SCRIPT_OUTPUT_TOOL_NAME, DEFAULT_TOOL_PRESENTER],
      [SCRIPT_TOOL_NAME, SCRIPT_PRESENTER],
    ]),
    stops: createStopLedger(),
    nested,
    outputs,
    agentChange: async () =>
      codeMode.agentChange("code-only", [toolsExtension]),
  });
  return { bridge, codeMode, outputs, deltas };
}

const OPTIONS = { model: null, permissionMode: "full" };

function script(code: string): string {
  return `/tool codemode ${JSON.stringify({ code })}`;
}

async function until(what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

describe("cut script outputs end to end through codemode and pi-durable", () => {
  let directory: string;
  let outputsDir: string;
  let servers: TestServer[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-pi-script-out-e2e-"));
    outputsDir = join(directory, "script-outputs");
    servers = [];
  });

  afterEach(async () => {
    for (const server of servers) {
      if (!server.bridge.disposed()) {
        await server.bridge.dispose?.();
      }
      await server.codeMode.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  function boot(): TestServer {
    const server = startServer(directory, outputsDir);
    servers.push(server);
    return server;
  }

  it("saves cut output, hides server paths, lets a follow-up script page and grep it across a restart, and cleans up on thread deletion", async () => {
    const first = boot();
    await first.bridge.threadStart({
      threadId: "thr_1",
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    await first.bridge.turnStart({
      threadId: "thr_1",
      providerThreadId: "",
      input: [
        {
          type: "text",
          text: script(
            '// @options: {"max_output_tokens": 80}\nreturn "head\\n" + "x".repeat(600) + "\\nNEEDLE_42_SECRET\\n" + "y".repeat(600) + "\\ntail";',
          ),
          mentions: [],
        },
      ],
      clientRequestId: "creq_1",
      options: OPTIONS,
    } as never);
    await until("first turn to finish", () =>
      first.deltas.some((delta) => delta.kind === "turn.boundary"),
    );

    const firstClosed = first.deltas.find(
      (delta) =>
        delta.kind === "item.close" &&
        delta.item.type === "tool" &&
        delta.item.tool === SCRIPT_TOOL_NAME,
    );
    const firstResult =
      firstClosed?.kind === "item.close" ? String(firstClosed.resultText) : "";
    expect(firstResult).toContain("Warning: truncated output");
    expect(firstResult).not.toContain("NEEDLE_42_SECRET");
    expect(firstResult).not.toContain(outputsDir);
    const idMatch = /The full output is kept as (o_\w+)\./u.exec(firstResult);
    expect(idMatch?.[1]).toBeDefined();
    const id = idMatch![1]!;
    expect(firstResult.endsWith(savedOutputAdvice(id))).toBe(true);

    await first.bridge.dispose?.();
    await first.codeMode.close();

    const second = boot();
    await second.bridge.turnStart({
      threadId: "thr_1",
      providerThreadId: "",
      input: [
        {
          type: "text",
          text: script(
            `const hit = await tools.script_output({ id: "${id}", grep: "NEEDLE_\\\\d+" });\nconst all = await tools.script_output({ id: "${id}", offset: 0, max_bytes: 5000 });\nreturn { hit, hasNeedle: all.output.includes("NEEDLE_42_SECRET"), totalBytes: all.total_bytes };`,
          ),
          mentions: [],
        },
      ],
      clientRequestId: "creq_2",
      options: OPTIONS,
    } as never);
    await until("second turn to finish", () =>
      second.deltas.some((delta) => delta.kind === "turn.boundary"),
    );

    const secondClosed = second.deltas.find(
      (delta) =>
        delta.kind === "item.close" &&
        delta.item.type === "tool" &&
        delta.item.tool === SCRIPT_TOOL_NAME,
    );
    const secondResult =
      secondClosed?.kind === "item.close"
        ? String(secondClosed.resultText)
        : "";
    expect(secondResult).toContain('"output":"3: NEEDLE_42_SECRET"');
    expect(secondResult).toContain('"matched_lines":1');
    expect(secondResult).toContain('"hasNeedle":true');

    expect(existsSync(outputsDir)).toBe(true);
    await second.bridge.threadDeleted("thr_1");
    expect(existsSync(join(outputsDir, "c_1"))).toBe(false);
  });
});
