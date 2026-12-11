import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadTimelineSessionOption } from "@bb/server-contract";
import {
  createCommittedStateObserver,
  readExecutionSelection,
  sessionOptionChanges,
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
        sessionOptions: {},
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
        sessionOptions: { daybreak: true, mode: "plan" },
      }),
    ).toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "full",
      experimental_sessionOptions: { daybreak: true, mode: "plan" },
    });
  });
});

describe("sessionOptionChanges", () => {
  const base = {
    label: "Option",
    description: null,
    category: null,
    pendingValue: null,
  };
  const options: ThreadTimelineSessionOption[] = [
    { ...base, id: "daybreak", type: "boolean", value: false },
    {
      ...base,
      id: "mode",
      category: "mode",
      type: "select",
      value: "build",
      values: [
        { id: "build", label: "Build", description: null, group: null },
        { id: "plan", label: "Plan", description: null, group: null },
      ],
    },
  ];

  it("keeps only offered options (including mode-category) whose requested value is accepted and differs", () => {
    expect(
      sessionOptionChanges(
        options,
        { daybreak: false, mode: "build" },
        { daybreak: true, mode: "build", unknown: true },
      ),
    ).toEqual([["daybreak", true]]);
    expect(
      sessionOptionChanges(
        options,
        { daybreak: false, mode: "build" },
        { daybreak: "yes", mode: "missing" },
      ),
    ).toEqual([]);
    expect(
      sessionOptionChanges(
        options,
        { daybreak: true, mode: "build" },
        { daybreak: false, mode: "plan" },
      ),
    ).toEqual([
      ["daybreak", false],
      ["mode", "plan"],
    ]);
  });
});
