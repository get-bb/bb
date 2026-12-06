// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSendAfterFirstOutput } from "./useSendAfterFirstOutput";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useSendAfterFirstOutput", () => {
  it("never sends for providers without a terminal connect flow", () => {
    const send = vi.fn();
    renderHook(() =>
      useSendAfterFirstOutput({
        enabled: false,
        hasOutput: true,
        settleMs: 0,
        send,
      }),
    );

    vi.advanceTimersByTime(5_000);
    expect(send).not.toHaveBeenCalled();
  });
});
