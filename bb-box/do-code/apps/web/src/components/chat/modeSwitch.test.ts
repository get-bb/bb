import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { modeSwitch, type SwitchAnswer } from "./modeSwitch";
import { flag, sendLine, type Pressed } from "./sendWhenFree";

type Mode = "plan" | "default";

const ticks = async (count = 10) => {
  for (let tick = 0; tick < count; tick++) await Promise.resolve();
};

/** A backend that answers each `threads.configure` when told to, and keeps what it wrote. */
function backend() {
  const asked: Array<{ mode: Mode; answer: (answer: SwitchAnswer) => void }> = [];
  const written: Mode[] = [];
  const refusals: unknown[] = [];
  const write = (mode: Mode) =>
    new Promise<SwitchAnswer>((resolve) => {
      asked.push({
        mode,
        answer: (answer) => {
          if (answer.ok) written.push(mode);
          resolve(answer);
        },
      });
    });
  const refused = (answer: { error: unknown }) => void refusals.push(answer.error);
  return { asked, written, refusals, write, refused };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("plan mode, one writer per thread", () => {
  it("two fast switches are written one after the other, and the last one wins", async () => {
    const thread = backend();
    const writer = modeSwitch<Mode>();
    writer.observe("default");
    writer.switchTo("plan", thread.write, thread.refused);
    writer.switchTo("default", thread.write, thread.refused);
    writer.switchTo("plan", thread.write, thread.refused);
    expect(writer.shown()).toBe("plan");
    // One at a time: the second is not asked until the first is answered.
    expect(thread.asked.map((one) => one.mode)).toEqual(["plan"]);
    thread.asked[0]!.answer({ ok: false, error: new Error("busy") });
    await ticks();
    // The last pressed (plan) goes next; the middle one is passed over.
    expect(thread.asked.map((one) => one.mode)).toEqual(["plan", "plan"]);
    expect(writer.shown()).toBe("plan");
    expect(writer.unanswered.current).toBe(true);
    thread.asked[1]!.answer({ ok: true });
    await ticks();
    expect(thread.written).toEqual(["plan"]);
    expect(writer.unanswered.current).toBe(false);
    expect(thread.refusals).toEqual([]);
    // Shown until the thread says it; then the thread's own.
    expect(writer.shown()).toBe("plan");
    writer.observe("plan");
    expect(writer.shown()).toBeNull();
  });

  it("a refused switch does not undo a newer one", async () => {
    const thread = backend();
    const writer = modeSwitch<Mode>();
    writer.observe("default");
    writer.switchTo("plan", thread.write, thread.refused);
    writer.switchTo("default", thread.write, thread.refused);
    thread.asked[0]!.answer({ ok: false, error: new Error("refused") });
    await ticks();
    // Not undone, and not said: the newer switch is what the person asked for now.
    expect(writer.shown()).toBe("default");
    expect(thread.refusals).toEqual([]);
    expect(thread.asked.map((one) => one.mode)).toEqual(["plan", "default"]);
    thread.asked[1]!.answer({ ok: true });
    await ticks();
    writer.observe("default");
    expect(writer.shown()).toBeNull();
    expect(thread.written).toEqual(["default"]);
  });

  it("the last switch refused shows the thread's own mode, and says why", async () => {
    const thread = backend();
    const writer = modeSwitch<Mode>();
    writer.observe("default");
    writer.switchTo("plan", thread.write, thread.refused);
    thread.asked[0]!.answer({ ok: false, error: "no" });
    await ticks();
    expect(writer.shown()).toBeNull();
    expect(thread.refusals).toEqual(["no"]);
  });

  it("a switch set back elsewhere before this page saw it is not shown forever", async () => {
    vi.useFakeTimers();
    const thread = backend();
    const writer = modeSwitch<Mode>(5_000);
    writer.observe("default");
    writer.switchTo("plan", thread.write, thread.refused);
    thread.asked[0]!.answer({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(writer.shown()).toBe("plan");
    // The thread never says plan here: another tab put it back first.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(writer.shown()).toBeNull();
  });

  it("a send pressed during a switch waits for its answer", async () => {
    const thread = backend();
    const writer = modeSwitch<Mode>();
    writer.observe("default");
    const line = sendLine<string>();
    const sent: Array<{ words: string; mode: Mode }> = [];
    writer.switchTo("plan", thread.write, thread.refused);
    const going = line.hold({
      id: "m1",
      message: "plan this",
      holds: [flag(), writer.unanswered],
      send: (pressed: Pressed<string>) => {
        pressed.taken = true;
        sent.push({ words: pressed.message, mode: thread.written.at(-1) ?? "default" });
      },
      giveBack: () => {},
    });
    await ticks();
    expect(sent).toEqual([]);
    thread.asked[0]!.answer({ ok: true });
    await going;
    expect(sent).toEqual([{ words: "plan this", mode: "plan" }]);
  });
});
