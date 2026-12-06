import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCommittedStateObserver,
  readExecutionSelection,
} from "./composer-selection-settle";

interface State {
  version: number;
  isSettled: boolean;
}

describe("createCommittedStateObserver", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves waiters as soon as a published state satisfies them", async () => {
    const observer = createCommittedStateObserver<State>();
    const settled = observer.waitUntil(
      (state) => state.version >= 2 && state.isSettled,
      Date.now() + 10_000,
    );
    observer.publish({ version: 1, isSettled: true });
    observer.publish({ version: 2, isSettled: false });
    observer.publish({ version: 2, isSettled: true });
    await expect(settled).resolves.toEqual({ version: 2, isSettled: true });
    await expect(
      observer.waitUntil((state) => state.version >= 1, Date.now() + 10_000),
    ).resolves.toEqual({ version: 2, isSettled: true });
  });
});

describe("readExecutionSelection", () => {
  it("omits empty selections and unsupported tiers", () => {
    expect(
      readExecutionSelection({
        selectedProviderId: "",
        selectedThreadModel: "",
        reasoningLevel: "medium",
        serviceTier: "fast",
        supportsServiceTier: false,
        permissionMode: "auto",
      }),
    ).toEqual({ reasoningLevel: "medium", permissionMode: "auto" });
    expect(
      readExecutionSelection({
        selectedProviderId: "codex",
        selectedThreadModel: "gpt-5",
        reasoningLevel: "high",
        serviceTier: "fast",
        supportsServiceTier: true,
        permissionMode: "full",
      }),
    ).toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "full",
    });
  });
});
