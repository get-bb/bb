import { afterEach, describe, expect, it, vi } from "vitest";
import { createBbSdk } from "../src/core.js";
import { createHttpTransport } from "../src/transport-http.js";

const scope = {
  hostId: "host",
  instanceId: "window",
  generation: "generation",
  threadId: "thread",
};
afterEach(() => vi.useRealTimers());

describe("desktop browser SDK", () => {
  it("does not overlap polls or deliver results after disposal", async () => {
    vi.useFakeTimers();
    let resolve: (value: Response) => void = () => {
      throw new Error("Not started");
    };
    const fetch = vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://bb.test",
        runtime: "node",
        fetch,
      }),
    });
    const onChange = vi.fn();
    const onError = vi.fn();
    const subscription = sdk.experimental_desktopBrowsers.subscribe({
      ...scope,
      onChange,
      onError,
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetch).toHaveBeenCalledTimes(1);
    subscription.dispose();
    resolve(Response.json({ tabs: [] }));
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
