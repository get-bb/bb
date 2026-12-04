import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import {
  createCodeMode,
  createScriptLedger,
  explainResult,
  SCRIPT_TIMEOUT_MAX_MS,
  SCRIPT_TIMEOUT_MS,
  scriptTimeoutMs,
  toCodeMode,
  type CodeMode,
  type CodeModeParts,
} from "./code-mode.js";
import { createEchoModels } from "./echo-model.js";
import { createServerHarness } from "./harness.js";
import { createStopLedger } from "./machine-tools.js";
import { createNestedCalls } from "./nested-calls.js";
import { waitTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

interface Seam {
  crashOnClose?: boolean;
}

function seam(): Seam {
  const holder = globalThis as Record<string, unknown>;
  holder.__bbPiDurableTestSeam ??= {};
  return holder.__bbPiDurableTestSeam as Seam;
}

interface Server {
  bridge: PiBridge;
  codeMode: CodeModeParts;
  deltas: ThreadDelta[];
}

const TOOLS = { name: "bb.tools", tools: [waitTool.tool] };

function startServer(directory: string, mode: CodeMode): Server {
  const deltas: ThreadDelta[] = [];
  const log = (): void => undefined;
  const echo = createEchoModels();
  const nested = createNestedCalls();
  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts: createScriptLedger(),
  });
  const harness = createServerHarness({
    directory,
    extensions: [TOOLS, ...codeMode.extensions],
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
    },
    log,
    presenters: new Map([[waitTool.tool.name, DEFAULT_TOOL_PRESENTER]]),
    stops: createStopLedger(),
    nested,
    agentChange: async () => codeMode.agentChange(mode, [TOOLS]),
  });
  return { bridge, codeMode, deltas };
}

const OPTIONS = { model: null, permissionMode: "full" };

async function say(server: Server, text: string): Promise<string> {
  await server.bridge.threadStart({
    threadId: "thr_1",
    options: OPTIONS,
    dynamicTools: [],
    instructionMode: "append",
  } as never);
  await server.bridge.turnStart({
    threadId: "thr_1",
    providerThreadId: "",
    input: [{ type: "text", text }],
    clientRequestId: "creq_1",
    options: OPTIONS,
  } as never);
  return "creq_1";
}

function script(code: string): string {
  return `/tool codemode ${JSON.stringify({ code })}`;
}

function closes(server: Server): Record<string, string> {
  const found: Record<string, string> = {};
  for (const delta of server.deltas) {
    if (delta.kind === "item.close" && delta.item.type === "tool") {
      found[
        `${delta.item.tool} under ${delta.key.parentRef === undefined ? "nothing" : "the script"}`
      ] =
        `${delta.status}: ${String(delta.resultText).split("Output:\n").at(-1)}`;
    }
  }
  return found;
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

function ended(server: Server): boolean {
  return server.deltas.some((delta) => delta.kind === "turn.boundary");
}

describe("code mode through the real bridge and pi-durable", () => {
  let directory: string;
  let servers: Server[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-pi-code-mode-"));
    servers = [];
    seam().crashOnClose = false;
  });

  afterEach(async () => {
    seam().crashOnClose = false;
    for (const server of servers) {
      if (!server.bridge.disposed()) {
        await server.bridge.dispose?.();
      }
      await server.codeMode.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  function boot(mode: CodeMode = "code-only"): Server {
    const server = startServer(directory, mode);
    servers.push(server);
    return server;
  }

  it("runs a script whose nested call is a row under the script's row", async () => {
    const server = boot();
    await say(
      server,
      script(`return "got " + (await tools.wait({ seconds: 0 }));`),
    );
    await until("the turn to end", () => ended(server));
    expect(closes(server)).toEqual({
      "wait under the script": "completed: Waited 0 seconds.",
      "codemode under nothing": "completed: got Waited 0 seconds.",
    });
  });

  it("after a crash, closes a nested call that had already finished with its real result, read from pi-durable's storage, and does not run it again", async () => {
    const first = boot();
    const request = await say(
      first,
      script(
        `const quick = await tools.wait({ seconds: 0 });\nawait tools.wait({ seconds: 2 });\nreturn quick;`,
      ),
    );
    await until(
      "the first nested call to end",
      () => closes(first)["wait under the script"] !== undefined,
    );
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    await first.codeMode.close();
    seam().crashOnClose = false;

    const second = boot();
    await expect(
      second.bridge.recoverThreads?.({
        threads: [
          { threadId: "thr_1", providerThreadId: "", clientRequestId: request },
        ],
      } as never),
    ).resolves.toEqual({ inFlight: ["thr_1"] });
    await until("the turn to end", () => ended(second));
    const waits = second.deltas.filter(
      (delta) =>
        delta.kind === "item.close" &&
        delta.item.type === "tool" &&
        delta.item.tool === "wait",
    );
    expect(
      waits.map((delta) =>
        delta.kind === "item.close" ? delta.resultText : "",
      ),
    ).toEqual(["Waited 0 seconds.", "Waited 2 seconds."]);
    expect(closes(second)["codemode under nothing"]).toBe(
      "completed: Waited 0 seconds.",
    );
  });

  it("in direct mode the codemode tool is not offered, and a call of it fails", async () => {
    const direct = boot("direct");
    await say(direct, script(`return 1;`));
    await until("the turn to end", () => ended(direct));
    expect(Object.keys(closes(direct))).toEqual(["codemode under nothing"]);
    expect(closes(direct)["codemode under nothing"]).toMatch(/^failed: /u);
  });
});

describe("the rules of code mode", () => {
  it("offers only the codemode tool in code mode only, everything in both, and no code mode in direct", () => {
    const codeMode = createCodeMode({
      hooks: [],
      scripts: createScriptLedger(),
    });
    const names = (mode: CodeMode) => {
      const change = codeMode.agentChange(mode, [TOOLS]);
      return {
        extensions: (Array.isArray(change.extensions)
          ? change.extensions
          : []
        ).map((extension: { name: string }) => extension.name),
        modelTools: Array.isArray(change.modelTools)
          ? change.modelTools.map((tool: { name: string }) => tool.name)
          : change.modelTools,
      };
    };
    expect(names("code-only")).toEqual({
      extensions: ["bb.tools", "codemode", "bb.rows"],
      modelTools: ["codemode"],
    });
    expect(names("both")).toEqual({
      extensions: ["bb.tools", "codemode", "bb.rows"],
      modelTools: null,
    });
    expect(names("direct")).toEqual({
      extensions: ["bb.tools", "bb.rows"],
      modelTools: null,
    });
    expect(toCodeMode("both")).toBe("both");
    expect(toCodeMode("something else")).toBe("code-only");
    void codeMode.close();
  });

  it("gives a script 15 minutes from its start unless it asks, never more than 60, and counts the time a restart took", () => {
    expect(scriptTimeoutMs(1_000, undefined, 1_000)).toBe(SCRIPT_TIMEOUT_MS);
    expect(scriptTimeoutMs(1_000, undefined, 61_000)).toBe(
      SCRIPT_TIMEOUT_MS - 60_000,
    );
    expect(scriptTimeoutMs(1_000, 30_000, 1_000)).toBe(30_000);
    expect(scriptTimeoutMs(1_000, 24 * 60 * 60_000, 1_000)).toBe(
      SCRIPT_TIMEOUT_MAX_MS,
    );
    expect(scriptTimeoutMs(0, undefined, SCRIPT_TIMEOUT_MS + 5)).toBe(1);
  });

  it("adds what to do to a timed out result and leaves other results alone", () => {
    const fine = {
      output: [{ type: "text" as const, text: "Script completed" }],
    };
    expect(explainResult(fine)).toBe(fine);
    const failed = {
      isError: true,
      output: [{ type: "text" as const, text: "Script error:\nError: boom" }],
    };
    expect(explainResult(failed)).toBe(failed);
    const timedOut = explainResult({
      isError: true,
      output: [
        {
          type: "text" as const,
          text: "Script error:\nScript timed out: Execution timed out after 5 ms",
        },
      ],
    });
    expect(timedOut.output).toHaveLength(2);
    expect(JSON.stringify(timedOut.output)).toContain("at most 60 minutes");
  });
});
