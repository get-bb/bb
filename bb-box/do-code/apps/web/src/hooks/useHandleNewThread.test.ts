import { describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => {
  let projectRemoved = false;
  let targetSettings = {
    newThreadModel: null,
  };
  let storedDraft: {
    readonly draftId: string;
    readonly promotedTo: null;
    readonly threadId: string;
  } | null = null;
  const router = {
    state: {
      location: { href: "/" },
      matches: [{ params: {} }],
    },
    navigate: vi.fn(
      async (request: { readonly params: { readonly draftId: string } }) => {
        router.state.location.href = `/draft/${request.params.draftId}`;
      },
    ),
  };
  const draftStore = {
    getComposerDraft: vi.fn(() => ({})),
    getLandingDraftSession: vi.fn(() => storedDraft),
    getDraftSession: vi.fn(() => null),
    getDraftThread: vi.fn(() => null),
    applyStickyState: vi.fn(),
    setDraftThreadContext: vi.fn(),
    setLandingDraftThreadId: vi.fn(),
    setModel: vi.fn(),
  };

  return {
    draftStore,
    get projectRemoved() {
      return projectRemoved;
    },
    removeProject() {
      projectRemoved = true;
    },
    get targetSettings() {
      return targetSettings;
    },
    reset(nextStoredDraft: typeof storedDraft) {
      storedDraft = nextStoredDraft;
      projectRemoved = false;
      targetSettings = {
        newThreadModel: null,
      };
      router.state.location.href = "/";
      router.navigate.mockClear();
      draftStore.setDraftThreadContext.mockClear();
      draftStore.setLandingDraftThreadId.mockClear();
    },
    router,
  };
});

vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: { get: () => testState.targetSettings },
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => testState.targetSettings,
}));
vi.mock("~/model/environment", () => ({
  scopeThreadRef: (threadId: string) => ({ threadId }),
}));
vi.mock("../state/appSettings", () => ({ appSettingsAtom: "app-settings" }));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => null,
  useRouter: () => testState.router,
}));
vi.mock("react", () => ({
  useCallback: <T>(callback: T) => callback,
  useMemo: <T>(factory: () => T) => factory(),
}));
vi.mock("../components/Sidebar.logic", () => ({
  orderItemsByPreferredIds: () => [],
}));
vi.mock("../composerDraftStore", () => {
  const useComposerDraftStore = Object.assign(() => null, {
    getState: () => testState.draftStore,
  });
  return {
    composerDraftHasUserContent: () => false,
    markPromotedDraftThreadByRef: vi.fn(),
    useComposerDraftStore,
  };
});
vi.mock("../lib/chatThreadActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/chatThreadActions")>()),
  hasExplicitComposerModelSelection: () => false,
  resolveNewThreadModelSelectionOverride: () => null,
}));
vi.mock("../lib/utils", () => ({
  newDraftId: () => "draft-delayed",
  newThreadId: () => "thread-delayed",
}));
vi.mock("../state/entities", () => {
  const project = {
    id: "project-remote",
    workspaceRoot: "/remote/project",
    defaultThreadEnvMode: null,
    defaultModelSelection: null,
  };
  return {
    readProject: () => (testState.projectRemoved ? null : project),
    readThreadShell: () => null,
    readThreadShells: () => [],
    useProject: () => null,
    useThread: () => null,
  };
});
vi.mock("../threadRoutes", () => ({ resolveThreadRouteTarget: () => null }));
vi.mock("./useThreadRouteTarget", () => ({ useThreadRouteTarget: () => null }));
vi.mock("../uiStateStore", () => ({
  legacyProjectCwdPreferenceKey: () => "remote-project",
  useUiStateStore: () => [],
}));
vi.mock("./useSettings", () => ({ useClientSettings: () => ({}) }));

import { useNewThreadHandler } from "./useHandleNewThread";

describe.each([
  ["new", null],
  [
    "reusable",
    {
      draftId: "draft-existing",
      promotedTo: null,
      threadId: "thread-existing",
    },
  ],
])("useNewThreadHandler with a %s draft", (_, draft) => {
  it("abandons a delayed draft open when the user navigates elsewhere", async () => {
    testState.reset(draft);
    const openThread = useNewThreadHandler();
    const pendingOpen = openThread({ replace: true });

    testState.router.state.location.href = "/usage";
    await pendingOpen;

    expect(testState.router.state.location.href).toBe("/usage");
    expect(testState.router.navigate).not.toHaveBeenCalled();
    expect(testState.draftStore.setLandingDraftThreadId).not.toHaveBeenCalled();
  });

  it("abandons a delayed draft open when the project is removed meanwhile", async () => {
    testState.reset(draft);
    const pendingOpen = useNewThreadHandler()({ replace: true });

    testState.removeProject();

    await expect(pendingOpen).resolves.toBeNull();
    expect(testState.router.navigate).not.toHaveBeenCalled();
    expect(testState.draftStore.setLandingDraftThreadId).not.toHaveBeenCalled();
  });

  it("starts a new thread in its place's own checkout", async () => {
    testState.reset(draft);
    const opened = await useNewThreadHandler()();
    expect(testState.draftStore.setLandingDraftThreadId).toHaveBeenCalledWith(
      opened!.draftId,
      expect.objectContaining({ envMode: "local" }),
    );
  });

  it.each([true, false])(
    "preserves an explicit start-from-origin choice of %s",
    async (startFromOrigin) => {
      testState.reset(draft);
      const openThread = useNewThreadHandler();

      const opened = await openThread({ envMode: "worktree", startFromOrigin });

      expect(testState.draftStore.setLandingDraftThreadId).toHaveBeenCalledWith(
        opened!.draftId,
        expect.objectContaining({ envMode: "worktree", startFromOrigin }),
      );
    },
  );
});
