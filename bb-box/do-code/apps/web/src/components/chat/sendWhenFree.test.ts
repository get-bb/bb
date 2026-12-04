import { describe, expect, it } from "vite-plus/test";

import { flag, sendWhenFree } from "./sendWhenFree";

const press = () => ({ preventDefault: () => {} });

describe("sendWhenFree", () => {
  it("sends at once when nothing holds it, with the press's event", async () => {
    const sent: unknown[] = [];
    const event = press();
    await sendWhenFree({
      inFlight: flag(),
      busy: flag(),
      event,
      stillHere: () => true,
      send: (e) => void sent.push(e),
    });
    expect(sent).toEqual([event]);
  });

  it("waits for the earlier send's answer, then for the page to have shown its run", async () => {
    const inFlight = flag(true);
    const busy = flag(true);
    const sent: unknown[] = [];
    const going = sendWhenFree({
      inFlight,
      busy,
      event: press(),
      stillHere: () => true,
      send: (e) => void sent.push(e ?? "later"),
    });
    await Promise.resolve();
    // Answered, but the thread has not shown the run yet: the page would still refuse it.
    inFlight.current = false;
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(sent).toEqual([]);
    busy.current = false;
    await going;
    expect(sent).toEqual(["later"]);
  });

  it("waits for a send acknowledged before it was answered", async () => {
    const inFlight = flag(true);
    const busy = flag(false);
    const sent: string[] = [];
    const going = sendWhenFree({
      inFlight,
      busy,
      event: undefined,
      stillHere: () => true,
      send: () => void sent.push("sent"),
    });
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    expect(sent).toEqual([]);
    inFlight.current = false;
    await going;
    expect(sent).toEqual(["sent"]);
  });

  it("does not send into another thread the person went to meanwhile", async () => {
    const busy = flag(true);
    let here = true;
    const sent: string[] = [];
    const going = sendWhenFree({
      inFlight: flag(),
      busy,
      event: undefined,
      stillHere: () => here,
      send: () => void sent.push("sent"),
    });
    here = false;
    busy.current = false;
    expect(await going).toBeUndefined();
    expect(sent).toEqual([]);
  });
});
