import { readFile } from "node:fs/promises";
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandsPlugin } from "../commands/server.ts";
import {
  capText,
  type Cut,
  cutFromRead,
  cutToFile,
  HEAD_CHARS,
  OUTPUT_CAP_CHARS,
  OutputCap,
  TAIL_CHARS,
} from "../machines/output-cap.ts";
import { type Bb, callTool, deployment, newThread, toolsOf } from "./helpers.ts";

/** `count` numbered lines: "1\n2\n...". */
const lines = (count: number, from = 1) =>
  Array.from({ length: count }, (_, at) => String(from + at)).join("\n") + "\n";

describe("cutting a long output to its start and end", () => {
  const seen: Cut[] = [];
  const marker = (cut: Cut) => {
    seen.push(cut);
    return "[CUT]";
  };

  it("leaves output under the cap as it is", () => {
    const text = "x".repeat(OUTPUT_CAP_CHARS);
    expect(capText(text, marker)).toBe(text);
    const stream = new OutputCap();
    stream.push(text);
    expect(stream.over).toBe(false);
    expect(stream.capped(marker)).toBeUndefined();
  });

  it("keeps the first and last lines whole, and says which lines were cut", () => {
    const text = lines(20_000);
    seen.length = 0;
    const capped = capText(text, marker);
    expect(capped.length).toBeLessThanOrEqual(HEAD_CHARS + TAIL_CHARS + 10);
    expect(capped.startsWith("1\n2\n3\n")).toBe(true);
    expect(capped.endsWith("19999\n20000\n")).toBe(true);
    const [cut] = seen;
    const [head, tail] = capped.split("[CUT]\n") as [string, string];
    // Each side is whole lines, and between them exactly the lines the cut names are missing.
    expect(head.endsWith("\n")).toBe(true);
    const headLines = head.split("\n").filter(Boolean);
    const tailLines = tail.split("\n").filter(Boolean);
    expect(cut!.fromLine).toBe(Number(headLines.at(-1)) + 1);
    expect(cut!.toLine).toBe(Number(tailLines[0]) - 1);
    expect(cut!.lines).toBe(cut!.toLine - cut!.fromLine + 1);
    expect(cut!.chars).toBe(text.length - head.length - tail.length);
    expect(cut!.totalChars).toBe(text.length);
  });

  it("comes to the same, given the output a chunk at a time", () => {
    const text = lines(30_000);
    const stream = new OutputCap();
    for (let at = 0; at < text.length; at += 777) stream.push(text.slice(at, at + 777));
    expect(stream.chars).toBe(text.length);
    expect(stream.capped(marker)).toBe(capText(text, marker));
  });

  it("cuts one long line where it has to", () => {
    const text = "y".repeat(50_000);
    const capped = capText(text, () => "[CUT]");
    expect(capped).toBe(`${"y".repeat(HEAD_CHARS)}\n[CUT]\n${"y".repeat(TAIL_CHARS)}`);
  });

  it("counts what the machine left out, and starts the end after it", () => {
    const stream = new OutputCap();
    stream.push(lines(2_000));
    stream.skip(100_000, 9_000);
    stream.push(lines(2_000, 11_001));
    const capped = stream.capped(() => "[CUT]")!;
    expect(capped.endsWith("13000\n")).toBe(true);
    expect(stream.chars).toBeGreaterThan(100_000);
  });

  it("says where all of it is, and how a read goes on", () => {
    const cut: Cut = {
      chars: 50_000,
      lines: 1_200,
      fromLine: 301,
      toLine: 1_500,
      totalChars: 61_000,
      totalLines: 2_000,
    };
    expect(cutToFile("/home/me/out.log", "box")(cut)).toContain(
      'All of it is in /home/me/out.log on "box"',
    );
    expect(cutToFile("/home/me/out.log", "box")(cut)).toContain("50,000 characters (1,200 lines)");
    // Lines are numbered in the file: a read from line 101 had its line 301 at 401.
    expect(cutFromRead("big.txt", 101)(cut)).toContain("lines 401-1,600");
    expect(cutFromRead("big.txt", 101)(cut)).toContain("offset=401");
  });
});

const textOf = (output: string | undefined) => output ?? "";

let asked = 0;

/**
 * Have the echo model call a tool and resolve with the call once it has ended. The run is then
 * stopped: the echo model would read a long output back at sixty tokens a second.
 */
async function ran(bb: Bb, threadId: string, name: string, args: Record<string, unknown>) {
  const before = toolsOf(
    await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`),
  ).length;
  await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: `cap-${++asked}`,
  });
  const ended = (state: ThreadState) =>
    toolsOf(state)
      .slice(before)
      .find((part) => part.name === name && (part.status === "done" || part.status === "error"));
  const state = await bb.follow("sawyer", threadId, (next) => ended(next) !== undefined);
  await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/stop`, {});
  await bb.follow("sawyer", threadId, (next) => !next.busy);
  return { call: ended(state)! };
}

describe("what the model is sent of a long output, on a machine with real programs", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment(
      { DOCODE_SANDBOX: "local", DOCODE_FOREGROUND_MS: "3000", DOCODE_COMMANDS_LOOK_MS: "250" },
      [commandsPlugin],
    );
  });
  afterAll(() => bb.close());

  it("cuts bash to its start and end, and keeps all of it in the command's log", async () => {
    const thread = await newThread(bb);
    const { call } = await ran(bb, thread.id, "bash", { command: "seq 1 30000" });
    expect(call.status).toBe("done");
    const output = textOf(call.output);
    expect(output.length).toBeLessThan(OUTPUT_CAP_CHARS + 1_000);
    expect(output.startsWith("1\n2\n")).toBe(true);
    expect(output).toContain("29999\n30000");
    const log = /All of it is in (\S+) on "machine"/.exec(output)?.[1];
    expect(log).toBeDefined();
    // Said once: the harness cut nothing more, and no second note names the file.
    expect(output).not.toContain("Output truncated");
    expect(output).not.toContain("Full output:");
    expect(await readFile(log!, "utf8")).toBe(lines(30_000));
  }, 40_000);

  it("sends a short output whole and leaves no log", async () => {
    const thread = await newThread(bb);
    const { call } = await ran(bb, thread.id, "bash", { command: "seq 1 2000" });
    expect(textOf(call.output)).toContain(lines(2_000).trim());
    expect(textOf(call.output)).not.toContain("were cut here");
  }, 40_000);

  it("cuts a failed command's output the same way", async () => {
    const thread = await newThread(bb);
    const { call } = await ran(bb, thread.id, "bash", { command: "seq 1 30000; exit 4" });
    expect(call.status).toBe("error");
    expect(textOf(call.output)).toContain("were cut here");
    expect(textOf(call.output)).toContain("exited with code 4");
  }, 40_000);

  it("cuts what a background command printed since the agent last looked", async () => {
    const thread = await newThread(bb);
    const started = await ran(bb, thread.id, "bash", {
      command: "sleep 2; seq 1 40000; sleep 30",
      run_in_background: true,
    });
    // What it printed by the time it was left to run is cut the same way.
    expect(textOf(started.call.output)).toContain("Started in the background as b1");
    expect(textOf(started.call.output).length).toBeLessThan(OUTPUT_CAP_CHARS + 1_000);
    const { call } = await ran(bb, thread.id, "background", {
      action: "output",
      id: "b1",
      wait_seconds: 4,
    });
    const output = textOf(call.output);
    expect(output).toContain("were cut here");
    expect(output).toMatch(/All of it is in \S+output\.log on "machine"/);
    expect(output).toContain("40000");
    expect(output).toContain("b1 is still running");
    await callTool(bb, thread.id, "background", { action: "stop", id: "b1" });
  }, 40_000);

  it("cuts a long read to its start and end, naming the lines to read next", async () => {
    const thread = await newThread(bb);
    const file = `/tmp/do-code-cap-${Date.now()}.txt`;
    await callTool(bb, thread.id, "bash", {
      command: `seq -f "line %g of a longer file" 1 5000 > ${file}`,
    });
    const { call } = await ran(bb, thread.id, "read", { path: file, offset: 101 });
    const output = textOf(call.output);
    expect(output.startsWith("line 101 of a longer file\n")).toBe(true);
    const named = /\[… lines ([\d,]+)-([\d,]+) \(.*offset=(\d+)/.exec(output)!;
    const from = Number(named[1]!.replace(/,/g, ""));
    const to = Number(named[2]!.replace(/,/g, ""));
    expect(Number(named[3])).toBe(from);
    // The lines on either side of the cut are the ones just outside what it names.
    expect(output).toContain(`line ${from - 1} of a longer file\n[… lines`);
    expect(output).toContain(
      `were cut here, to keep this short. Read them with offset=${from} and a limit, or search ${file} for what you need.]\nline ${to + 1} of a longer file\n`,
    );
  }, 40_000);
});

describe("what the model is sent of a long output, on the built-in shell", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [commandsPlugin]);
  });
  afterAll(() => bb.close());

  it("writes all of it to a file there and names the file", async () => {
    const thread = await newThread(bb);
    // More than the cap, less than what pi-durable's own bash spills to a file by itself.
    const { call } = await ran(bb, thread.id, "bash", { command: "seq 1 6000" });
    const output = textOf(call.output);
    expect(output).toContain("were cut here");
    const file = /All of it is in (\S+) on "shell"/.exec(output)?.[1];
    expect(file).toBeDefined();
    const counted = await callTool(bb, thread.id, "bash", { command: `wc -l < ${file}` });
    expect(textOf(counted.call.output).trim()).toBe("6000");
    const state = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`);
    expect(state.status).not.toBe("error");
  }, 40_000);
});
