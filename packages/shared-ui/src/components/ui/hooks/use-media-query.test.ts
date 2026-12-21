// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { subscribeMediaQuery } from "./use-media-query.js";

const QUERY = "(max-width: 767px)";

function stubMatchMedia() {
  const mql = {
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => mql),
  );
  return mql;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("subscribeMediaQuery", () => {
  it("notifies on window resize when the query's change event is missed (page zoom)", () => {
    stubMatchMedia();
    const notify = vi.fn();
    const unsubscribe = subscribeMediaQuery(QUERY, notify);

    window.dispatchEvent(new Event("resize"));
    expect(notify).toHaveBeenCalledTimes(1);

    unsubscribe();
    window.dispatchEvent(new Event("resize"));
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
