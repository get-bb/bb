import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveGrammarConstrainedSampling } from "@earendil-works/pi-ai/api/constrained-sampling";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import {
  createCodeMode,
  createScriptLedger,
  CUT_ADVICE,
  explainResult,
  savedOutputAdvice,
  SCRIPT_DESCRIPTION_MAX_CHARS,
  SCRIPT_OUTPUT_TOKENS,
  SCRIPT_PRESENTER,
  SCRIPT_TIMEOUT_MAX_MS,
  SCRIPT_TOOL_NAME,
  scriptDescription,
  SCRIPT_TIMEOUT_MS,
  scriptTimeoutMs,
  startsEmptyAdvice,
  toCodeMode,
  withOutputLimit,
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
  holder.__bbHarnessTestSeam ??= {};
  return holder.__bbHarnessTestSeam as Seam;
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
      writeAttachment: () => Promise.reject(new Error("no attachments")),
    },
    log,
    presenters: new Map([
      [waitTool.tool.name, DEFAULT_TOOL_PRESENTER],
      [SCRIPT_TOOL_NAME, SCRIPT_PRESENTER],
    ]),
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
    input: [{ type: "text", text, mentions: [] }],
    clientRequestId: "creq_1",
    options: OPTIONS,
  } as never);
  return "creq_1";
}

function script(code: string, description?: string): string {
  return `/tool codemode ${JSON.stringify(description === undefined ? { code } : { description, code })}`;
}

function scriptLabels(server: Server): string[] {
  return server.deltas.flatMap((delta) =>
    (delta.kind === "item.open" || delta.kind === "item.close") &&
    delta.item.type === "tool" &&
    delta.item.tool === SCRIPT_TOOL_NAME
      ? [
          `${delta.kind}: ${delta.presentation?.label.pending} / ${delta.presentation?.label.completed}`,
        ]
      : [],
  );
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

function scriptResult(server: Server): string {
  const closed = server.deltas.find(
    (delta) =>
      delta.kind === "item.close" &&
      delta.item.type === "tool" &&
      delta.item.tool === SCRIPT_TOOL_NAME,
  );
  return closed?.kind === "item.close" ? String(closed.resultText) : "";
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

  it("runs a script that says what it does, and titles its row with that while it runs and after", async () => {
    const server = boot();
    await say(
      server,
      script(
        `return "got " + (await tools.wait({ seconds: 0 }));`,
        "  Waiting   for nothing ",
      ),
    );
    await until("the turn to end", () => ended(server));
    expect(closes(server)).toEqual({
      "wait under the script": "completed: Waited 0 seconds.",
      "codemode under nothing": "completed: got Waited 0 seconds.",
    });
    expect(scriptLabels(server)).toEqual([
      "item.open: Waiting for nothing / Waiting for nothing",
      "item.close: Waiting for nothing / Waiting for nothing",
    ]);
  });

  it("lets the stand-in model call a tool without saying so first, as a model that does not talk between calls", async () => {
    const said = (server: Server) =>
      server.deltas.flatMap((delta) =>
        delta.kind === "item.textClose" ? [delta.text] : [],
      );
    const talking = boot();
    await say(talking, script(`return 1;`));
    await until("the turn to end", () => ended(talking));
    expect(said(talking)[0]).toBe("Calling codemode.");
    await talking.bridge.dispose?.();
    await talking.codeMode.close();
    rmSync(directory, { recursive: true, force: true });
    directory = mkdtempSync(join(tmpdir(), "bb-pi-code-mode-"));
    const quiet = boot();
    await say(quiet, `/quiet\n${script(`return 1;`)}`);
    await until("the turn to end", () => ended(quiet));
    expect(closes(quiet)["codemode under nothing"]).toBe("completed: 1");
    expect(said(quiet)).not.toContain("Calling codemode.");
  });

  it("titles a script from its first comment line when it has no description", async () => {
    const commented = boot();
    await say(
      commented,
      script(
        `// @options: {"timeout_ms": 60000}\n// Checking the wait tool\nreturn await tools.wait({ seconds: 0 });`,
      ),
    );
    await until("the turn to end", () => ended(commented));
    expect(closes(commented)["codemode under nothing"]).toBe(
      "completed: Waited 0 seconds.",
    );
    expect(scriptLabels(commented)[0]).toBe(
      "item.open: Checking the wait tool / Checking the wait tool",
    );
  });

  it("runs a script with neither a description nor a comment under the plain label", async () => {
    const plain = boot();
    await say(plain, script(`return 1;`));
    await until("the turn to end", () => ended(plain));
    expect(closes(plain)["codemode under nothing"]).toBe("completed: 1");
    expect(scriptLabels(plain)).toEqual([
      "item.open: Running script / Ran script",
      "item.close: Running script / Ran script",
    ]);
  });

  it("keeps what a script prints up to 16,000 tokens when the script asks for no limit", async () => {
    const server = boot();
    await say(server, script(`return "a".repeat(60000);`));
    await until("the script to end", () => scriptResult(server) !== "");
    const result = scriptResult(server);
    expect(result).toContain("Script completed");
    expect(result).toContain("a".repeat(60_000));
    expect(result).not.toContain("truncated");
  });

  it("cuts what a script prints past that, and says the rest is gone and how to get it instead of naming a file nobody can read", async () => {
    const server = boot();
    await say(
      server,
      script(
        `return "start " + "a".repeat(40000) + " middle " + "b".repeat(40000) + " end";`,
      ),
    );
    await until("the script to end", () => scriptResult(server) !== "");
    const result = scriptResult(server);
    expect(result).toContain(
      "Warning: truncated output (original token count: 20005)",
    );
    expect(result).toContain("start aaaa");
    expect(result).toContain("bbbb end");
    expect(result).not.toContain(" middle ");
    expect(result).not.toContain("Could not save the full output");
    expect(result.endsWith(CUT_ADVICE)).toBe(true);
    const kept = result.split("a").length + result.split("b").length;
    expect(kept).toBeGreaterThan(SCRIPT_OUTPUT_TOKENS * 4 - 200);
    expect(kept).toBeLessThan(SCRIPT_OUTPUT_TOKENS * 4 + 200);
  });

  it("keeps to the limit a script asks for on its first line", async () => {
    const asked = boot();
    await say(
      asked,
      script(
        `// @options: {"max_output_tokens": 100}\nreturn "a".repeat(2000);`,
      ),
    );
    await until("the script to end", () => scriptResult(asked) !== "");
    expect(scriptResult(asked)).toContain(
      "Warning: truncated output (original token count: 500)",
    );
    expect(scriptResult(asked).endsWith(CUT_ADVICE)).toBe(true);
  });

  it("gives a script that asks only for more time the default limit", async () => {
    const server = boot();
    await say(
      server,
      script(`// @options: {"timeout_ms": 60000}\nreturn "a".repeat(60000);`),
    );
    await until("the script to end", () => scriptResult(server) !== "");
    expect(scriptResult(server)).toContain("a".repeat(60_000));
    expect(scriptResult(server)).not.toContain("truncated");
  });

  it("names the script's own line in an error, and tells a script that uses a name it never declared that scripts start from nothing", async () => {
    const server = boot();
    await say(
      server,
      script(
        `const first = 1;\nconst second = first + 1;\nreturn helper(second);`,
      ),
    );
    await until("the script to end", () => scriptResult(server) !== "");
    const result = scriptResult(server);
    expect(result).toContain("Script failed");
    expect(result).toMatch(/ReferenceError: '?helper'? is not defined/u);
    expect(result).toContain("codemode.js:3:");
    expect(result.endsWith(startsEmptyAdvice("helper"))).toBe(true);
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

  it("offers a description argument beside the code, and keeps the code the one required string so grammar sampling still works", () => {
    const codeMode = createCodeMode({
      hooks: [],
      scripts: createScriptLedger(),
    });
    const change = codeMode.agentChange("code-only", [TOOLS]);
    const offered = (
      change.modelTools as { name: string; parameters: object }[]
    )[0];
    const parameters = offered?.parameters as {
      required?: string[];
      properties?: Record<string, { type?: string; description?: string }>;
    };
    expect(parameters.required).toEqual(["code"]);
    expect(parameters.properties?.description?.type).toBe("string");
    expect(parameters.properties?.description?.description).toContain(
      "Reading the config files",
    );
    expect(
      resolveGrammarConstrainedSampling(offered as never, true)?.inputProperty,
    ).toBe("code");
    void codeMode.close();
  });

  it("reads a script's description from its argument, else its first comment line, cut to the cap", () => {
    expect(
      scriptDescription({
        code: "return 1",
        description: " Reading\n the files ",
      }),
    ).toBe("Reading the files");
    expect(
      scriptDescription({ code: "// Listing the machines\nreturn 1" }),
    ).toBe("Listing the machines");
    expect(
      scriptDescription({
        code: '// @options: {"timeout_ms": 1000}\n\n  //   Building the app\nreturn 1',
      }),
    ).toBe("Building the app");
    expect(
      scriptDescription({ code: "return 1 // not a title" }),
    ).toBeUndefined();
    expect(
      scriptDescription({ code: "// @ts-check\nreturn 1" }),
    ).toBeUndefined();
    expect(
      scriptDescription({ code: "return 1", description: "   " }),
    ).toBeUndefined();
    expect(scriptDescription({ description: 7, code: 3 })).toBeUndefined();
    const long = scriptDescription({ code: "", description: "x".repeat(200) });
    expect(long?.length).toBe(SCRIPT_DESCRIPTION_MAX_CHARS);
    expect(long?.endsWith("…")).toBe(true);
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

  it("writes the default output limit into a script's options, without moving its lines when it can help it", () => {
    const limit = `"max_output_tokens":${SCRIPT_OUTPUT_TOKENS}`;
    expect(SCRIPT_OUTPUT_TOKENS).toBe(16_000);
    expect(withOutputLimit("return 1;\nreturn 2;")).toEqual({
      code: `// @options: {${limit}}\nreturn 1;\nreturn 2;`,
      lineAdded: true,
    });
    expect(
      withOutputLimit(' // @options: {"timeout_ms": 60000} \r\nreturn 1;'),
    ).toEqual({
      code: `// @options: {"timeout_ms":60000,${limit}}\nreturn 1;`,
      lineAdded: false,
    });
    for (const own of [
      '// @options: {"max_output_tokens": 500}\nreturn 1;',
      '// @options: {"max_output_tokens": 0, "timeout_ms": 5}\nreturn 1;',
      "// @options: {not json}\nreturn 1;",
      "// @options: [1]\nreturn 1;",
      "// @options:\nreturn 1;",
      'return 1;\n// @options: {"timeout_ms": 5}',
      "",
      "  \n ",
    ]) {
      expect(withOutputLimit(own), own).toEqual({
        code: own,
        lineAdded: false,
      });
    }
  });

  it("puts what to do in place of the note that a cut output could not be saved, in a result that failed too, and leaves a script's own words alone", () => {
    const cut = (tail: string) =>
      `Warning: truncated output (original token count: 45700)\nTotal output lines: 3\n\nhead…30000 tokens truncated…${tail}`;
    const told = explainResult({
      output: [
        { type: "text" as const, text: "Script completed\nOutput:\n" },
        {
          type: "text" as const,
          text: cut(
            "tail\n\n[Could not save the full output: no execution environment]",
          ),
        },
      ],
    });
    expect(told.output?.[1]).toEqual({
      type: "text",
      text: cut(`tail\n\n${CUT_ADVICE}`),
    });
    expect(CUT_ADVICE).toBe(
      '[The rest is not kept. Run it again printing less (`head`, `sed -n`, `grep`, `.slice()`), or raise the limit on the script\'s first line: `// @options: {"max_output_tokens": 30000}`.]',
    );
    const withPicture = explainResult({
      isError: true,
      output: [
        {
          type: "text" as const,
          text: cut(
            "[Could not save the full output: a quote] of it\nScript error:\nError: boom\n\n[Could not save the full output: no ] here]\n[Image (image/png, 3 bytes) could not be saved: no execution environment]",
          ),
        },
      ],
    });
    expect(withPicture.output).toEqual([
      {
        type: "text",
        text: cut(
          `[Could not save the full output: a quote] of it\nScript error:\nError: boom\n\n${CUT_ADVICE}\n[Image (image/png, 3 bytes) could not be saved: no execution environment]`,
        ),
      },
    ]);
    const quoted = {
      output: [
        {
          type: "text" as const,
          text: "the source says\n\n[Could not save the full output: no execution environment]",
        },
      ],
    };
    expect(explainResult(quoted)).toBe(quoted);
    const saved = {
      output: [
        {
          type: "text" as const,
          text: cut(
            "tail\n\n[Full output: /tmp/x/output.txt (read with offset/limit)]",
          ),
        },
      ],
    };
    expect(explainResult(saved)).toBe(saved);
    const kept = explainResult({
      output: [
        {
          type: "text" as const,
          text: cut(
            "tail\n\n[Full output: o_42/output.txt (read with offset/limit)]",
          ),
        },
      ],
    });
    expect(kept.output).toEqual([
      {
        type: "text",
        text: cut(`tail\n\n${savedOutputAdvice("o_42")}`),
      },
    ]);
  });

  it("tells a script that failed on a name that is not defined that scripts start from nothing, and says nothing of it to a script that did not fail so", () => {
    for (const thrown of [
      "ReferenceError: R is not defined\n    at <anonymous> (codemode.js:2:1)",
      "ReferenceError: 'R' is not defined",
    ]) {
      const told = explainResult({
        isError: true,
        output: [
          { type: "text" as const, text: "Script failed\nOutput:\n" },
          {
            type: "text" as const,
            text: `printed first\nScript error:\n${thrown}\n\nNo tool calls were made.`,
          },
        ],
      });
      expect(told.output).toHaveLength(3);
      expect(told.output?.[2]).toEqual({
        type: "text",
        text: "\n\nEach script starts from nothing: if `R` was declared in an earlier script, it is gone. Declare it again in this script, or keep JSON values with `store(key, value)` and `load(key)`.",
      });
    }
    const caught = {
      output: [
        {
          type: "text" as const,
          text: "the log says\nScript error:\nReferenceError: R is not defined",
        },
      ],
    };
    expect(explainResult(caught)).toBe(caught);
    const other = {
      isError: true,
      output: [
        {
          type: "text" as const,
          text: "Script error:\nTypeError: cannot read property 'x' of undefined",
        },
        { type: "text" as const, text: "ReferenceError: R is not defined" },
      ],
    };
    expect(explainResult(other)).toBe(other);
  });
});
