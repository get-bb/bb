// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  ComposerCustomization,
  PluginComposerApi,
  PluginComposerScope,
} from "@get-bb/plugin-sdk";
import type { PromptDraftState } from "@bb/client-core";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { PluginContext } from "@/components/plugin/plugin-context";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import {
  type ComposerDraftStore,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { FollowUpPromptBox } from "@/components/promptbox/FollowUpPromptBox";
import { NewThreadPromptBoxUI } from "@/components/promptbox/NewThreadPromptBox";
import { FollowUpComposerBox } from "@/components/plugin/PluginFollowUpComposer";
import {
  type AttachmentsConfig,
  type PromptBoxHandle,
} from "@/components/promptbox/ComposerBox";
import { definePlugin, useService } from "@get-bb/plugin/app";
import { ComposerFrames, type FrameProps } from "@get-bb/plugin/composer-view";
import { ServiceApps } from "@/components/plugin/ServiceApps";
import { appCoreNames, builtinViews } from "@/lib/builtin-views";
import {
  removePluginSlotRegistrations,
  getPluginSlotSnapshot,
} from "@/lib/plugin-slots";
import { availableComposers } from "@/lib/composer-frame";
import { focusPaneComposer } from "@/lib/pane-composer-focus";
import { useComposers } from "@/lib/plugin-sdk-hooks";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { resolveThreadMentionDropTarget } from "@/lib/thread-mention-drop";
import { registerComposerPlugin } from "@/test/fixtures/composer-plugin";
import {
  minimalComposerLastRender,
  registerMinimalComposer,
} from "@/test/fixtures/minimal-composer";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { createInertScrollPositionKeeper } from "@/test/scroll-position-keeper";
import { testTypeaheadConfig } from "@/test/fixtures/composer-search";

const renderRecorder = await vi.hoisted(async () => {
  const { installRenderRecorder } = await import("@/test/render-recorder");
  return installRenderRecorder();
});

const voice = vi.hoisted(() => ({
  promptBoxRef: null as RefObject<PromptBoxHandle | null> | null,
}));

vi.mock("@/components/promptbox/usePromptVoice", () => ({
  usePromptVoice: (promptBoxRef: RefObject<PromptBoxHandle | null>) => {
    voice.promptBoxRef = promptBoxRef;
    return {
      state: "idle",
      delivery: "insert",
      microphoneWarning: null,
      isSupported: false,
      levels: null,
      failedRecordings: [],
      start: () => {},
      stop: () => {},
      send: () => {},
      retry: () => {},
      discard: () => {},
      download: () => {},
      cancel: () => {},
    };
  },
}));

vi.mock("@/components/ui/bottom-anchored-scroll-body.js", () => ({
  useBottomAnchoredScroll: () => ({
    isAtBottom: true,
    scrollToBottom: () => {},
    scrollElementIntoView: () => {},
    positionKeeper: createInertScrollPositionKeeper(),
    holdContentPosition: () => {},
  }),
}));

vi.mock("@/components/promptbox/ExecutionControls", () => ({
  ExecutionControls: () => null,
}));

vi.mock("@/components/pickers/PermissionModePicker", () => ({
  PermissionModePicker: () => null,
}));

vi.mock("@/views/thread-detail/ThreadTimelineScrollToBottomButton", () => ({
  ThreadTimelineScrollToBottomButton: () => null,
}));

vi.mock("@/components/thread/timeline", () => ({
  ThreadContextWindowIndicator: () => null,
}));

const PROBE_PLUGIN_ID = "contract-probe";
const INITIAL_TEXT = "Draft text";

type EnterAction = "submit" | "modifier";

interface SurfaceHarness {
  host: PluginComposerHost;
  store: ComposerDraftStore;
  onSubmit: () => void;
  onModifierSubmit: () => void;
  attachments: AttachmentsConfig;
}

interface Surface {
  name: string;
  scope: PluginComposerScope;
  customizable: boolean;
  enter: EnterAction;
  pluginSubmit: EnterAction | "rejects";
  running: boolean;
  render(harness: SurfaceHarness): ReactNode;
}

interface Composer {
  name: string;
  register(): Promise<void> | void;
  visibleText(root: HTMLElement): string;
  editorElement(root: HTMLElement): HTMLElement;
}

function createDraftStore(
  scope: PluginComposerScope,
  key: string,
  sendsOnEnter: boolean,
) {
  let draft: PromptDraftState = {
    text: INITIAL_TEXT,
    mentions: [],
    attachments: [],
  };
  const listeners = new Set<() => void>();
  const setDraft = (next: PromptDraftState) => {
    draft = next;
    for (const listener of [...listeners]) listener();
  };
  const host: PluginComposerHost = {
    scope,
    textEffectKey: key,
    getCurrent: () => draft,
    subscribeDraft: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setDraft,
    focus: () => {},
    sendsOnEnter,
  };
  return {
    host,
    store: host,
    draft: () => draft,
    subscribe: host.subscribeDraft,
    setText: (text: string, mentions: PromptDraftState["mentions"]) =>
      setDraft({ ...draft, text, mentions }),
  };
}

const typeahead = testTypeaheadConfig();

const execution = {
  provider: { selectedId: "codex" },
  model: {
    selected: "gpt-5",
    options: [],
    moreOptions: [],
    isLoading: false,
    loadFailed: false,
    onChange: () => {},
  },
  reasoning: {
    value: "medium",
    options: [],
    isLoading: false,
    onChange: () => {},
  },
} as const;

const permission = {
  value: "accept-edits",
  options: [{ value: "accept-edits", label: "Accept Edits" }],
  onChange: () => {},
  supported: true,
} as const;

function followUpSurface({
  name,
  scope,
  customizable,
  enter,
  pluginSubmit = enter,
  submitMode,
  inline,
  primary = !inline,
}: {
  name: string;
  scope: PluginComposerScope;
  customizable: boolean;
  enter: EnterAction;
  pluginSubmit?: EnterAction | "rejects";
  submitMode: "ready" | "steer" | "stopping";
  inline: boolean;
  primary?: boolean;
}): Surface {
  return {
    name,
    scope,
    customizable,
    enter,
    pluginSubmit,
    running: submitMode !== "ready",
    render: ({ host, store, onSubmit, onModifierSubmit, attachments }) => (
      <FollowUpPromptBox
        attachments={attachments}
        stack={null}
        composer={{
          history: {
            entries: [],
            onSelectEntry: () => {},
          },
          isFollowUpSubmitting: false,
          draft: store,
          onSubmit,
          onModifierSubmit,
          compactPromptPlaceholder: "Ask a follow-up",
          promptPlaceholder: "Ask for a follow-up",
          canModifierSubmit: true,
          steerActiveThreadOnEnter: submitMode === "steer",
          submitMode:
            submitMode === "steer"
              ? { kind: "queue", onStop: () => {} }
              : submitMode === "stopping"
                ? { kind: "queue-while-stopping" }
                : { kind: "ready" },
          threadRuntimeDisplayStatus:
            submitMode === "ready" ? "idle" : "active",
        }}
        environmentSummary={null}
        contextWindowUsage={null}
        execution={execution}
        executionReadOnly={inline}
        permission={permission}
        permissionReadOnly={inline}
        typeahead={typeahead}
        pluginComposerHost={host}
        pluginComposerScope={scope}
        suppressPluginComposerCustomizations={!customizable}
        collapseResetKey={name}
        preferExpanded={inline}
        isPrimaryComposer={primary}
        showScrollToBottomButton={false}
      />
    ),
  };
}

const THREAD_SCOPE = {
  kind: "thread",
  threadId: "thr_contract",
  projectId: "proj_test",
  environmentId: null,
} as const;

const cancelDestination = vi.fn();

const FOLLOW_UP_THREAD_IDS = ["thr_contract", "thr_other"];

function followUpComposerSurface({
  name,
  steerOnEnter,
}: {
  name: string;
  steerOnEnter: boolean;
}): Surface {
  return {
    name,
    scope: {
      kind: "threads",
      threadIds: FOLLOW_UP_THREAD_IDS,
      projectId: "proj_test",
      environmentId: null,
    },
    customizable: true,
    enter: steerOnEnter ? "modifier" : "submit",
    pluginSubmit: steerOnEnter ? "modifier" : "submit",
    running: false,
    render: ({ host, store, onSubmit, onModifierSubmit }) => (
      <FollowUpComposerBox
        host={host}
        draft={{
          ...store,
          storageKey: host.textEffectKey,
          addAttachment: vi.fn(),
        }}
        threadIds={FOLLOW_UP_THREAD_IDS}
        projectId="proj_test"
        environmentId={null}
        providerId={null}
        steerable
        steerOnEnter={steerOnEnter}
        onSubmit={(request) =>
          request.mode === "steer-if-active" ? onModifierSubmit() : onSubmit()
        }
        destination={
          <div>
            <span>To 3 threads</span>
            <button
              type="button"
              aria-label="Cancel reply"
              onClick={cancelDestination}
            />
          </div>
        }
      />
    ),
  };
}

const FOLLOW_UP_SURFACE = followUpComposerSurface({
  name: "follow-up composer for several threads",
  steerOnEnter: false,
});

const SURFACES: readonly Surface[] = [
  followUpSurface({
    name: "thread composer",
    scope: THREAD_SCOPE,
    customizable: true,
    enter: "submit",
    submitMode: "ready",
    inline: false,
  }),
  followUpSurface({
    name: "running thread composer that steers on Enter",
    scope: THREAD_SCOPE,
    customizable: true,
    enter: "modifier",
    submitMode: "steer",
    inline: false,
  }),
  followUpSurface({
    name: "embedded thread chat",
    scope: {
      kind: "thread",
      threadId: "thr_embedded",
      projectId: "proj_test",
      environmentId: null,
    },
    customizable: true,
    enter: "submit",
    submitMode: "ready",
    inline: false,
    primary: false,
  }),
  followUpSurface({
    name: "queued message editor",
    scope: {
      kind: "queued-message",
      threadId: "thr_contract",
      queuedMessageId: "qm_contract",
      projectId: "proj_test",
      environmentId: null,
    },
    customizable: true,
    enter: "submit",
    pluginSubmit: "rejects",
    submitMode: "ready",
    inline: true,
  }),
  followUpSurface({
    name: "sent message editor",
    scope: THREAD_SCOPE,
    customizable: false,
    enter: "submit",
    pluginSubmit: "rejects",
    submitMode: "ready",
    inline: true,
  }),
  {
    name: "New thread composer",
    scope: { kind: "new-thread", projectId: null },
    customizable: true,
    enter: "submit",
    pluginSubmit: "submit",
    running: false,
    render: ({ host, store, onSubmit, attachments }) => (
      <NewThreadPromptBoxUI
        draft={store}
        onSubmit={onSubmit}
        isSubmitting={false}
        disabled={false}
        pluginComposerHost={host}
        history={{
          entries: [],
          onSelectEntry: () => {},
        }}
        typeahead={typeahead}
        attachments={attachments}
        mentionMenuPlacement="bottom"
        modeConfig={{
          environment: {
            value: "host:host_contract:local",
            sources: [],
            host: makeHost({ id: "host_contract" }),
            isLocal: true,
          },
          worktree: { options: [], value: null, onChange: () => {} },
          permission,
        }}
        execution={execution}
      />
    ),
  },
  FOLLOW_UP_SURFACE,
  followUpComposerSurface({
    name: "follow-up composer that steers on Enter",
    steerOnEnter: true,
  }),
];

const COMPOSERS: readonly Composer[] = [
  {
    name: "bb's composer",
    register: registerComposerPlugin,
    visibleText: (root) =>
      root.querySelector(".ProseMirror")?.textContent ?? "",
    editorElement: (root) => root.querySelector<HTMLElement>(".ProseMirror")!,
  },
  {
    name: "a minimal composer",
    register: registerMinimalComposer,
    visibleText: (root) => root.querySelector("textarea")?.value ?? "",
    editorElement: (root) => root.querySelector("textarea")!,
  },
];

const listed: { composers: readonly PluginComposerApi[] } = { composers: [] };

function ComposersProbe() {
  const composers = useComposers();
  useLayoutEffect(() => {
    listed.composers = composers;
  });
  return null;
}

const PROBE_POPUP = {
  id: "probe-popup",
  label: "Probe popup",
  component: () => <p>Probe popup body</p>,
};

function registerProbePlugin(
  extra: readonly ComposerCustomization[] = [],
): void {
  setPluginSlotRegistrations(
    PROBE_PLUGIN_ID,
    makePluginRegistrationSet({
      composerCustomizations: [
        { id: "probe", experimental_popups: [PROBE_POPUP] },
        ...extra,
      ],
    }),
  );
}

const ALL_SCOPE_KINDS = [
  "thread",
  "queued-message",
  "new-thread",
] as const satisfies readonly PluginComposerScope["kind"][];

function contributionCustomization(
  id: string,
  name: string,
  scopes?: readonly PluginComposerScope["kind"][],
): ComposerCustomization {
  return {
    id,
    ...(scopes === undefined ? {} : { scopes }),
    experimental_popups: [
      {
        id: `${id}-popup`,
        label: `${name} popup`,
        component: () => <p>{name} popup body</p>,
      },
    ],
    plusMenu: [
      {
        id: "row",
        label: `${name} plus row`,
        run: ({ composer }) => {
          composer.experimental_openPopup(`${id}-popup`);
        },
      },
    ],
    sendMenu: [{ id: "row", label: `${name} send row`, run: () => {} }],
    banners: [{ id: "banner", component: () => <p>{name} banner</p> }],
    actions: [
      {
        id: "action",
        component: () => <button type="button">{name} action</button>,
      },
    ],
  };
}

const CONTRACT_ATTACHMENTS: AttachmentsConfig = { projectId: "proj_contract" };

function renderSurface(
  surface: Surface,
  attachments: AttachmentsConfig = CONTRACT_ATTACHMENTS,
) {
  const store = createDraftStore(
    surface.scope,
    `contract:${surface.name}`,
    surface.pluginSubmit !== "rejects",
  );
  const onSubmit = vi.fn();
  const onModifierSubmit = vi.fn();
  const queryClient = new QueryClient();
  const tree = (current: AttachmentsConfig) => (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <div data-testid="pane">
            {surface.render({
              host: store.host,
              store: store.store,
              onSubmit,
              onModifierSubmit,
              attachments: current,
            })}
            <PluginContext.Provider value={PROBE_PLUGIN_ID}>
              <ComposersProbe />
            </PluginContext.Provider>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(tree(attachments));
  return {
    view,
    store,
    onSubmit,
    onModifierSubmit,
    setAttachments: (next: AttachmentsConfig) => view.rerender(tree(next)),
  };
}

async function composerBox(): Promise<HTMLElement> {
  return waitFor(() => {
    const box = document.querySelector<HTMLElement>("[data-composer-box]");
    if (box === null || box.querySelector("form") === null) {
      throw new Error("The composer has not mounted");
    }
    return box;
  });
}

async function listedComposer(): Promise<PluginComposerApi> {
  return waitFor(() => {
    const [composer] = listed.composers;
    if (composer === undefined) throw new Error("No composer is listed");
    return composer;
  });
}

beforeEach(() => {
  registerProbePlugin();
  voice.promptBoxRef = null;
  listed.composers = [];
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  renderRecorder.reset();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

afterAll(() => {
  renderRecorder.uninstall();
});

describe.each(SURFACES)("typing in the $name", (surface) => {
  it("renders nothing outside the composer box and gives plugins the typed draft", async () => {
    registerMinimalComposer();
    renderSurface(surface);
    const box = await composerBox();
    const textarea = box.querySelector("textarea");
    if (textarea === null) throw new Error("The composer has no textarea");
    const historyBefore = minimalComposerLastRender.renderer?.input.history;
    renderRecorder.reset();

    for (const text of ["Draft text!", "Draft text!!", "Draft text!!!"]) {
      fireEvent.change(textarea, { target: { value: text } });
    }

    expect(textarea.value).toBe("Draft text!!!");
    const historyAfter = minimalComposerLastRender.renderer?.input.history;
    expect(historyAfter).not.toBe(historyBefore);
    expect(historyAfter?.currentDraft.text).toBe("Draft text!!!");
    expect(renderRecorder.propsOf("MinimalComposer")).toHaveLength(3);
    expect(
      renderRecorder
        .renderedOutside("ComposerRendererHostProvider")
        .filter((name) => name !== "ComposersProbe"),
    ).toEqual([]);
  });
});

it("passes the destination as handoff to composers built before its rename", async () => {
  registerMinimalComposer();
  renderSurface(FOLLOW_UP_SURFACE);
  await composerBox();
  const input = minimalComposerLastRender.renderer?.input;
  expect(input?.destination).toBeTruthy();
  expect(Reflect.get(input ?? {}, "handoff")).toBe(input?.destination);
});

describe.each(SURFACES)("retired renderer members in the $name", (surface) => {
  it("still match useComposer() for composers built before their removal", async () => {
    registerMinimalComposer();
    renderSurface(surface);
    await composerBox();
    const { renderer, composer } = minimalComposerLastRender;
    expect(composer).not.toBeNull();
    expect(Reflect.get(renderer ?? {}, "key")).toBe(composer?.key);
    expect(Reflect.get(renderer ?? {}, "view")).toMatchObject({
      scope: composer?.scope,
    });
  });
});

describe.each(COMPOSERS)("$name", (composer) => {
  beforeEach(async () => {
    await composer.register();
  });

  it("renders the host's destination inside the box with its controls", async () => {
    cancelDestination.mockClear();
    renderSurface(FOLLOW_UP_SURFACE);
    const box = await composerBox();
    expect(within(box).getByText("To 3 threads")).toBeTruthy();
    fireEvent.click(within(box).getByRole("button", { name: "Cancel reply" }));
    expect(cancelDestination).toHaveBeenCalledTimes(1);
  });

  describe.each(SURFACES)("in the $name", (surface) => {
    it("shows the surface's draft and follows replacements", async () => {
      const { store } = renderSurface(surface);
      const box = await composerBox();
      await waitFor(() =>
        expect(composer.visibleText(box)).toContain(INITIAL_TEXT),
      );
      act(() => store.setText("Replaced by the host", []));
      await waitFor(() =>
        expect(composer.visibleText(box)).toBe("Replaced by the host"),
      );
    });

    it("focuses its editor when bb focuses the pane's composer", async () => {
      renderSurface(surface);
      const box = await composerBox();
      let focused = false;
      act(() => {
        focused = focusPaneComposer(screen.getByTestId("pane"));
      });
      expect(focused).toBe(true);
      expect(box.contains(document.activeElement)).toBe(true);
    });

    it("turns threads dropped from the sidebar into thread mentions in order", async () => {
      const { store } = renderSurface(surface);
      const box = await composerBox();
      const form = box.querySelector("form")!;
      document.elementsFromPoint = () => [form];
      const target = resolveThreadMentionDropTarget(1, 1, [
        { threadId: "thr_first", label: "First thread" },
        { threadId: "thr_second", label: "Second thread" },
      ]);
      expect(target?.label).toBe("Mention 2 threads");
      act(() => target?.drop());
      await waitFor(() =>
        expect(
          store
            .draft()
            .mentions.map((mention) =>
              mention.resource.kind === "thread"
                ? mention.resource.threadId
                : null,
            ),
        ).toEqual(["thr_first", "thr_second"]),
      );
      expect(store.draft().text).toMatch(
        /@thread:thr_first @thread:thr_second/,
      );
    });

    it("runs the surface's Enter action when Enter is pressed in the editor", async () => {
      const { onSubmit, onModifierSubmit } = renderSurface(surface);
      const box = await composerBox();
      fireEvent.keyDown(composer.editorElement(box), { key: "Enter" });
      const [ran, skipped] =
        surface.enter === "submit"
          ? [onSubmit, onModifierSubmit]
          : [onModifierSubmit, onSubmit];
      await waitFor(() => expect(ran).toHaveBeenCalledTimes(1));
      expect(skipped).not.toHaveBeenCalled();
    });

    it("puts bb's voice transcript into the draft", async () => {
      const { store } = renderSurface(surface);
      await composerBox();
      await waitFor(() =>
        expect(voice.promptBoxRef?.current?.voice).toBeTruthy(),
      );
      act(() =>
        voice.promptBoxRef?.current?.voice?.deliverTranscript(
          "spoken words",
          "insert",
        ),
      );
      await waitFor(() => expect(store.draft().text).toContain("spoken words"));
    });

    if (!surface.customizable) {
      it("stays out of other plugins' useComposers()", async () => {
        renderSurface(surface);
        await composerBox();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(listed.composers).toHaveLength(0);
      });
      return;
    }

    it("gives other plugins bb's run and submit state", async () => {
      renderSurface(surface);
      await composerBox();
      const handle = await listedComposer();
      expect({
        isRunning: handle.isRunning,
        isSubmitting: handle.isSubmitting,
        isSubmittingBlocked: handle.isSubmittingBlocked,
        submittingBlockedReason: handle.submittingBlockedReason,
      }).toEqual({
        isRunning: surface.running,
        isSubmitting: false,
        isSubmittingBlocked: false,
        submittingBlockedReason: null,
      });
    });

    it("puts another plugin's insert at the editor's caret", async () => {
      const { store } = renderSurface(surface);
      await composerBox();
      const handle = await listedComposer();
      act(() => handle.insert("inserted "));
      await waitFor(() => expect(store.draft().text).toContain("inserted "));
      expect(store.draft().text).toContain(INITIAL_TEXT);
    });

    it("routes another plugin's submit() like Enter, or rejects where Enter does not send", async () => {
      const { onSubmit, onModifierSubmit } = renderSurface(surface);
      await composerBox();
      const handle = await listedComposer();
      let rejected = false;
      await act(() =>
        handle.submit().catch(() => {
          rejected = true;
        }),
      );
      expect(rejected).toBe(surface.pluginSubmit === "rejects");
      if (surface.pluginSubmit === "rejects") {
        await expect(handle.submit()).rejects.toThrow(
          "This composer cannot submit programmatically.",
        );
        expect(onSubmit).not.toHaveBeenCalled();
        expect(onModifierSubmit).not.toHaveBeenCalled();
        return;
      }
      const [ran, skipped] =
        surface.pluginSubmit === "submit"
          ? [onSubmit, onModifierSubmit]
          : [onModifierSubmit, onSubmit];
      expect(ran).toHaveBeenCalledTimes(1);
      expect(skipped).not.toHaveBeenCalled();
    });

    it("opens and closes another plugin's popup", async () => {
      renderSurface(surface);
      const box = await composerBox();
      const handle = await listedComposer();
      act(() => {
        focusPaneComposer(screen.getByTestId("pane"));
      });
      await waitFor(() =>
        expect(box.contains(document.activeElement)).toBe(true),
      );
      await act(
        () =>
          new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
      );
      let opened = false;
      act(() => {
        opened = handle.experimental_openPopup("probe-popup");
      });
      expect(opened).toBe(true);
      expect(await screen.findByText("Probe popup body")).toBeTruthy();
      let closed = false;
      act(() => {
        closed = handle.experimental_closePopup();
      });
      expect(closed).toBe(true);
      await waitFor(() =>
        expect(screen.queryByText("Probe popup body")).toBeNull(),
      );
    });
  });
});

async function openMenuRows(trigger: string): Promise<readonly string[]> {
  const box = await composerBox();
  act(() => {
    focusPaneComposer(screen.getByTestId("pane"));
  });
  await waitFor(() => expect(box.contains(document.activeElement)).toBe(true));
  await act(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  const button = screen.queryByRole("button", { name: trigger });
  if (button === null) return [];
  fireEvent.pointerDown(button, { button: 0 });
  const rows = await waitFor(() => {
    const realized = document.querySelectorAll(
      '[role="menu"] [role="menuitem"]',
    );
    if (realized.length === 0) throw new Error(`${trigger} has no rows yet`);
    return realized;
  });
  return Array.from(rows, (row) => row.textContent ?? "");
}

function menuRow(label: string): HTMLElement {
  const row = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'),
  ).find((candidate) => candidate.textContent === label);
  if (row === undefined) throw new Error(`No menu row "${label}"`);
  return row;
}

describe.each(SURFACES)(
  "other plugins' composer contributions in the $name",
  (surface) => {
    beforeEach(async () => {
      registerProbePlugin([
        contributionCustomization("everywhere", "Everywhere"),
        contributionCustomization(
          "elsewhere",
          "Elsewhere",
          ALL_SCOPE_KINDS.filter((kind) => kind !== surface.scope.kind),
        ),
      ]);
      await registerComposerPlugin();
    });

    it("shows plus rows in scope, and each opens its popup in this composer", async () => {
      renderSurface(surface);
      await composerBox();
      const rows = await openMenuRows("Prompt actions");
      expect(rows).toContain("Everywhere plus row");
      expect(rows).not.toContain("Elsewhere plus row");
      fireEvent.click(menuRow("Everywhere plus row"));
      expect(await screen.findByText("Everywhere popup body")).toBeTruthy();
    });

    it(
      surface.customizable
        ? "mounts send rows, banners and actions in scope"
        : "mounts no send rows, banners or actions",
      async () => {
        renderSurface(surface);
        await composerBox();
        const expected = surface.customizable ? ["Everywhere"] : [];
        await waitFor(() =>
          expect(
            ["Everywhere", "Elsewhere"].filter(
              (name) =>
                screen.queryByText(`${name} banner`) !== null &&
                screen.queryByRole("button", { name: `${name} action` }) !==
                  null,
            ),
          ).toEqual(expected),
        );
        expect(screen.queryByText("Elsewhere banner")).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Elsewhere action" }),
        ).toBeNull();
        if (!surface.customizable) {
          expect(screen.queryByText("Everywhere banner")).toBeNull();
          expect(
            screen.queryByRole("button", { name: "Everywhere action" }),
          ).toBeNull();
        }
        const sendRows = (await openMenuRows("Send options")).filter((row) =>
          row.endsWith("send row"),
        );
        expect(sendRows).toEqual(expected.map((name) => `${name} send row`));
      },
    );
  },
);

describe("a composer box that reports wrong run and upload state", () => {
  const threadComposer = SURFACES[0]!;

  beforeEach(() => {
    registerMinimalComposer({
      extraEditorState: {
        isRunning: false,
        isSubmitting: false,
        isSubmittingBlocked: false,
        submittingBlockedReason: null,
        isAttaching: false,
        attachmentError: null,
      },
    });
  });

  it.each([
    followUpSurface({
      name: "running thread composer",
      scope: THREAD_SCOPE,
      customizable: true,
      enter: "submit",
      submitMode: "steer",
      inline: false,
    }),
    followUpSurface({
      name: "stopping thread composer",
      scope: THREAD_SCOPE,
      customizable: true,
      enter: "submit",
      submitMode: "stopping",
      inline: false,
    }),
  ])("leaves useComposer().isRunning true in the $name", async (surface) => {
    renderSurface(surface);
    await composerBox();
    const handle = await listedComposer();
    expect(handle.isRunning).toBe(true);
  });

  it("makes submit() wait for bb's upload and reject with bb's upload error", async () => {
    const { onSubmit, setAttachments } = renderSurface(threadComposer, {
      ...CONTRACT_ATTACHMENTS,
      isAttaching: true,
    });
    await composerBox();
    const handle = await listedComposer();
    expect(handle.isSubmittingBlocked).toBe(true);
    expect(handle.submittingBlockedReason).toBe("Uploading attachments...");

    const submitted = handle.submit();
    const outcome = submitted.then(
      () => "submitted",
      (error: unknown) => (error instanceof Error ? error.message : "failed"),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSubmit).not.toHaveBeenCalled();

    act(() =>
      setAttachments({
        ...CONTRACT_ATTACHMENTS,
        isAttaching: false,
        error: "Failed to attach big.bin",
      }),
    );
    await expect(outcome).resolves.toBe("Failed to attach big.bin");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe.each(SURFACES)("a selected service layout in the $name", (surface) => {
  it("keeps a single host editor across a failed update and gives it back with the same draft", async () => {
    const id = "composer-frame";
    const report = vi.fn();
    const apps = new ServiceApps(appCoreNames, report);
    const { graph } = apps;
    const views = builtinViews(vi.fn());
    const seen = new Map<string, FrameProps>();
    const install = async (title: string) => {
      const def = definePlugin({
        inject: [ComposerFrames],
        apply(ctx) {
          ctx.pluginComposer.frame.add({
            id: "frame",
            options: { title },
            component: function Layout(props) {
              useService(ComposerFrames);
              seen.set(props.part, props);
              return <p>Region {props.part}</p>;
            },
          });
        },
      });
      return graph.install(apps.source(id, def.services, async () => def));
    };
    try {
      await graph.install(views.source);
      await install("Review");
      const first = views.collect(id)!;
      setPluginSlotRegistrations(id, first.registrations!);
      expect(
        availableComposers(getPluginSlotSnapshot().composers, new Set()),
      ).toHaveLength(0);
      await registerComposerPlugin();
      const { store, onSubmit, onModifierSubmit } = renderSurface(surface);
      const box = await composerBox();
      expect(within(box).getByText("Region above")).toBeTruthy();
      expect(within(box).getByText("Region below")).toBeTruthy();
      expect([...seen.keys()]).toEqual(["above", "below"]);
      for (const [part, props] of seen) {
        expect(Object.keys(props).sort()).toEqual([
          "enter",
          "locked",
          "part",
          "surface",
        ]);
        expect(props).toEqual({
          part,
          surface:
            surface.scope.kind === "new-thread" ? "new-thread" : "thread",
          enter: surface.enter === "modifier" ? "steer" : "send",
          locked: false,
        });
      }
      const editor = box.querySelector<HTMLElement>(".ProseMirror")!;
      expect(box.querySelectorAll(".ProseMirror")).toHaveLength(1);
      await waitFor(() => expect(editor.textContent).toContain(INITIAL_TEXT));
      act(() => store.setText("Review this", []));
      await waitFor(() => expect(editor.textContent).toBe("Review this"));
      await expect(install("")).rejects.toThrow();
      expect(views.collect(id, first.contributions)).toBeUndefined();
      expect(box.querySelector(".ProseMirror")).toBe(editor);
      act(() => {
        expect(focusPaneComposer(screen.getByTestId("pane"))).toBe(true);
      });
      fireEvent.keyDown(editor, { key: "Enter" });
      const [ran, skipped] =
        surface.enter === "submit"
          ? [onSubmit, onModifierSubmit]
          : [onModifierSubmit, onSubmit];
      await waitFor(() => expect(ran).toHaveBeenCalledTimes(1));
      expect(skipped).not.toHaveBeenCalled();
      act(() => store.setText("After submit", []));
      await act(async () => {
        await graph.remove(id);
        removePluginSlotRegistrations(id);
      });
      await waitFor(() =>
        expect(screen.queryByText("Region above")).toBeNull(),
      );
      await waitFor(() =>
        expect(box.querySelector(".ProseMirror")?.textContent).toBe(
          "After submit",
        ),
      );
      expect(ran).toHaveBeenCalledOnce();
      expect(report).not.toHaveBeenCalled();
    } finally {
      cleanup();
      await graph.stop();
    }
  });
});
