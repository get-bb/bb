import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "@/lib/plugin-app-definition";
import { useThreadFixedTabs } from "./PluginThreadFixedTabs";
import {
  usePluginTabs,
  type PluginActionTabSlot,
  type PluginTabContext,
} from "./PluginTabs";
// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";

import {
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router-dom";
import { useAppNavigationHostRef } from "@/lib/app-navigation-host";
import {
  startTransition,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { render } from "@/test/render-with-query-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import type {
  ComposerView,
  ExperimentalComposerSelection,
  PluginComposerApi,
  PluginFileOpenerProps,
  PluginNewThreadPanelProps,
  ExperimentalThreadActionTabProps,
} from "@get-bb/plugin-sdk";
import { createPluginPanelFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  usePluginSlotKind,
  type PluginNavPanelSlot,
} from "@/lib/plugin-slots";
import { PLUGIN_PANEL_ROUTE_PATH } from "@/lib/route-paths";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { PluginPanelView } from "@/views/PluginPanelView";
import {
  PluginPanelHeaderActions,
  PluginPanelHeaderCenter,
} from "./PluginPanelHeader";
import { resetAllCrashedPluginSlotsForTest } from "./PluginSlotMount";
import { applyPluginCss, resetPluginCssForTest } from "@/lib/plugin-css";
import { ComposerActionsSlot } from "./PluginComposerActions";
import { PluginContext } from "./plugin-context";
import {
  clearComposerEditorBridge,
  publishComposerEditorBridge,
  type ComposerEditorBridge,
} from "@/lib/composer-editor-registry";
import {
  PluginComposerHostProvider,
  PluginComposerHostScopeProvider,
  type PluginComposerHost,
  useComposerHostDraftNotifier,
  usePublishPluginComposerHost,
} from "./plugin-composer-host";
import { PluginHomepageSections } from "./PluginHomepageSections";
import { makePluginRegistrationSet as registrationSet } from "@/test/fixtures/plugins";
import {
  getComposerInputLock,
  useComposer,
  useComposers,
  useComposerView,
} from "@/lib/plugin-sdk-hooks";
import { subscribeComposerFocusRequests } from "@/lib/composer-focus-requests";
import { getComposerTextEffects } from "@/lib/composer-text-effects";
import {
  getPromptDraftAccessor,
  usePromptDraftStorage,
} from "@/hooks/usePromptDraftStorage";
import {
  createPanelActionDestination,
  PluginPanelTabContent,
  usePluginNewThreadPanelActions,
  usePluginTabActions,
  type OpenPluginPanelArgs,
} from "./PluginPanelActions";
import { createAppPanelController } from "@/lib/app-fixed-tab-navigation";
import {
  NewTabActions,
  useNewTabActions,
} from "@/components/secondary-panel/NewTabActions";
import { buildFileOpenerPanelTab } from "./file-opener-tabs";
import type { PromptDraftState } from "@bb/client-core";

function composerTextEffectValues(storageKey: string | null) {
  return getComposerTextEffects(storageKey).map(({ effect }) => effect);
}

function RoutedPluginPanelView() {
  const params = useParams<{
    pluginId: string;
    panelPath: string;
    "*": string;
  }>();
  return (
    <PluginPanelView
      pluginId={params.pluginId ?? ""}
      panelPath={params.panelPath ?? ""}
      subPath={params["*"] ?? ""}
    />
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  window.localStorage.clear();
  resetAllCrashedPluginSlotsForTest();
  resetPluginCssForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PluginHomepageSections", () => {
  it("contains a crashing section without hiding its sibling", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    function Crashes(): never {
      throw new Error("section crashed");
    }
    function Fine() {
      return <div>fine section body</div>;
    }
    setPluginSlotRegistrations(
      "broken",
      registrationSet({
        homepageSections: [{ id: "a", title: "Broken", component: Crashes }],
      }),
    );
    setPluginSlotRegistrations(
      "fine",
      registrationSet({
        homepageSections: [{ id: "b", title: "Fine", component: Fine }],
      }),
    );
    render(
      <MemoryRouter initialEntries={["/"]}>
        <PluginHomepageSections projectId={null} />
      </MemoryRouter>,
    );
    expect(screen.getByText("plugin broken crashed")).toBeDefined();
    expect(screen.getByText("fine section body")).toBeDefined();
  });
});

function ThreadDraftViewer({ threadId }: { threadId: string }) {
  const draft = usePromptDraftStorage({
    kind: "thread",
    projectId: PERSONAL_PROJECT_ID,
    threadId,
  });
  return (
    <div>
      <div data-testid="draft-key">{draft.storageKey}</div>
      <div data-testid="draft-text">{draft.text}</div>
      <div data-testid="draft-mentions">{JSON.stringify(draft.mentions)}</div>
      <div data-testid="draft-attachments">
        {JSON.stringify(draft.attachments)}
      </div>
    </div>
  );
}

function NewThreadDraftViewer() {
  const draft = usePromptDraftStorage({ kind: "new-thread" });
  return (
    <div>
      <div data-testid="draft-key">{draft.storageKey}</div>
      <div data-testid="draft-text">{draft.text}</div>
      <div data-testid="draft-mentions">{JSON.stringify(draft.mentions)}</div>
      <div data-testid="draft-attachments">
        {JSON.stringify(draft.attachments)}
      </div>
    </div>
  );
}

function ThreadDraftSeeder({ threadId }: { threadId: string }) {
  const draft = usePromptDraftStorage({
    kind: "thread",
    projectId: PERSONAL_PROJECT_ID,
    threadId,
  });
  return (
    <button
      type="button"
      onClick={() =>
        draft.setDraft({
          text: "Before ideas.md after",
          mentions: [
            {
              start: 7,
              end: 15,
              resource: {
                kind: "plugin",
                pluginId: "demo",
                icon: null,
                itemId: "notes:work/ideas.md",
                label: "ideas.md",
              },
            },
          ],
          attachments: [
            {
              type: "localFile",
              path: "uploads/spec.md",
              name: "spec.md",
              sizeBytes: 42,
            },
          ],
        })
      }
    >
      seed-thread
    </button>
  );
}

function NewThreadDraftSeeder() {
  const draft = usePromptDraftStorage({ kind: "new-thread" });
  return (
    <button
      type="button"
      onClick={() =>
        draft.setDraft({
          text: "new-thread seed",
          mentions: [],
          attachments: [],
        })
      }
    >
      seed-new-thread
    </button>
  );
}

describe("useComposer", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  function registerComposerProbe(
    label: string,
    onRender?: (composer: PluginComposerApi) => void,
  ) {
    function ComposerProbe() {
      const composer = useComposer();
      onRender?.(composer);
      const [initialMethods] = useState(() => ({
        setText: composer.setText,
        updateText: composer.updateText,
        clear: composer.clear,
        setTextEffect: composer.setTextEffect,
      }));
      const methodsAreStable =
        initialMethods.setText === composer.setText &&
        initialMethods.updateText === composer.updateText &&
        initialMethods.clear === composer.clear &&
        initialMethods.setTextEffect === composer.setTextEffect;
      return (
        <div>
          <div>scope: {composer.scope.kind}</div>
          <div data-testid={`${label}-scope-project`}>
            {composer.scope.kind === "new-thread"
              ? (composer.scope.projectId ?? "null")
              : "none"}
          </div>
          <div data-testid={`${label}-scope-details`}>
            {JSON.stringify(composer.scope)}
          </div>
          <div data-testid={`${label}-composer-text`}>{composer.text}</div>
          <div data-testid={`${label}-stable-methods`}>
            {String(methodsAreStable)}
          </div>
          <button type="button" onClick={() => composer.setText("replacement")}>
            {label}-replace
          </button>
          <button
            type="button"
            onClick={() =>
              composer.updateText((current) => `${current} + updated`)
            }
          >
            {label}-update
          </button>
          <button
            type="button"
            onClick={() =>
              composer.updateText((current) => `prefix ${current}`)
            }
          >
            {label}-prefix
          </button>
          <button type="button" onClick={() => composer.clear()}>
            {label}-clear
          </button>
          <button
            type="button"
            onClick={() =>
              composer.setTextEffect({ className: "test-text-effect" })
            }
          >
            {label}-start-effect
          </button>
          <button type="button" onClick={() => composer.setTextEffect(null)}>
            {label}-clear-effect
          </button>
          <button type="button" onClick={() => composer.focus()}>
            {label}-focus
          </button>
          <button
            type="button"
            onClick={() => composer.addQuote("picked text")}
          >
            {label}-quote
          </button>
          <button
            type="button"
            onClick={() =>
              composer.insertMention({
                provider: "notes",
                id: "work/ideas.md",
                label: "ideas.md",
              })
            }
          >
            {label}-mention
          </button>
          <button
            type="button"
            onClick={() =>
              composer.insertMention({
                provider: "bad:colon",
                id: "x",
                label: "x",
              })
            }
          >
            {label}-bad-mention
          </button>
        </div>
      );
    }
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        composerCustomizations: [
          {
            id: "probe",
            actions: [{ id: "probe", component: ComposerProbe }],
          },
        ],
      }),
    );
  }

  function ComposerCustomizationMount() {
    const view = useComposerView();
    return <ComposerActionsSlot view={view} />;
  }

  it("does not re-render a plugin that never reads the text while the draft changes", () => {
    const quietRenders = vi.fn<(composer: PluginComposerApi) => void>();
    const readingRenders = vi.fn();
    function QuietProbe() {
      const composer = useComposer();
      quietRenders(composer);
      return (
        <button
          type="button"
          onClick={() => composer.updateText((t) => `${t}!`)}
        >
          quiet-update
        </button>
      );
    }
    function ReadingProbe() {
      const composer = useComposer();
      readingRenders();
      return <div data-testid="reading-text">{composer.text}</div>;
    }
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        composerCustomizations: [
          {
            id: "probe",
            actions: [
              { id: "quiet", component: QuietProbe },
              { id: "reading", component: ReadingProbe },
            ],
          },
        ],
      }),
    );
    const staticView: ComposerView = {
      scope: {
        kind: "thread",
        threadId: "thr_quiet",
        projectId: "proj_test",
        environmentId: null,
      },
      layout: "expanded",
      draft: { text: "", isEmpty: true, attachmentCount: 0 },
      run: { isRunning: false, isSubmitting: false },
    };
    render(
      <MemoryRouter initialEntries={["/threads/thr_quiet"]}>
        <ComposerActionsSlot view={staticView} />
      </MemoryRouter>,
    );
    const draft = getPromptDraftAccessor({
      kind: "thread",
      projectId: PERSONAL_PROJECT_ID,
      threadId: "thr_quiet",
    });
    const quietRendersBefore = quietRenders.mock.calls.length;
    const readingRendersBefore = readingRenders.mock.calls.length;

    for (const text of ["a", "ab", "abc", "abcd", "abcde"]) {
      act(() => draft.setDraft({ text, mentions: [], attachments: [] }));
    }

    expect(quietRenders).toHaveBeenCalledTimes(quietRendersBefore);
    expect(readingRenders).toHaveBeenCalledTimes(readingRendersBefore + 5);
    expect(screen.getByTestId("reading-text").textContent).toBe("abcde");
    expect(quietRenders.mock.lastCall?.[0].text).toBe("abcde");

    fireEvent.click(screen.getByText("quiet-update"));
    expect(draft.getCurrent().text).toBe("abcde!");
    expect(screen.getByTestId("reading-text").textContent).toBe("abcde!");
  });

  it("mounts a plugin that reads the text during a navigation without re-rendering the rest of the page", () => {
    const pageRenders = vi.fn();
    function ReadingProbe() {
      const composer = useComposer();
      return <div data-testid="navigated-text">{composer.text}</div>;
    }
    function PageContent() {
      pageRenders();
      return null;
    }
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        composerCustomizations: [
          {
            id: "probe",
            actions: [{ id: "reading", component: ReadingProbe }],
          },
        ],
      }),
    );
    const staticView: ComposerView = {
      scope: {
        kind: "thread",
        threadId: "thr_navigated",
        projectId: "proj_test",
        environmentId: null,
      },
      layout: "expanded",
      draft: { text: "", isEmpty: true, attachmentCount: 0 },
      run: { isRunning: false, isSubmitting: false },
    };
    getPromptDraftAccessor({
      kind: "thread",
      projectId: PERSONAL_PROJECT_ID,
      threadId: "thr_navigated",
    }).setDraft({ text: "saved draft", mentions: [], attachments: [] });
    function Page({ isOpen }: { isOpen: boolean }) {
      return (
        <MemoryRouter initialEntries={["/threads/thr_navigated"]}>
          {isOpen ? (
            <>
              <PageContent />
              <ComposerActionsSlot view={staticView} />
            </>
          ) : null}
        </MemoryRouter>
      );
    }
    const { rerender } = render(<Page isOpen={false} />);

    act(() => {
      startTransition(() => {
        rerender(<Page isOpen />);
      });
    });

    expect(screen.getByTestId("navigated-text").textContent).toBe(
      "saved draft",
    );
    expect(pageRenders).toHaveBeenCalledTimes(1);
  });

  it("keeps following the draft once a plugin starts reading it after mount", () => {
    function LateReader() {
      const composer = useComposer();
      const [reading, setReading] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setReading(true)}>
            start-reading
          </button>
          <div data-testid="late-text">
            {reading ? composer.text : "not reading"}
          </div>
          <div data-testid="late-empty">
            {reading ? String(composer.isEmpty) : "not reading"}
          </div>
        </div>
      );
    }
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        composerCustomizations: [
          { id: "probe", actions: [{ id: "late", component: LateReader }] },
        ],
      }),
    );
    const staticView: ComposerView = {
      scope: {
        kind: "thread",
        threadId: "thr_late",
        projectId: "proj_test",
        environmentId: null,
      },
      layout: "expanded",
      draft: { text: "", isEmpty: true, attachmentCount: 0 },
      run: { isRunning: false, isSubmitting: false },
    };
    render(
      <MemoryRouter initialEntries={["/threads/thr_late"]}>
        <ComposerActionsSlot view={staticView} />
      </MemoryRouter>,
    );
    const draft = getPromptDraftAccessor({
      kind: "thread",
      projectId: PERSONAL_PROJECT_ID,
      threadId: "thr_late",
    });

    act(() => draft.setDraft({ text: "a", mentions: [], attachments: [] }));
    expect(screen.getByTestId("late-text").textContent).toBe("not reading");

    fireEvent.click(screen.getByText("start-reading"));
    expect(screen.getByTestId("late-text").textContent).toBe("a");

    act(() => draft.setDraft({ text: "ab", mentions: [], attachments: [] }));
    expect(screen.getByTestId("late-text").textContent).toBe("ab");
    expect(screen.getByTestId("late-empty").textContent).toBe("false");

    act(() => draft.setDraft({ text: "", mentions: [], attachments: [] }));
    expect(screen.getByTestId("late-text").textContent).toBe("");
    expect(screen.getByTestId("late-empty").textContent).toBe("true");
  });

  it("writes quotes into the thread draft and fires the focus bus", () => {
    registerComposerProbe("t");
    render(
      <MemoryRouter initialEntries={["/threads/thr_comp1"]}>
        <ComposerCustomizationMount />
        <ThreadDraftViewer threadId="thr_comp1" />
      </MemoryRouter>,
    );
    expect(screen.getByText("scope: thread")).toBeDefined();

    let focusRequests = 0;
    const storageKey = screen.getByTestId("draft-key").textContent ?? "";
    const unsubscribe = subscribeComposerFocusRequests(storageKey, () => {
      focusRequests += 1;
    });
    fireEvent.click(screen.getByText("t-quote"));
    expect(screen.getByTestId("draft-text").textContent).toBe(
      "> picked text\n",
    );
    expect(focusRequests).toBe(1);
    unsubscribe();
  });

  it("scopes a composer outside any composer host to the route thread's project and environment", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      threadQueryKey("thr_route"),
      makeThreadResponse({
        id: "thr_route",
        projectId: "proj_route",
        environmentId: "env_route",
      }),
    );
    registerComposerProbe("route");
    render(
      <MemoryRouter initialEntries={["/projects/proj_route/threads/thr_route"]}>
        <ComposerCustomizationMount />
      </MemoryRouter>,
      { queryClient },
    );

    expect(
      JSON.parse(screen.getByTestId("route-scope-details").textContent ?? ""),
    ).toEqual({
      kind: "thread",
      threadId: "thr_route",
      projectId: "proj_route",
      environmentId: "env_route",
    });
  });

  it("keeps the withdrawn thread-row status method callable for prebuilt 0.4.1 bundles", () => {
    let runtimeComposer: object | undefined;
    registerComposerProbe("legacy-runtime", (composer) => {
      runtimeComposer = composer;
    });
    render(
      <MemoryRouter initialEntries={["/threads/thr_legacy_runtime"]}>
        <ComposerCustomizationMount />
        <ThreadDraftViewer threadId="thr_legacy_runtime" />
      </MemoryRouter>,
    );

    expect(runtimeComposer).toBeDefined();
    expect(Reflect.get(runtimeComposer ?? {}, "setThreadRowStatus")).toBeTypeOf(
      "function",
    );
  });

  it("reads, replaces, functionally updates, and clears the latest thread text without leaking to the new-thread scope", () => {
    registerComposerProbe("edit-thread");
    render(
      <MemoryRouter initialEntries={["/threads/thr_edit"]}>
        <ComposerCustomizationMount />
        <ThreadDraftSeeder threadId="thr_edit" />
        <ThreadDraftViewer threadId="thr_edit" />
        <NewThreadDraftSeeder />
        <NewThreadDraftViewer />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByText("seed-thread"));
    fireEvent.click(screen.getByText("seed-new-thread"));
    expect(screen.getByTestId("edit-thread-composer-text").textContent).toBe(
      "Before ideas.md after",
    );

    let focusRequests = 0;
    const storageKey = screen.getAllByTestId("draft-key")[0]?.textContent ?? "";
    const unsubscribe = subscribeComposerFocusRequests(storageKey, () => {
      focusRequests += 1;
    });

    fireEvent.click(screen.getByText("edit-thread-replace"));
    fireEvent.click(screen.getByText("edit-thread-update"));
    fireEvent.click(screen.getByText("edit-thread-update"));
    expect(screen.getByTestId("edit-thread-composer-text").textContent).toBe(
      "replacement + updated + updated",
    );
    expect(screen.getByTestId("edit-thread-stable-methods").textContent).toBe(
      "true",
    );
    expect(focusRequests).toBe(0);
    expect(screen.getAllByTestId("draft-text")[1]?.textContent).toBe(
      "new-thread seed",
    );
    fireEvent.click(screen.getByText("edit-thread-focus"));
    expect(focusRequests).toBe(1);
    unsubscribe();

    fireEvent.click(screen.getByText("edit-thread-clear"));
    expect(screen.getByTestId("edit-thread-composer-text").textContent).toBe(
      "",
    );
    expect(screen.getAllByTestId("draft-text")[1]?.textContent).toBe(
      "new-thread seed",
    );
  });

  it("preserves attachments and reconciles only mentions touched by plain-text edits", () => {
    registerComposerProbe("structured");
    render(
      <MemoryRouter initialEntries={["/threads/thr_structured"]}>
        <ComposerCustomizationMount />
        <ThreadDraftSeeder threadId="thr_structured" />
        <ThreadDraftViewer threadId="thr_structured" />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText("seed-thread"));

    fireEvent.click(screen.getByText("structured-prefix"));
    expect(
      JSON.parse(screen.getByTestId("draft-mentions").textContent ?? "[]"),
    ).toMatchObject([{ start: 14, end: 22 }]);
    expect(
      JSON.parse(screen.getByTestId("draft-attachments").textContent ?? "[]"),
    ).toEqual([
      {
        type: "localFile",
        path: "uploads/spec.md",
        name: "spec.md",
        sizeBytes: 42,
      },
    ]);

    fireEvent.click(screen.getByText("structured-update"));
    expect(
      JSON.parse(screen.getByTestId("draft-mentions").textContent ?? "[]"),
    ).toMatchObject([{ start: 14, end: 22 }]);

    fireEvent.click(screen.getByText("structured-quote"));
    expect(
      JSON.parse(screen.getByTestId("draft-mentions").textContent ?? "[]"),
    ).toMatchObject([{ start: 14, end: 22 }]);
    expect(
      JSON.parse(screen.getByTestId("draft-attachments").textContent ?? "[]"),
    ).toHaveLength(1);

    fireEvent.click(screen.getByText("structured-replace"));
    expect(screen.getByTestId("draft-mentions").textContent).toBe("[]");
    expect(
      JSON.parse(screen.getByTestId("draft-attachments").textContent ?? "[]"),
    ).toHaveLength(1);

    fireEvent.click(screen.getByText("structured-clear"));
    expect(screen.getByTestId("draft-text").textContent).toBe("");
    expect(
      JSON.parse(screen.getByTestId("draft-attachments").textContent ?? "[]"),
    ).toHaveLength(1);
  });

  it("binds composer writes to the active queued-message editor", () => {
    registerComposerProbe("queued");

    function QueuedComposerHarness() {
      const [queuedMessageId, setQueuedMessageId] = useState("qmsg_1");
      const [draft, setDraft] = useState<PromptDraftState>({
        text: "queued draft",
        mentions: [],
        attachments: [
          {
            type: "localFile",
            path: "uploads/queued-spec.md",
            name: "queued-spec.md",
            sizeBytes: 42,
          },
        ],
      });
      const draftRef = useRef(draft);
      useInsertionEffect(() => {
        draftRef.current = draft;
      });
      const subscribeDraft = useComposerHostDraftNotifier(draft);
      const host = useMemo<PluginComposerHost>(
        () => ({
          scope: {
            kind: "queued-message",
            threadId: "thr_queue",
            queuedMessageId,
            projectId: "proj_test",
            environmentId: null,
          },
          textEffectKey: `queued-message:thr_queue:${queuedMessageId}:1`,
          getCurrent: () => draftRef.current,
          subscribeDraft,
          setDraft,
          focus: () => {},
        }),
        [queuedMessageId, subscribeDraft],
      );

      return (
        <PluginComposerHostProvider value={host}>
          <ComposerCustomizationMount />
          <div data-testid="queued-attachments">
            {JSON.stringify(draft.attachments)}
          </div>
          <button type="button" onClick={() => setQueuedMessageId("qmsg_2")}>
            change-queued-scope
          </button>
        </PluginComposerHostProvider>
      );
    }

    render(
      <MemoryRouter initialEntries={["/threads/thr_queue"]}>
        <QueuedComposerHarness />
      </MemoryRouter>,
    );
    expect(screen.getByText("scope: queued-message")).toBeDefined();
    expect(
      JSON.parse(
        screen.getByTestId("queued-scope-details").textContent ?? "{}",
      ),
    ).toMatchObject({ kind: "queued-message", threadId: "thr_queue" });

    fireEvent.click(screen.getByText("queued-replace"));
    expect(screen.getByTestId("queued-composer-text").textContent).toBe(
      "replacement",
    );
    expect(
      JSON.parse(screen.getByTestId("queued-attachments").textContent ?? "[]"),
    ).toHaveLength(1);

    const firstEffectKey = "queued-message:thr_queue:qmsg_1:1";
    fireEvent.click(screen.getByText("queued-start-effect"));
    expect(composerTextEffectValues(firstEffectKey)).toEqual([
      { className: "test-text-effect" },
    ]);
    fireEvent.click(screen.getByText("change-queued-scope"));
    expect(screen.getByText("scope: queued-message")).toBeDefined();
    expect(composerTextEffectValues(firstEffectKey)).toEqual([]);
  });

  it("shares a queued-message host with sibling plugin surfaces in the pane", () => {
    function HostPublisher({ host }: { host: PluginComposerHost | null }) {
      usePublishPluginComposerHost(host);
      return null;
    }

    function SiblingPluginProbe() {
      const composer = useComposer();
      return (
        <>
          <div data-testid="sibling-scope">{composer.scope.kind}</div>
          <div data-testid="sibling-text">{composer.text}</div>
          <button
            type="button"
            onClick={() => composer.setText("sibling replacement")}
          >
            sibling-replace
          </button>
        </>
      );
    }

    function QueuedPaneHarness() {
      const [isEditing, setIsEditing] = useState(true);
      const [draft, setDraft] = useState<PromptDraftState>({
        text: "queued draft",
        mentions: [],
        attachments: [
          {
            type: "localFile",
            path: "uploads/queued-spec.md",
            name: "queued-spec.md",
            sizeBytes: 42,
          },
        ],
      });
      const host = useMemo<PluginComposerHost | null>(
        () =>
          isEditing
            ? {
                scope: {
                  kind: "queued-message",
                  threadId: "thr_queue",
                  queuedMessageId: "qmsg_1",
                  projectId: "proj_test",
                  environmentId: null,
                },
                textEffectKey:
                  "queued-message:thr_queue:qmsg_1:sibling-surface",
                getCurrent: () => draft,
                subscribeDraft: () => () => {},
                setDraft,
                focus: () => {},
              }
            : null,
        [draft, isEditing],
      );
      return (
        <PluginComposerHostScopeProvider>
          <HostPublisher host={host} />
          <PluginContext.Provider value="demo">
            <SiblingPluginProbe />
          </PluginContext.Provider>
          <div data-testid="sibling-attachments">
            {JSON.stringify(draft.attachments)}
          </div>
          <button type="button" onClick={() => setIsEditing(false)}>
            dismiss-queued-edit
          </button>
        </PluginComposerHostScopeProvider>
      );
    }

    render(
      <MemoryRouter initialEntries={["/threads/thr_queue"]}>
        <QueuedPaneHarness />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("sibling-scope").textContent).toBe(
      "queued-message",
    );
    expect(screen.getByTestId("sibling-text").textContent).toBe("queued draft");
    fireEvent.click(screen.getByText("sibling-replace"));
    expect(screen.getByTestId("sibling-text").textContent).toBe(
      "sibling replacement",
    );
    expect(
      JSON.parse(screen.getByTestId("sibling-attachments").textContent ?? "[]"),
    ).toHaveLength(1);

    fireEvent.click(screen.getByText("dismiss-queued-edit"));
    expect(screen.getByTestId("sibling-scope").textContent).toBe("thread");
  });

  it("targets the new-thread composer without leaking replacements to thread drafts", () => {
    registerComposerProbe("edit-new");
    render(
      <MemoryRouter initialEntries={["/"]}>
        <ComposerCustomizationMount />
        <NewThreadDraftSeeder />
        <NewThreadDraftViewer />
        <ThreadDraftSeeder threadId="thr_other" />
        <ThreadDraftViewer threadId="thr_other" />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText("seed-new-thread"));
    fireEvent.click(screen.getByText("seed-thread"));

    fireEvent.click(screen.getByText("edit-new-replace"));
    expect(screen.getAllByTestId("draft-text")[0]?.textContent).toBe(
      "replacement",
    );
    expect(screen.getAllByTestId("draft-text")[1]?.textContent).toBe(
      "Before ideas.md after",
    );
  });

  it("binds root compose customizations and hooks to the selected project without losing its draft", () => {
    registerComposerProbe("root");

    function RootSiblingPluginSurface() {
      const composer = useComposer();
      return (
        <>
          <div data-testid="root-sibling-scope-project">
            {composer.scope.kind === "new-thread"
              ? (composer.scope.projectId ?? "null")
              : "none"}
          </div>
          <button
            type="button"
            onClick={() => composer.setText("sibling replacement")}
          >
            root-sibling-replace
          </button>
        </>
      );
    }

    function RootComposerHarness() {
      const [projectId, setProjectId] = useState("proj_selected");
      const [draft, setDraft] = useState<PromptDraftState>({
        text: "root draft",
        mentions: [],
        attachments: [
          {
            type: "localFile",
            path: "uploads/root-spec.md",
            name: "root-spec.md",
            sizeBytes: 42,
          },
        ],
      });
      const draftRef = useRef(draft);
      useInsertionEffect(() => {
        draftRef.current = draft;
      });
      const subscribeDraft = useComposerHostDraftNotifier(draft);
      const host = useMemo<PluginComposerHost>(
        () => ({
          scope: { kind: "new-thread", projectId },
          textEffectKey: `root:${projectId}`,
          getCurrent: () => draftRef.current,
          subscribeDraft,
          setDraft,
          focus: () => {},
        }),
        [projectId, subscribeDraft],
      );

      return (
        <PluginComposerHostProvider value={host}>
          <ComposerCustomizationMount />
          <PluginContext.Provider value="demo">
            <RootSiblingPluginSurface />
          </PluginContext.Provider>
          <div data-testid="root-attachments">
            {JSON.stringify(draft.attachments)}
          </div>
          <button type="button" onClick={() => setProjectId("proj_other")}>
            change-root-project
          </button>
        </PluginComposerHostProvider>
      );
    }

    render(
      <MemoryRouter initialEntries={["/"]}>
        <RootComposerHarness />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("root-scope-project").textContent).toBe(
      "proj_selected",
    );
    expect(screen.getByTestId("root-sibling-scope-project").textContent).toBe(
      "proj_selected",
    );
    fireEvent.click(screen.getByText("change-root-project"));
    expect(screen.getByTestId("root-scope-project").textContent).toBe(
      "proj_other",
    );
    expect(screen.getByTestId("root-sibling-scope-project").textContent).toBe(
      "proj_other",
    );
    expect(screen.getByTestId("root-composer-text").textContent).toBe(
      "root draft",
    );
    expect(
      JSON.parse(screen.getByTestId("root-attachments").textContent ?? "[]"),
    ).toHaveLength(1);

    fireEvent.click(screen.getByText("root-sibling-replace"));
    expect(screen.getByTestId("root-composer-text").textContent).toBe(
      "sibling replacement",
    );
    expect(
      JSON.parse(screen.getByTestId("root-attachments").textContent ?? "[]"),
    ).toHaveLength(1);

    fireEvent.click(screen.getByText("root-replace"));
    expect(screen.getByTestId("root-composer-text").textContent).toBe(
      "replacement",
    );
    expect(
      JSON.parse(screen.getByTestId("root-attachments").textContent ?? "[]"),
    ).toHaveLength(1);
  });

  it("exposes the personal project and an unresolved root scope faithfully", () => {
    registerComposerProbe("root-project-state");

    function RootProjectStateHarness() {
      const [projectId, setProjectId] = useState<string | null>(
        PERSONAL_PROJECT_ID,
      );
      const host = useMemo<PluginComposerHost>(() => {
        const draft: PromptDraftState = {
          text: "",
          mentions: [],
          attachments: [],
        };
        return {
          scope: { kind: "new-thread", projectId },
          textEffectKey: `root-state:${projectId ?? "null"}`,
          getCurrent: () => draft,
          subscribeDraft: () => () => {},
          setDraft: () => {},
          focus: () => {},
        };
      }, [projectId]);

      return (
        <PluginComposerHostProvider value={host}>
          <ComposerCustomizationMount />
          <button type="button" onClick={() => setProjectId(null)}>
            unset-root-project
          </button>
        </PluginComposerHostProvider>
      );
    }

    render(
      <MemoryRouter initialEntries={["/"]}>
        <RootProjectStateHarness />
      </MemoryRouter>,
    );

    expect(
      screen.getByTestId("root-project-state-scope-project").textContent,
    ).toBe(PERSONAL_PROJECT_ID);

    fireEvent.click(screen.getByText("unset-root-project"));
    expect(
      screen.getByTestId("root-project-state-scope-project").textContent,
    ).toBe("null");
  });

  it("scopes text effects to the composer and clears them on unmount", () => {
    registerComposerProbe("effect");
    const view = render(
      <MemoryRouter initialEntries={["/threads/thr_effect"]}>
        <ComposerCustomizationMount />
        <ThreadDraftViewer threadId="thr_effect" />
      </MemoryRouter>,
    );
    const storageKey = screen.getByTestId("draft-key").textContent ?? "";

    fireEvent.click(screen.getByText("effect-start-effect"));
    expect(composerTextEffectValues(storageKey)).toEqual([
      { className: "test-text-effect" },
    ]);
    fireEvent.click(screen.getByText("effect-clear-effect"));
    expect(composerTextEffectValues(storageKey)).toEqual([]);
    fireEvent.click(screen.getByText("effect-start-effect"));

    view.unmount();
    expect(composerTextEffectValues(storageKey)).toEqual([]);
  });

  it("keeps a same-plugin hook owner's visual state when its sibling unmounts", () => {
    const captured = new Map<
      string,
      Pick<PluginComposerApi, "setTextEffect">
    >();

    function VisualOwner({ label }: { label: string }) {
      const composer = useComposer();
      captured.set(label, {
        setTextEffect: composer.setTextEffect,
      });
      return (
        <button
          type="button"
          onClick={() => {
            composer.setTextEffect({ className: "test-text-effect" });
          }}
        >
          start-{label}
        </button>
      );
    }

    function Harness() {
      const [showFirst, setShowFirst] = useState(true);
      return (
        <PluginContext.Provider value="demo">
          {showFirst ? <VisualOwner label="first" /> : null}
          <VisualOwner label="second" />
          <button type="button" onClick={() => setShowFirst(false)}>
            unmount-first
          </button>
          <ThreadDraftViewer threadId="thr_shared_owner" />
        </PluginContext.Provider>
      );
    }

    render(
      <MemoryRouter initialEntries={["/threads/thr_shared_owner"]}>
        <Harness />
      </MemoryRouter>,
    );
    const storageKey = screen.getByTestId("draft-key").textContent ?? "";

    fireEvent.click(screen.getByText("start-first"));
    fireEvent.click(screen.getByText("start-second"));
    expect(composerTextEffectValues(storageKey)).toEqual([
      { className: "test-text-effect" },
      { className: "test-text-effect" },
    ]);
    const staleFirst = captured.get("first");
    expect(staleFirst).toBeDefined();
    fireEvent.click(screen.getByText("unmount-first"));

    expect(composerTextEffectValues(storageKey)).toEqual([
      { className: "test-text-effect" },
    ]);
    act(() => {
      staleFirst?.setTextEffect(null);
    });
    expect(composerTextEffectValues(storageKey)).toEqual([
      { className: "test-text-effect" },
    ]);
  });

  it("keeps the next scope's visual state when the previous scope cleans up", () => {
    const draft: PromptDraftState = {
      text: "Queued draft",
      mentions: [],
      attachments: [],
    };

    function ScopedVisualWriter() {
      const { scope, setTextEffect } = useComposer();
      const queuedMessageId =
        scope.kind === "queued-message" ? scope.queuedMessageId : "unexpected";

      useLayoutEffect(() => {
        setTextEffect({ className: "test-text-effect" });
      }, [queuedMessageId, setTextEffect]);

      return null;
    }

    function Harness() {
      const [queuedMessageId, setQueuedMessageId] = useState("qmsg_1");
      const host = useMemo<PluginComposerHost>(
        () => ({
          scope: {
            kind: "queued-message",
            threadId: "thr_scope_owner",
            queuedMessageId,
            projectId: "proj_test",
            environmentId: null,
          },
          textEffectKey: "shared-scope-effect",
          getCurrent: () => draft,
          subscribeDraft: () => () => {},
          setDraft: () => {},
          focus: () => {},
        }),
        [queuedMessageId],
      );

      return (
        <PluginContext.Provider value="demo">
          <PluginComposerHostProvider value={host}>
            <ScopedVisualWriter />
            <button type="button" onClick={() => setQueuedMessageId("qmsg_2")}>
              change-visual-scope
            </button>
          </PluginComposerHostProvider>
        </PluginContext.Provider>
      );
    }

    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );
    expect(composerTextEffectValues("shared-scope-effect")).toEqual([
      { className: "test-text-effect" },
    ]);
    fireEvent.click(screen.getByText("change-visual-scope"));

    expect(composerTextEffectValues("shared-scope-effect")).toEqual([
      { className: "test-text-effect" },
    ]);
  });

  it("clears and rejects captured lock and effect setters after scope cleanup or unmount", () => {
    const captured: Array<
      Pick<PluginComposerApi, "setInputLock" | "setTextEffect">
    > = [];
    registerComposerProbe("owned", (composer) => {
      const previous = captured.at(-1);
      if (
        previous?.setInputLock !== composer.setInputLock ||
        previous?.setTextEffect !== composer.setTextEffect
      ) {
        captured.push({
          setInputLock: composer.setInputLock,
          setTextEffect: composer.setTextEffect,
        });
      }
    });
    function ChangeScope() {
      const navigate = useNavigate();
      return (
        <button
          type="button"
          onClick={() => void navigate("/threads/thr_owned_next")}
        >
          change-owned-scope
        </button>
      );
    }
    const view = render(
      <MemoryRouter initialEntries={["/threads/thr_owned"]}>
        <ComposerCustomizationMount />
        <ThreadDraftViewer threadId="thr_owned" />
        <ThreadDraftViewer threadId="thr_owned_next" />
        <ChangeScope />
      </MemoryRouter>,
    );
    const [initialStorageKey, nextStorageKey] = screen
      .getAllByTestId("draft-key")
      .map((element) => element.textContent ?? "");

    fireEvent.click(screen.getByText("owned-start-effect"));
    act(() => captured[0]!.setInputLock(true));
    expect(getComposerInputLock(initialStorageKey ?? null)).toBe(true);
    expect(composerTextEffectValues(initialStorageKey ?? null)).toEqual([
      { className: "test-text-effect" },
    ]);
    const staleScopeSetters = captured[0]!;
    fireEvent.click(screen.getByText("change-owned-scope"));
    expect(getComposerInputLock(initialStorageKey ?? null)).toBe(false);
    expect(composerTextEffectValues(initialStorageKey ?? null)).toEqual([]);
    act(() => {
      staleScopeSetters.setInputLock(true);
      staleScopeSetters.setTextEffect({ className: "stale-text-effect" });
    });
    expect(getComposerInputLock(initialStorageKey ?? null)).toBe(false);
    expect(composerTextEffectValues(initialStorageKey ?? null)).toEqual([]);
    const currentSetters = captured.at(-1)!;
    act(() => {
      currentSetters.setInputLock(true);
      currentSetters.setTextEffect({ className: "test-text-effect" });
    });
    expect(getComposerInputLock(nextStorageKey ?? null)).toBe(true);
    expect(composerTextEffectValues(nextStorageKey ?? null)).toEqual([
      { className: "test-text-effect" },
    ]);
    view.unmount();
    expect(getComposerInputLock(nextStorageKey ?? null)).toBe(false);
    expect(composerTextEffectValues(nextStorageKey ?? null)).toEqual([]);
    act(() => {
      currentSetters.setInputLock(true);
      currentSetters.setTextEffect({ className: "unmounted-text-effect" });
    });
    expect(getComposerInputLock(nextStorageKey ?? null)).toBe(false);
    expect(composerTextEffectValues(nextStorageKey ?? null)).toEqual([]);
  });

  it("appends mention pills with offsets into the new-thread draft", () => {
    registerComposerProbe("n");
    render(
      <MemoryRouter initialEntries={["/"]}>
        <ComposerCustomizationMount />
        <NewThreadDraftViewer />
      </MemoryRouter>,
    );
    expect(screen.getByText("scope: new-thread")).toBeDefined();

    fireEvent.click(screen.getByText("n-mention"));
    expect(screen.getByTestId("draft-text").textContent).toBe("ideas.md ");
    const mentions = JSON.parse(
      screen.getByTestId("draft-mentions").textContent ?? "[]",
    ) as Array<{
      start: number;
      end: number;
      resource: Record<string, unknown>;
    }>;
    expect(mentions).toEqual([
      {
        start: 0,
        end: 8,
        resource: {
          kind: "plugin",
          pluginId: "demo",
          icon: null,
          itemId: "notes:work/ideas.md",
          label: "ideas.md",
        },
      },
    ]);

    fireEvent.click(screen.getByText("n-mention"));
    expect(screen.getByTestId("draft-text").textContent).toBe(
      "ideas.md ideas.md ",
    );
  });

  it("rejects provider ids containing ':' without touching the draft", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    registerComposerProbe("b");
    render(
      <MemoryRouter initialEntries={["/"]}>
        <ComposerCustomizationMount />
        <NewThreadDraftViewer />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText("b-bad-mention"));
    expect(screen.getByTestId("draft-text").textContent).toBe("");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("invalid provider id"),
    );
  });

  it("routes experimental_submit to the on-screen composer, and refuses off screen", async () => {
    const submit = vi.fn<ComposerEditorBridge["submit"]>(async () => {});
    let captured: PluginComposerApi | null = null;
    registerComposerProbe("submit", (composer) => {
      captured = composer;
    });
    const draft: PromptDraftState = {
      text: "ship the notes",
      mentions: [],
      attachments: [],
    };

    function Harness() {
      const host = useMemo<PluginComposerHost>(
        () => ({
          scope: {
            kind: "thread",
            threadId: "thr_submit",
            projectId: "proj_test",
            environmentId: null,
          },
          textEffectKey: "thread:thr_submit",
          getCurrent: () => draft,
          subscribeDraft: () => () => {},
          setDraft: () => {},
          focus: () => {},
        }),
        [],
      );
      return (
        <PluginComposerHostProvider value={host}>
          <ComposerCustomizationMount />
        </PluginComposerHostProvider>
      );
    }

    const readyEditor: ComposerEditorBridge = {
      openPopup: () => false,
      closePopup: () => false,
      isPopupOpen: () => false,
      host: {
        scope: {
          kind: "thread",
          threadId: "thr_submit",
          projectId: "proj_test",
          environmentId: null,
        },
        textEffectKey: "thread:thr_submit",
        getCurrent: () => draft,
        subscribeDraft: () => () => {},
        setDraft: () => {},
        focus: () => {},
      },
      pluginCustomizable: true,
      state: {
        layout: "expanded",
        isRunning: false,
        isSubmitting: false,
        isSubmittingBlocked: false,
        submittingBlockedReason: null,
        isAttaching: false,
        attachmentError: null,
      },
      insertAtCursor: () => true,
      submit,
    };
    publishComposerEditorBridge("thread:thr_submit", readyEditor);
    render(
      <MemoryRouter initialEntries={["/threads/thr_submit"]}>
        <Harness />
      </MemoryRouter>,
    );
    const sendAt = Date.now() + 3_600_000;
    await act(async () => {
      await captured!.experimental_submit({ sendAt });
    });
    expect(submit).toHaveBeenCalledWith({ mode: "enter", sendAt });

    const experimental_data = { kind: "draft" };
    await act(async () => {
      await captured!.experimental_submit({ experimental_data });
    });
    expect(submit).toHaveBeenLastCalledWith({
      mode: "enter",
      pluginSubmission: { pluginId: "demo", data: experimental_data },
    });

    await expect(
      captured!.experimental_submit({ sendAt: Date.now() - 1 }),
    ).rejects.toThrow(/future/);
    expect(submit).toHaveBeenCalledTimes(2);

    clearComposerEditorBridge("thread:thr_submit", readyEditor);
    await expect(captured!.experimental_submit({ sendAt })).rejects.toThrow(
      /isn't on screen/,
    );
    expect(submit).toHaveBeenCalledTimes(2);
  });
});

describe("useComposer().experimental_setSelection", () => {
  function ComposerCustomizationMount() {
    const view = useComposerView();
    return <ComposerActionsSlot view={view} />;
  }

  function registerSelectionProbe(
    onRender: (
      composer: PluginComposerApi,
      listed: readonly PluginComposerApi[],
    ) => void,
  ) {
    function SelectionProbe() {
      const composer = useComposer();
      const listed = useComposers();
      onRender(composer, listed);
      return <div>selection probe</div>;
    }
    setPluginSlotRegistrations("demo", {
      homepageSections: [],
      settingsSections: [],
      navPanels: [],
      threadPanelActions: [],
      sidebarFooterActions: [],
      fileOpeners: [],
      messageDirectives: [],
      composerCustomizations: [
        {
          id: "selection",
          actions: [{ id: "probe", component: SelectionProbe }],
        },
      ],
    });
  }

  const emptyDraft: PromptDraftState = {
    text: "",
    mentions: [],
    attachments: [],
  };

  function Harness({
    host,
  }: {
    host: Omit<
      PluginComposerHost,
      "getCurrent" | "subscribeDraft" | "setDraft" | "focus"
    >;
  }) {
    const value = useMemo<PluginComposerHost>(
      () => ({
        ...host,
        getCurrent: () => emptyDraft,
        subscribeDraft: () => () => {},
        setDraft: () => {},
        focus: () => {},
      }),
      [host],
    );
    return (
      <PluginComposerHostProvider value={value}>
        <ComposerCustomizationMount />
      </PluginComposerHostProvider>
    );
  }

  it("re-renders the same composer handle when its picker snapshot changes", async () => {
    const listeners = new Set<() => void>();
    let selection: ExperimentalComposerSelection = {
      providerId: "codex",
      model: "gpt-5",
    };
    const reads: Array<{
      handle: PluginComposerApi;
      selection: ExperimentalComposerSelection | null;
      listedSelection: ExperimentalComposerSelection | null;
    }> = [];
    registerSelectionProbe((composer, listed) => {
      reads.push({
        handle: composer,
        selection: composer.selection,
        listedSelection: listed[0]?.selection ?? null,
      });
    });
    const host: PluginComposerHost = {
      scope: {
        kind: "thread",
        threadId: "thr_selection",
        projectId: "proj_test",
        environmentId: null,
      },
      textEffectKey: "thread:thr_selection",
      getCurrent: () => emptyDraft,
      subscribeDraft: () => () => {},
      setDraft: () => {},
      focus: () => {},
      getSelection: () => selection,
      subscribeSelection: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const editor: ComposerEditorBridge = {
      openPopup: () => false,
      closePopup: () => false,
      isPopupOpen: () => false,
      host,
      pluginCustomizable: true,
      state: {
        layout: "expanded",
        isRunning: false,
        isSubmitting: false,
        isSubmittingBlocked: false,
        submittingBlockedReason: null,
        isAttaching: false,
        attachmentError: null,
      },
      insertAtCursor: () => true,
      submit: async () => {},
    };
    publishComposerEditorBridge("thread:thr_selection", editor);
    const view = render(
      <MemoryRouter initialEntries={["/threads/thr_selection"]}>
        <Harness host={host} />
      </MemoryRouter>,
    );
    expect(reads.at(-1)?.selection).toEqual({
      providerId: "codex",
      model: "gpt-5",
    });
    expect(reads.at(-1)?.listedSelection).toEqual(reads.at(-1)?.selection);
    const handle = reads.at(-1)?.handle;
    await act(async () => {
      selection = { providerId: "claude-code", model: "claude-opus-5" };
      for (const listener of listeners) listener();
    });
    expect(reads.at(-1)?.handle).toBe(handle);
    expect(reads.at(-1)?.selection).toEqual(selection);
    expect(reads.at(-1)?.listedSelection).toEqual(selection);
    view.unmount();
    clearComposerEditorBridge("thread:thr_selection", editor);
  });

  it("re-renders a plugin that reads only its own composer's selection", async () => {
    const listeners = new Set<() => void>();
    let selection: ExperimentalComposerSelection = {
      providerId: "codex",
      model: "gpt-5",
    };
    function OwnSelectionProbe() {
      const composer = useComposer();
      return (
        <div data-testid="own-selection">
          {composer.selection?.model ?? "none"}
        </div>
      );
    }
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        composerCustomizations: [
          {
            id: "selection",
            actions: [{ id: "own", component: OwnSelectionProbe }],
          },
        ],
      }),
    );
    const host = {
      scope: {
        kind: "thread",
        threadId: "thr_own_selection",
        projectId: "proj_test",
        environmentId: null,
      },
      textEffectKey: "thread:thr_own_selection",
      getSelection: () => selection,
      subscribeSelection: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as const;
    render(
      <MemoryRouter initialEntries={["/threads/thr_own_selection"]}>
        <Harness host={host} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("own-selection").textContent).toBe("gpt-5");

    await act(async () => {
      selection = { providerId: "claude-code", model: "claude-opus-5" };
      for (const listener of listeners) listener();
    });

    expect(screen.getByTestId("own-selection").textContent).toBe(
      "claude-opus-5",
    );
  });

  it("routes to the composer host, validates the selection, and refuses where there are no pickers", async () => {
    const setSelection = vi.fn(
      async (selection: ExperimentalComposerSelection) => ({
        ...selection,
        model: "gpt-5",
      }),
    );
    let captured: PluginComposerApi | null = null;
    registerSelectionProbe((composer) => {
      captured = composer;
    });

    const threadView = render(
      <MemoryRouter initialEntries={["/threads/thr_selection"]}>
        <Harness
          host={{
            scope: {
              kind: "thread",
              threadId: "thr_selection",
              projectId: "proj_test",
              environmentId: null,
            },
            textEffectKey: "thread:thr_selection",
            setSelection,
          }}
        />
      </MemoryRouter>,
    );
    await expect(
      captured!.experimental_setSelection({
        providerId: "codex",
        model: "gpt-5-mini",
        reasoningLevel: "high",
      }),
    ).resolves.toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
    });
    expect(setSelection).toHaveBeenCalledWith({
      providerId: "codex",
      model: "gpt-5-mini",
      reasoningLevel: "high",
    });

    await expect(
      captured!.experimental_setSelection({ reasoningLevel: "" }),
    ).rejects.toThrow(/reasoning level/);
    await expect(
      captured!.experimental_setSelection({ permissionMode: "yolo" as never }),
    ).rejects.toThrow(/permission mode/);
    await expect(
      captured!.experimental_setSelection({ serviceTier: "" }),
    ).rejects.toThrow(/service tier/);
    await expect(
      captured!.experimental_setSelection({
        environment: { type: "teleport" } as never,
      }),
    ).rejects.toThrow(/environment/);
    expect(setSelection).toHaveBeenCalledTimes(1);
    threadView.unmount();

    for (const scope of [
      {
        kind: "queued-message" as const,
        threadId: "thr_selection",
        queuedMessageId: "qmsg_1",
        projectId: "proj_test",
        environmentId: null,
      },
    ]) {
      const view = render(
        <MemoryRouter initialEntries={["/threads/thr_selection"]}>
          <Harness host={{ scope, textEffectKey: `${scope.kind}:probe` }} />
        </MemoryRouter>,
      );
      await expect(
        captured!.experimental_setSelection({ model: "gpt-5" }),
      ).rejects.toThrow(/no pickers/);
      view.unmount();
    }
    expect(setSelection).toHaveBeenCalledTimes(1);
  });
});

describe("PluginPanelView routes", () => {
  function Board() {
    return <div>board panel body</div>;
  }

  it("releases the plugin stylesheet when navigation unmounts the panel route", async () => {
    vi.useFakeTimers();
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        navPanels: [
          {
            id: "board",
            title: "Demo board",
            icon: "columns",
            path: "board",
            component: Board,
          },
        ],
      }),
    );
    void applyPluginCss("demo", "/demo.css?h=route");
    function LeavePanel() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => void navigate("/")}>
          Leave panel
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={["/plugins/demo/board"]}>
        <Routes>
          <Route
            path={PLUGIN_PANEL_ROUTE_PATH}
            element={
              <>
                <LeavePanel />
                <RoutedPluginPanelView />
              </>
            }
          />
          <Route path="/" element={<div>home</div>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      document.head.querySelector('link[data-bb-plugin-css="demo"]'),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Leave panel" }));
    await act(async () => {});
    expect(screen.getByText("home")).toBeDefined();
    expect(
      document.head.querySelector('link[data-bb-plugin-css="demo"]'),
    ).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(
      document.head.querySelector('link[data-bb-plugin-css="demo"]'),
    ).toBeNull();
  });

  it("stays quiet for an unknown panel until plugin frontends have booted", () => {
    resetPluginFrontendBootStateForTest();
    render(
      <MemoryRouter initialEntries={["/plugins/ghost/board"]}>
        <Routes>
          <Route
            path={PLUGIN_PANEL_ROUTE_PATH}
            element={<RoutedPluginPanelView />}
          />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByText(/This plugin panel is not available/)).toBeNull();

    act(() => markPluginFrontendsSettled());
    expect(
      screen.getByText(/This plugin panel is not available/),
    ).toBeDefined();
  });
});

describe("plugin panel shared title bar and full-bleed body", () => {
  function PanelBody() {
    return <div>panel body</div>;
  }

  function panelSlot(
    overrides: Partial<PluginNavPanelSlot>,
  ): PluginNavPanelSlot {
    return {
      id: "board",
      title: "Demo board",
      icon: "Columns",
      path: "board",
      component: PanelBody,
      pluginId: "demo",
      generation: 1,
      ...overrides,
    };
  }

  function renderPanelBody(route = "/plugins/demo/board") {
    return render(
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route
            path={PLUGIN_PANEL_ROUTE_PATH}
            element={<RoutedPluginPanelView />}
          />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("hides a throwing headerContent without breaking the header (no crash chip)", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    function ExplodingAccessory(): never {
      throw new Error("accessory exploded");
    }
    const panel = panelSlot({ headerContent: ExplodingAccessory });
    render(
      <>
        <PluginPanelHeaderCenter chrome={panel} panel={panel} subPath="" />
        <PluginPanelHeaderActions panel={panel} subPath="" />
      </>,
    );
    expect(screen.getByText("Demo board")).toBeDefined();
    expect(screen.queryByText(/plugin demo crashed/)).toBeNull();
  });

  it("gives headerContent independent CSS ownership without a mounted panel body", async () => {
    vi.useFakeTimers();
    function Accessory() {
      return <button type="button">Toggle sidebar</button>;
    }
    const panel = panelSlot({ headerContent: Accessory });
    void applyPluginCss("demo", "/demo.css?h=header");
    const view = render(
      <>
        <PluginPanelHeaderCenter chrome={panel} panel={panel} subPath="" />
        <PluginPanelHeaderActions panel={panel} subPath="notes/today.md" />
      </>,
    );
    expect(screen.getByText("Demo board")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Toggle sidebar" }),
    ).toBeDefined();
    expect(
      document.head.querySelector('link[data-bb-plugin-css="demo"]'),
    ).not.toBeNull();
    expect(screen.queryByTestId("plugin-panel-body")).toBeNull();

    view.unmount();
    await act(async () => {});
    expect(
      document.head.querySelector('link[data-bb-plugin-css="demo"]'),
    ).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(
      document.head.querySelector('link[data-bb-plugin-css="demo"]'),
    ).toBeNull();
  });

  it("keys the right-panel toggle target to its owning pane", () => {
    const panel = panelSlot({});
    render(
      <PluginPanelHeaderActions panel={panel} paneId="pane-docs" subPath="" />,
    );

    expect(
      document
        .querySelector("[data-plugin-right-panel-toggle-portal]")
        ?.getAttribute("data-plugin-right-panel-toggle-portal"),
    ).toBe("plugin-panel:demo:board:pane-docs");
  });

  it("renders experimental_headerTitle in place of the icon and title with the subPath", () => {
    function Breadcrumb({ subPath }: { subPath: string }) {
      return (
        <nav aria-label="Breadcrumb">
          <button type="button">acme</button> › {subPath}
        </nav>
      );
    }
    const panel = panelSlot({ experimental_headerTitle: Breadcrumb });
    render(
      <PluginPanelHeaderCenter
        chrome={panel}
        panel={panel}
        subPath="feature-x"
      />,
    );
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(breadcrumb.textContent).toBe("acme › feature-x");
    expect(breadcrumb.closest("[data-bb-plugin-root]")).not.toBeNull();
    expect(screen.queryByText("Demo board")).toBeNull();
  });

  it("restores the default title when experimental_headerTitle crashes", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    function Crashes(): never {
      throw new Error("title crashed");
    }
    const panel = panelSlot({ experimental_headerTitle: Crashes });
    render(<PluginPanelHeaderCenter chrome={panel} panel={panel} subPath="" />);
    expect(screen.getByText("Demo board")).toBeDefined();
    expect(screen.queryByText(/plugin demo crashed/)).toBeNull();
  });

  it("still renders the route of a panel hidden from navigation", () => {
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        navPanels: [panelSlot({ experimental_hideFromNavigation: true })],
      }),
    );
    renderPanelBody("/plugins/demo/board/env_1");
    expect(screen.getByText("panel body")).toBeDefined();
  });

  it("still contains a crashing panel inside the error boundary", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    function Crashes(): never {
      throw new Error("panel crashed");
    }
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        navPanels: [panelSlot({ component: Crashes })],
      }),
    );
    renderPanelBody();
    expect(screen.getByText("plugin demo crashed")).toBeDefined();
  });
});

describe("plugin thread panel actions", () => {
  function PanelProbe({ threadId, params }: ExperimentalThreadActionTabProps) {
    return (
      <div>
        panel body for {threadId} / {JSON.stringify(params)}
      </div>
    );
  }

  function NewThreadPanelProbe({
    projectId,
    params,
  }: PluginNewThreadPanelProps) {
    return (
      <div>
        new thread panel for {String(projectId)} / {JSON.stringify(params)}
      </div>
    );
  }

  function useHostFor(
    actions: readonly Parameters<
      typeof createPanelActionDestination
    >[0]["action"][],
    openPluginPanel: (args: OpenPluginPanelArgs) => void,
  ) {
    const panel = useMemo(
      () =>
        createAppPanelController(() => ({
          activeTabId: null,
          close: () => undefined,
          destinations: actions.map((action) =>
            createPanelActionDestination({ action, openPluginPanel }),
          ),
        })),
      [actions, openPluginPanel],
    );
    const hostRef = useAppNavigationHostRef();
    useLayoutEffect(() => {
      hostRef.current = { ...hostRef.current, panel };
    });
    return hostRef;
  }

  function ActionsProbe(props: {
    threadId: string | null;
    openPluginPanel: (args: OpenPluginPanelArgs) => void;
  }) {
    const [queryClient] = useState(() => new QueryClient());
    return (
      <QueryClientProvider client={queryClient}>
        <ActionsProbeBody {...props} />
      </QueryClientProvider>
    );
  }

  function threadTabContext(threadId: string | null): PluginTabContext | null {
    return threadId === null
      ? null
      : { kind: "thread", threadId, environment: null };
  }

  function ActionsProbeBody({
    threadId,
    openPluginPanel,
  }: {
    threadId: string | null;
    openPluginPanel: (args: OpenPluginPanelArgs) => void;
  }) {
    const { actions } = useThreadFixedTabs({ threadId, environmentId: null });
    const context = useMemo(() => threadTabContext(threadId), [threadId]);
    const entries = usePluginTabActions({
      hostRef: useHostFor(actions, openPluginPanel),
      context,
      actions,
    });
    return (
      <div>
        {entries.map((entry) => (
          <button key={entry.id} type="button" onClick={entry.onSelect}>
            {entry.title}
          </button>
        ))}
      </div>
    );
  }

  it("opens and renders a panel with action context and serialized params", () => {
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        threadPanelActions: [
          {
            id: "issue",
            title: "Issue",
            component: PanelProbe,
            run: ({ threadId, panel }) => {
              panel.openTab({
                tab: {
                  id: "issue",
                  context: { kind: "thread" },
                  availability: "action",
                },
                title: `Issue for ${threadId}`,
                params: { n: 1, nested: [true, null, { label: "ok" }] },
              });
            },
          },
        ],
      }),
    );

    function ActionHarness() {
      const [tab, setTab] = useState<ReturnType<
        typeof createPluginPanelFixedPanelTab
      > | null>(null);
      return (
        <>
          <ActionsProbe
            threadId="thr_9"
            openPluginPanel={(args) =>
              setTab(createPluginPanelFixedPanelTab(args))
            }
          />
          {tab ? (
            <PluginPanelTabContent
              tab={tab}
              context={{ kind: "thread", threadId: "thr_9", environment: null }}
            />
          ) : null}
        </>
      );
    }

    render(<ActionHarness />);
    fireEvent.click(screen.getByText("Issue"));

    expect(
      screen.getByText(
        'panel body for thr_9 / {"n":1,"nested":[true,null,{"label":"ok"}]}',
      ),
    ).toBeDefined();
  });

  it("contains a throwing run and declines non-JSON params without opening", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const declines: boolean[] = [];
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        threadPanelActions: [
          {
            id: "boom",
            title: "Boom",
            component: PanelProbe,
            run: () => {
              throw new Error("action exploded");
            },
          },
          {
            id: "cyclic",
            title: "Cyclic",
            component: PanelProbe,
            run: ({ panel }) => {
              declines.push(
                panel.openTab({
                  tab: {
                    id: "cyclic",
                    context: { kind: "thread" },
                    availability: "action",
                  },
                  params: cyclic as never,
                }),
              );
            },
          },
          {
            id: "coerced",
            title: "Coerced",
            component: PanelProbe,
            run: ({ panel }) => {
              declines.push(
                panel.openTab({
                  tab: {
                    id: "coerced",
                    context: { kind: "thread" },
                    availability: "action",
                  },
                  params: new Date("2026-01-01") as never,
                }),
              );
            },
          },
        ],
      }),
    );
    const openPluginPanel = vi.fn();
    render(<ActionsProbe threadId="thr_9" openPluginPanel={openPluginPanel} />);
    fireEvent.click(screen.getByText("Boom"));
    fireEvent.click(screen.getByText("Cyclic"));
    fireEvent.click(screen.getByText("Coerced"));
    expect(openPluginPanel).not.toHaveBeenCalled();
    expect(declines).toEqual([false, false]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("reports an accepted open as true from both panel action kinds, including the retired openPanel", () => {
    const accepted: boolean[] = [];
    type RetiredOpenPanel = {
      openPanel(options: { params: { source: string } }): boolean;
    };
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        threadPanelActions: [
          {
            id: "issue",
            title: "Thread action",
            component: PanelProbe,
            run: (context) => {
              accepted.push(
                context.panel.openTab({
                  tab: {
                    id: "issue",
                    context: { kind: "thread" },
                    availability: "action",
                  },
                  params: { source: "thread" },
                }),
                (context as unknown as RetiredOpenPanel).openPanel({
                  params: { source: "retired-thread" },
                }),
              );
            },
          },
        ],
        newThreadPanelActions: [
          {
            id: "setup",
            title: "Root action",
            component: NewThreadPanelProbe,
            run: (context) => {
              accepted.push(
                context.panel.openTab({
                  tab: {
                    id: "setup",
                    context: { kind: "thread" },
                    availability: "action",
                  },
                  params: { source: "root" },
                }),
                (context as unknown as RetiredOpenPanel).openPanel({
                  params: { source: "retired-root" },
                }),
              );
            },
          },
        ],
      }),
    );

    const opened: (string | null)[] = [];
    const recordOpen = (args: OpenPluginPanelArgs) => {
      opened.push(args.paramsJson);
    };
    function BothActionsHarness() {
      const { actions } = useThreadFixedTabs({
        threadId: "thr_one",
        environmentId: null,
      });
      const newThreadPanelActions = usePluginSlotKind("newThreadPanelActions");
      const context = useMemo(() => threadTabContext("thr_9"), []);
      const threadEntries = usePluginTabActions({
        actions,
        hostRef: useHostFor(actions, recordOpen),
        context,
      });
      const rootEntries = usePluginNewThreadPanelActions({
        hostRef: useHostFor(newThreadPanelActions, recordOpen),
        projectId: "proj_1",
      });
      return (
        <div>
          {[...threadEntries, ...rootEntries].map((entry) => (
            <button key={entry.id} type="button" onClick={entry.onSelect}>
              {entry.title}
            </button>
          ))}
        </div>
      );
    }

    render(
      <QueryClientProvider client={new QueryClient()}>
        <BothActionsHarness />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText("Thread action"));
    fireEvent.click(screen.getByText("Root action"));

    expect(accepted).toEqual([true, true, true, true]);
    expect(opened).toEqual([
      '{"source":"thread"}',
      '{"source":"retired-thread"}',
      '{"source":"root"}',
      '{"source":"retired-root"}',
    ]);
  });

  it("gives a panel tab its side panel in the launcher row and run", () => {
    const run = vi.fn();
    setPluginSlotRegistrations(
      "demo",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          app.slots.experimental_tab({
            id: "shell",
            title: "Start shell",
            icon: "Zap",
            context: { kind: "panel" },
            availability: "action",
            component: () => null,
            launcher: {
              command: "start-shell",
              trailing: ({ surface }) => <i>on {surface.kind}</i>,
            },
            run: ({ surface }) => run(surface),
          });
        }),
      ),
    );
    const context: PluginTabContext = {
      kind: "new-thread",
      projectId: "proj_1",
      location: { kind: "host", hostId: "host_1", path: "/repo" },
    };
    function Launcher() {
      const registered = usePluginTabs(context, []);
      const actions = registered.slots.filter(
        (slot): slot is PluginActionTabSlot => slot.availability === "action",
      );
      const entries = usePluginTabActions({
        hostRef: useHostFor(actions, vi.fn()),
        context,
        actions,
      });
      return entries.map((entry) => (
        <div key={entry.id}>
          <button type="button" onClick={entry.onSelect}>
            {entry.title} {entry.command}
          </button>
          {entry.trailing}
        </div>
      ));
    }
    render(<Launcher />);
    expect(screen.getByText("on new-thread")).toBeTruthy();
    fireEvent.click(screen.getByText("Start shell plugin:demo/start-shell"));
    expect(run).toHaveBeenCalledWith(context);
  });

  it("offers no actions outside a thread context", () => {
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        threadPanelActions: [
          { id: "issue", title: "Issue", component: PanelProbe },
        ],
      }),
    );
    render(<ActionsProbe threadId={null} openPluginPanel={vi.fn()} />);
    expect(screen.queryByText("Issue")).toBeNull();
  });

  it("offers only opted-in New thread actions on the root panel", () => {
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        threadPanelActions: [
          { id: "issue", title: "Thread issue", component: PanelProbe },
        ],
        newThreadPanelActions: [
          {
            id: "setup",
            title: "Set up thread",
            icon: "Wand",
            component: NewThreadPanelProbe,
            run: ({ projectId, panel }) => {
              panel.openTab({
                tab: {
                  id: "setup",
                  context: { kind: "thread" },
                  availability: "action",
                },
                title: `Setup for ${String(projectId)}`,
                params: { source: "root" },
              });
            },
          },
        ],
      }),
    );

    function RootActionHarness() {
      const [tab, setTab] = useState<ReturnType<
        typeof createPluginPanelFixedPanelTab
      > | null>(null);
      const newThreadPanelActions = usePluginSlotKind("newThreadPanelActions");
      const entries = usePluginNewThreadPanelActions({
        hostRef: useHostFor(newThreadPanelActions, (args) =>
          setTab(createPluginPanelFixedPanelTab(args)),
        ),
        projectId: "proj_1",
      });
      const actions = useNewTabActions({
        onStartTerminal: () => undefined,
        pluginActions: entries,
      });
      return (
        <>
          <NewTabActions actions={actions} />
          {tab ? (
            <PluginPanelTabContent
              tab={tab}
              context={{ kind: "new-thread", projectId: "proj_1" }}
            />
          ) : null}
        </>
      );
    }

    const root = render(<RootActionHarness />);
    expect(screen.getByText("Start terminal")).toBeDefined();
    expect(screen.getByText("Set up thread")).toBeDefined();
    expect(screen.queryByText("Thread issue")).toBeNull();
    fireEvent.click(screen.getByText("Set up thread"));
    expect(
      screen.getByText('new thread panel for proj_1 / {"source":"root"}'),
    ).toBeDefined();
    root.unmount();

    render(<ActionsProbe threadId="thr_9" openPluginPanel={vi.fn()} />);
    expect(screen.getByText("Thread issue")).toBeDefined();
    expect(screen.queryByText("Set up thread")).toBeNull();
  });

  it("degrades to a placeholder once plugins settle without the tab's action", () => {
    const tab = createPluginPanelFixedPanelTab({
      actionId: "issue",
      paramsJson: null,
      pluginId: "ghost",
      title: "Issue",
    });
    render(
      <PluginPanelTabContent
        tab={tab}
        context={{ kind: "thread", threadId: "thr_9", environment: null }}
      />,
    );
    expect(screen.queryByText(/This plugin tab is not available/)).toBeNull();

    act(() => markPluginFrontendsSettled());

    expect(screen.getByText(/This plugin tab is not available/)).toBeDefined();
  });

  it("narrows invalid persisted params to null before rendering plugin code", () => {
    setPluginSlotRegistrations(
      "demo",
      registrationSet({
        threadPanelActions: [
          { id: "issue", title: "Issue", component: PanelProbe },
        ],
      }),
    );
    const tab = createPluginPanelFixedPanelTab({
      actionId: "issue",
      paramsJson: "1e999",
      pluginId: "demo",
      title: "Issue",
    });

    render(
      <PluginPanelTabContent
        tab={tab}
        context={{ kind: "thread", threadId: "thr_9", environment: null }}
      />,
    );
    expect(screen.getByText("panel body for thr_9 / null")).toBeDefined();
  });
});

describe("plugin file opener tabs", () => {
  function MarkdownEditorProbe({
    path,
    source,
  }: {
    path: string;
    source: { kind: string; environmentId: string | null };
  }) {
    return (
      <div>
        editor {path} @ {source.kind}:{String(source.environmentId)}
      </div>
    );
  }

  it("renders a registered opener with parsed path and source", () => {
    setPluginSlotRegistrations(
      "notes",
      registrationSet({
        fileOpeners: [
          {
            id: "editor",
            title: "Notes editor",
            extensions: ["md"],
            filenames: [],
            component: (props) => (
              <>
                <MarkdownEditorProbe {...props} />
                <output data-testid="opener-target">
                  {JSON.stringify(props.experimental_lineRange)}
                </output>
              </>
            ),
          },
        ],
      }),
    );
    const tab = {
      ...createPluginPanelFixedPanelTab({
        actionId: "file-opener:editor",
        paramsJson: JSON.stringify({
          path: "notes/todo.md",
          source: {
            kind: "workspace",
            threadId: null,
            environmentId: "env_1",
            projectId: null,
          },
        }),
        pluginId: "notes",
        title: "todo.md",
      }),
      fileOpenerOwner: {
        kind: "workspace-file-preview" as const,
        environmentId: "env_1",
        projectId: null,
        tab: {
          lineRange: { startLineNumber: 7, endLineNumber: 9 },
          path: "notes/todo.md",
          source: { kind: "working-tree" as const },
          statusLabel: null,
        },
        threadId: null,
      },
    };

    render(
      <PluginPanelTabContent
        tab={tab}
        context={{ kind: "new-thread", projectId: null }}
        fileOpenerOriginal={<div>native preview</div>}
      />,
    );

    expect(
      screen.getByText("editor notes/todo.md @ workspace:env_1"),
    ).toBeDefined();
    expect(screen.getByTestId("opener-target").textContent).toBe(
      '{"startLineNumber":7,"endLineNumber":9}',
    );
  });

  it.each(["workspace", "host", "thread-storage"] as const)(
    "forwards %s targets and refreshes only when the owner changes",
    (kind) => {
      const seen = vi.fn<(props: PluginFileOpenerProps) => void>();
      setPluginSlotRegistrations(
        "notes",
        registrationSet({
          fileOpeners: [
            {
              id: "editor",
              title: "Notes editor",
              extensions: ["md"],
              filenames: [],
              component: (props) => {
                seen(props);
                return <div>editor</div>;
              },
            },
          ],
        }),
      );
      const makeTab = (
        lineRange: { startLineNumber: number; endLineNumber: number } | null,
      ) =>
        buildFileOpenerPanelTab(
          { id: "editor", pluginId: "notes" },
          {
            path: "notes/todo.md",
            source: {
              kind,
              environmentId: "env_1",
              projectId: null,
              threadId: "thr_1",
            },
          },
          kind === "workspace"
            ? {
                kind: "workspace-file-preview",
                environmentId: "env_1",
                projectId: null,
                threadId: "thr_1",
                tab: {
                  path: "notes/todo.md",
                  lineRange,
                  source: { kind: "working-tree" },
                  statusLabel: null,
                },
              }
            : kind === "host"
              ? {
                  kind: "host-file-preview",
                  environmentId: "env_1",
                  hostId: null,
                  threadId: "thr_1",
                  tab: { path: "notes/todo.md", lineRange },
                }
              : {
                  kind: "thread-storage-file-preview",
                  environmentId: "env_1",
                  threadId: "thr_1",
                  tab: { path: "notes/todo.md", lineRange },
                },
        );
      let tab = makeTab({ startLineNumber: 12, endLineNumber: 12 });
      const content = () => (
        <PluginPanelTabContent
          tab={tab}
          context={{ kind: "thread", threadId: "thr_1", environment: null }}
          fileOpenerOriginal={<div>native</div>}
        />
      );
      const mounted = render(content());
      const first = seen.mock.lastCall?.[0];
      expect(first?.experimental_lineRange).toEqual({
        startLineNumber: 12,
        endLineNumber: 12,
      });
      mounted.rerender(content());
      expect(seen.mock.lastCall?.[0].experimental_lineRange).toBe(
        first?.experimental_lineRange,
      );
      tab = makeTab({ startLineNumber: 12, endLineNumber: 12 });
      mounted.rerender(content());
      expect(seen.mock.lastCall?.[0].experimental_lineRange).not.toBe(
        first?.experimental_lineRange,
      );
      expect(seen.mock.lastCall?.[0].source).toBe(first?.source);
      tab = makeTab({ startLineNumber: 20, endLineNumber: 24 });
      mounted.rerender(content());
      expect(seen.mock.lastCall?.[0].experimental_lineRange).toEqual({
        startLineNumber: 20,
        endLineNumber: 24,
      });
      tab = makeTab(null);
      mounted.rerender(content());
      expect(seen.mock.lastCall?.[0].experimental_lineRange).toBeNull();
    },
  );

  it("lets an opener delegate to the exact native preview node", () => {
    function DelegatingEditor({ Original }: PluginFileOpenerProps) {
      return <Original />;
    }
    setPluginSlotRegistrations(
      "notes",
      registrationSet({
        fileOpeners: [
          {
            id: "editor",
            title: "Notes editor",
            extensions: ["md"],
            filenames: [],
            component: DelegatingEditor,
          },
        ],
      }),
    );
    const tab = buildFileOpenerPanelTab(
      { id: "editor", pluginId: "notes" },
      {
        path: "notes/todo.md",
        source: {
          kind: "workspace",
          environmentId: "env_1",
          projectId: null,
          threadId: "thr_1",
        },
      },
      {
        kind: "workspace-file-preview",
        environmentId: "env_1",
        projectId: null,
        tab: {
          lineRange: { startLineNumber: 7, endLineNumber: 9 },
          path: "notes/todo.md",
          source: { kind: "working-tree" },
          statusLabel: null,
        },
        threadId: "thr_1",
      },
    );

    render(
      <PluginPanelTabContent
        tab={tab}
        context={{ kind: "thread", threadId: "thr_1", environment: null }}
        fileOpenerOriginal={
          <button type="button">Native line 7 and editor actions</button>
        }
      />,
    );

    expect(screen.getByRole("button").textContent).toBe(
      "Native line 7 and editor actions",
    );
  });

  it("uses the owner when the opener is gone and a placeholder for junk params", () => {
    const orphanTab = {
      ...createPluginPanelFixedPanelTab({
        actionId: "file-opener:gone",
        paramsJson: JSON.stringify({
          path: "a.md",
          source: {
            kind: "workspace",
            threadId: null,
            environmentId: "env_1",
            projectId: null,
          },
        }),
        pluginId: "ghost",
        title: "a.md",
      }),
      fileOpenerOwner: {
        kind: "workspace-file-preview" as const,
        environmentId: "env_1",
        projectId: null,
        tab: {
          lineRange: { startLineNumber: 3, endLineNumber: 4 },
          path: "a.md",
          source: { kind: "working-tree" as const },
          statusLabel: null,
        },
        threadId: null,
      },
    };
    const { unmount } = render(
      <PluginPanelTabContent
        tab={orphanTab}
        context={{ kind: "new-thread", projectId: null }}
        fileOpenerOriginal={
          <button type="button">Native preview actions for a.md</button>
        }
      />,
    );
    expect(screen.getByRole("button").textContent).toBe(
      "Native preview actions for a.md",
    );
    unmount();

    setPluginSlotRegistrations(
      "notes",
      registrationSet({
        fileOpeners: [
          {
            id: "editor",
            title: "Notes editor",
            extensions: ["md"],
            filenames: [],
            component: MarkdownEditorProbe,
          },
        ],
      }),
    );
    const junkParamsTab = createPluginPanelFixedPanelTab({
      actionId: "file-opener:editor",
      paramsJson: "not json",
      pluginId: "notes",
      title: "junk",
    });
    render(
      <PluginPanelTabContent
        tab={junkParamsTab}
        context={{ kind: "new-thread", projectId: null }}
        fileOpenerOriginal={<div>must not render</div>}
      />,
    );
    expect(screen.getByText(/file opener is not available/)).toBeDefined();
  });
});
