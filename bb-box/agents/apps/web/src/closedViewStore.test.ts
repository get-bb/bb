import { scopeThreadRef } from "~/model/environment";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  type PreviewSessionSnapshot,
  ThreadId,
} from "@bb-box/agents-shared/types";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { type ClosedViewEntry, useClosedViewStore } from "./closedViewStore";

const refA = scopeThreadRef(ThreadId.make("thread-A"));
const refB = scopeThreadRef(ThreadId.make("thread-B"));
const diff = (threadRef: typeof refA) =>
  ({
    kind: "panel-tab",
    threadRef,
    surface: { kind: "diff", id: "diff" },
  }) as const;

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
});

const snapshot: PreviewSessionSnapshot = {
  threadId: refA.threadId,
  tabId: "private-tab",
  profileId: INCOGNITO_BROWSER_PROFILE_ID,
  navStatus: {
    _tag: "Success",
    url: "https://private.example",
    title: "Private page",
  },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-10-06T17:00:00.000Z",
};

describe("closedViewStore", () => {
  it.each([
    null,
    {},
    { entries: null },
    { entries: {} },
    { entries: "invalid" },
  ])(
    "rehydrates malformed older history %j as empty history",
    async (state) => {
      useClosedViewStore.getState().remember(diff(refA));
      const { storage, name } = useClosedViewStore.persist.getOptions();
      await storage!.setItem(name!, {
        state: state as { entries: ClosedViewEntry[] },
        version: 0,
      });
      await useClosedViewStore.persist.rehydrate();
      expect(useClosedViewStore.persist.hasHydrated()).toBe(true);
      expect(useClosedViewStore.getState().entries).toEqual([]);
      expect(await storage!.getItem(name!)).toEqual({
        state: { entries: [] },
        version: 2,
      });
    },
  );

  it.each([
    { id: "bad", kind: "browser", threadRef: refA, snapshot: {} },
    {
      id: "bad",
      kind: "browser",
      threadRef: refA,
      snapshot: { ...snapshot, profileId: "default" },
    },
    { id: "bad", kind: "panel-tab", surface: { kind: "diff", id: "diff" } },
    { id: "bad", kind: "panel-tab", threadRef: refA },
    {
      id: "bad",
      kind: "panel-tab",
      threadRef: {},
      surface: { kind: "diff", id: "diff" },
    },
    { id: "bad", kind: "panel-tab", threadRef: refA, surface: {} },
    {
      id: "bad",
      kind: "panel-tab",
      threadRef: refA,
      surface: { kind: "file", id: "file:x" },
    },
    {
      id: "bad",
      kind: "panel-tab",
      threadRef: refA,
      surface: {
        kind: "pull-request",
        id: "pull-request:x",
        repository: "owner/repo",
        number: 1,
      },
    },
    // A browser tab, or a pull request's detail tab, which there are no longer: dropped from
    // what was saved.
    {
      id: "old",
      kind: "panel-tab",
      threadRef: refA,
      surface: {
        kind: "pull-request",
        id: "pull-request:x",
        projectId: "project",
        repository: "owner/repo",
        number: 1,
      },
    },
  ])(
    "discards incomplete saved views %j while retaining valid history",
    async (entry) => {
      const id = useClosedViewStore.getState().remember(diff(refA));
      const { storage, name } = useClosedViewStore.persist.getOptions();
      await storage!.setItem(name!, {
        state: {
          entries: [
            entry as ClosedViewEntry,
            ...useClosedViewStore.getState().entries,
          ],
        },
        version: 1,
      });
      await useClosedViewStore.persist.rehydrate();
      expect(useClosedViewStore.persist.hasHydrated()).toBe(true);
      expect(useClosedViewStore.getState().entries).toEqual([
        { ...diff(refA), id },
      ]);
      expect(() =>
        useClosedViewStore.getState().remember(diff(refB)),
      ).not.toThrow();
    },
  );

  it("preserves every supported saved panel type and its restore data", async () => {
    const surfaces = [
      { kind: "diff", id: "diff" },
      { kind: "files", id: "files" },
      { kind: "pull-requests", id: "pull-requests" },
      {
        kind: "file",
        id: "file:x",
        relativePath: "x",
        revealLine: 12,
        revealRequestId: 1,
      },
      {
        kind: "file",
        id: "attachment:a",
        relativePath: "report.pdf",
        revealLine: null,
        revealRequestId: 0,
        attachment: {
          type: "file",
          id: "a",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1,
        },
      },
    ];
    const entries = surfaces.map((surface, index) => ({
      id: String(index),
      kind: "panel-tab",
      threadRef: refA,
      surface,
    })) as ClosedViewEntry[];
    const { storage, name } = useClosedViewStore.persist.getOptions();
    await storage!.setItem(name!, { state: { entries }, version: 0 });
    await useClosedViewStore.persist.rehydrate();
    expect(useClosedViewStore.persist.hasHydrated()).toBe(true);
    expect(useClosedViewStore.getState().entries).toEqual(entries);
  });

  it("keeps newest first, moves a re-closed tab to the front, and caps at 20", () => {
    const store = useClosedViewStore.getState();
    store.remember(diff(refA));
    store.remember(diff(refB));
    store.remember(diff(refA));
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { threadRef: refA },
      { threadRef: refB },
    ]);

    for (let index = 0; index < 24; index++) {
      store.remember({
        kind: "panel-tab",
        threadRef: refA,
        surface: {
          kind: "file",
          id: `file:${index}`,
          relativePath: `${index}.ts`,
          revealLine: null,
          revealRequestId: 0,
        },
      });
    }
    const entries = useClosedViewStore.getState().entries;
    expect(entries).toHaveLength(20);
    expect(entries[0]).toMatchObject({ surface: { id: "file:23" } });
  });
});
