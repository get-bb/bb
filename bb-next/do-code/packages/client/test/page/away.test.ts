// While Do Code's backend is away (a call did not reach it, or a thread at work went quiet), the
// page's reads wait to hear from it, for a while; a read that waits is given up, and never sent,
// when what made it lets go or the person leaves the thread it is about. What the person does
// (a send, a stop) is sent at once (index.ts, `WAITS_WHILE_AWAY`).
import { afterEach, describe, expect, it, vi } from "vitest";
import { GivenUp, Unreached } from "../../src/page/calls.ts";
import { createPage } from "../../src/page/index.ts";
import { THREAD } from "./harness.ts";
import { pageHost } from "./page-host.ts";

/** A page whose backend was just found away: a call of its own did not reach it. */
const awayPage = async () => {
  const backend = pageHost();
  const page = createPage(backend.host);
  backend.away(true);
  await expect(page.call("threads.list", {})).rejects.toBeInstanceOf(Unreached);
  backend.away(false);
  const viewer = (await page.session.viewer())!;
  return { backend, page, viewer };
};

afterEach(() => void vi.useRealTimers());

describe("the page while its backend is away", () => {
  it("sends what the person does at once, with its request id", async () => {
    vi.useFakeTimers();
    const { backend, page } = await awayPage();
    const sending = page.call("threads.send", { threadId: THREAD, requestId: "req_1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.sentOf("threads.send").map((call) => call.input["requestId"])).toEqual([
      "req_1",
    ]);
    await sending;
  });

  it("holds a read until the backend is heard from", async () => {
    vi.useFakeTimers();
    const { backend, page } = await awayPage();
    await page.followWorkspace("ws_1", { event() {}, closed() {} });
    const before = backend.sentOf("threads.list").length;
    const reading = page.call("threads.list", {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(backend.sentOf("threads.list")).toHaveLength(before);
    backend.topic("member", "user_1")?.event({ type: "thread.deleted", threadId: "thr_9" });
    await vi.advanceTimersByTimeAsync(0);
    expect(backend.sentOf("threads.list")).toHaveLength(before + 1);
    await reading;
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

  it("takes hold only once the link to the platform is open again: until then it is down", async () => {
    vi.useFakeTimers();
    const backend = pageHost();
    const page = createPage(backend.host);
    await page.session.viewer();
    backend.link("reconnecting");
    // A try within the connection's time for one: refused, so the page says it is reconnecting.
    const first = page.hold();
    const refused = expect(first).rejects.toBeInstanceOf(Unreached);
    await vi.advanceTimersByTimeAsync(12_000);
    await refused;
    // Another try, while it is still down, takes hold the moment it is open again.
    let held: (() => void) | undefined;
    void page.hold().then((release) => void (held = release));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(held).toBeUndefined();
    backend.link("live");
    await vi.advanceTimersByTimeAsync(0);
    expect(held).toBeTypeOf("function");
    held?.();
  });

  it("never sends a read that waits once what made it lets go", async () => {
    vi.useFakeTimers();
    const { backend, viewer } = await awayPage();
    const abort = new AbortController();
    const reading = viewer.call("threads.get", { threadId: "thr_9" }, { signal: abort.signal });
    const refused = expect(reading).rejects.toBeInstanceOf(GivenUp);
    await vi.advanceTimersByTimeAsync(1_000);
    abort.abort();
    await refused;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backend.sentOf("threads.get")).toHaveLength(0);
  });

  it("never sends a read about a thread that waits once the person leaves the thread", async () => {
    const backend = pageHost();
    const page = createPage(backend.host);
    const views = (await page.threadViews())!;
    let status = "";
    const leave = views.follow(THREAD, (thread) => void (status = thread.status));
    await expect.poll(() => status).toBe("live");
    vi.useFakeTimers();
    backend.away(true);
    await expect(page.call("threads.list", {})).rejects.toBeInstanceOf(Unreached);
    backend.away(false);
    const viewer = (await page.session.viewer())!;
    const reading = viewer.call("threads.history", { threadId: THREAD });
    const refused = expect(reading).rejects.toBeInstanceOf(GivenUp);
    await vi.advanceTimersByTimeAsync(1_000);
    leave();
    await refused;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backend.sentOf("threads.history")).toHaveLength(0);
  });
});
