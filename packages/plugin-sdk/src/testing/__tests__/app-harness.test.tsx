// @vitest-environment jsdom
import { makeActionContext, makePanelController } from "../fixtures.js";
import { useEffect, useState } from "react";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  PluginAppSlots,
  PluginComposerApi,
  PluginComposerScope,
  PluginMessageDirectiveProps,
  PluginNavPanelProps,
  ExperimentalPluginFixedTabReference,
} from "../../app-contract.js";
import {
  installTestPluginRuntime,
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "../app.js";
import { defineRpcContract } from "../../rpc-contract.js";

installTestPluginRuntime();
const {
  definePluginApp,
  experimental_FileLink: FileLink,
  UrlLink: UrlLink,
  experimental_ProviderModelPicker: ProviderModelPicker,
  experimental_PermissionModePicker: PermissionModePicker,
  experimental_useAppPanel,
  experimental_useFixedTabTarget,
  ThreadChat,
  useBbNavigate,
  useComposer,
  useComposers,
  useComposerView,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  useSdk,
  experimental_copyToClipboard,
  experimental_getNativeShell,
  experimental_useNativeShellSafeArea,
  experimental_useSidebarNavigation,
  experimental_useSidebarNavigationSplit,
  experimental_SidebarNavigationIcon: SidebarNavigationIcon,
} = await import("../../app.js");

function SdkProbe() {
  const sdk = useSdk();
  const [sectionId, setSectionId] = useState<string | null>(null);
  const [queuedId, setQueuedId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <div>
      <button
        onClick={() => {
          void sdk.threadSections
            .create({ name: "Later" })
            .then((section) => setSectionId(section.id));
        }}
      >
        Create section
      </button>
      <button
        onClick={() => {
          try {
            void sdk.threads.pin({ threadId: "thr_1" });
          } catch (error) {
            setFailure(error instanceof Error ? error.message : String(error));
          }
        }}
      >
        Pin without a fake
      </button>
      <button
        onClick={() => {
          void sdk.threads.queuedMessages
            .create({
              threadId: "thr_1",
              input: [{ type: "text", text: "hi", mentions: [] }],
            })
            .then((queued) => setQueuedId(queued.id));
        }}
      >
        Queue nested
      </button>
      {sectionId ? <output>created {sectionId}</output> : null}
      {queuedId ? <output>queued {queuedId}</output> : null}
      {failure ? <output>{failure}</output> : null}
    </div>
  );
}

type TestTaskTarget = {
  kind: "task";
  taskId: string;
};

const taskDetailsTab = {
  panelId: "tasks",
  id: "details",
  experimental_target: {
    validate(value): value is TestTaskTarget {
      return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        value.kind === "task" &&
        typeof value.taskId === "string"
      );
    },
  },
} satisfies ExperimentalPluginFixedTabReference<TestTaskTarget>;

const taskDetailsTabReference = {
  id: "details",
  context: { kind: "nav-panel", panelId: "tasks" },
  availability: "fixed",
} as const;

function FixedTabProbe() {
  const panel = experimental_useAppPanel();
  const targetState = experimental_useFixedTabTarget(taskDetailsTab);
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          panel.openTab({
            tab: taskDetailsTabReference,
            target: { kind: "task", taskId: "TASK-42" },
          })
        }
      >
        Open details
      </button>
      <button
        type="button"
        onClick={() => panel.openTab({ tab: taskDetailsTabReference })}
      >
        Select details
      </button>
      {targetState === null ? null : (
        <button type="button" onClick={targetState.clear}>
          Clear {targetState.target.taskId}
        </button>
      )}
    </div>
  );
}

const typedRpcContract = defineRpcContract({
  getItem: {
    input: z.object({ id: z.string() }),
    output: z.object({ title: z.string() }),
  },
});

function TypedRpcPanel() {
  const rpc = useRpc<typeof typedRpcContract>();
  const [title, setTitle] = useState("Loading typed RPC…");
  useEffect(() => {
    void rpc.call("getItem", { id: "item-1" }).then((result) => {
      const exactTitle: string = result.title;
      setTitle(exactTitle);
    });
  }, [rpc]);
  return <div>{title}</div>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("experimental_ProviderModelPicker test runtime", () => {
  it("applies all execution edits as one controlled value", () => {
    const onChange = vi.fn();
    const view = () => (
      <ProviderModelPicker
        value={{
          providerId: "codex",
          model: "gpt-5.5",
          reasoningLevel: "medium",
          serviceTier: "default",
        }}
        onChange={onChange}
        routing={{ kind: "host", hostId: "host-test" }}
        align="end"
      />
    );
    const picker = render(view());

    fireEvent.change(picker.getByRole("textbox", { name: "Provider ID" }), {
      target: { value: "claude-code" },
    });
    picker.rerender(view());
    fireEvent.change(picker.getByRole("textbox", { name: "Model" }), {
      target: { value: "claude-opus-4-7" },
    });
    fireEvent.change(picker.getByRole("textbox", { name: "Reasoning level" }), {
      target: { value: "xhigh" },
    });
    fireEvent.change(picker.getByRole("combobox", { name: "Service tier" }), {
      target: { value: "fast" },
    });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(
      picker.getByRole("button", { name: "Apply execution selection" }),
    );
    expect(onChange).toHaveBeenCalledWith({
      providerId: "claude-code",
      model: "claude-opus-4-7",
      reasoningLevel: "xhigh",
      serviceTier: "fast",
    });
    expect(
      picker.getByTestId("bb-provider-model-picker").dataset.routingKind,
    ).toBe("host");
    expect(
      picker.getByTestId("bb-provider-model-picker").dataset.routingId,
    ).toBe("host-test");
    expect(picker.getByTestId("bb-provider-model-picker").dataset.align).toBe(
      "end",
    );
  });
});

describe("experimental_PermissionModePicker test runtime", () => {
  it("exposes the controlled mode, provider, and routing", () => {
    const onChange = vi.fn();
    const picker = render(
      <PermissionModePicker
        providerId="codex"
        value="auto"
        onChange={onChange}
        routing={{ kind: "environment", environmentId: "env-test" }}
        align="start"
      />,
    );

    fireEvent.change(
      picker.getByRole("combobox", { name: "Permission mode" }),
      { target: { value: "full" } },
    );

    expect(onChange).toHaveBeenCalledWith("full");
    expect(
      picker.getByTestId("bb-permission-mode-picker").dataset.providerId,
    ).toBe("codex");
    expect(
      picker.getByTestId("bb-permission-mode-picker").dataset.routingKind,
    ).toBe("environment");
    expect(
      picker.getByTestId("bb-permission-mode-picker").dataset.routingId,
    ).toBe("env-test");
    expect(picker.getByTestId("bb-permission-mode-picker").dataset.align).toBe(
      "start",
    );
  });
});

function Panel({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc();
  const [items, setItems] = useState<string[] | null>(null);
  const refresh = () => {
    void rpc
      .call("listItems", { subPath })
      .then((result) => setItems(result as string[]))
      .catch((error: unknown) =>
        setItems([
          `error: ${error instanceof Error ? error.message : String(error)}`,
        ]),
      );
  };
  useEffect(refresh, []);
  useRealtime("items-changed", refresh);
  if (items === null) return <div>Loading…</div>;
  return (
    <div>
      {items.map((item) => (
        <div key={item}>{item}</div>
      ))}
    </div>
  );
}

function RealtimeConnectionProbe() {
  const state = useRealtimeConnectionState();
  return <div>Realtime: {state}</div>;
}

function UrlNavigationProbe() {
  const navigate = useBbNavigate();
  return (
    <div>
      <UrlLink href="https://example.com/from-link">Open link</UrlLink>
      <UrlLink
        href="https://example.com/native"
        target="preview-pane"
        rel="nofollow"
      >
        Open in explicit target
      </UrlLink>
      <button
        type="button"
        onClick={() => navigate.openUrl("https://example.com/imperative")}
      >
        Open imperatively
      </button>
    </div>
  );
}

const fileIntent = {
  target: {
    kind: "workspace" as const,
    environmentId: "env_42",
    path: "src/example.ts",
  },
  location: { kind: "line" as const, line: 12, column: 4 },
};

function FileNavigationProbe() {
  const navigate = useBbNavigate();
  return (
    <div>
      <FileLink {...fileIntent}>Open file</FileLink>
      <button
        type="button"
        onClick={() => navigate.experimental_openFileExternally(fileIntent)}
      >
        Open file externally
      </button>
    </div>
  );
}

function MalformedFileLinkProbe() {
  return (
    <FileLink
      target={{
        kind: "workspace",
        environmentId: "env_42",
        path: "../secret",
      }}
    >
      Open malformed file
    </FileLink>
  );
}

function MalformedUnicodeFileLinkProbe() {
  return (
    <FileLink
      target={{
        kind: "workspace",
        environmentId: "env_42",
        path: String.fromCharCode(0xd800),
      }}
    >
      Open malformed Unicode file
    </FileLink>
  );
}

function SchemeLikeFileLinkProbe() {
  return (
    <FileLink
      target={{
        kind: "workspace",
        environmentId: "env_42",
        path: "vscode:foo",
      }}
    >
      Open scheme-like file
    </FileLink>
  );
}

let capturedComposerVisualSetters: Pick<
  PluginComposerApi,
  "setTextEffect" | "setInputLock"
> | null = null;
let capturedComposerSetSelection: PluginComposerApi["setSelection"] | null =
  null;

function InlineVis({
  attributes,
  source,
  message,
}: PluginMessageDirectiveProps) {
  return (
    <div>
      <span data-testid="file">{attributes.file ?? ""}</span>
      <span data-testid="source">{source}</span>
      <span data-testid="thread">{message.threadId}</span>
    </div>
  );
}

function ComposerProbe() {
  const composer = useComposer();
  const listed = useComposers();
  const view = useComposerView();
  capturedComposerVisualSetters = {
    setTextEffect: composer.setTextEffect,
    setInputLock: composer.setInputLock,
  };
  capturedComposerSetSelection = composer.setSelection;
  return (
    <div>
      <span data-testid="composer-scope">{composer.scope.kind}</span>
      <span data-testid="composer-scope-details">
        {JSON.stringify(composer.scope)}
      </span>
      <span data-testid="composer-text">{composer.text}</span>
      <span data-testid="composer-selection">
        {JSON.stringify(composer.selection)}
      </span>
      <span data-testid="listed-composer-selection">
        {JSON.stringify(listed[0]?.selection)}
      </span>
      <span data-testid="composer-listed">
        {String(listed.length === 1 && listed[0] === composer)}
      </span>
      <span data-testid="composer-view-text">{view.draft.text}</span>
      <span data-testid="composer-attachment-count">
        {view.draft.attachmentCount}
      </span>
      <span data-testid="composer-is-empty">{String(view.draft.isEmpty)}</span>
      <button type="button" onClick={() => composer.setText("replacement")}>
        replace
      </button>
      <button
        type="button"
        onClick={() => composer.updateText((current) => `${current}!`)}
      >
        update
      </button>
      <button type="button" onClick={() => composer.clear()}>
        clear
      </button>
      <button type="button" onClick={() => composer.addQuote("picked text")}>
        quote
      </button>
      <button
        type="button"
        onClick={() =>
          composer.insertMention({
            provider: "notes",
            id: "ideas",
            label: "Ideas",
          })
        }
      >
        mention
      </button>
      <button type="button" onClick={() => composer.focus()}>
        focus
      </button>
    </div>
  );
}

const messageActionRuns: unknown[] = [];

function ThreadChatPage({ subPath }: PluginNavPanelProps) {
  return (
    <ThreadChat
      threadId={subPath || "thr_default"}
      variant="compact"
      layout="document"
      focusRequest={2}
      className="demo-chat"
      leadingContent={<div>Replying to something earlier</div>}
      experimental_messageActions={[
        {
          id: "send-to-main",
          title: "Send to main thread",
          icon: "ArrowTurnBackward",
          experimental_item: ({ message }) => ({
            label: "Send to main thread",
            run: () => {
              messageActionRuns.push(message);
            },
          }),
        },
      ]}
    />
  );
}

const app = await loadPluginApp(
  definePluginApp((builder) => {
    (Reflect.get(builder.slots, "navPanel") as (registration: unknown) => void)(
      {
        id: "panel",
        title: "Panel",
        icon: "FileText",
        path: "panel",
        component: Panel,
      },
    );
    (Reflect.get(builder.slots, "navPanel") as (registration: unknown) => void)(
      {
        id: "chat",
        title: "Chat",
        icon: "MessageSquarePlus",
        path: "chat",
        component: ThreadChatPage,
      },
    );
    builder.slots.messageAction({
      id: "summarize",
      title: "Summarize",
      icon: "Zap",
      run(context) {
        messageActionRuns.push(context);
      },
    });
    builder.slots.messageDirective({
      id: "inline-vis",
      component: InlineVis,
    });
    builder.slots.homepageSection({
      id: "realtime-connection",
      title: "Realtime connection",
      component: RealtimeConnectionProbe,
    });
    builder.composer.customize({
      id: "improve-prompt",
      scopes: ["thread", "new-thread"],
      actions: [{ id: "improve", component: ComposerProbe }],
    });
  }),
);

describe("loadPluginApp", () => {
  beforeEach(() => {
    messageActionRuns.length = 0;
  });

  it("captures and validates app overlay registrations", async () => {
    function Overlay() {
      return <div>overlay</div>;
    }
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.experimental_appOverlay({
          id: "office",
          component: Overlay,
        });
      }),
    );

    expect(captured.appOverlays).toEqual([
      { id: "office", component: Overlay },
    ]);
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_appOverlay({
            id: "office",
            component: Overlay,
          });
          builder.slots.experimental_appOverlay({
            id: "office",
            component: Overlay,
          });
        }),
      ),
    ).rejects.toThrow('slots.experimental_appOverlay: duplicate id "office"');
  });

  it("captures and validates setup guide section registrations", async () => {
    function Section() {
      return <li>section</li>;
    }
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.internal_DO_NOT_USE_setupGuideSection({
          id: "connect",
          component: Section,
        });
      }),
    );

    expect(captured.setupGuideSections).toEqual([
      { id: "connect", component: Section },
    ]);
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.internal_DO_NOT_USE_setupGuideSection({
            id: "connect",
            component: Section,
          });
          builder.slots.internal_DO_NOT_USE_setupGuideSection({
            id: "connect",
            component: Section,
          });
        }),
      ),
    ).rejects.toThrow(
      'slots.internal_DO_NOT_USE_setupGuideSection: duplicate id "connect"',
    );
  });

  it("captures and validates New thread panel action registrations", async () => {
    const run = () => {};
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.experimental_newThreadPanelAction({
          id: "template",
          title: "Apply template",
          icon: "Wand",
          component: () => null,
          layout: "flush",
          run,
        });
      }),
    );

    expect(captured.newThreadPanelActions).toEqual([
      {
        id: "template",
        title: "Apply template",
        icon: "Wand",
        component: expect.any(Function),
        layout: "flush",
        run,
      },
    ]);
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_newThreadPanelAction({
            id: "template",
            title: "One",
            component: () => null,
          });
          builder.slots.experimental_newThreadPanelAction({
            id: "template",
            title: "Two",
            component: () => null,
          });
        }),
      ),
    ).rejects.toThrow(
      'slots.experimental_newThreadPanelAction: duplicate id "template"',
    );
  });

  it("captures, mounts, and exactly-once disposes content scripts in lifecycle order", async () => {
    const events: string[] = [];
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        for (const id of ["first", "second"] as const) {
          builder.contentScripts.register({
            id,
            async mount({ pluginId, generation, signal }) {
              await Promise.resolve();
              events.push(`${id}:mount:${pluginId}:${generation}`);
              signal.addEventListener(
                "abort",
                () => events.push(`${id}:abort`),
                { once: true },
              );
              return () => {
                events.push(`${id}:dispose`);
              };
            },
          });
        }
      }),
    );

    expect(captured.contentScripts.map(({ id }) => id)).toEqual([
      "first",
      "second",
    ]);
    const mounted = await mountPluginContentScripts(captured, {
      pluginId: "demo",
      generation: 7,
    });
    expect(mounted.inspection.mountedIds).toEqual(["first", "second"]);
    expect(events).toEqual(["first:mount:demo:7", "second:mount:demo:7"]);

    await mounted.lifecycle.dispose();
    await mounted.lifecycle.dispose();
    expect(mounted.inspection.disposed).toBe(true);
    expect(mounted.inspection.signal.aborted).toBe(true);
    expect(events).toEqual([
      "first:mount:demo:7",
      "second:mount:demo:7",
      "first:abort",
      "second:abort",
      "second:dispose",
      "first:dispose",
    ]);
  });

  it("routes clipboard writes to the content scripts or slot that mounted last", async () => {
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.contentScripts.register({
          id: "copier",
          async mount() {
            await experimental_copyToClipboard({
              text: "plain",
              html: "<b>rich</b>",
            });
          },
        });
        (
          Reflect.get(builder.slots, "navPanel") as (
            registration: unknown,
          ) => void
        )({
          id: "panel",
          title: "Panel",
          icon: "Folder",
          path: "panel",
          component: () => <p>panel</p>,
        });
      }),
    );

    const mounted = await mountPluginContentScripts(captured, {
      pluginId: "demo",
      experimental_copyToClipboard: async () => false,
    });
    expect(mounted.inspection.experimental_clipboardWrites).toEqual([
      { text: "plain", html: "<b>rich</b>" },
    ]);
    await expect(experimental_copyToClipboard({ text: "later" })).resolves.toBe(
      false,
    );

    const slot = renderSlot(captured.navPanels[0]!, { subPath: "" });
    await expect(
      experimental_copyToClipboard({ text: "from a command" }),
    ).resolves.toBe(true);

    expect(mounted.inspection.experimental_clipboardWrites).toEqual([
      { text: "plain", html: "<b>rich</b>" },
      { text: "later" },
    ]);
    expect(slot.inspection.experimental_clipboardWrites).toEqual([
      { text: "from a command" },
    ]);
    await mounted.lifecycle.dispose();
  });

  it("models current-host thread-row statuses, validation, and lifecycle cleanup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let retainedSetter:
      | ((
          threadId: string,
          status: {
            icon: string;
            label: string;
            tone?: "running";
          } | null,
        ) => void)
      | undefined;
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.contentScripts.register({
          id: "thread-status",
          mount({ experimental_setThreadRowStatus }) {
            retainedSetter = experimental_setThreadRowStatus;
            retainedSetter?.("  thr_source  ", {
              icon: " AiContentGenerator01 ",
              label: " Improving draft ",
              tone: "running",
            });
            (
              experimental_setThreadRowStatus as
                | ((threadId: unknown, status: unknown) => void)
                | undefined
            )?.(42, {
              icon: "AiContentGenerator01",
              label: "Invalid thread",
            });
          },
        });
      }),
    );

    const mounted = await mountPluginContentScripts(captured, {
      pluginId: "prompt-shaper",
    });
    expect(mounted.inspection.getThreadRowStatus("thr_source")).toEqual({
      icon: "AiContentGenerator01",
      label: "Improving draft",
      tone: "running",
    });
    expect(mounted.inspection.threadRowStatusCalls).toEqual([
      {
        threadId: "thr_source",
        status: {
          icon: "AiContentGenerator01",
          label: "Improving draft",
          tone: "running",
        },
      },
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"threadId" must be a non-empty string'),
    );

    const unsafeSetter = retainedSetter as
      | ((threadId: unknown, status: unknown) => void)
      | undefined;
    unsafeSetter?.("thr_source", {
      icon: "   ",
      label: "Missing icon",
    });
    unsafeSetter?.("thr_source", {
      icon: "AiContentGenerator01",
      label: "Invalid tone",
      tone: "warning",
    });
    expect(mounted.inspection.getThreadRowStatus("thr_source")).toEqual({
      icon: "AiContentGenerator01",
      label: "Improving draft",
      tone: "running",
    });
    expect(mounted.inspection.threadRowStatusCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'contentScript.experimental_setThreadRowStatus: "icon" must be a non-blank string',
      ),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'contentScript.experimental_setThreadRowStatus: "tone" must be "default", "running", "success", or "error" when set',
      ),
    );

    await mounted.lifecycle.dispose();
    expect(mounted.inspection.getThreadRowStatus("thr_source")).toBeNull();
    retainedSetter?.("thr_source", {
      icon: "AiContentGenerator01",
      label: "Late stale status",
      tone: "running",
    });
    expect(mounted.inspection.getThreadRowStatus("thr_source")).toBeNull();
    expect(mounted.inspection.threadRowStatusCalls).toHaveLength(1);
    warn.mockRestore();
  });

  it("can omit the experimental thread-row status API for compatibility tests", async () => {
    let setterWasAvailable = true;
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.contentScripts.register({
          id: "compatibility",
          mount({ experimental_setThreadRowStatus }) {
            setterWasAvailable = experimental_setThreadRowStatus !== undefined;
          },
        });
      }),
    );

    const mounted = await mountPluginContentScripts(captured, {
      pluginId: "prompt-shaper",
      omitExperimentalThreadRowStatus: true,
    });
    expect(setterWasAvailable).toBe(false);
    expect(mounted.inspection.threadRowStatusCalls).toEqual([]);
    await mounted.lifecycle.dispose();
  });

  it("rolls back earlier content scripts when a later mount rejects", async () => {
    const events: string[] = [];
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.contentScripts.register({
          id: "first",
          mount({ signal }) {
            signal.addEventListener("abort", () => events.push("first:abort"), {
              once: true,
            });
            events.push("first:mount");
            return () => {
              events.push("first:dispose");
            };
          },
        });
        builder.contentScripts.register({
          id: "broken",
          async mount() {
            events.push("broken:mount");
            throw new Error("async mount failed");
          },
        });
      }),
    );

    await expect(
      mountPluginContentScripts(captured, { pluginId: "demo" }),
    ).rejects.toThrow("async mount failed");
    expect(events).toEqual([
      "first:mount",
      "broken:mount",
      "first:abort",
      "first:dispose",
    ]);
  });

  it("simulates independent content-script instances for multiple app windows", async () => {
    const signals: AbortSignal[] = [];
    const cleanup = vi.fn();
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.contentScripts.register({
          id: "window-instance",
          mount({ signal }) {
            signals.push(signal);
            return cleanup;
          },
        });
      }),
    );

    const windowA = await mountPluginContentScripts(captured, {
      pluginId: "demo",
    });
    const windowB = await mountPluginContentScripts(captured, {
      pluginId: "demo",
    });
    await windowA.lifecycle.dispose();
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    await windowB.lifecycle.dispose();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("validates content-script ids and mount functions like the host", async () => {
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.contentScripts.register({
            id: "bad id",
            mount: () => {},
          });
        }),
      ),
    ).rejects.toThrow('contentScripts.register: "id" must match');
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.contentScripts.register({
            id: "missing",
            mount: undefined as never,
          });
        }),
      ),
    ).rejects.toThrow('"mount" must be a function');
  });

  it("rejects registrations the host would reject, with the host's message", async () => {
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          (
            Reflect.get(builder.slots, "navPanel") as (
              registration: unknown,
            ) => void
          )({
            id: "bad id!",
            title: "x",
            icon: "x",
            path: "p",
            component: Panel,
          });
        }),
      ),
    ).rejects.toThrow('slots.navPanel: "id" must match');
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          (
            Reflect.get(builder.slots, "navPanel") as (
              registration: unknown,
            ) => void
          )({
            id: "panel",
            title: "Panel",
            icon: "FileText",
            path: "panel",
            component: Panel,
            experimental_useBadge: "nope" as never,
          });
        }),
      ),
    ).rejects.toThrow('"experimental_useBadge" must be a React hook');
    await expect(loadPluginApp({ default: { nope: true } })).rejects.toThrow(
      "not definePluginApp(...)",
    );
  });

  it("captures a nav panel experimental badge hook", async () => {
    function useBadge() {
      return { count: 12, label: "12 open tasks" };
    }
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        (
          Reflect.get(builder.slots, "navPanel") as (
            registration: unknown,
          ) => void
        )({
          id: "tasks",
          title: "Tasks",
          icon: "ListTodo",
          path: "tasks",
          component: Panel,
          experimental_useBadge: useBadge,
        });
      }),
    );

    expect(captured.navPanels[0]?.experimental_useBadge).toBe(useBadge);
  });

  it("validates and captures nav panel fixed tabs", async () => {
    function Navigation({ subPath }: PluginNavPanelProps) {
      return <span>{subPath}</span>;
    }
    const targetContract = {
      validate(
        value: import("../../json-value.js").JsonValue,
      ): value is TestTaskTarget {
        return (
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value) &&
          value.kind === "task" &&
          typeof value.taskId === "string"
        );
      },
    };
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        (
          Reflect.get(builder.slots, "navPanel") as (
            registration: unknown,
          ) => void
        )({
          id: "tasks",
          title: "Tasks",
          icon: "ListTodo",
          path: "tasks",
          component: Panel,
          fixedTabs: [
            {
              panelId: "tasks",
              id: "navigation",
              title: "Navigation",
              icon: "PanelRight",
              component: Navigation,
              layout: "flush",
              experimental_target: targetContract,
            },
          ],
        });
      }),
    );

    expect(captured.navPanels[0]?.fixedTabs).toEqual([
      {
        panelId: "tasks",
        id: "navigation",
        title: "Navigation",
        icon: "PanelRight",
        component: Navigation,
        layout: "flush",
        experimental_target: targetContract,
      },
    ]);
  });

  it.each([
    ["missing owner", {}, 1],
    ["different owner", { panelId: "other-page" }, 1],
    ["unknown options", { deprecatedSetting: true }, 1],
    ["malformed target", { experimental_target: { validate: "bad" } }, 1],
    ["malformed component", { component: null }, 0],
  ])(
    "loads legacy fixed tabs with %s without crashing",
    async (_label, options, count) => {
      const captured = await loadPluginApp(
        definePluginApp((builder) => {
          (
            Reflect.get(builder.slots, "navPanel") as (
              registration: unknown,
            ) => void
          )({
            id: "tasks",
            title: "Tasks",
            icon: "ListTodo",
            path: "tasks",
            component: Panel,
            fixedTabs: [
              {
                id: "details",
                title: "Details",
                icon: "Info",
                component: Panel,
                ...options,
              },
            ],
          });
        }),
      );
      expect(captured.tabs).toHaveLength(count);
      if (count === 1)
        expect(captured.tabs[0]?.context).toEqual({
          kind: "nav-panel",
          panelId: "tasks",
        });
    },
  );

  it("captures messageDirective registrations", () => {
    expect(app.messageDirectives).toEqual([
      { id: "inline-vis", component: InlineVis },
    ]);
  });

  it("captures composer customizations", () => {
    expect(app.composerCustomizations).toEqual([
      {
        id: "improve-prompt",
        scopes: ["thread", "new-thread"],
        actions: [{ id: "improve", component: ComposerProbe }],
      },
    ]);
  });

  it("mirrors host isolation for malformed composer regions and duplicate entries", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const malformed = await loadPluginApp(
      definePluginApp((builder) => {
        builder.composer.customize({
          id: "nested",
          actions: {} as never,
          banners: [
            { id: "banner", component: ComposerProbe },
            { id: "banner", component: ComposerProbe },
          ],
          plusMenu: [
            { id: "bad", label: "", run: () => {} },
            { id: "good", label: "Good", run: () => {} },
          ],
        });
      }),
    );

    expect(malformed.composerCustomizations).toEqual([
      {
        id: "nested",
        banners: [{ id: "banner", component: ComposerProbe }],
        plusMenu: [{ id: "good", label: "Good", run: expect.any(Function) }],
      },
    ]);
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining("actions: must be an array"),
    );
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('duplicate id "banner"'),
    );
  });

  it("does not reserve nested ids for malformed composer contributions", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    warning.mockClear();
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.composer.customize({
          id: "reused-after-malformed",
          actions: [
            { id: "same-action", component: null as never },
            { id: "same-action", component: ComposerProbe },
          ],
          banners: [
            {
              id: "same-banner",
              chrome: "dialog" as never,
              component: ComposerProbe,
            },
            { id: "same-banner", component: ComposerProbe },
          ],
          plusMenu: [
            { id: "same-menu", label: "", run: () => {} },
            { id: "same-menu", label: "Valid menu", run: () => {} },
          ],
          richText: {
            effects: [
              { id: "same-effect", className: "", match: () => [] },
              {
                id: "same-effect",
                className: "valid-effect",
                match: () => [],
              },
            ],
          },
        });
      }),
    );

    const [customization] = captured.composerCustomizations;
    expect(customization?.actions?.map(({ id }) => id)).toEqual([
      "same-action",
    ]);
    expect(customization?.banners?.map(({ id }) => id)).toEqual([
      "same-banner",
    ]);
    expect(customization?.plusMenu?.map(({ id }) => id)).toEqual(["same-menu"]);
    expect(customization?.richText?.effects?.map(({ id }) => id)).toEqual([
      "same-effect",
    ]);
    expect(warning).toHaveBeenCalledTimes(4);
    expect(
      warning.mock.calls.some(([reason]) =>
        String(reason).includes("duplicate id"),
      ),
    ).toBe(false);
  });

  it("rejects invalid and duplicate messageDirective ids like the host", async () => {
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.messageDirective({
            id: "Inline_Vis",
            component: InlineVis,
          });
        }),
      ),
    ).rejects.toThrow('slots.messageDirective: "id" must match');
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.messageDirective({
            id: "inline-vis",
            component: InlineVis,
          });
          builder.slots.messageDirective({
            id: "inline-vis",
            component: InlineVis,
          });
        }),
      ),
    ).rejects.toThrow('slots.messageDirective: duplicate id "inline-vis"');
  });

  it("captures experimental_codeFenceRenderer registrations and validates them like the host", async () => {
    const FenceRenderer = () => null;
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.experimental_codeFenceRenderer({
          id: "generative-ui",
          languages: ["ui", "app"],
          component: FenceRenderer,
        });
        builder.slots.experimental_codeFenceRenderer({
          id: "charts",
          languages: ["c++", "chart.v2"],
          component: FenceRenderer,
        });
      }),
    );
    expect(captured.codeFenceRenderers).toEqual([
      {
        id: "generative-ui",
        languages: ["ui", "app"],
        component: FenceRenderer,
      },
      {
        id: "charts",
        languages: ["c++", "chart.v2"],
        component: FenceRenderer,
      },
    ]);

    const kind = "slots.experimental_codeFenceRenderer";
    const rejected: [string, Record<string, unknown>[]][] = [
      [
        `${kind}: "languages" must be a non-empty array`,
        [{ id: "ui", languages: [], component: FenceRenderer }],
      ],
      [
        `${kind}: "languages" must be a non-empty array`,
        [{ id: "ui", languages: "ui", component: FenceRenderer }],
      ],
      [
        `${kind}: languages must match`,
        [{ id: "ui", languages: ["UI"], component: FenceRenderer }],
      ],
      [
        `${kind}: languages must match`,
        [{ id: "ui", languages: ["ui block"], component: FenceRenderer }],
      ],
      [
        `${kind}: duplicate language "ui"`,
        [
          { id: "first", languages: ["ui"], component: FenceRenderer },
          { id: "second", languages: ["app", "ui"], component: FenceRenderer },
        ],
      ],
      [
        `${kind}: duplicate id "ui"`,
        [
          { id: "ui", languages: ["ui"], component: FenceRenderer },
          { id: "ui", languages: ["app"], component: FenceRenderer },
        ],
      ],
      [
        `${kind}: "component"`,
        [{ id: "ui", languages: ["ui"], component: undefined }],
      ],
    ];
    for (const [message, registrations] of rejected) {
      await expect(
        loadPluginApp(
          definePluginApp((builder) => {
            for (const registration of registrations) {
              builder.slots.experimental_codeFenceRenderer(
                registration as never,
              );
            }
          }),
        ),
      ).rejects.toThrow(message);
    }
  });

  it("captures messageAction registrations and validates them like the host", async () => {
    expect(app.messageActions).toHaveLength(1);
    expect(app.messageActions[0]).toMatchObject({
      id: "summarize",
      title: "Summarize",
      icon: "Zap",
    });
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.messageAction({ id: "no-run", title: "No run" });
        }),
      ),
    ).rejects.toThrow(
      'slots.messageAction: needs "experimental_item" and/or "experimental_selectionItem", or "run" alone',
    );
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.messageAction({
            id: "dup",
            title: "One",
            run: () => {},
          });
          builder.slots.messageAction({
            id: "dup",
            title: "Two",
            run: () => {},
          });
        }),
      ),
    ).rejects.toThrow('slots.messageAction: duplicate id "dup"');
  });

  it("validates message metadata components and placement", async () => {
    const component = () => null;
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.experimental_messageMetadata({
          id: "timestamp",
          placement: "above",
          component,
        });
      }),
    );
    expect(captured.messageMetadata[0]?.placement).toBe("above");

    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_messageMetadata({
            id: "bad-placement",
            placement: "outside" as never,
            component,
          });
        }),
      ),
    ).rejects.toThrow('"placement" must be "above" or "actionRow"');

    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_messageMetadata({
            id: "bad",
            component: undefined as never,
          });
        }),
      ),
    ).rejects.toThrow('"component" must be a React component');
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_messageMetadata({ id: "dup", component });
          builder.slots.experimental_messageMetadata({ id: "dup", component });
        }),
      ),
    ).rejects.toThrow('slots.experimental_messageMetadata: duplicate id "dup"');
  });

  it("collects separate provider kinds and the legacy all-kinds registration", async () => {
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        for (const providerKind of [
          "agent",
          "machine",
          "environment",
        ] as const) {
          builder.slots.experimental_providerIcon({
            providerKind,
            providerId: "shared",
            icon: () => null,
          });
        }
        // @ts-expect-error legacy plugin declaration
        builder.slots.experimental_providerIcon({
          providerId: "shared",
          icon: () => null,
        });
      }),
    );
    expect(
      captured.providerIcons.map(({ providerKind }) => providerKind),
    ).toEqual(["agent", "machine", "environment", "all"]);
  });

  it.each([null, "all", "unknown", 7])(
    "rejects an explicit invalid provider kind %j",
    async (providerKind) => {
      await expect(
        loadPluginApp(
          definePluginApp((builder) => {
            const registration = {
              providerKind: "agent" as const,
              providerId: "shared",
              icon: () => null,
            };
            Reflect.set(registration, "providerKind", providerKind);
            builder.slots.experimental_providerIcon(registration);
          }),
        ),
      ).rejects.toThrow("providerKind");
    },
  );

  it("validates experimental_providerIcon registrations like the host", async () => {
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.experimental_providerIcon({
          providerKind: "agent",
          providerId: "acp-grok",
          icon: () => null,
        });
      }),
    );
    expect(captured.providerIcons).toHaveLength(1);
    expect(captured.providerIcons[0]?.providerId).toBe("acp-grok");
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_providerIcon({
            providerKind: "agent",
            providerId: "bb-plugin-x/codex",
            icon: () => null,
          });
        }),
      ),
    ).rejects.toThrow(
      'slots.experimental_providerIcon: "providerId" must match',
    );
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_providerIcon({
            providerKind: "agent",
            providerId: "codex",
            icon: () => null,
          });
          builder.slots.experimental_providerIcon({
            providerKind: "agent",
            providerId: "codex",
            icon: () => null,
          });
        }),
      ),
    ).rejects.toThrow(
      'slots.experimental_providerIcon: duplicate id "agent:codex"',
    );
  });

  it("invokes a captured messageAction run with a plugin-authored context", async () => {
    const panel = makePanelController({
      openTab: () => true,
      toggleTab: () => true,
      close: () => true,
    });
    await app.messageActions[0]!.run!({
      ...makeActionContext({ panel }),
      threadId: "thr_main",
      message: {
        id: "msg_1",
        threadId: "thr_main",
        role: "assistant",
        text: "An answer.",
        sourceSeqEnd: 12,
        experimental_messageSeq: 12,
        experimental_settled: true,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
      selectedText: "answer",
      composer: null,
    });
    expect(messageActionRuns).toHaveLength(1);
    expect(messageActionRuns[0]).toMatchObject({
      threadId: "thr_main",
      selectedText: "answer",
    });
  });

  it("records the default members of a hand-built action context and names unstubbed sdk calls", async () => {
    const context = makeActionContext();

    await context.threadRequests.requestArchive(["thr_a", "thr_b"]);
    await context.threadRequests.requestDelete(["thr_c"]);
    expect(context.navigate.openUrl("https://example.com")).toBe(false);
    expect(
      context.navigate.experimental_threadHref("thr_a", { messageSeq: 4 }),
    ).toBe("/threads/thr_a#msg=4");
    expect(
      context.navigate.experimental_settingsHref({ section: "appearance" }),
    ).toBe("/settings/appearance");
    await expect(
      context.sdk.threads.get({ threadId: "thr_a" }),
    ).rejects.toThrow("sdk.threads.get is not stubbed");

    expect(context.calls).toEqual([
      { member: "threadRequests.requestArchive", args: [["thr_a", "thr_b"]] },
      { member: "threadRequests.requestDelete", args: [["thr_c"]] },
      { member: "navigate.openUrl", args: ["https://example.com"] },
      {
        member: "navigate.experimental_threadHref",
        args: ["thr_a", { messageSeq: 4 }],
      },
      {
        member: "navigate.experimental_settingsHref",
        args: [{ section: "appearance" }],
      },
      { member: "sdk.threads.get", args: [{ threadId: "thr_a" }] },
    ]);
  });

  it("renders the ThreadChat stub with recorded props inside a slot", () => {
    const chatPanel = app.navPanels.find((panel) => panel.id === "chat")!;
    const slot = renderSlot(chatPanel, { subPath: "thr_42" });
    const stub = slot.getByTestId("bb-thread-chat");
    expect(stub.getAttribute("data-thread-id")).toBe("thr_42");
    expect(stub.getAttribute("data-variant")).toBe("compact");
    expect(stub.getAttribute("data-layout")).toBe("document");
    expect(stub.getAttribute("data-focus-request")).toBe("2");
    expect(stub.getAttribute("data-message-actions")).toBe("send-to-main");
    expect(stub.className).toBe("demo-chat");
  });

  it("renders leadingContent and drives experimental_messageActions through the stub", () => {
    const chatPanel = app.navPanels.find((panel) => panel.id === "chat")!;
    const slot = renderSlot(chatPanel, { subPath: "thr_42" });
    expect(
      slot.getByTestId("bb-thread-chat-leading-content").textContent,
    ).toContain("Replying to something earlier");

    const action = slot.getByTestId(
      "bb-thread-chat-experimental-action-send-to-main",
    );
    expect(action.textContent).toBe("Send to main thread");
    fireEvent.click(action);
    expect(messageActionRuns).toEqual([
      {
        id: "test-message",
        threadId: "thr_42",
        role: "assistant",
        text: "test message text",
        sourceSeqEnd: 1,
        experimental_messageSeq: 1,
        experimental_settled: true,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
    ]);
  });
});

describe("typed rpc test runtime", () => {
  it("preserves contract method, input, and result types while recording calls", async () => {
    const slot = renderSlot<PluginNavPanelProps, typeof typedRpcContract>(
      { component: TypedRpcPanel },
      { subPath: "" },
      {
        rpc: {
          getItem(input) {
            return { title: `Item ${input.id}` };
          },
        },
      },
    );
    await slot.findByText("Item item-1");
    expect(slot.rpcCalls).toEqual([
      { method: "getItem", input: { id: "item-1" } },
    ]);
  });
});

describe("renderSlot", () => {
  it("serves useSdk() from per-area fakes, records calls, and throws for a missing method", async () => {
    const slot = renderSlot(
      { component: SdkProbe },
      {},
      {
        sdk: {
          threadSections: {
            create: async ({ name }) => ({
              id: "sec_1",
              name,
              createdAt: 1,
              updatedAt: 1,
            }),
          },
          threads: {
            queuedMessages: {
              create: async () => ({ id: "qm_9" }) as never,
            },
          },
        },
      },
    );
    fireEvent.click(slot.getByRole("button", { name: "Create section" }));
    await slot.findByText("created sec_1");
    fireEvent.click(slot.getByRole("button", { name: "Pin without a fake" }));
    await slot.findByText(
      'no sdk fake for "threads.pin" — add it to renderSlot options.sdk',
    );
    fireEvent.click(slot.getByRole("button", { name: "Queue nested" }));
    await slot.findByText("queued qm_9");
    expect(slot.inspection.sdkCalls).toEqual([
      { method: "threadSections.create", args: [{ name: "Later" }] },
      { method: "threads.pin", args: [{ threadId: "thr_1" }] },
      {
        method: "threads.queuedMessages.create",
        args: [
          {
            threadId: "thr_1",
            input: [{ type: "text", text: "hi", mentions: [] }],
          },
        ],
      },
    ]);
  });

  it("records URL intents from links and imperative navigation through one host boundary", () => {
    const slot = renderSlot(
      { component: UrlNavigationProbe },
      {},
      { openUrl: () => true },
    );
    fireEvent.click(slot.getByRole("link", { name: "Open link" }));
    const explicitTargetLink = slot.getByRole("link", {
      name: "Open in explicit target",
    });
    expect(explicitTargetLink.getAttribute("target")).toBe("preview-pane");
    expect(explicitTargetLink.getAttribute("rel")).toBe(
      "nofollow noopener noreferrer",
    );
    expect(fireEvent.click(explicitTargetLink)).toBe(true);
    fireEvent.click(slot.getByRole("button", { name: "Open imperatively" }));
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "openUrl", url: "https://example.com/from-link" },
      {
        method: "openUrl",
        url: "https://example.com/imperative",
      },
    ]);
  });

  it("exposes a scheme-safe href for file links", () => {
    const slot = renderSlot(
      { component: SchemeLikeFileLinkProbe },
      {},
      { openFilePreview: () => true },
    );
    const link = slot.getByRole("link", { name: "Open scheme-like file" });
    expect(link.getAttribute("href")).toBe("./vscode%3Afoo");
    fireEvent.click(link);
    expect(slot.inspection.navigateCalls).toEqual([
      {
        method: "experimental_openFilePreview",
        options: {
          target: {
            kind: "workspace",
            environmentId: "env_42",
            path: "vscode:foo",
          },
          location: null,
        },
      },
    ]);
  });

  it("makes malformed file-link targets inert", () => {
    const slot = renderSlot(
      { component: MalformedFileLinkProbe },
      {},
      { openFilePreview: () => true },
    );
    const invalid = slot.getByText("Open malformed file");
    expect(
      slot.queryByRole("link", { name: "Open malformed file" }),
    ).toBeNull();
    expect(invalid.getAttribute("href")).toBeNull();
    fireEvent.click(invalid);
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("makes malformed Unicode file-link targets inert", () => {
    const slot = renderSlot(
      { component: MalformedUnicodeFileLinkProbe },
      {},
      { openFilePreview: () => true },
    );
    const invalid = slot.getByText("Open malformed Unicode file");
    expect(
      slot.queryByRole("link", { name: "Open malformed Unicode file" }),
    ).toBeNull();
    expect(invalid.getAttribute("href")).toBeNull();
    fireEvent.click(invalid);
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("records file-link preview and imperative external intents through one host boundary", () => {
    const slot = renderSlot(
      { component: FileNavigationProbe },
      {},
      {
        openFilePreview: () => true,
        openFileExternally: () => true,
      },
    );
    fireEvent.click(slot.getByRole("link", { name: "Open file" }));
    fireEvent.click(slot.getByRole("button", { name: "Open file externally" }));
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "experimental_openFilePreview", options: fileIntent },
      { method: "experimental_openFileExternally", options: fileIntent },
    ]);
  });

  it("records only valid message, plugin management and settings opens", () => {
    let navigate: ReturnType<typeof useBbNavigate> | null = null;
    const slot = renderSlot(
      {
        component: () => {
          navigate = useBbNavigate();
          return null;
        },
      },
      {},
    );
    const nav = (): ReturnType<typeof useBbNavigate> => {
      if (navigate === null) throw new Error("navigate probe did not render");
      return navigate;
    };
    const section = JSON.parse('"billing"') as "general";
    expect(() => nav().toThread("thr_1", { messageSeq: -1 })).toThrow(
      RangeError,
    );
    expect(() =>
      nav().experimental_threadHref("thr_1", { messageSeq: 1.5 }),
    ).toThrow(RangeError);
    expect(() => nav().experimental_toSettings({ section })).toThrow(
      RangeError,
    );
    expect(() => nav().experimental_settingsHref({ section })).toThrow(
      RangeError,
    );
    expect(() =>
      nav().experimental_toPluginManagement("marketplace/listing"),
    ).toThrow();
    nav().experimental_toPluginManagement("bb--skills");
    nav().toThread("thr_1", { messageSeq: 3 });
    nav().experimental_toSettings({ section: "appearance" });
    expect(nav().experimental_threadHref("thr_1", { messageSeq: 3 })).toBe(
      "/threads/thr_1#msg=3",
    );
    expect(slot.inspection.navigateCalls).toEqual([
      { method: "experimental_toPluginManagement", pluginId: "bb--skills" },
      {
        method: "toThread",
        threadId: "thr_1",
        options: { messageSeq: 3 },
      },
      { method: "experimental_toSettings", target: { section: "appearance" } },
    ]);
  });

  it("records panel calls and retains target state until the owner clears it", () => {
    const slot = renderSlot(
      { component: FixedTabProbe },
      {},
      {
        experimental_panel: { openTab: () => true },
        experimental_fixedTabTarget: {
          panelId: "tasks",
          tabId: "details",
          target: { kind: "task", taskId: "TASK-7" },
        },
      },
    );

    fireEvent.click(slot.getByRole("button", { name: "Clear TASK-7" }));
    expect(slot.queryByRole("button", { name: "Clear TASK-7" })).toBeNull();

    fireEvent.click(slot.getByRole("button", { name: "Open details" }));
    expect(slot.getByRole("button", { name: "Clear TASK-42" })).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: "Select details" }));
    expect(slot.getByRole("button", { name: "Clear TASK-42" })).toBeTruthy();
    expect(slot.inspection.experimental_panelCalls).toEqual([
      {
        method: "openTab",
        options: {
          tab: taskDetailsTabReference,
          target: { kind: "task", taskId: "TASK-42" },
        },
      },
      { method: "openTab", options: { tab: taskDetailsTabReference } },
    ]);
  });

  it("keeps retired panel openers and their host options working through the controller", () => {
    type RetiredPanel = {
      openFixedTab(options: {
        surface: { kind: "current" };
        tab: typeof taskDetailsTab;
        target?: TestTaskTarget;
      }): boolean;
    };
    type RetiredNavigate = {
      openThreadPanel(options: { actionId: string; params?: string }): boolean;
    };
    const results: boolean[] = [];
    function RetiredProbe() {
      const panel = experimental_useAppPanel() as unknown as RetiredPanel;
      const navigate = useBbNavigate() as unknown as RetiredNavigate;
      return (
        <button
          type="button"
          onClick={() => {
            results.push(
              panel.openFixedTab({
                surface: { kind: "current" },
                tab: taskDetailsTab,
                target: { kind: "task", taskId: "TASK-9" },
              }),
              navigate.openThreadPanel({ actionId: "chat", params: "p" }),
            );
          }}
        >
          Open retired
        </button>
      );
    }
    const openFixedTab = vi.fn(() => true);
    const openThreadPanel = vi.fn(() => false);
    const retiredOptions = {
      pluginId: "test-plugin",
      experimental_openFixedTab: openFixedTab,
      openThreadPanel,
    };
    const slot = renderSlot({ component: RetiredProbe }, {}, retiredOptions);
    fireEvent.click(slot.getByRole("button", { name: "Open retired" }));
    expect(results).toEqual([true, false]);
    expect(openFixedTab).toHaveBeenCalledWith({
      surface: { kind: "current" },
      panelId: "tasks",
      tabId: "details",
      target: { kind: "task", taskId: "TASK-9" },
    });
    expect(openThreadPanel).toHaveBeenCalledWith({
      actionId: "chat",
      params: "p",
    });
    expect(
      slot.inspection.experimental_panelCalls.map((call) => call.method),
    ).toEqual(["openTab", "openTab"]);
  });

  it("drives the shared realtime connection lifecycle", async () => {
    const slot = renderSlot(
      app.homepageSections[0]!,
      { projectId: null },
      { realtimeConnectionState: "connecting" },
    );
    await slot.findByText("Realtime: connecting");

    await slot.behavior.setRealtimeConnectionState("connected");
    await slot.findByText("Realtime: connected");

    await slot.behavior.setRealtimeConnectionState("reconnecting");
    await slot.findByText("Realtime: reconnecting");
  });

  it("refreshes rendered RPC data after a realtime event", async () => {
    let listing = ["a.md"];
    const slot = renderSlot(
      app.navPanels[0]!,
      { subPath: "" },
      { rpc: { listItems: () => listing } },
    );
    await slot.findByText("a.md");
    expect(slot.rpcCalls).toEqual([
      { method: "listItems", input: { subPath: "" } },
    ]);
    expect(slot.inspection.rpcCalls).toBe(slot.rpcCalls);
    expect(slot.behavior.emitRealtime).toBe(slot.emitRealtime);

    listing = ["a.md", "b.md"];
    await slot.behavior.emitRealtime("items-changed", null);
    await slot.findByText("b.md");
    slot.lifecycle.unmount();
    expect(slot.queryByText("b.md")).toBeNull();
  });

  it("reports RPC methods without handlers", async () => {
    const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, {});
    await slot.findByText(
      'error: no rpc handler for "listItems" — add it to renderSlot options.rpc',
    );
    expect(slot.rpcCalls).toEqual([
      { method: "listItems", input: { subPath: "" } },
    ]);
  });

  it("renders a messageDirective with attributes, source, and message", async () => {
    const slot = renderSlot(app.messageDirectives[0]!, {
      attributes: { file: "demo.html" },
      source: '::inline-vis{file="demo.html"}',
      message: {
        id: "msg_1",
        threadId: "thr_1",
        turnId: "turn_1",
        projectId: "proj_1",
      },
      openWorkspaceFile: null,
    });
    expect(slot.getByTestId("file").textContent).toBe("demo.html");
    expect(slot.getByTestId("source").textContent).toBe(
      '::inline-vis{file="demo.html"}',
    );
    expect(slot.getByTestId("thread").textContent).toBe("thr_1");
  });

  it("reads, replaces, functionally updates, and clears isolated composer text", () => {
    const threadSlot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      {
        context: { projectId: "proj_1", threadId: "thr_1" },
        composer: { text: "seed" },
      },
    );
    const newThreadSlot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      {
        context: { projectId: "proj_1", threadId: null },
        composer: { text: "new-thread seed" },
      },
    );
    const thread = within(threadSlot.container);
    const newThread = within(newThreadSlot.container);

    expect(thread.getByTestId("composer-scope").textContent).toBe("thread");
    expect(thread.getByTestId("composer-text").textContent).toBe("seed");
    expect(thread.getByTestId("composer-listed").textContent).toBe("true");
    fireEvent.click(thread.getByText("replace"));
    fireEvent.click(thread.getByText("update"));
    fireEvent.click(thread.getByText("update"));
    expect(threadSlot.composer.text).toBe("replacement!!");
    expect(thread.getByTestId("composer-text").textContent).toBe(
      "replacement!!",
    );
    expect(newThreadSlot.composer.text).toBe("new-thread seed");

    fireEvent.click(thread.getByText("clear"));
    expect(threadSlot.composer.text).toBe("");
    expect(newThreadSlot.composer.text).toBe("new-thread seed");
    expect(newThread.getByTestId("composer-scope").textContent).toBe(
      "new-thread",
    );
  });

  it("drives host-originated composer text and scope changes", async () => {
    const initialScope = {
      kind: "queued-message",
      threadId: "thr_1",
      queuedMessageId: "qmsg_1",
      projectId: "proj_test",
      environmentId: null,
    } satisfies PluginComposerScope;
    const nextScope = {
      kind: "thread",
      threadId: "thr_2",
      projectId: "proj_test",
      environmentId: null,
    } satisfies PluginComposerScope;
    const slot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      {
        composer: {
          text: "initial draft",
          scope: initialScope,
          attachmentCount: 2,
        },
      },
    );

    expect(slot.getByTestId("composer-attachment-count").textContent).toBe("2");
    expect(slot.composer.scope).toEqual(initialScope);
    expect(slot.composer.attachmentCount).toBe(2);

    await slot.behavior.setComposerText("host edit");
    expect(slot.getByTestId("composer-text").textContent).toBe("host edit");
    expect(slot.getByTestId("composer-view-text").textContent).toBe(
      "host edit",
    );

    await slot.behavior.setComposerScope(nextScope);
    expect(
      JSON.parse(
        slot.getByTestId("composer-scope-details").textContent ?? "{}",
      ),
    ).toEqual(nextScope);
    expect(slot.composer.scope).toEqual(nextScope);
  });

  it.each([
    {
      name: "attachment-only",
      text: "",
      attachmentCount: 1,
      expected: "false",
    },
    {
      name: "whitespace-only",
      text: " \n\t ",
      attachmentCount: 0,
      expected: "true",
    },
  ])("reports $name composer drafts as empty=$expected", (draft) => {
    const slot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      { composer: draft },
    );

    expect(slot.getByTestId("composer-is-empty").textContent).toBe(
      draft.expected,
    );
  });

  it("keeps quote, mention, and focus behavior while updating harness text", () => {
    const slot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      { composer: { text: "draft" } },
    );

    fireEvent.click(slot.getByText("quote"));
    fireEvent.click(slot.getByText("mention"));
    fireEvent.click(slot.getByText("focus"));

    expect(slot.composer.text).toBe("draft\n> picked text\nIdeas ");
    expect(slot.composer.quotes).toEqual(["picked text"]);
    expect(slot.composer.mentions).toEqual([
      { provider: "notes", id: "ideas", label: "Ideas" },
    ]);
    expect(slot.composer.focusCount).toBe(3);
  });

  it("merges picker changes into reactive selection snapshots for both composer hooks", async () => {
    const threadSlot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      { context: { projectId: "proj_1", threadId: "thr_1" } },
    );
    const setSelection = capturedComposerSetSelection;
    if (setSelection === null) throw new Error("setSelection not captured");
    expect(threadSlot.getByTestId("composer-selection").textContent).toBe("{}");

    await expect(
      setSelection({
        projectId: "proj_2",
        environment: { type: "project-default" },
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
      }),
    ).resolves.toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
    });
    expect(threadSlot.composer.selections).toEqual([
      { providerId: "codex", model: "gpt-5", reasoningLevel: "high" },
    ]);
    expect(threadSlot.getByTestId("composer-selection").textContent).toBe(
      JSON.stringify({
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
      }),
    );
    await expect(setSelection({ permissionMode: "full" })).resolves.toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "full",
    });
    expect(
      threadSlot.getByTestId("listed-composer-selection").textContent,
    ).toBe(threadSlot.getByTestId("composer-selection").textContent);
    threadSlot.unmount();

    const newThreadSlot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      { context: { projectId: "proj_1" } },
    );
    await expect(
      capturedComposerSetSelection!({ projectId: "proj_2", model: "gpt-5" }),
    ).resolves.toEqual({ projectId: "proj_2", model: "gpt-5" });
    expect(newThreadSlot.composer.selections).toEqual([
      { projectId: "proj_2", model: "gpt-5" },
    ]);
    expect(newThreadSlot.getByTestId("composer-selection").textContent).toBe(
      JSON.stringify({ projectId: "proj_2", model: "gpt-5" }),
    );
    newThreadSlot.unmount();

    const queuedSlot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      {
        composer: {
          scope: {
            kind: "queued-message",
            threadId: "thr_1",
            queuedMessageId: "qmsg_1",
            projectId: "proj_test",
            environmentId: null,
          },
        },
      },
    );
    expect(queuedSlot.getByTestId("composer-selection").textContent).toBe(
      "null",
    );
    await expect(
      capturedComposerSetSelection!({ model: "gpt-5" }),
    ).rejects.toThrow(/no pickers/);
    expect(queuedSlot.composer.selections).toEqual([]);
    queuedSlot.unmount();
  });

  it("invalidates visual-state setters through both unmount controls", () => {
    for (const control of ["top-level", "lifecycle"] as const) {
      const slot = renderSlot(
        app.composerCustomizations[0]!.actions![0]!,
        {},
        { context: { projectId: "proj_1", threadId: "thr_1" } },
      );
      const setters = capturedComposerVisualSetters;
      if (setters === null)
        throw new Error("composer setters were not captured");

      setters.setTextEffect({ className: "improve-shimmer" });
      setters.setInputLock(true);
      expect(slot.composer.textEffect).toEqual({
        className: "improve-shimmer",
      });
      expect(slot.composer.inputLocked).toBe(true);

      if (control === "top-level") slot.unmount();
      else slot.lifecycle.unmount();
      expect(slot.composer.textEffect).toBeNull();
      expect(slot.composer.inputLocked).toBe(false);

      setters.setTextEffect({ className: "late-effect" });
      setters.setInputLock(true);
      expect(slot.composer.textEffect).toBeNull();
      expect(slot.composer.textEffectCalls).toEqual([
        { className: "improve-shimmer" },
      ]);
      expect(slot.composer.inputLockCalls).toEqual([true]);
    }
  });

  it("invalidates visual-state setters when Testing Library cleans up the root", () => {
    const slot = renderSlot(
      app.composerCustomizations[0]!.actions![0]!,
      {},
      { context: { projectId: "proj_1", threadId: "thr_1" } },
    );
    const setters = capturedComposerVisualSetters;
    if (setters === null) throw new Error("composer setters were not captured");

    setters.setTextEffect({ className: "cleanup-effect" });
    cleanup();

    expect(slot.composer.textEffect).toBeNull();

    setters.setTextEffect({ className: "late-effect" });
    expect(slot.composer.textEffect).toBeNull();
    expect(slot.composer.textEffectCalls).toEqual([
      { className: "cleanup-effect" },
    ]);
  });
});

it("reacts to attachment-only updates and atomic replacement through the public composer hook", () => {
  const attachment = {
    type: "localFile",
    path: "attachments/spec.txt",
    name: "spec.txt",
    sizeBytes: 12,
  } as const;
  function DraftActionsProbe() {
    const composer = useComposer();
    return (
      <>
        <output>
          {composer.text}:{composer.attachmentCount}:{String(composer.isEmpty)}
        </output>
        <button
          onClick={() =>
            composer.replace((current) => ({
              ...current,
              attachments: current.attachments.some(
                (item) => item.path === attachment.path,
              )
                ? current.attachments
                : [...current.attachments, attachment],
            }))
          }
        >
          Attach file
        </button>
        <button
          onClick={() =>
            composer.replace({
              text: "prefill",
              mentions: [],
            })
          }
        >
          Prefill
        </button>
        <button
          onClick={() =>
            composer.replace({
              text: "",
              mentions: [],
              attachments: [],
            })
          }
        >
          Replace all
        </button>
      </>
    );
  }
  const slot = renderSlot({ component: DraftActionsProbe }, {});
  expect(slot.getByRole("status").textContent).toBe(":0:true");
  fireEvent.click(slot.getByRole("button", { name: "Attach file" }));
  expect(slot.getByRole("status").textContent).toBe(":1:false");
  fireEvent.click(slot.getByRole("button", { name: "Attach file" }));
  expect(slot.getByRole("status").textContent).toBe(":1:false");
  fireEvent.click(slot.getByRole("button", { name: "Prefill" }));
  expect(slot.getByRole("status").textContent).toBe("prefill:1:false");
  fireEvent.click(slot.getByRole("button", { name: "Replace all" }));
  expect(slot.getByRole("status").textContent).toBe(":0:true");
});

describe("thread actions menu fake", () => {
  const thread = {
    id: "thr_menu",
    projectId: "proj_menu",
    parentThreadId: null,
    parentNotifications: "auto" as const,
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    isUnread: false,
    isHidden: false,
    status: "idle" as const,
    environment: null,
  };

  it("rejects a trigger that drops the props and ref it receives", async () => {
    const { experimental_ThreadActionsMenu: ThreadActionsMenu } =
      await import("../../app.js");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    function Probe() {
      return (
        <ThreadActionsMenu
          thread={thread}
          trigger={() => <button type="button">Thread actions</button>}
        />
      );
    }
    expect(() => renderSlot({ component: Probe }, {})).toThrow(
      /must spread the props and ref/,
    );
    error.mockRestore();
  });

  it("rejects a trigger that replaces the host's className", async () => {
    const { experimental_ThreadActionsMenu: ThreadActionsMenu } =
      await import("../../app.js");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    function Probe() {
      return (
        <ThreadActionsMenu
          thread={thread}
          trigger={(props) => (
            <button {...props} type="button" className="mine">
              Thread actions
            </button>
          )}
        />
      );
    }
    expect(() => renderSlot({ component: Probe }, {})).toThrow(
      /replaced the host's className/,
    );
    error.mockRestore();
  });

  it("opens from a trigger that spreads its props", async () => {
    const { experimental_ThreadActionsMenu: ThreadActionsMenu } =
      await import("../../app.js");
    const run = vi.fn(async () => {});
    function Probe() {
      return (
        <ThreadActionsMenu
          thread={thread}
          trigger={(props) => (
            <button {...props} type="button">
              Thread actions
            </button>
          )}
        />
      );
    }
    const slot = renderSlot(
      { component: Probe },
      {},
      {
        threadActions: () => [
          {
            key: "bb--core/pin",
            pluginId: "bb--core",
            group: "2_organize",
            action: { label: "Pin", icon: "Pin", run },
          },
        ],
      },
    );
    fireEvent.click(slot.getByRole("button", { name: "Thread actions" }));
    fireEvent.click(slot.getByRole("menuitem", { name: "Pin" }));
    expect(run).toHaveBeenCalledTimes(1);
  });
});

interface LegacySidebarSlots {
  experimental_sidebarHeader(registration: {
    id: string;
    title: string;
    component: () => null;
  }): void;
}

function legacySlots(slots: PluginAppSlots): LegacySidebarSlots {
  return slots as unknown as LegacySidebarSlots;
}

function NavigationProbe({ id }: { id: string }) {
  const { activeItemId, actions, items } = experimental_useSidebarNavigation();
  const split = experimental_useSidebarNavigationSplit(id);
  const item = items.find((candidate) => candidate.id === id);
  if (!item) return null;
  return (
    <button
      type="button"
      aria-current={item.id === activeItemId ? "page" : undefined}
      {...split.splitProps}
      onClick={() => {
        actions.activate(item.id, { target: "split" });
        actions.setVisible(item.id, false);
        actions.setOrder([item.id]);
        actions.openCustomize();
        actions.goHome({ target: "tab" });
      }}
    >
      <SidebarNavigationIcon icon={item.icon} />
      {item.badge ? `${item.label}, ${item.badge.label}` : item.label}
    </button>
  );
}

describe("sidebar navigation test runtime", () => {
  it("reports configured items and records every action", () => {
    const slot = renderSlot(
      { component: NavigationProbe },
      { id: "garden/docs" },
      {
        sidebarNavigation: {
          activeItemId: "garden/docs",
          items: [
            {
              id: "garden/docs",
              label: "Docs",
              icon: { kind: "plugin", pluginId: "garden", icon: "BookOpen" },
              action: {
                kind: "open-plugin-panel",
                pluginId: "garden",
                panelId: "docs",
              },
              isDisabled: false,
              isVisible: true,
              isLoading: false,
              pluginId: "garden",
              shortcut: null,
              badge: { count: 2, label: "2 drafts" },
            },
          ],
        },
      },
    );

    const button = slot.getByRole("button", { name: "Docs, 2 drafts" });
    expect(button.getAttribute("aria-current")).toBe("page");
    expect(
      button
        .querySelector("[data-sidebar-navigation-icon]")
        ?.getAttribute("data-sidebar-navigation-icon"),
    ).toBe("garden/BookOpen");
    fireEvent.pointerDown(button);
    fireEvent.click(button);

    expect(slot.inspection.sidebarNavigationCalls).toEqual([
      { method: "beginSplitDrag", itemId: "garden/docs" },
      { method: "activate", itemId: "garden/docs", target: "split" },
      { method: "setVisible", itemId: "garden/docs", isVisible: false },
      { method: "setOrder", itemIds: ["garden/docs"] },
      { method: "openCustomize" },
      { method: "goHome", target: "tab" },
    ]);
  });

  it("captures sidebar navigation registrations, defaulting to the list placement", async () => {
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        builder.slots.experimental_sidebarNavigation({
          id: "compact",
          title: "Compact navigation",
          description: "Groups the sidebar destinations.",
          component: () => null,
          headerComponent: () => null,
        });
        builder.slots.experimental_sidebarNavigation({
          id: "sections",
          title: "Sections rail",
          placement: "rail",
          component: () => null,
        });
      }),
    );

    expect(captured.experimentalSidebarNavigations).toEqual([
      {
        id: "compact",
        title: "Compact navigation",
        description: "Groups the sidebar destinations.",
        placement: "list",
        component: expect.any(Function),
        headerComponent: expect.any(Function),
      },
      {
        id: "sections",
        title: "Sections rail",
        placement: "rail",
        component: expect.any(Function),
      },
    ]);
  });

  it("joins a legacy experimental_sidebarHeader to the plugin's navigation", async () => {
    const LegacyHeader = () => null;
    const OwnHeader = () => null;
    const captured = await loadPluginApp(
      definePluginApp((builder) => {
        legacySlots(builder.slots).experimental_sidebarHeader({
          id: "icons",
          title: "Header icons",
          component: LegacyHeader,
        });
        builder.slots.experimental_sidebarNavigation({
          id: "compact",
          title: "Compact navigation",
          component: () => null,
        });
        builder.slots.experimental_sidebarNavigation({
          id: "sections",
          title: "Sections",
          component: () => null,
          headerComponent: OwnHeader,
        });
      }),
    );

    expect(
      captured.experimentalSidebarNavigations.map((navigation) => [
        navigation.id,
        navigation.headerComponent,
      ]),
    ).toEqual([
      ["compact", LegacyHeader],
      ["sections", OwnHeader],
    ]);
  });

  it("warns when a legacy experimental_sidebarHeader has no list navigation to join", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const captured = await loadPluginApp(
        definePluginApp((builder) => {
          legacySlots(builder.slots).experimental_sidebarHeader({
            id: "icons",
            title: "Header icons",
            component: () => null,
          });
        }),
      );
      expect(captured.experimentalSidebarNavigations).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("slots.experimental_sidebarHeader: ignored"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("rejects an unknown placement, a non-component header, and duplicate ids", async () => {
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_sidebarNavigation({
            id: "compact",
            title: "Compact",
            placement: "top" as "list",
            component: () => null,
          });
        }),
      ),
    ).rejects.toThrow(
      'slots.experimental_sidebarNavigation: "placement" must be "rail" or "list"',
    );
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          builder.slots.experimental_sidebarNavigation({
            id: "sections",
            title: "Sections",
            component: () => null,
            headerComponent: "header" as unknown as () => null,
          });
        }),
      ),
    ).rejects.toThrow(
      'slots.experimental_sidebarNavigation: "headerComponent" must be a React component function',
    );
    await expect(
      loadPluginApp(
        definePluginApp((builder) => {
          legacySlots(builder.slots).experimental_sidebarHeader({
            id: "icons",
            title: "One",
            component: () => null,
          });
          legacySlots(builder.slots).experimental_sidebarHeader({
            id: "icons",
            title: "Two",
            component: () => null,
          });
        }),
      ),
    ).rejects.toThrow('slots.experimental_sidebarHeader: duplicate id "icons"');
  });
});

describe("native shell", () => {
  function NativeShellProbe() {
    const insets = experimental_useNativeShellSafeArea();
    const [outcome, setOutcome] = useState<string | null>(null);
    return (
      <div>
        <output aria-label="insets">
          {insets === null
            ? "none"
            : `${insets.top} ${insets.right} ${insets.bottom} ${insets.left}`}
        </output>
        <output aria-label="outcome">{outcome ?? ""}</output>
        <button
          onClick={() => {
            const shell = experimental_getNativeShell();
            shell?.haptic("impact-medium");
            void shell
              ?.share({ title: "T", url: "https://example.com" })
              .then(setOutcome);
          }}
        >
          Share
        </button>
      </div>
    );
  }

  it("reports no shell without the render option", () => {
    const slot = renderSlot({ component: NativeShellProbe }, {});
    expect(slot.getByLabelText("insets").textContent).toBe("none");
    expect(experimental_getNativeShell()).toBeNull();
  });

  it("records haptics and shares and fires safe-area changes", async () => {
    const slot = renderSlot(
      { component: NativeShellProbe },
      {},
      {
        experimental_nativeShell: {
          platform: "android",
          safeArea: { top: 24, right: 0, bottom: 16, left: 0 },
          share: async () => "dismissed",
        },
      },
    );
    expect(experimental_getNativeShell()?.platform).toBe("android");
    expect(slot.getByLabelText("insets").textContent).toBe("24 0 16 0");
    fireEvent.click(slot.getByRole("button", { name: "Share" }));
    await slot.findByText("dismissed");
    expect(slot.inspection.experimental_nativeShellHaptics).toEqual([
      "impact-medium",
    ]);
    expect(slot.inspection.experimental_nativeShellShares).toEqual([
      { title: "T", url: "https://example.com" },
    ]);
    await slot.behavior.experimental_setNativeShellSafeArea({
      top: 0,
      right: 24,
      bottom: 16,
      left: 44,
    });
    expect(slot.getByLabelText("insets").textContent).toBe("0 24 16 44");
  });

  it("clears the shell when the slot unmounts", () => {
    const slot = renderSlot(
      { component: NativeShellProbe },
      {},
      { experimental_nativeShell: { platform: "android" } },
    );
    expect(experimental_getNativeShell()?.platform).toBe("android");
    slot.lifecycle.unmount();
    expect(experimental_getNativeShell()).toBeNull();
  });

  it("keeps the shell through React strict mode's remount", () => {
    configure({ reactStrictMode: true });
    try {
      const slot = renderSlot(
        { component: NativeShellProbe },
        {},
        {
          experimental_nativeShell: {
            safeArea: { top: 0, right: 0, bottom: 7, left: 0 },
          },
        },
      );
      expect(slot.getByLabelText("insets").textContent).toBe("0 0 7 0");
      expect(experimental_getNativeShell()).not.toBeNull();
    } finally {
      configure({ reactStrictMode: false });
    }
  });

  it("resolves failed, never rejects, for payloads the bridge refuses", async () => {
    const slot = renderSlot(
      { component: NativeShellProbe },
      {},
      { experimental_nativeShell: {} },
    );
    const shell = experimental_getNativeShell();
    await expect(shell?.share(null as never)).resolves.toBe("failed");
    await expect(shell?.share({ title: 5, text: "hi" } as never)).resolves.toBe(
      "failed",
    );
    expect(slot.inspection.experimental_nativeShellShares).toEqual([]);
  });

  it("reports no safe area without the capability", () => {
    const slot = renderSlot(
      { component: NativeShellProbe },
      {},
      { experimental_nativeShell: { capabilities: ["haptic", "share"] } },
    );
    expect(slot.getByLabelText("insets").textContent).toBe("none");
  });

  it("releases the shell when content scripts are disposed", async () => {
    const captured = await loadPluginApp(definePluginApp(() => {}));
    const mounted = await mountPluginContentScripts(captured, {
      pluginId: "demo",
      experimental_nativeShell: { platform: "android" },
    });
    expect(experimental_getNativeShell()?.platform).toBe("android");
    await mounted.lifecycle.dispose();
    expect(experimental_getNativeShell()).toBeNull();
  });

  it("no-ops on a shell without haptic or share", async () => {
    const slot = renderSlot(
      { component: NativeShellProbe },
      {},
      { experimental_nativeShell: { capabilities: ["safe-area"] } },
    );
    fireEvent.click(slot.getByRole("button", { name: "Share" }));
    await slot.findByText("unavailable");
    expect(slot.inspection.experimental_nativeShellHaptics).toEqual([]);
    expect(slot.inspection.experimental_nativeShellShares).toEqual([]);
    await expect(
      experimental_getNativeShell()?.share({ title: "no text or url" }),
    ).resolves.toBe("unavailable");
  });
});
