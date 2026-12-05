import { scopeThreadRef } from "~/model/environment";
import { RunId, ThreadId } from "@bb-box/agents-shared/types";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useClosedViewStore } from "./closedViewStore";
import {
  migratePersistedRightPanelState,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectSelectedRightPanelSurface,
  selectThreadPanelOpen,
  selectThreadPanelVisibility,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

const refA = scopeThreadRef(ThreadId.make("thread-A"));
const refB = scopeThreadRef(ThreadId.make("thread-B"));

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

async function reloadRightPanelStore() {
  const { storage, name } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  expect(persisted).not.toBeNull();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await storage!.setItem(name!, persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(useRightPanelStore.persist.hasHydrated()).toBe(true);
}

describe("rightPanelStore", () => {
  it("records single and bulk tab closes, newest first", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    store.open(refA, "pull-requests");
    store.open(refA, "diff");
    store.closeSurfacesToRight(refA, "pull-requests");
    store.closeOtherSurfaces(refA, "file:src/app.ts");
    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) =>
          entry.kind === "panel-tab" ? entry.surface.id : null,
        ),
    ).toEqual(["pull-requests", "diff"]);
  });

  it("reopens the active tab first after a bulk close", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "files");
    store.open(refA, "diff");
    store.open(refA, "pull-requests");
    store.activateSurface(refA, "diff");
    store.closeAllSurfaces(refA);

    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => entry.kind === "panel-tab" && entry.surface.id),
    ).toEqual(["diff", "pull-requests", "files"]);
  });

  it("does not save an incidental Files replacement when opening an existing file", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");

    expect(useClosedViewStore.getState().entries).toEqual([]);
  });

  it("records only closed tabs when a panel is hidden or a terminal tab closes", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/app.ts");
    store.closeSurface(refA, "file:src/app.ts");
    store.close(refA);
    expect(useClosedViewStore.getState().entries).toMatchObject([
      {
        kind: "panel-tab",
        threadRef: refA,
        surface: { id: "file:src/app.ts" },
      },
    ]);
    store.toggleVisibility(refA);
    store.toggle(refA, "diff");
    store.openTerminal(refA, "term-1");
    store.closeSurface(refA, "terminal:term-1");
    expect(useClosedViewStore.getState().entries).toMatchObject([
      {
        kind: "panel-tab",
        threadRef: refA,
        surface: { id: "file:src/app.ts" },
      },
    ]);
    expect(useClosedViewStore.getState().entries).toHaveLength(1);
  });

  const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;
  const linkedPullRequest = {
    id: "pull-requests",
    kind: "pull-requests",
  } as const;

  it.each([
    {
      order: "diff-first",
      surface: { id: "pull-requests", kind: "pull-requests" } as const,
    },
    {
      order: "pull-request-first",
      surface: { id: "pull-requests", kind: "pull-requests" } as const,
    },
  ])(
    "prioritizes $surface.kind over a file and diff with $order delivery",
    ({ order, surface }) => {
      const store = useRightPanelStore.getState();
      store.openFile(refA, "src/app.ts");
      const revision = store.getUserActionRevision(refA);
      const requests =
        order === "diff-first"
          ? [completedDiff, surface]
          : [surface, completedDiff];
      for (const surface of requests)
        store.openProactive(refA, surface, revision);

      expect(
        selectActiveRightPanelSurface(
          useRightPanelStore.getState().byThreadKey,
          refA,
        ),
      ).toEqual(surface);

      store.open(refA, "diff");
      expect(
        selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
      ).toBe("diff");
    },
  );

  it.each([
    {
      choice: "file",
      choose: () => useRightPanelStore.getState().openFile(refA, "src/app.ts"),
    },
    {
      choice: "pull request",
      choose: () => useRightPanelStore.getState().open(refA, "pull-requests"),
    },
    {
      choice: "terminal",
      choose: () => useRightPanelStore.getState().openTerminal(refA, "term-1"),
    },
    {
      choice: "same tab",
      choose: () => useRightPanelStore.getState().activateSurface(refA, "diff"),
    },
    { choice: "hide", choose: () => useRightPanelStore.getState().close(refA) },
    {
      choice: "toggle",
      choose: () => useRightPanelStore.getState().toggle(refA, "diff"),
    },
    {
      choice: "close all",
      choose: () => useRightPanelStore.getState().closeAllSurfaces(refA),
    },
    {
      choice: "terminal close",
      choose: () => {
        const store = useRightPanelStore.getState();
        store.openTerminal(refA, "term-1");
        store.closeTerminal(refA, "terminal:term-1", "term-1");
      },
    },
  ])(
    "keeps a later $choice choice when automatic requests arrive",
    ({ choose }) => {
      const store = useRightPanelStore.getState();
      store.open(refA, "diff");
      const revision = store.getUserActionRevision(refA);
      choose();
      const chosen = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );

      expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
      expect(
        store.openProactive(
          refA,
          { id: "pull-requests", kind: "pull-requests" },
          revision,
        ),
      ).toBe(false);
      const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
      expect({ isOpen, activeSurfaceId, surfaces }).toEqual({
        isOpen: chosen.isOpen,
        activeSurfaceId: chosen.activeSurfaceId,
        surfaces: chosen.surfaces,
      });
    },
  );

  it.each([
    {
      surface: linkedPullRequest,
      choose: () => useRightPanelStore.getState().openFile(refA, "notes.md"),
    },
    {
      surface: { id: "pull-requests", kind: "pull-requests" } as const,
      choose: () => useRightPanelStore.getState().openTerminal(refA, "term-1"),
    },
  ])(
    "preserves the selected tab and hidden panel when $surface.kind already exists",
    ({ surface, choose }) => {
      const store = useRightPanelStore.getState();
      store.openProactive(refA, surface, store.getUserActionRevision(refA));
      choose();
      const chosen = selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );

      // Re-entry captures a fresh revision; the existing tab must still preserve the choice.
      expect(
        store.openProactive(refA, surface, store.getUserActionRevision(refA)),
      ).toBe(false);
      expect(
        selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          refA,
        ),
      ).toEqual(chosen);

      store.close(refA);
      expect(
        store.openProactive(refA, surface, store.getUserActionRevision(refA)),
      ).toBe(false);
      expect(
        selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          refA,
        ),
      ).toEqual({
        ...chosen,
        isOpen: false,
      });
    },
  );

  it("refocuses an existing diff for a later turn after a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openProactive(refA, completedDiff, store.getUserActionRevision(refA));
    const firstTurnRevision = store.getUserActionRevision(refA);
    store.openFile(refA, "src/app.ts");
    expect(store.openProactive(refA, completedDiff, firstTurnRevision)).toBe(
      false,
    );

    const nextTurnRevision = store.getUserActionRevision(refA);
    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-2") },
        nextTurnRevision,
      ),
    ).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");
  });

  it("does not retry declined diff offers after manual choices or PR priority clear", async () => {
    const store = useRightPanelStore.getState();
    const revision = store.getUserActionRevision(refA);
    store.openFile(refA, "src/app.ts");
    expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
    await reloadRightPanelStore();
    expect(
      store.openProactive(
        refA,
        completedDiff,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("file");

    store.closeAllSurfaces(refA);
    expect(
      store.openProactive(
        refA,
        completedDiff,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();

    const nextTurn = { ...completedDiff, turnId: RunId.make("turn-2") };
    store.open(refA, "pull-requests");
    expect(
      store.openProactive(refA, nextTurn, store.getUserActionRevision(refA)),
    ).toBe(false);
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual(linkedPullRequest);
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).surfaces,
    ).toEqual([linkedPullRequest]);
    await reloadRightPanelStore();
    expect(
      store.openProactive(refA, nextTurn, store.getUserActionRevision(refA)),
    ).toBe(false);
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual(linkedPullRequest);
    store.closeSurface(refA, linkedPullRequest.id);
    await reloadRightPanelStore();
    expect(
      store.openProactive(refA, nextTurn, store.getUserActionRevision(refA)),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();

    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-3") },
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");
  });

  it("does not treat resource reconciliation as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    const revision = store.getUserActionRevision(refA);
    store.reconcileFileSurfaces(refA, false);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");
  });

  it("keeps a maximized panel per thread without counting it as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "files");
    store.open(refB, "diff");
    const revision = store.getUserActionRevision(refA);
    store.setMaximized(refA, true);
    store.setMaximized(refB, true);
    store.setMaximized(refB, false);

    const { byThreadKey } = useRightPanelStore.getState();
    expect(selectThreadRightPanelState(byThreadKey, refA).maximized).toBe(true);
    expect(
      selectThreadRightPanelState(byThreadKey, refB).maximized,
    ).toBeUndefined();
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });

  it("restores a saved maximized panel during migration", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "agents-0e51a7f5-6098-44e5-b8df-91d9e71562f2:thread-A": {
          isOpen: true,
          activeSurfaceId: "browser:new",
          surfaces: [{ id: "browser:new", kind: "preview", resourceId: null }],
          maximized: true,
        },
      },
    });
    expect(
      selectThreadRightPanelState(migrated.byThreadKey, refA).maximized,
    ).toBe(true);
  });

  it("drops the legacy singleton terminal surface during migration", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            activeSurfaceId: "terminal",
            surfaces: [
              { id: "diff", kind: "diff" },
              { id: "terminal", kind: "terminal" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("upgrades saved single-session terminal surfaces to split-capable surfaces", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "terminal:term-1",
            surfaces: [
              { id: "terminal:term-1", kind: "terminal", resourceId: "term-1" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "terminal:term-1",
          surfaces: [
            {
              id: "terminal:term-1",
              kind: "terminal",
              resourceId: "term-1",
              terminalIds: ["term-1"],
              activeTerminalId: "term-1",
            },
          ],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("upgrades saved file surfaces with neutral reveal state", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "file:src/index.ts",
            surfaces: [
              {
                id: "file:src/index.ts",
                kind: "file",
                relativePath: "src/index.ts",
              },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:src/index.ts",
          surfaces: [
            {
              id: "file:src/index.ts",
              kind: "file",
              relativePath: "src/index.ts",
              revealLine: null,
              revealRequestId: 0,
            },
          ],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("drops a pull request's detail tab, which there is no longer", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "pull-request:project-a:acme%2Fwidgets:4909",
            surfaces: [
              {
                id: "pull-request:project-a:acme%2Fwidgets:4909",
                kind: "pull-request",
                projectId: "project-a",
                repository: "acme/widgets",
                number: 4909,
              },
              { id: "diff", kind: "diff" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("drops a browser tab, which was the in-app preview's", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "browser:tab-1",
            surfaces: [
              { id: "diff", kind: "diff" },
              { id: "browser:tab-1", kind: "preview", resourceId: "tab-1" },
              { id: "browser:new", kind: "preview", resourceId: null },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("drops the pull-request list's shared panel so a restart opens the page fresh", () => {
    const panelState = {
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff" as const, kind: "diff" as const }],
    };
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:pull-requests-panel": panelState,
          "env-1:thread-A": panelState,
        },
      }),
    ).toEqual({
      byThreadKey: { "env-1:thread-A": panelState },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it.each([
    { kind: "plan", isOpen: true },
    { kind: "agents", isOpen: true },
    { kind: "agents", isOpen: false },
  ])("drops $kind with isOpen=$isOpen and falls back", ({ kind, isOpen }) => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen,
            activeSurfaceId: kind,
            surfaces: [{ id: kind, kind }],
          },
          "env-1:thread-B": {
            isOpen,
            activeSurfaceId: kind,
            surfaces: [
              { id: kind, kind },
              { id: "diff", kind: "diff" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [],
        },
        "env-1:thread-B": {
          isOpen,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("persists inline preference without restoring an open popover", () => {
    expect(
      migratePersistedRightPanelState({
        threadPanelVisibilityByThreadKey: {
          "env-1:thread-A": { inlineOpen: false, popoverOpen: true },
          "env-1:thread-B": { inlineOpen: true, popoverOpen: true },
        },
      }),
    ).toEqual({
      byThreadKey: {},
      // agents: the card is closed by default, so the one kept open is what is kept.
      threadPanelVisibilityByThreadKey: {
        "env-1:thread-B": { inlineOpen: true, popoverOpen: false },
      },
    });
  });

  it("tracks inline and popover visibility independently", () => {
    const store = useRightPanelStore.getState();

    // agents: the card starts closed, until its pane toggle opens it.
    expect(
      selectThreadPanelOpen(
        store.threadPanelVisibilityByThreadKey,
        refA,
        "inline",
      ),
    ).toBe(false);
    expect(
      selectThreadPanelOpen(
        store.threadPanelVisibilityByThreadKey,
        refA,
        "popover",
      ),
    ).toBe(false);

    store.setThreadPanelOpen(refA, "inline", false);
    store.toggleThreadPanel(refA, "popover");

    expect(
      selectThreadPanelVisibility(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
      ),
    ).toEqual({ inlineOpen: false, popoverOpen: true });
    expect(
      selectThreadPanelVisibility(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refB,
      ),
    ).toEqual({ inlineOpen: false, popoverOpen: false });
  });

  it("closes the popover atomically when the real right panel opens", () => {
    useRightPanelStore.getState().setThreadPanelOpen(refA, "popover", true);
    useRightPanelStore.getState().open(refA, "diff");

    expect(
      selectThreadPanelVisibility(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
      ),
    ).toEqual({ inlineOpen: false, popoverOpen: false });
  });

  it("keeps an open popover visible by promoting it to inline when the real panel closes", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.setThreadPanelOpen(refA, "inline", false);
    store.setThreadPanelOpen(refA, "popover", true);
    store.close(refA);

    expect(
      selectThreadPanelVisibility(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
      ),
    ).toEqual({ inlineOpen: true, popoverOpen: true });
  });

  it("open sets the active panel for a thread", () => {
    useRightPanelStore.getState().open(refA, "files");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("files");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refB),
    ).toBeNull();
  });

  it("opening a different kind keeps both surfaces and activates the new one", () => {
    useRightPanelStore.getState().open(refA, "pull-requests");
    useRightPanelStore.getState().open(refA, "files");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("files");
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).surfaces,
    ).toHaveLength(2);
  });

  it("reopening an inactive singleton activates its existing surface", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().open(refA, "pull-requests");
    useRightPanelStore.getState().open(refA, "diff");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [
        { id: "diff", kind: "diff" },
        { id: "pull-requests", kind: "pull-requests" },
      ],
    });
  });

  it("keeps files as a singleton surface", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().open(refA, "files");
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "files",
      surfaces: [{ id: "files", kind: "files" }],
    });
  });

  it("opens workspace-root links as the singleton files explorer", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "README.md");
    store.openFile(refA, ".");
    store.openFile(refA, ".");
    const state = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(state.activeSurfaceId).toBe("files");
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "files",
    ]);
    store.closeSurface(refA, "files");
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).activeSurfaceId,
    ).toBe("file:README.md");
    store.openFile(refA, ".");
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).activeSurfaceId,
    ).toBe("files");
  });

  it("walks a folder browser up and back down in one tab", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
    store.openFile(refA, "README.md");
    store.openFile(refA, "apps/web/src");

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps");
    expect(state().surfaces).toEqual([
      expect.objectContaining({ id: "file:README.md" }),
      expect.objectContaining({
        id: "file:apps",
        relativePath: "apps",
        folderTrail: "apps/web/src",
      }),
    ]);

    // The workspace root is the files explorer, still holding the way back down.
    store.navigateFolder(refA, "file:apps", "", "apps/web/src");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "file:README.md",
      "files",
    ]);
    expect(state().surfaces[1]).toEqual({
      id: "files",
      kind: "files",
      folderTrail: "apps/web/src",
    });

    // Reaching the end of the trail leaves no trail behind.
    store.navigateFolder(refA, "files", "apps/web/src", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps/web/src");
    expect(state().surfaces[1]).toEqual({
      id: "file:apps/web/src",
      kind: "file",
      relativePath: "apps/web/src",
      revealLine: null,
      revealRequestId: 1,
    });
  });

  it("switches to a tab that already shows the folder instead of replacing it", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "apps");
    store.openFile(refA, "apps/web/src", 12);

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    const state = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(state.activeSurfaceId).toBe("file:apps");
    expect(state.surfaces).toEqual([
      {
        id: "file:apps",
        kind: "file",
        relativePath: "apps",
        revealLine: null,
        revealRequestId: 1,
      },
    ]);
  });

  it("keeps a file's tab when walking up from it, and comes back to it", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
    store.openFile(refA, "src/app.ts", 40);

    store.navigateFolder(refA, "file:src/app.ts", "src", "src/app.ts", true);
    expect(state().activeSurfaceId).toBe("file:src");
    expect(state().surfaces).toEqual([
      {
        id: "file:src/app.ts",
        kind: "file",
        relativePath: "src/app.ts",
        revealLine: 40,
        revealRequestId: 1,
      },
      expect.objectContaining({ id: "file:src", folderTrail: "src/app.ts" }),
    ]);

    // The trail's end is the file: its tab comes back as it was, the folder tab goes.
    store.navigateFolder(refA, "file:src", "src/app.ts", "src/app.ts");
    expect(state().activeSurfaceId).toBe("file:src/app.ts");
    expect(state().surfaces).toEqual([
      {
        id: "file:src/app.ts",
        kind: "file",
        relativePath: "src/app.ts",
        revealLine: 40,
        revealRequestId: 1,
      },
    ]);
  });

  it("ignores navigation from a tab that was closed", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "apps");
    const before = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    store.navigateFolder(refA, "file:gone", "", "gone");
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toBe(before);
  });

  it("replaces the standalone explorer with peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 2,
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: 1,
        },
      ],
    });
  });

  it.each([
    ["generated\\", "generated"],
    ["notes/meeting ", "notes/meeting"],
    [" notes/meeting", "notes/meeting"],
  ])("keeps %j and %j in separate file tabs", (firstPath, secondPath) => {
    useRightPanelStore.getState().openFile(refA, firstPath);
    useRightPanelStore.getState().openFile(refA, secondPath);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).surfaces,
    ).toMatchObject([
      { id: `file:${firstPath}`, relativePath: firstPath },
      { id: `file:${secondPath}`, relativePath: secondPath },
    ]);
  });

  it.each([
    ["docs/", "docs"],
    ["docs///", "docs"],
    ["/", "/"],
    ["C:/", "C:/"],
  ])("reuses the folder tab for %j and %j", (linkPath, treePath) => {
    useRightPanelStore.getState().openFile(refA, linkPath);
    useRightPanelStore.getState().openFile(refA, treePath);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).surfaces,
    ).toMatchObject([
      { id: `file:${treePath}`, relativePath: treePath, revealRequestId: 2 },
    ]);
  });

  it("opens an attachment as a file surface without the standalone explorer", () => {
    const attachment = {
      type: "file" as const,
      id: "thread-A-attachment-pdf",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 42,
    };
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openAttachment(refA, attachment);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "attachment:thread-A-attachment-pdf",
      surfaces: [
        {
          id: "attachment:thread-A-attachment-pdf",
          kind: "file",
          relativePath: "report.pdf",
          revealLine: null,
          revealRequestId: 0,
          attachment,
        },
      ],
    });
  });

  // agents: the tab of a page beside the thread (an agent's panel, a plugin's page).
  it("puts a page's tab beside a standalone Files tab, renames it in place, and opens the panel only when asked", () => {
    const page = (name: string) => ({
      type: "file" as const,
      id: "agents-panel-p1",
      name,
      mimeType: "text/html",
      sizeBytes: 0,
      htmlRender: true,
    });
    const state = () =>
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      );
    // A tab that waits to be chosen: the panel stays shut, and the tab is the one to show.
    useRightPanelStore
      .getState()
      .putAgentsTab(refA, { ...page("Tally"), id: "agents-plugin-x" }, false);
    expect(state().isOpen).toBe(false);
    expect(state().activeSurfaceId).toBe("attachment:agents-plugin-x");

    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().putAgentsTab(refA, page("First"), true);
    expect(state().isOpen).toBe(true);
    expect(state().activeSurfaceId).toBe("attachment:agents-panel-p1");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "attachment:agents-plugin-x",
      "files",
      "attachment:agents-panel-p1",
    ]);

    // A new title: the same tab in the same place, and what is in front stays in front.
    useRightPanelStore.getState().activateSurface(refA, "files");
    useRightPanelStore.getState().putAgentsTab(refA, page("Second"), true);
    expect(state().activeSurfaceId).toBe("files");
    expect(state().surfaces.map((surface) => surface.id)).toHaveLength(3);
    expect(state().surfaces[2]).toMatchObject({
      relativePath: "Second",
      attachment: { name: "Second" },
    });
  });

  it("keeps attachment and workspace file ids disjoint", () => {
    useRightPanelStore.getState().openFile(refA, "attachment:shared-id");
    useRightPanelStore.getState().openAttachment(refA, {
      type: "file",
      id: "shared-id",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 42,
    });

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).surfaces.map((surface) => surface.id),
    ).toEqual(["file:attachment:shared-id", "attachment:shared-id"]);
  });

  it("updates line reveal requests when reopening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 42);
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 87);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: 87,
          revealRequestId: 2,
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 3,
        },
      ],
    });
  });

  it("removes persisted file surfaces when their workspace no longer exists", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().open(refA, "pull-requests");
    useRightPanelStore.getState().openFile(refA, "README.md");

    useRightPanelStore.getState().reconcileFileSurfaces(refA, false);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "pull-requests",
      surfaces: [{ id: "pull-requests", kind: "pull-requests" }],
    });

    useRightPanelStore.getState().openFile(refB, "conductor.json");
    useRightPanelStore.getState().reconcileFileSurfaces(refB, false);
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refB,
      ),
    ).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("keeps attachment previews when their workspace is unavailable", () => {
    const attachment = {
      type: "file" as const,
      id: "thread-A-attachment-pdf",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 42,
    };
    useRightPanelStore.getState().openFile(refA, "README.md");
    useRightPanelStore.getState().openAttachment(refA, attachment);

    useRightPanelStore.getState().reconcileFileSurfaces(refA, false);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "attachment:thread-A-attachment-pdf",
      surfaces: [
        {
          id: "attachment:thread-A-attachment-pdf",
          kind: "file",
          relativePath: "report.pdf",
          revealLine: null,
          revealRequestId: 0,
          attachment,
        },
      ],
    });
  });

  it("close hides the panel without clearing its selected surface", () => {
    useRightPanelStore.getState().open(refA, "pull-requests");
    useRightPanelStore.getState().close(refA);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();
    expect(
      selectSelectedRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({ id: "pull-requests", kind: "pull-requests" });
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: false,
      activeSurfaceId: "pull-requests",
      surfaces: [{ id: "pull-requests", kind: "pull-requests" }],
    });
  });

  it("toggles empty panel visibility without creating a surface", () => {
    useRightPanelStore.getState().toggleVisibility(refA);
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: null,
      surfaces: [],
    });

    useRightPanelStore.getState().toggleVisibility(refA);
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });

  it("toggle hides the panel without discarding the active surface", () => {
    useRightPanelStore.getState().toggle(refA, "diff");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");
    useRightPanelStore.getState().toggle(refA, "diff");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: false,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
    });
  });

  it("toggle to a different kind switches active", () => {
    useRightPanelStore.getState().toggle(refA, "files");
    useRightPanelStore.getState().toggle(refA, "pull-requests");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("pull-requests");
  });

  it("removeThread clears persisted state", () => {
    useRightPanelStore.getState().open(refA, "pull-requests");
    useRightPanelStore.getState().removeThread(refA);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();
  });

  it("close on never-opened thread is a no-op", () => {
    useRightPanelStore.getState().close(refA);
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });

  it("tracks one surface per terminal session", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().openTerminal(refA, "term-2");

    const state = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(state.surfaces).toEqual([
      {
        id: "terminal:term-1",
        kind: "terminal",
        resourceId: "term-1",
        terminalIds: ["term-1"],
        activeTerminalId: "term-1",
      },
      {
        id: "terminal:term-2",
        kind: "terminal",
        resourceId: "term-2",
        terminalIds: ["term-2"],
        activeTerminalId: "term-2",
      },
    ]);
    expect(state.activeSurfaceId).toBe("terminal:term-2");
  });

  it("tracks split panes and the active pane within a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore
      .getState()
      .splitTerminal(refA, "terminal:term-1", "term-2");

    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
    });

    useRightPanelStore
      .getState()
      .activateTerminal(refA, "terminal:term-1", "term-1");
    useRightPanelStore
      .getState()
      .closeTerminal(refA, "terminal:term-1", "term-1");
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-2"],
      activeTerminalId: "term-2",
    });
  });

  it("tracks vertical layout for a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore
      .getState()
      .splitTerminal(refA, "terminal:term-1", "term-2", "vertical");

    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
      splitDirection: "vertical",
    });
  });

  it("closing the final terminal pane removes its surface and closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore
      .getState()
      .closeTerminal(refA, "terminal:term-1", "term-1");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing the active surface activates a neighboring surface", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      )?.id,
    ).toBe("diff");
  });

  it("closing the final surface closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing other surfaces keeps the selected surface active", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().closeOtherSurfaces(refA, "file:src/index.ts");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 1,
        },
      ],
    });
  });

  it("closing surfaces to the right activates the selected surface when active was removed", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().closeSurfacesToRight(refA, "diff");

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
    });
  });

  it("closing all surfaces closes the panel", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    useRightPanelStore.getState().closeAllSurfaces(refA);

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("moves a surface to a new index and keeps it there through file reconciliation", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.openFile(refA, "a.ts");
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    const surfaceIds = () =>
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ).surfaces.map((surface) => surface.id);

    store.moveSurface(refA, "file:a.ts", 0);
    expect(surfaceIds()).toEqual(["file:a.ts", "terminal:term-1", "diff"]);
    store.moveSurface(refA, "file:a.ts", 2);
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "file:a.ts"]);
    store.moveSurface(refA, "file:a.ts", 0);

    store.reconcileFileSurfaces(refA, true);
    expect(surfaceIds()).toEqual(["file:a.ts", "terminal:term-1", "diff"]);
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });

  it("offers each completed diff once across dismissal, panel changes, and reload", async () => {
    const store = useRightPanelStore.getState();
    expect(
      store.openProactive(
        refA,
        completedDiff,
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");

    store.close(refA);
    await reloadRightPanelStore();
    expect(
      store.openProactive(
        refA,
        completedDiff,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();

    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");
    await reloadRightPanelStore();
    expect(
      store.openProactive(
        refA,
        completedDiff,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("file");

    store.closeAllSurfaces(refA);
    await reloadRightPanelStore();
    expect(
      store.openProactive(
        refA,
        completedDiff,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();

    expect(
      store.openProactive(
        refB,
        completedDiff,
        store.getUserActionRevision(refB),
      ),
    ).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refB),
    ).toBe("diff");

    const nextTurn = { ...completedDiff, turnId: RunId.make("turn-2") };
    expect(
      store.openProactive(refA, nextTurn, store.getUserActionRevision(refA)),
    ).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");

    const completedWhileOpen = {
      ...completedDiff,
      turnId: RunId.make("turn-3"),
    };
    const existingDiff = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(
      store.openProactive(
        refA,
        completedWhileOpen,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        refA,
      ),
    ).toEqual(existingDiff);
    store.closeSurface(refA, "diff");
    await reloadRightPanelStore();
    expect(
      store.openProactive(
        refA,
        completedWhileOpen,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();

    // A later storage migration must preserve the dismissal, just like an ordinary reload.
    const { storage, name, version } = useRightPanelStore.persist.getOptions();
    const persisted = await storage!.getItem(name!);
    await storage!.setItem(name!, { ...persisted!, version: version! - 1 });
    await reloadRightPanelStore();
    expect(
      store.openProactive(
        refA,
        completedWhileOpen,
        store.getUserActionRevision(refA),
      ),
    ).toBe(false);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBeNull();

    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-4") },
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");
    store.closeSurface(refA, "diff");
    store.open(refA, "diff");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA),
    ).toBe("diff");
  });
});
