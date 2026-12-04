import { describe, expect, it } from "vitest";
import { masker } from "../credentials/mask.ts";
import type { TerminalOutput } from "../machines/contract.ts";
import { HOLD_MS, readMasked } from "../machines/terminal-mask.ts";

const SECRET = "hunter2-sekrit-value";
const mask = masker([{ name: "API_KEY", value: SECRET }]);
const encoder = new TextEncoder();

/** A terminal's scroll-back, read by offset as a machine's daemon answers. */
function terminal() {
  let bytes = new Uint8Array(0);
  let waiting: (() => void)[] = [];
  /** Closed: a read waiting is answered with its end, and it is not there for the next. */
  let closed: "now" | "gone" | null = null;
  return {
    close() {
      closed = "now";
      for (const wake of waiting.splice(0)) wake();
    },
    print(text: string | Uint8Array) {
      const more = typeof text === "string" ? encoder.encode(text) : text;
      const all = new Uint8Array(bytes.length + more.length);
      all.set(bytes);
      all.set(more, bytes.length);
      bytes = all;
      for (const wake of waiting.splice(0)) wake();
    },
    raw: async (from: number, waitMs: number): Promise<TerminalOutput> => {
      if (closed === "gone") throw new Error("There is no such terminal");
      if (from >= bytes.length && waitMs > 0 && closed === null) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
          setTimeout(resolve, waitMs);
        });
      }
      const ended = closed !== null;
      if (ended) closed = "gone";
      const offset = Math.min(from, bytes.length);
      return {
        offset,
        data: Buffer.from(bytes.subarray(offset)).toString("base64"),
        next: bytes.length,
        exit: ended ? { code: null, signal: "SIGHUP" } : null,
        cols: 80,
        rows: 24,
      };
    },
  };
}

const textOf = (read: TerminalOutput) =>
  Buffer.from(read.data, "base64").toString("utf8");

/** Read to the end as the front does: each read begins where the last said it ended. */
async function drain(
  raw: ReturnType<typeof terminal>["raw"],
  from: number,
  waitMs = 0,
) {
  let shown = "";
  let at = from;
  for (let turn = 0; turn < 20; turn++) {
    const read = await readMasked(raw, mask, at, waitMs);
    shown += textOf(read);
    if (read.next === at) break;
    at = read.next;
  }
  return { shown, at };
}

describe("a terminal's output, masked by offset", () => {
  it("replaces a stored value with its name, and keeps the offsets the machine's", async () => {
    const term = terminal();
    term.print(`$ echo ${SECRET}\r\n${SECRET}\r\n$ `);
    const { shown, at } = await drain(term.raw, 0);
    expect(shown).toBe("$ echo ‹API_KEY›\r\n‹API_KEY›\r\n$ ");
    expect(at).toBe(
      encoder.encode(`$ echo ${SECRET}\r\n${SECRET}\r\n$ `).length,
    );
  });

  it("holds an end that may be the start of a value until the rest arrives", async () => {
    const term = terminal();
    term.print(`été: ${SECRET.slice(0, 7)}`);
    const first = await readMasked(term.raw, mask, 0, 0);
    expect(textOf(first)).toBe("été: ");
    expect(first.next).toBe(encoder.encode("été: ").length);
    term.print(`${SECRET.slice(7)} done`);
    const { shown } = await drain(term.raw, first.next);
    expect(shown).toBe("‹API_KEY› done");
  });

  it("waits for the rest of a value, and hands over what was no value after all", async () => {
    const term = terminal();
    term.print(SECRET.slice(0, 5));
    setTimeout(() => term.print(SECRET.slice(5)), 20);
    expect((await drain(term.raw, 0, 200)).shown).toBe("‹API_KEY›");

    const other = terminal();
    other.print("hunt");
    const read = await readMasked(other.raw, mask, 0, 30);
    expect(textOf(read)).toBe("hunt");
    expect(read.next).toBe(4);
  });

  it("says a terminal closed while a read waited has ended, as the machine said it", async () => {
    const term = terminal();
    term.print("$ ");
    setTimeout(() => term.close(), 5);
    const read = await readMasked(term.raw, mask, 2, 15_000);
    expect(read).toMatchObject({
      data: "",
      next: 2,
      exit: { code: null, signal: "SIGHUP" },
    });
  });

  it("shows a typed character that begins a value soon, not when the next key is pressed", async () => {
    const term = terminal();
    term.print("$ ");
    setTimeout(() => term.print("h"), 5);
    const started = Date.now();
    // The front reads with a long wait; nothing more is printed for a while.
    const read = await readMasked(term.raw, mask, 2, 15_000);
    expect(textOf(read)).toBe("h");
    expect(read.next).toBe(3);
    expect(Date.now() - started).toBeLessThan(HOLD_MS + 1_000);
  });

  it("never shows the rest of a value whose beginning was handed over", async () => {
    const term = terminal();
    term.print(`x ${SECRET}`);
    // A reader that was given the first part unmasked (the wait ran out) and reads on.
    const from = 2 + 6;
    const read = await readMasked(term.raw, mask, from, 0);
    expect(textOf(read)).toBe("‹API_KEY›");
  });

  it("holds back a character cut in two, and leaves bytes that are no text as they are", async () => {
    const term = terminal();
    const accent = encoder.encode("é");
    term.print("caf");
    term.print(accent.subarray(0, 1));
    const first = await readMasked(term.raw, mask, 0, 0);
    expect(textOf(first)).toBe("caf");
    expect(first.next).toBe(3);
    term.print(accent.subarray(1));
    expect((await drain(term.raw, first.next)).shown).toBe("é");

    const binary = terminal();
    const bytes = Uint8Array.from([0xff, 0xfe, 0x00, 0x41, 0x80, 0x41]);
    binary.print(bytes);
    const read = await readMasked(binary.raw, mask, 0, 0);
    expect([...Buffer.from(read.data, "base64")]).toEqual([...bytes]);
  });

  it("reads from the middle of what was printed without the value around it", async () => {
    const term = terminal();
    term.print(`a ${SECRET} b`);
    const read = await readMasked(term.raw, mask, 2 + SECRET.length, 0);
    expect(textOf(read)).toBe(" b");
  });
});
