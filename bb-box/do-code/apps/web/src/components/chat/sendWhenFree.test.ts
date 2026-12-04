import { describe, expect, it } from "vite-plus/test";

import {
  flag,
  sendLine,
  wordsGivenBack,
  type Flag,
  type Pressed,
} from "./sendWhenFree";

const ticks = async (count = 10) => {
  for (let tick = 0; tick < count; tick++) await Promise.resolve();
};

/**
 * The page as far as the line sees it: a composer that can be edited after a press, and a sender
 * that takes what it is handed (the press's message, never the composer), as ChatView's does.
 */
function page() {
  const inFlight = flag();
  const busy = flag();
  const line = sendLine<string>();
  const composer = { words: "" };
  const sent: Array<{ id: string; words: string }> = [];
  let ids = 0;
  const send = (pressed: Pressed<string>) => {
    if (pressed.cancelled) return;
    pressed.taken = true;
    sent.push({ id: pressed.id, words: pressed.message });
  };
  const giveBack = (words: string) => {
    composer.words = wordsGivenBack([words], composer.words);
  };
  /** A press of Send: now, if nothing holds it; else held, as the composer says at the press. */
  const press = (holds: ReadonlyArray<Flag> = [inFlight, busy]) => {
    const words = composer.words;
    const id = `m${++ids}`;
    if (!line.mustWait(holds)) {
      sent.push({ id, words });
      composer.words = "";
      return Promise.resolve();
    }
    composer.words = "";
    return line.hold({ id, message: words, holds, send, giveBack });
  };
  /** Stop, or leaving the thread: what waits goes back to the composer. */
  const cancel = () => {
    composer.words = wordsGivenBack(line.cancel(), composer.words);
  };
  return { inFlight, busy, line, composer, sent, press, cancel };
}

describe("a send that waits", () => {
  it("is sent at once when nothing holds it", async () => {
    const one = page();
    one.composer.words = "hello";
    await one.press();
    expect(one.sent).toEqual([{ id: "m1", words: "hello" }]);
  });

  it("sends what was pressed, not what the composer says by then", async () => {
    const one = page();
    one.inFlight.current = true;
    one.composer.words = "And one more thing";
    const going = one.press();
    expect(one.composer.words).toBe("");
    expect(one.line.waiting().map((pressed) => pressed.message)).toEqual([
      "And one more thing",
    ]);
    one.composer.words = "something else, written after";
    one.inFlight.current = false;
    await going;
    expect(one.sent).toEqual([{ id: "m1", words: "And one more thing" }]);
    expect(one.composer.words).toBe("something else, written after");
    expect(one.line.waiting()).toEqual([]);
  });

  it("waits for the earlier send's answer, then for the page to have shown its run", async () => {
    const one = page();
    one.inFlight.current = true;
    one.busy.current = true;
    one.composer.words = "later";
    const going = one.press();
    // Answered, but the thread has not shown the run yet: the page would still refuse it.
    one.inFlight.current = false;
    await ticks();
    expect(one.sent).toEqual([]);
    one.busy.current = false;
    await going;
    expect(one.sent.map((sent) => sent.words)).toEqual(["later"]);
  });

  it("pressed on a thread just opened, before its messages are in, waits for them", async () => {
    const one = page();
    // ChatView's hold for a thread whose messages are still loading (onComposerSendWhenFree).
    const loading = flag(true);
    one.composer.words = "/tool visual {}";
    const going = one.press([one.inFlight, one.busy, loading]);
    expect(one.composer.words).toBe("");
    await ticks();
    expect(one.sent).toEqual([]);
    loading.current = false;
    await going;
    expect(one.sent.map((sent) => sent.words)).toEqual(["/tool visual {}"]);
  });

  it("sends nothing after Stop, and gives the words back", async () => {
    const one = page();
    one.busy.current = true;
    one.composer.words = "queued while it ran";
    const going = one.press();
    one.composer.words = "and this";
    one.cancel();
    expect(one.composer.words).toBe("queued while it ran\n\nand this");
    one.busy.current = false;
    await going;
    await ticks();
    expect(one.sent).toEqual([]);
  });

  it("A to B to A sends A's message once", async () => {
    const one = page();
    one.inFlight.current = true;
    one.composer.words = "for A";
    const going = one.press();
    // To B: what waits in A is cancelled, its words kept in A's composer.
    one.cancel();
    // Back to A, and A's first send is answered.
    one.inFlight.current = false;
    await going;
    expect(one.sent).toEqual([]);
    expect(one.composer.words).toBe("for A");
    await one.press();
    expect(one.sent).toEqual([{ id: "m2", words: "for A" }]);
  });

  it("a second press waits behind the first, in order", async () => {
    const one = page();
    one.inFlight.current = true;
    one.composer.words = "first";
    const first = one.press();
    one.composer.words = "second";
    const second = one.press();
    expect(one.line.waiting().map((pressed) => pressed.message)).toEqual([
      "first",
      "second",
    ]);
    // A send that, like the page's, holds the next until it is answered.
    one.inFlight.current = false;
    await first;
    expect(one.sent.map((sent) => sent.words)).toEqual(["first"]);
    await second;
    expect(one.sent.map((sent) => sent.words)).toEqual(["first", "second"]);
    // Even with nothing held, a press behind waiting ones waits its turn.
    one.busy.current = true;
    one.composer.words = "third";
    const third = one.press();
    one.composer.words = "fourth";
    const fourth = one.press();
    one.busy.current = false;
    await Promise.all([third, fourth]);
    expect(one.sent.map((sent) => sent.words)).toEqual([
      "first",
      "second",
      "third",
      "fourth",
    ]);
  });

  it("a message the page refuses when its turn comes is given back", async () => {
    const inFlight = flag(true);
    const line = sendLine<string>();
    const back: string[] = [];
    const going = line.hold({
      id: "m1",
      message: "refused",
      holds: [inFlight],
      send: () => {},
      giveBack: (words) => void back.push(words),
    });
    inFlight.current = false;
    await going;
    expect(back).toEqual(["refused"]);
  });

  it("Stop while its turn has come but before it is on its way gives it back once", async () => {
    const line = sendLine<string>();
    const back: string[] = [];
    let release = () => {};
    const going = line.hold({
      id: "m1",
      message: "on its way",
      holds: [],
      // The page's send: it uploads first, and is not taken if cancelled meanwhile.
      send: async (pressed) => {
        await new Promise<void>((resolve) => (release = resolve));
        if (!pressed.cancelled) pressed.taken = true;
      },
      giveBack: (words) => void back.push(words),
    });
    await ticks();
    expect(line.cancel()).toEqual([]);
    release();
    await going;
    expect(back).toEqual(["on its way"]);
  });
});

describe("a draft's send that waits", () => {
  // A draft has no queued row: the press alone waits, its words left in view in the composer, and
  // what is sent is what the composer says when its turn comes.
  it("keeps the words in view, sends the composer at its turn, and gives nothing back", async () => {
    const inFlight = flag(true);
    const line = sendLine<"press">();
    const composer = { words: "second message" };
    const sent: string[] = [];
    const going = line.hold({
      id: "m1",
      message: "press",
      holds: [inFlight],
      send: (pressed) => {
        sent.push(composer.words);
        composer.words = "";
        pressed.taken = true;
      },
      giveBack: () => {},
    });
    expect(composer.words).toBe("second message");
    composer.words = "second message, added to";
    inFlight.current = false;
    await going;
    expect(sent).toEqual(["second message, added to"]);
    expect(line.waiting()).toEqual([]);
  });
});

describe("wordsGivenBack", () => {
  it("puts what waited first, then what was written since", () => {
    expect(wordsGivenBack(["one", "two"], "")).toBe("one\n\ntwo");
    expect(wordsGivenBack([], "now")).toBe("now");
    expect(wordsGivenBack(["one"], "  ")).toBe("one");
  });
});
