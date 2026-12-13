import type { ThreadListEntry } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { toPluginSidebarThread } from "./plugin-sidebar-threads";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";

function makeThread(overrides: Partial<ThreadListEntry> = {}): ThreadListEntry {
  return makeThreadListEntry({
    id: "thr_1",
    projectId: "proj_1",
    title: "A thread",
    titleFallback: "A thread",
    lastReadAt: 10,
    latestAttentionAt: 5,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  });
}

describe("toPluginSidebarThread", () => {
  it("exposes child completion activity independently of unread attention", () => {
    const mapped = toPluginSidebarThread(
      makeThread({
        parentThreadId: "parent",
        latestAttentionAt: 5,
        lastReadAt: 10,
        statusChangedAt: 20,
        updatedAt: 30,
      }),
    );
    expect(mapped.experimental_statusChangedAt).toBe(20);
    expect(mapped.isUnread).toBe(false);
    expect(mapped.indicator).toBe("none");
  });

  it("exposes the environments a thread without its own works in", () => {
    const mapped = toPluginSidebarThread(
      makeThread({
        environmentId: null,
        workEnvironmentIds: ["env_made", "env_attached"],
      }),
    );
    expect(mapped.environment).toBeNull();
    expect(mapped.experimental_workEnvironmentIds).toEqual([
      "env_made",
      "env_attached",
    ]);
  });

  it("resolves the display title through the same rules bb's row uses", () => {
    expect(toPluginSidebarThread(makeThread()).displayTitle).toBe("A thread");
    expect(
      toPluginSidebarThread(
        makeThread({ title: null, titleFallback: "Fallback" }),
      ).displayTitle,
    ).toBe("Fallback");
    expect(
      toPluginSidebarThread(
        makeThread({ id: "thr_abcdefghij", title: null, titleFallback: null }),
      ).displayTitle,
    ).toBe("Thread thr_abcd");

    const resources = {
      sectionNamesById: new Map([["sec_s7cpc2p3q4", "Slop Cop"]]),
      projectNamesById: new Map([["proj_appappapp2", "bb"]]),
      threadById: new Map(),
    };
    expect(
      toPluginSidebarThread(
        makeThread({
          title: "Review @section:sec_s7cpc2p3q4 in @project:proj_appappapp2",
        }),
        new Map(),
        resources,
      ).displayTitle,
    ).toBe("Review Slop Cop in bb");
  });

  it("reports an unread failure as an error indicator", () => {
    const mapped = toPluginSidebarThread(
      makeThread({ status: "error", lastReadAt: 1, latestAttentionAt: 9 }),
    );
    expect(mapped.indicator).toBe("unread-error");
    expect(mapped.isUnread).toBe(true);
  });

  it("reports unread child threads as unread", () => {
    const mapped = toPluginSidebarThread(
      makeThread({
        parentThreadId: "thr_parent",
        lastReadAt: 1,
        latestAttentionAt: 9,
      }),
    );
    expect(mapped.isUnread).toBe(true);
    expect(mapped.indicator).toBe("none");
  });

  it("reports queued work as its own indicators", () => {
    const failed = toPluginSidebarThread(makeThread({ queuedWork: "failed" }));
    expect(failed.queuedWork).toBe("failed");
    expect(failed.indicator).toBe("queued-failed");
    expect(failed.indicatorLabel).toBe("Queued message failed to send");

    const waiting = toPluginSidebarThread(
      makeThread({ queuedWork: "waiting" }),
    );
    expect(waiting.queuedWork).toBe("waiting");
    expect(waiting.indicator).toBe("queued-waiting");

    const unreadAndFailed = toPluginSidebarThread(
      makeThread({ queuedWork: "failed", lastReadAt: 1, latestAttentionAt: 9 }),
    );
    expect(unreadAndFailed.indicator).toBe("queued-failed");
  });

  it("falls back to the host id when the machine is unknown", () => {
    const mapped = toPluginSidebarThread(
      makeThread({ environmentHostId: "host_gone" }),
      new Map(),
    );
    expect(mapped.host).toEqual({
      id: "host_gone",
      name: "host_gone",
      experimental_icon: "machine:unknown",
    });
  });
});
