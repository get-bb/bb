// While Do Code's backend is away (the platform said it stopped, or the frame's link to the
// platform is down), the page's reads wait until it is back; a read that waits is given up, and
// never sent, when what made it lets go or the person leaves the thread it is about. What the
// person does (a send, a stop) is sent at once (index.ts, `WAITS_WHILE_AWAY`). A call that did not
// reach the backend is not taken for away: only the platform's word says when it is back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GivenUp, Unreached } from "../../src/page/calls.ts";
import { createPage } from "../../src/page/index.ts";
import { THREAD } from "./harness.ts";
import { pageHost } from "./page-host.ts";

/** A page whose backend the platform just said stopped. */
const awayPage = async () => {
  const backend = pageHost();
  const page = createPage(backend.host);
  const viewer = (await page.session.viewer())!;
  backend.backend("stopped");
  return { backend, page, viewer };
};

afterEach(() => void vi.useRealTimers());

describe("the page while its backend is away", () => {
  it("drops its connection when the platform says the backend stopped, and is told when it runs again", async () => {
    const backend = pageHost();
    const page = createPage(backend.host);
    await page.session.viewer();
    let dropped = 0;
    let back = 0;
    page.onDropped(() => void dropped++);
    page.onBack(() => void back++);
    backend.backend("stopped");
    expect([dropped, back]).toEqual([1, 0]);
    backend.backend("running");
    expect([dropped, back]).toEqual([1, 1]);
  });

  it("sends what the person does at once, with its request id", async () => {
    vi.useFakeTimers();
    const { backend, page } = await awayPage();
    backend.away(false);
    const sending = page.call("threads.send", {
      threadId: THREAD,
      requestId: "req_1",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      backend.sentOf("threads.send").map((call) => call.input["requestId"]),
    ).toEqual(["req_1"]);
    await sending;
  });

  it("holds a read until the platform says the backend runs again, however long that is", async () => {
    vi.useFakeTimers();
    const { backend, page } = await awayPage();
    const before = backend.sentOf("threads.list").length;
    const reading = page.call("threads.list", {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.sentOf("threads.list")).toHaveLength(before);
    backend.backend("running");
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.sentOf("threads.list")).toHaveLength(before + 1);
    await reading;
  });

  it("does not take a call that did not reach the backend for away: the next read is sent", async () => {
    const backend = pageHost();
    const page = createPage(backend.host);
    await page.session.viewer();
    backend.away(true);
    await expect(page.call("threads.list", {})).rejects.toBeInstanceOf(
      Unreached,
    );
    backend.away(false);
    await page.call("threads.list", {});
    expect(backend.sentOf("threads.list")).toHaveLength(2);
  });

  it("holds a read while the link to the platform is down, and sends it once it is open again", async () => {
    vi.useFakeTimers();
    const backend = pageHost();
    const page = createPage(backend.host);
    await page.session.viewer();
    backend.link("reconnecting");
    const reading = page.call("threads.list", {});
    await vi.advanceTimersByTimeAsync(5_000);
    expect(backend.sentOf("threads.list")).toHaveLength(0);
    // Open again: an idle backend publishes nothing, and nothing more is waited for.
    backend.link("live");
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.sentOf("threads.list")).toHaveLength(1);
    await reading;
  });

  it("refuses a try of its connection at once while away, and takes hold once it is back", async () => {
    const { backend, page } = await awayPage();
    await expect(page.hold()).rejects.toBeInstanceOf(Unreached);
    backend.link("reconnecting");
    backend.backend("running");
    // Running, but the link is still down: still away.
    await expect(page.hold()).rejects.toBeInstanceOf(Unreached);
    backend.link("live");
    const held = await page.hold();
    expect(held).toBeTypeOf("function");
    held?.();
  });

  it("never sends a read that waits once what made it lets go", async () => {
    vi.useFakeTimers();
    const { backend, viewer } = await awayPage();
    const abort = new AbortController();
    const reading = viewer.call(
      "threads.get",
      { threadId: "thr_9" },
      { signal: abort.signal },
    );
    const refused = expect(reading).rejects.toBeInstanceOf(GivenUp);
    await vi.advanceTimersByTimeAsync(1_000);
    abort.abort();
    await refused;
    backend.backend("running");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backend.sentOf("threads.get")).toHaveLength(0);
  });

  it("never sends a read about a thread that waits once the person leaves the thread", async () => {
    const backend = pageHost();
    const page = createPage(backend.host);
    const views = (await page.threadViews())!;
    let status = "";
    const leave = views.follow(
      THREAD,
      (thread) => void (status = thread.status),
    );
    await expect.poll(() => status).toBe("live");
    vi.useFakeTimers();
    backend.backend("stopped");
    const viewer = (await page.session.viewer())!;
    const reading = viewer.call("threads.history", { threadId: THREAD });
    const refused = expect(reading).rejects.toBeInstanceOf(GivenUp);
    await vi.advanceTimersByTimeAsync(1_000);
    leave();
    await refused;
    backend.backend("running");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backend.sentOf("threads.history")).toHaveLength(0);
  });
});
