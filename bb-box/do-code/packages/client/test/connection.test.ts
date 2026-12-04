// The page's connection to the gateway: its tries, its waits and what it says, as Do Code's
// connection supervisor did them before it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectionHeadline,
  createConnection,
  presentConnection,
  retryDelayMs,
  type ConnectionLease,
  type ConnectionState,
  type NetworkStatus,
} from "../src/connection.ts";

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

/** A gateway the test answers each try of by hand. */
function gateway(options: { desired?: boolean; network?: NetworkStatus } = {}) {
  const tries: Array<(answer: "in" | "refused") => void> = [];
  const held: string[] = [];
  let network: NetworkStatus = options.network ?? "online";
  const connection = createConnection({
    label: "Do Code",
    network: () => network,
    random: () => 0,
    ...(options.desired === undefined ? {} : { desired: options.desired }),
    open: () =>
      new Promise<ConnectionLease | undefined>((resolve) => {
        tries.push((answer) => {
          if (answer === "refused") return resolve(undefined);
          const name = `lease ${tries.length}`;
          held.push(name);
          resolve(() => held.splice(held.indexOf(name), 1));
        });
      }),
  });
  const seen: ConnectionState[] = [];
  connection.subscribe((state) => seen.push(state));
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    connection,
    tries,
    held,
    seen,
    settle,
    setNetwork(next: NetworkStatus) {
      network = next;
      connection.networkChanged(next);
    },
    async answer(how: "in" | "refused") {
      await settle();
      tries.at(-1)!(how);
      await settle();
    },
    phase: () => connection.state().phase,
  };
}

describe("the page's connection", () => {
  it("connects once the gateway answers, and holds what it follows until it lets go", async () => {
    const page = gateway();
    expect(page.connection.state()).toMatchObject({
      phase: "connecting",
      attempt: 1,
      generation: 1,
    });
    await page.answer("in");
    expect(page.connection.state()).toMatchObject({
      phase: "connected",
      attempt: 1,
      generation: 1,
      lastFailure: null,
    });
    expect(page.held).toEqual(["lease 1"]);
    page.connection.setDesired(false);
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "available",
      desired: false,
      attempt: 0,
    });
    expect(page.held).toEqual([]);
    page.connection.setDesired(true);
    await page.answer("in");
    expect(page.connection.state()).toMatchObject({
      phase: "connected",
      generation: 2,
    });
    expect(page.held).toEqual(["lease 2"]);
  });

  it("waits longer after each failed try, says why, and tries again", async () => {
    const page = gateway();
    await page.answer("refused");
    expect(page.connection.state()).toEqual({
      desired: true,
      network: "online",
      phase: "backoff",
      attempt: 1,
      generation: 0,
      lastFailure: { reason: "transport", message: "Do Code did not answer." },
      retryAt: 1_000,
    });
    expect(presentConnection(page.connection.state())).toEqual({
      phase: "reconnecting",
      error: "Do Code did not answer.",
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(page.tries).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.connection.state()).toMatchObject({
      phase: "connecting",
      attempt: 2,
    });
    expect(presentConnection(page.connection.state()).phase).toBe(
      "reconnecting",
    );
    await page.answer("refused");
    expect(page.connection.state()).toMatchObject({
      phase: "backoff",
      attempt: 2,
      retryAt: 1_000 + 2_000,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await page.answer("in");
    expect(page.connection.state()).toMatchObject({
      phase: "connected",
      attempt: 3,
      lastFailure: null,
    });
  });

  it("a connection that drops tries again without saying it failed, and lets go of what it held", async () => {
    const page = gateway();
    await page.answer("in");
    page.connection.lost();
    await page.settle();
    expect(page.held).toEqual([]);
    expect(page.connection.state()).toMatchObject({
      phase: "backoff",
      attempt: 1,
      generation: 1,
      lastFailure: null,
    });
    expect(presentConnection(page.connection.state())).toEqual({
      phase: "reconnecting",
      error: null,
    });
    expect(connectionHeadline(page.connection.state(), "Do Code")).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    await page.answer("in");
    expect(page.connection.state()).toMatchObject({
      phase: "connected",
      generation: 2,
    });
    // A connection that lasted starts the next failures' waits from the first.
    await vi.advanceTimersByTimeAsync(30_000);
    page.connection.lost();
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "backoff",
      attempt: 2,
      retryAt: 31_000 + 1_000,
    });
  });

  it("waits for the network while the browser is offline, and tries at once when it is back", async () => {
    const page = gateway();
    await page.answer("refused");
    page.setNetwork("offline");
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "offline",
      network: "offline",
      attempt: 2,
    });
    expect(presentConnection(page.connection.state())).toEqual({
      phase: "offline",
      error: null,
    });
    expect(connectionHeadline(page.connection.state(), "Do Code")).toBe(
      "This device is offline",
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.tries).toHaveLength(1);
    page.setNetwork("online");
    await page.settle();
    expect(page.tries).toHaveLength(2);
    expect(page.connection.state()).toMatchObject({
      phase: "connecting",
      attempt: 2,
    });
  });

  it("a connection the browser's going offline dropped waits once, then waits for the network", async () => {
    const page = gateway();
    await page.answer("in");
    // As the browser says it: the page loses the gateway and the network goes, in one moment.
    page.connection.lost();
    page.setNetwork("offline");
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "backoff",
      network: "offline",
      lastFailure: null,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(page.connection.state()).toMatchObject({ phase: "offline" });
    expect(page.tries).toHaveLength(1);
  });

  it("starts offline on a page loaded offline, and not at all on a page not wanting it", async () => {
    expect(gateway({ network: "offline" }).connection.state()).toMatchObject({
      phase: "offline",
      attempt: 1,
    });
    const away = gateway({ desired: false });
    await away.settle();
    expect(away.connection.state()).toMatchObject({
      phase: "available",
      desired: false,
    });
    expect(away.tries).toHaveLength(0);
  });

  it("tries again at once from the first wait when asked, or when the person comes back", async () => {
    const page = gateway();
    await page.answer("refused");
    await vi.advanceTimersByTimeAsync(1_000);
    await page.answer("refused");
    page.connection.retryNow();
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "connecting",
      attempt: 1,
      lastFailure: null,
    });
    await page.answer("refused");
    await vi.advanceTimersByTimeAsync(1_000);
    await page.answer("refused");
    expect(page.connection.state()).toMatchObject({ attempt: 2 });
    page.connection.wakeup();
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "connecting",
      attempt: 1,
    });
    expect(page.connection.state().lastFailure?.message).toBe(
      "Do Code did not answer.",
    );
  });

  it("gives up on a try that does not answer, and lets go of what it brings later", async () => {
    const page = gateway();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(page.connection.state()).toMatchObject({
      phase: "backoff",
      lastFailure: {
        reason: "timeout",
        message: "Do Code did not respond during connection setup.",
      },
    });
    page.tries[0]!("in");
    await page.settle();
    expect(page.held).toEqual([]);
    expect(connectionHeadline(page.connection.state(), "Do Code")).toBe(
      "Do Code did not answer",
    );
  });

  it("lets go during a try when the browser goes offline, and a try lost on the way failed", async () => {
    const page = gateway();
    page.setNetwork("offline");
    await page.settle();
    expect(page.phase()).toBe("offline");
    page.tries[0]!("in");
    await page.settle();
    expect(page.held).toEqual([]);
    page.setNetwork("online");
    await page.settle();
    page.connection.lost();
    await page.settle();
    expect(page.connection.state()).toMatchObject({
      phase: "backoff",
      lastFailure: { reason: "transport" },
    });
  });

  it("is closed for good", async () => {
    const page = gateway();
    await page.answer("in");
    page.connection.close();
    await page.settle();
    expect(page.held).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.tries).toHaveLength(1);
  });
});

describe("the wait before the next try", () => {
  it("is in the upper half of a ceiling that doubles from two seconds to fifteen", () => {
    expect(
      [0, 1, 2, 3, 4, 5].map((failures) => retryDelayMs(failures, 0)),
    ).toEqual([1_000, 2_000, 4_000, 7_500, 7_500, 7_500]);
    expect(retryDelayMs(0, 0.999_999)).toBe(2_000);
    expect(retryDelayMs(9, 0.5)).toBe(11_250);
  });
});
