// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { Provider as JotaiProvider, createStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalThreadContextCardProps } from "@get-bb/plugin-sdk";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { defaultUiPreferences, THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import type { CollectedThreadContextItemRegistration } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { registerLazyPart } from "@/lib/lazy-parts";
import {
  reconcileUiPreferences,
  resetUiPreferencesSyncForTest,
  startUiPreferencesSync,
} from "@/lib/ui-preferences/ui-preferences-sync";
import { QueryClient } from "@tanstack/react-query";
import type { UiPreferencesResponse } from "@bb/server-contract";
import { ThreadContextCardRow } from "./ThreadContextCardRow";
import { SurfaceInfoSection } from "./ThreadContextCardSection";
import {
  ThreadContextCard,
  ThreadContextCardHeaderButton,
  ThreadContextCardProvider,
  resolveThreadContextCardLayout,
  threadContextCardPinnedAtom,
  useThreadContextCardTranscriptCenteredMinWidth,
  WithoutThreadContextCard,
} from "./PluginThreadContextCard";
import { useThreadContextKind } from "./thread-context-card-pane";

function section(label: string) {
  return function Section({ threadId }: ExperimentalThreadContextCardProps) {
    return (
      <p data-testid="section">
        {label} for {threadId}
      </p>
    );
  };
}

function titledSection(label: string, body: string) {
  return function TitledSection({
    threadId,
  }: ExperimentalThreadContextCardProps) {
    return (
      <SurfaceInfoSection label={label}>
        <p data-testid="section">
          {body} for {threadId}
        </p>
      </SurfaceInfoSection>
    );
  };
}

function OpenDiffRow() {
  return (
    <ThreadContextCardRow
      icon="FileDiff"
      label="Open diff"
      onClick={() => {}}
    />
  );
}

function Empty() {
  return null;
}

function TranscriptCenteredMinWidth() {
  return (
    <output aria-label="Transcript centered min width">
      {useThreadContextCardTranscriptCenteredMinWidth() ?? "none"}
    </output>
  );
}

function Crashes(): never {
  throw new Error("plugin crashed");
}

function coreItems(
  row: ComponentType<ExperimentalThreadContextCardProps>,
  childSection: ComponentType<ExperimentalThreadContextCardProps>,
): CollectedThreadContextItemRegistration[] {
  return [
    {
      id: "environment",
      group: "2_environment",
      order: 10,
      banner: null,
      card: { kind: "row", component: row },
    },
    {
      id: "childThreads",
      group: "1_related",
      order: 10,
      banner: null,
      card: { kind: "section", component: childSection, legacyTitle: null },
    },
  ];
}

const CORE = coreItems(
  section("Core environment"),
  titledSection("Child threads", "Core children"),
);

function registerCoreItems(
  threadContextItems: readonly CollectedThreadContextItemRegistration[],
) {
  setPluginSlotRegistrations(
    THREAD_PAGE_PLUGIN_ID,
    makePluginRegistrationSet({ threadContextItems }),
  );
}

function renderPane({
  store = createStore(),
  enabled = true,
  paneWidth = 1600,
  threadIds = ["thr_1"],
  core = CORE,
}: {
  store?: ReturnType<typeof createStore>;
  enabled?: boolean;
  paneWidth?: number;
  threadIds?: readonly string[];
  core?: readonly CollectedThreadContextItemRegistration[];
} = {}) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
    paneWidth,
  );
  registerCoreItems(core);
  return render(
    <JotaiProvider store={store}>
      <TooltipProvider>
        <MemoryRouter>
          {threadIds.map((threadId) => (
            <ThreadContextCardProvider
              key={threadId}
              enabled={enabled}
              threadId={threadId}
              projectId="proj_1"
              environment={null}
            >
              <header>
                <ThreadContextCardHeaderButton />
              </header>
              <TranscriptCenteredMinWidth />
              <div data-scroll-overlay="">
                <ThreadContextCard />
              </div>
            </ThreadContextCardProvider>
          ))}
        </MemoryRouter>
      </TooltipProvider>
    </JotaiProvider>,
  );
}

function prefsWithPinned(pinned: boolean): UiPreferencesResponse {
  const preferences = Object.fromEntries(
    Object.entries(defaultUiPreferences).map(([key, value]) => [
      key,
      { revision: 0, value },
    ]),
  ) as UiPreferencesResponse["preferences"];
  return {
    preferences: {
      ...preferences,
      "threadContextCard.pinned": { revision: 1, value: pinned },
    },
  };
}

function centeredMinWidths() {
  return screen
    .getAllByLabelText("Transcript centered min width")
    .map((node) => node.textContent);
}

function shownCards() {
  return screen.queryAllByRole("group", { name: "Thread context" }).length;
}

afterEach(() => {
  cleanup();
  resetUiPreferencesSyncForTest();
  window.localStorage.clear();
  removePluginSlotRegistrations("first");
  removePluginSlotRegistrations("second");
  removePluginSlotRegistrations("core");
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

describe("resolveThreadContextCardLayout", () => {
  it.each([
    [1600, "card"],
    [1072, "card"],
    [1071, "banner"],
    [390, "banner"],
  ] as const)("lays out a %ipx pane as %s", (width, layout) => {
    expect(resolveThreadContextCardLayout(width)).toBe(layout);
  });
});

describe("thread context card", () => {
  it("renders nothing while the experiment is off, even with plugin sections", () => {
    setPluginSlotRegistrations(
      "first",
      makePluginRegistrationSet({
        threadContextCardRows: [
          { id: "branch", group: "3_git", component: section("Branch") },
        ],
      }),
    );
    renderPane({ enabled: false });

    expect(screen.queryByRole("group", { name: "Thread context" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /thread details/i }),
    ).toBeNull();
  });

  it("orders rows by group, then order, core first on a tie, and puts titled sections below them", () => {
    setPluginSlotRegistrations(
      "first",
      makePluginRegistrationSet({
        threadContextCardRows: [
          { id: "pr", group: "4_pullRequest", component: section("PR") },
          {
            id: "tie",
            group: "2_environment",
            order: 10,
            component: section("Tie"),
          },
        ],
        threadContextCardSections: [
          {
            id: "deploys",
            group: "2_deploys",
            component: titledSection("Deploys", "Deploys body"),
            legacyTitle: null,
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "second",
      makePluginRegistrationSet({
        threadContextCardRows: [
          { id: "git", group: "3_git", component: section("Git") },
        ],
      }),
    );
    renderPane();

    expect(
      screen.getAllByTestId("section").map((node) => node.textContent),
    ).toEqual([
      "Core environment for thr_1",
      "Tie for thr_1",
      "Git for thr_1",
      "PR for thr_1",
      "Core children for thr_1",
      "Deploys body for thr_1",
    ]);
    expect(
      screen.getByRole("region", { name: "Deploys" }).textContent,
    ).toContain("Deploys");
  });

  it("mounts one scoped instance per pane and drops only a crashing section", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "first",
      makePluginRegistrationSet({
        threadContextCardRows: [
          { id: "crash", group: "3_git", component: Crashes },
        ],
      }),
    );
    renderPane({ threadIds: ["thr_left", "thr_right"] });

    expect(
      screen.getAllByTestId("section").map((node) => node.textContent),
    ).toEqual([
      "Core environment for thr_left",
      "Core children for thr_left",
      "Core environment for thr_right",
      "Core children for thr_right",
    ]);
    expect(screen.queryByText(/crashed/)).toBeNull();
  });

  it("toggles the pinned card from the header in a wide pane", () => {
    renderPane({ paneWidth: 1600 });
    const toggle = screen.getByRole("button", { name: "Unpin thread context" });
    expect(screen.getByRole("group", { name: "Thread context" })).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByRole("group", { name: "Thread context" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Pin thread context" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("reserves the pinned card's space from the first render, before any row has content", () => {
    let rowContent: string | null = null;
    const listeners = new Set<() => void>();
    function LateRow() {
      const content = useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => rowContent,
      );
      return content === null ? null : <p data-testid="section">{content}</p>;
    }
    renderPane({ paneWidth: 1200, core: coreItems(LateRow, Empty) });
    const centeredMinWidth = () =>
      screen.getByLabelText("Transcript centered min width").textContent;

    expect(centeredMinWidth()).toBe("1384");
    expect(
      screen.getByRole("group", { name: "Thread context" }).textContent,
    ).toContain("Nothing to show yet");

    act(() => {
      rowContent = "Changes +2 -0";
      for (const listener of listeners) listener();
    });
    expect(centeredMinWidth()).toBe("1384");
    expect(screen.getByTestId("section").textContent).toBe("Changes +2 -0");
  });

  it("reserves the card's space and shows its header button while every item's code is still loading", () => {
    function Pending() {
      return <p data-testid="section">Loaded</p>;
    }
    registerLazyPart(Pending, {
      load: () => new Promise<void>(() => {}),
      isLoaded: () => false,
    });
    renderPane({ paneWidth: 1200, core: coreItems(Pending, Pending) });

    expect(
      screen.getByLabelText("Transcript centered min width").textContent,
    ).toBe("1384");
    expect(
      screen.getByRole("button", { name: "Unpin thread context" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("section")).toBeNull();
  });

  it("changes the synced pin from an empty card's header, in every pane", () => {
    const store = createStore();
    renderPane({
      store,
      paneWidth: 1200,
      threadIds: ["thr_1", "thr_2"],
      core: coreItems(Empty, Empty),
    });
    expect(centeredMinWidths()).toEqual(["1384", "1384"]);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Unpin thread context" })[0]!,
    );
    expect(store.get(threadContextCardPinnedAtom)).toBe(false);
    expect(centeredMinWidths()).toEqual(["none", "none"]);
    expect(shownCards()).toBe(0);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Pin thread context" })[1]!,
    );
    expect(store.get(threadContextCardPinnedAtom)).toBe(true);
    expect(centeredMinWidths()).toEqual(["1384", "1384"]);
    expect(
      screen.getAllByRole("group", { name: "Thread context" })[0]!.textContent,
    ).toContain("Nothing to show yet");
  });

  it("changes the synced pin from the header when the card has content", () => {
    const store = createStore();
    renderPane({ store, paneWidth: 1200, threadIds: ["thr_1", "thr_2"] });
    expect(centeredMinWidths()).toEqual(["1384", "1384"]);

    fireEvent.click(
      screen.getAllByRole("button", { name: "Unpin thread context" })[0]!,
    );
    expect(store.get(threadContextCardPinnedAtom)).toBe(false);
    expect(centeredMinWidths()).toEqual(["none", "none"]);
    expect(shownCards()).toBe(0);
  });

  it("lays out for the shipped default with no saved pin, so a late default moves nothing and a late unpin is cached", () => {
    const store = createStore();
    startUiPreferencesSync({ queryClient: new QueryClient(), store });
    renderPane({ store, paneWidth: 1200, core: coreItems(Empty, Empty) });
    expect(centeredMinWidths()).toEqual(["1384"]);

    act(() => reconcileUiPreferences(prefsWithPinned(true)));
    expect(centeredMinWidths()).toEqual(["1384"]);
    expect(window.localStorage.getItem("bb.threadContextCard.pinned")).toBe(
      "true",
    );

    act(() => reconcileUiPreferences(prefsWithPinned(false)));
    expect(centeredMinWidths()).toEqual(["none"]);
    expect(window.localStorage.getItem("bb.threadContextCard.pinned")).toBe(
      "false",
    );
  });

  it("shows a pinned card at once when the user pins before the server answers", () => {
    window.localStorage.setItem("bb.threadContextCard.pinned", "false");
    const store = createStore();
    renderPane({ store, paneWidth: 1200 });
    expect(shownCards()).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Pin thread context" }));
    expect(shownCards()).toBe(1);
    expect(centeredMinWidths()).toEqual(["1384"]);
    expect(
      screen
        .getByRole("button", { name: "Unpin thread context" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(window.localStorage.getItem("bb.threadContextCard.pinned")).toBe(
      "true",
    );
  });

  it("lays out from the pin saved on this device before the server answers", () => {
    window.localStorage.setItem("bb.threadContextCard.pinned", "true");
    const store = createStore();
    const queryClient = new QueryClient();
    startUiPreferencesSync({ queryClient, store });
    renderPane({ store, paneWidth: 1200 });
    expect(centeredMinWidths()).toEqual(["1384"]);

    act(() => reconcileUiPreferences(prefsWithPinned(true)));
    expect(centeredMinWidths()).toEqual(["1384"]);
    cleanup();
    resetUiPreferencesSyncForTest();

    window.localStorage.setItem("bb.threadContextCard.pinned", "false");
    const reloaded = createStore();
    startUiPreferencesSync({ queryClient: new QueryClient(), store: reloaded });
    renderPane({ store: reloaded, paneWidth: 1200 });
    expect(centeredMinWidths()).toEqual(["none"]);
    act(() => reconcileUiPreferences(prefsWithPinned(false)));
    expect(centeredMinWidths()).toEqual(["none"]);
  });

  it("remembers a default pin answered by the server for the next load", () => {
    const store = createStore();
    startUiPreferencesSync({ queryClient: new QueryClient(), store });
    renderPane({ store, paneWidth: 1200 });
    const defaults = prefsWithPinned(true);
    act(() =>
      reconcileUiPreferences({
        preferences: {
          ...defaults.preferences,
          "threadContextCard.pinned": { revision: 0, value: true },
        },
      }),
    );
    expect(centeredMinWidths()).toEqual(["1384"]);
    cleanup();
    resetUiPreferencesSyncForTest();

    renderPane({ store: createStore(), paneWidth: 1200 });
    expect(centeredMinWidths()).toEqual(["1384"]);
  });

  it("lays out the card and the transcript clearance in the same frame as a resize", () => {
    const resize: Array<(entries: ResizeObserverEntry[]) => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: ResizeObserverEntry[]) => void) {
          resize.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
    renderPane({ paneWidth: 1600 });
    const resizeTo = (paneWidth: number) => {
      width.mockReturnValue(paneWidth);
      for (const callback of resize) callback([]);
    };
    const card = () => screen.queryByRole("group", { name: "Thread context" });
    const centeredMinWidth = () =>
      screen.getByLabelText("Transcript centered min width").textContent;

    resizeTo(1200);
    expect(card()).toBeTruthy();
    expect(centeredMinWidth()).toBe("1384");

    resizeTo(900);
    expect(card()).toBeNull();
    expect(centeredMinWidth()).toBe("none");

    resizeTo(1200);
    expect(card()).toBeTruthy();
    expect(centeredMinWidth()).toBe("1384");
    vi.unstubAllGlobals();
  });

  it("opens the card from the header in a narrow pane and closes it when a row runs", () => {
    setPluginSlotRegistrations(
      "first",
      makePluginRegistrationSet({
        threadContextCardRows: [
          { id: "diff", group: "3_git", component: OpenDiffRow },
        ],
      }),
    );
    renderPane({ paneWidth: 900 });
    expect(screen.queryByRole("group", { name: "Thread context" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Thread context" }));
    expect(screen.getByRole("group", { name: "Thread context" })).toBeTruthy();
    expect(
      screen.getAllByTestId("section").map((node) => node.textContent),
    ).toEqual(["Core environment for thr_1", "Core children for thr_1"]);

    fireEvent.click(screen.getByRole("button", { name: "Open diff" }));
    expect(screen.queryByRole("group", { name: "Thread context" })).toBeNull();
  });
});

function registerSection(
  pluginId: string,
  id: string,
  title: string,
  legacy: boolean,
) {
  setPluginSlotRegistrations(
    pluginId,
    makePluginRegistrationSet({
      threadContextCardSections: [
        {
          id,
          group: "2_deploys",
          component: legacy
            ? titledSection(`Inner ${title}`, `${title} body`)
            : titledSection(title, `${title} body`),
          legacyTitle: legacy ? title : null,
        },
      ],
    }),
  );
}

function expanded(name: string) {
  return screen
    .getAllByRole("button", { name: new RegExp(`^${name}`) })
    .map((node) => node.getAttribute("aria-expanded"));
}

describe.each([false, true])(
  "thread context card sections (legacy title: %s)",
  (legacy) => {
    it("start open, fold from the title, and remember folds by owner and id in every thread", () => {
      registerSection("first", "status", "First", legacy);
      registerSection("second", "status", "Second", legacy);
      registerSection("core", "childThreads", "Plugin children", legacy);
      const store = createStore();
      const first = renderPane({ store, threadIds: ["thr_1", "thr_2"] });
      expect(expanded("First")).toEqual(["true", "true"]);

      fireEvent.click(screen.getAllByRole("button", { name: "First" })[0]!);
      fireEvent.click(
        screen.getAllByRole("button", { name: "Plugin children" })[0]!,
      );
      expect(expanded("First")).toEqual(["false", "false"]);
      expect(expanded("Second")).toEqual(["true", "true"]);
      expect(expanded("Plugin children")).toEqual(["false", "false"]);
      expect(expanded("Child threads")).toEqual(["true", "true"]);
      expect(screen.queryByText("Inner First")).toBeNull();
      const body = screen.queryAllByText("First body for thr_1");
      expect(body.map((node) => node.closest("[hidden]") !== null)).toEqual(
        legacy ? [true] : [],
      );

      first.unmount();
      renderPane({ store, threadIds: ["thr_3"] });
      expect(expanded("First")).toEqual(["false"]);
    });
  },
);

describe("useThreadContextKind", () => {
  function kindIn(wrap: (children: ReactNode) => ReactNode) {
    return renderHook(() => useThreadContextKind(), {
      wrapper: ({ children }) => wrap(children),
    }).result.current;
  }

  function pane(enabled: boolean, paneWidth: number, children: ReactNode) {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      paneWidth,
    );
    registerCoreItems(CORE);
    return (
      <ThreadContextCardProvider
        enabled={enabled}
        threadId="thr_1"
        projectId="proj_1"
        environment={null}
      >
        <div data-scroll-overlay="">
          <ThreadContextCard />
        </div>
        {children}
      </ThreadContextCardProvider>
    );
  }

  it.each([
    [
      "a wide pane with the card",
      (c: ReactNode) => pane(true, 1600, c),
      "card",
    ],
    [
      "a pane too narrow for the card",
      (c: ReactNode) => pane(true, 900, c),
      "banner",
    ],
    [
      "a pane with the card off",
      (c: ReactNode) => pane(false, 1600, c),
      "banner",
    ],
    [
      "a thread nested in a card pane's panel",
      (c: ReactNode) =>
        pane(
          true,
          1600,
          <WithoutThreadContextCard>{c}</WithoutThreadContextCard>,
        ),
      "banner",
    ],
    ["no thread pane", (c: ReactNode) => c, "banner"],
  ] as const)("reports the kind for %s", (_name, wrap, kind) => {
    expect(kindIn(wrap)).toBe(kind);
  });
});
