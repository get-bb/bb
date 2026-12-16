// @vitest-environment jsdom

import { definePlugin } from "@get-bb/plugin/app";
import {
  InteractionView,
  type FormProps,
} from "@get-bb/plugin/interaction-view";
import { builtinViews, appCoreNames } from "@/lib/builtin-views";
import { ServiceApps } from "./ServiceApps";
import { resolve } from "node:path";
import { useEffect, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginPendingInteraction } from "@bb/domain";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk";
import { experimental_useQuestionFormHost } from "@get-bb/plugin-sdk/app";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import {
  collectPluginAppRegistrations,
  isPluginAppDefinition,
} from "@/lib/plugin-app-definition";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { resetPluginLogoStoreForTest } from "@/lib/plugin-logos";
import { resetAllCrashedPluginSlotsForTest } from "./PluginSlotMount";
import { PluginPendingInteractionComposer } from "./PluginPendingInteractionComposer";
import { InlinePendingInteractionContext } from "@/components/thread/pending-interactions/PendingInteractionShell";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { sdk } from "@/lib/sdk";

vi.mock(
  "@/hooks/queries/system-queries",
  () => import("@/test/question-shortcuts-system-queries-mock"),
);
vi.mock("@/lib/bb-desktop", () => ({ getBbDesktopInfo: () => null }));
const pane = vi.hoisted(() => ({ isFocused: true }));
vi.mock("@/views/thread-detail/PaneContext", () => ({
  useOptionalPaneContext: () => pane,
}));

const PI_APP_MODULE = resolve(
  __dirname,
  "../../../../../plugins/provider-pi/app.tsx",
);

async function loadPiPendingInteractions(): Promise<
  NonNullable<PluginRegistrationSet["pendingInteractions"]>
> {
  installPluginRuntime();
  const module: { default?: unknown } = await import(
    /* @vite-ignore */ PI_APP_MODULE
  );
  if (!isPluginAppDefinition(module.default)) {
    throw new Error("provider-pi's app.tsx exports no plugin app definition");
  }
  return collectPluginAppRegistrations(module.default).pendingInteractions;
}

function renderComposer(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AppCommandProvider>{ui}</AppCommandProvider>
    </QueryClientProvider>,
  );
}

function registrations(
  pendingInteractions: NonNullable<
    PluginRegistrationSet["pendingInteractions"]
  >,
): PluginRegistrationSet {
  return makePluginRegistrationSet({
    pendingInteractions,
  });
}

const interaction: PluginPendingInteraction = {
  id: "pint_23456789ab",
  threadId: "thr_test",
  turnId: null,
  origin: { kind: "plugin", pluginId: "secrets", rendererId: "secret-request" },
  status: "pending",
  payload: {
    kind: "plugin",
    title: "Add secrets",
    data: { fields: ["API_KEY"] },
  },
  resolution: null,
  statusReason: null,
  createdAt: 1,
  expiresAt: 2,
  resolvedAt: null,
};

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  resetPluginFrontendBootStateForTest();
  resetPluginLogoStoreForTest();
  vi.restoreAllMocks();
});

const secretsRequest = {
  pluginId: "secrets",
  rendererId: "secret-request",
  title: interaction.payload.title,
  data: interaction.payload.data,
};

describe("PluginPendingInteractionComposer", () => {
  it.each(["plugin", "provider"] as const)(
    "routes service forms through the %s composer without duplicate decisions",
    async (origin) => {
      const apps = new ServiceApps(appCoreNames, vi.fn());
      const views = builtinViews(() => {});
      const pluginId = "labels";
      const action = vi.fn(() => false);
      function Label({
        interaction,
        density,
        promptShownAbove,
        submit,
        cancel,
        onAction,
      }: FormProps) {
        useEffect(() => onAction(action), [onAction, submit]);
        return (
          <>
            <p>
              {[density, promptShownAbove ?? "none", interaction.title].join(
                ":",
              )}
            </p>
            <button
              type="button"
              onClick={() => void submit({ label: "Issue" }).catch(() => {})}
            >
              Apply label
            </button>
            <button type="button" onClick={() => void cancel()}>
              Dismiss
            </button>
          </>
        );
      }
      const form = definePlugin({
        inject: [InteractionView],
        apply(ctx) {
          ctx.interactionsView.form.add({ id: "pick", component: Label });
        },
      });
      try {
        await apps.graph.install(
          views.source,
          apps.source(pluginId, form.services, async () => form),
        );
        const registered = views.collect(pluginId)?.registrations;
        if (!registered) throw Error("Missing form");
        setPluginSlotRegistrations(pluginId, registered);
        const stop = vi
          .spyOn(sdk.threads, "stop")
          .mockResolvedValue(undefined as never);
        const cancel = vi
          .spyOn(sdk.threads.interactions, "cancel")
          .mockResolvedValue(undefined as never);
        const respond = vi
          .spyOn(sdk.threads.interactions, "respond")
          .mockRejectedValueOnce(Error("offline"))
          .mockResolvedValue(undefined as never);
        const composer = (
          <PluginPendingInteractionComposer
            collapsedByDefault={false}
            interaction={interaction}
            request={{
              pluginId,
              rendererId: "pick",
              title: "Select",
              data: { labels: ["Issue"] },
            }}
            origin={origin}
          />
        );
        const renderForm = () =>
          renderComposer(
            origin === "provider" ? (
              <InlinePendingInteractionContext.Provider
                value={{ promptShownAbove: "Choose" }}
              >
                {composer}
              </InlinePendingInteractionContext.Provider>
            ) : (
              composer
            ),
          );
        const root = renderForm();
        expect(
          screen.getByText(
            origin === "provider"
              ? "compact:Choose:Select"
              : "default:none:Select",
          ),
        ).toBeDefined();
        const send = () => screen.getByRole("button", { name: "Apply label" });
        fireEvent.click(send());
        expect(await screen.findByText("offline")).toBeDefined();
        expect(send().matches(":disabled")).toBe(false);
        fireEvent.click(send());
        await act(async () => {});
        expect(send().matches(":disabled")).toBe(true);
        const target = {
          threadId: interaction.threadId,
          interactionId: interaction.id,
        };
        const answer = { ...target, value: { label: "Issue" } };
        expect(respond.mock.calls).toEqual([[answer], [answer]]);
        root.unmount();
        renderForm();
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        await act(async () => {});
        expect(cancel.mock.calls).toEqual(
          origin === "plugin" ? [[target]] : [],
        );
        expect(stop.mock.calls).toEqual(
          origin === "provider" ? [[{ threadId: interaction.threadId }]] : [],
        );
        expect(
          screen.getByRole("button", { name: "Dismiss" }).matches(":disabled"),
        ).toBe(true);
      } finally {
        cleanup();
        await apps.graph.stop();
      }
    },
  );

  it("preserves drafts and pauses keyboard listeners while collapsed", () => {
    const onShortcut = vi.fn();
    function QuestionRenderer() {
      const [answer, setAnswer] = useState("");
      useEffect(() => {
        window.addEventListener("keydown", onShortcut);
        return () => window.removeEventListener("keydown", onShortcut);
      }, []);
      return (
        <input
          aria-label="Answer"
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
        />
      );
    }
    setPluginSlotRegistrations(
      "secrets",
      registrations([{ id: "secret-request", component: QuestionRenderer }]),
    );
    renderComposer(
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={interaction}
        request={{
          pluginId: "secrets",
          rendererId: "secret-request",
          title: interaction.payload.title,
          data: interaction.payload.data,
        }}
        origin="plugin"
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Answer" }), {
      target: { value: "Keep my draft" },
    });
    fireEvent.keyDown(window, { key: "1" });
    expect(onShortcut).toHaveBeenCalledTimes(1);
    const toggle = screen.getByRole("button", { name: "Hide details" });
    toggle.focus();
    fireEvent.click(toggle);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show details" }),
    );
    fireEvent.keyDown(window, { key: "2" });
    expect(onShortcut).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByRole("textbox").getAttribute("value")).toBe(
      "Keep my draft",
    );
    fireEvent.keyDown(window, { key: "3" });
    expect(onShortcut).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show details" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByRole("textbox").getAttribute("value")).toBe(
      "Keep my draft",
    );
  });

  it("opens a new interaction with a fresh form after the previous one was collapsed", () => {
    function Renderer() {
      const [answer, setAnswer] = useState("");
      return (
        <input
          aria-label="Answer"
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
        />
      );
    }
    setPluginSlotRegistrations(
      "secrets",
      registrations([{ id: "secret-request", component: Renderer }]),
    );
    const client = new QueryClient();
    const composer = (id: string) => (
      <QueryClientProvider client={client}>
        <PluginPendingInteractionComposer
          collapsedByDefault={false}
          interaction={{ ...interaction, id }}
          request={{
            pluginId: "secrets",
            rendererId: "secret-request",
            title: interaction.payload.title,
            data: interaction.payload.data,
          }}
          origin="plugin"
        />
      </QueryClientProvider>
    );
    const view = render(composer(interaction.id));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Previous answer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Hide details" }));
    view.rerender(composer("pint_new"));
    expect(screen.getByRole("textbox").getAttribute("value")).toBe("");
    expect(
      screen
        .getByRole("button", { name: "Hide details" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("submits a numbered pi selection through the shared question form", async () => {
    setPluginSlotRegistrations(
      "provider-pi",
      registrations(await loadPiPendingInteractions()),
    );
    const data = {
      requestId: "ui-1",
      method: "select" as const,
      options: ["Allow once", "Deny"],
    };
    const respond = vi
      .spyOn(sdk.threads.interactions, "respond")
      .mockRejectedValue(new Error("test response"));
    renderComposer(
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={{
          id: "pint_provider",
          threadId: "thr_test",
          createdAt: 1,
          expiresAt: 2,
        }}
        request={{
          pluginId: "provider-pi",
          rendererId: "extension-ui",
          title: "Allow access?",
          data,
        }}
        origin="provider"
      />,
    );

    expect(screen.getByText("1", { selector: "kbd" })).toBeDefined();
    expect(screen.getByText("2", { selector: "kbd" })).toBeDefined();
    fireEvent.keyDown(window, { key: "2" });
    expect(
      screen.getByRole("button", { name: "Deny" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Submit answer" }));
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith({
        interactionId: "pint_provider",
        threadId: "thr_test",
        value: "Deny",
      }),
    );
  });

  it.each([
    ["submit", "respond"],
    ["cancel", "cancel"],
  ] as const)(
    "keeps the plugin form disabled after a successful %s and re-enables it after a failure",
    async (action, sdkMethod) => {
      function Renderer({ submit, cancel }: PluginPendingInteractionProps) {
        return (
          <button
            type="button"
            onClick={() =>
              void (action === "submit" ? submit("value") : cancel()).catch(
                () => {},
              )
            }
          >
            Send
          </button>
        );
      }
      setPluginSlotRegistrations(
        "secrets",
        registrations([{ id: "secret-request", component: Renderer }]),
      );
      const call = vi
        .spyOn(sdk.threads.interactions, sdkMethod)
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(undefined as never);
      renderComposer(
        <PluginPendingInteractionComposer
          collapsedByDefault={false}
          interaction={interaction}
          request={secretsRequest}
          origin="plugin"
        />,
      );
      const send = () =>
        screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;

      fireEvent.click(send());
      await vi.waitFor(() => expect(screen.getByText("offline")).toBeDefined());
      expect(send().matches(":disabled")).toBe(false);

      fireEvent.click(send());
      await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(2));
      await act(async () => {});
      expect(send().matches(":disabled")).toBe(true);
    },
  );

  it.each([
    { origin: "plugin", inline: false, expected: "cancel request" },
    { origin: "provider", inline: false, expected: "stop turn" },
    { origin: "plugin", inline: true, expected: "cancel request" },
    { origin: "provider", inline: true, expected: "stop turn" },
  ] as const)(
    "cancel from a $origin request (inline: $inline) does what core's Cancel does: $expected",
    async ({ origin, inline, expected }) => {
      installPluginRuntime();
      function Renderer({ cancel }: PluginPendingInteractionProps) {
        const host = experimental_useQuestionFormHost();
        return (
          <div>
            <p>
              {host.density} {host.promptShownAbove ?? "none"}
            </p>
            <button type="button" onClick={() => void cancel()}>
              Dismiss
            </button>
          </div>
        );
      }
      setPluginSlotRegistrations(
        "secrets",
        registrations([{ id: "secret-request", component: Renderer }]),
      );
      const stop = vi
        .spyOn(sdk.threads, "stop")
        .mockResolvedValue(undefined as never);
      const cancelRequest = vi
        .spyOn(sdk.threads.interactions, "cancel")
        .mockResolvedValue(undefined as never);
      const composer = (
        <PluginPendingInteractionComposer
          collapsedByDefault={false}
          interaction={interaction}
          request={secretsRequest}
          origin={origin}
        />
      );
      renderComposer(
        inline ? (
          <InlinePendingInteractionContext.Provider
            value={{ promptShownAbove: "Pick a release name" }}
          >
            {composer}
          </InlinePendingInteractionContext.Provider>
        ) : (
          composer
        ),
      );
      expect(
        screen.getByText(
          inline ? "compact Pick a release name" : "default none",
        ),
      ).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await act(async () => {});

      expect({
        stopped: stop.mock.calls,
        cancelled: cancelRequest.mock.calls,
      }).toEqual({
        stopped: expected === "stop turn" ? [[{ threadId: "thr_test" }]] : [],
        cancelled:
          expected === "cancel request"
            ? [[{ interactionId: "pint_23456789ab", threadId: "thr_test" }]]
            : [],
      });
    },
  );

  it("mounts only the renderer registered by the interaction's plugin", () => {
    function WrongRenderer() {
      return <div>wrong plugin renderer</div>;
    }
    function MatchingRenderer({
      interaction: view,
    }: PluginPendingInteractionProps) {
      return <div>form {view.title}</div>;
    }
    setPluginSlotRegistrations(
      "wrong-plugin",
      registrations([{ id: "secret-request", component: WrongRenderer }]),
    );
    setPluginSlotRegistrations(
      "secrets",
      registrations([{ id: "secret-request", component: MatchingRenderer }]),
    );

    renderComposer(
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={interaction}
        request={{
          pluginId: "secrets",
          rendererId: "secret-request",
          title: interaction.payload.title,
          data: interaction.payload.data,
        }}
        origin="plugin"
      />,
    );

    expect(screen.getByText("form Add secrets")).toBeDefined();
    expect(screen.queryByText("wrong plugin renderer")).toBeNull();
  });

  it("resolves the form through the slot store once the renderer registers", () => {
    markPluginFrontendsSettled();
    function Renderer({ interaction: view }: PluginPendingInteractionProps) {
      return <div>form {view.title}</div>;
    }
    const request = {
      pluginId: "secrets",
      rendererId: "secret-request",
      title: interaction.payload.title,
      data: interaction.payload.data,
    };
    const { rerender } = renderComposer(
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={interaction}
        request={request}
        origin="provider"
      />,
    );
    expect(screen.getByText(/form is unavailable/i)).toBeDefined();

    setPluginSlotRegistrations(
      "secrets",
      registrations([{ id: "secret-request", component: Renderer }]),
    );
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <PluginPendingInteractionComposer
          collapsedByDefault={false}
          interaction={interaction}
          request={request}
          origin="provider"
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("form Add secrets")).toBeDefined();
  });

  it("waits instead of calling the form unavailable while plugin frontends boot", () => {
    function Renderer({ interaction: view }: PluginPendingInteractionProps) {
      return <div>form {view.title}</div>;
    }
    const request = {
      pluginId: "secrets",
      rendererId: "secret-request",
      title: interaction.payload.title,
      data: interaction.payload.data,
    };
    const composer = (
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={interaction}
        request={request}
        origin="plugin"
      />
    );
    const { rerender } = renderComposer(composer);

    expect(screen.queryByText(/form is unavailable/i)).toBeNull();
    expect(screen.getByTestId("plugin-interaction-loading")).toBeDefined();

    setPluginSlotRegistrations(
      "secrets",
      registrations([{ id: "secret-request", component: Renderer }]),
    );
    markPluginFrontendsSettled();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        {composer}
      </QueryClientProvider>,
    );

    expect(screen.getByText("form Add secrets")).toBeDefined();
    expect(screen.queryByTestId("plugin-interaction-loading")).toBeNull();
    expect(screen.queryByText(/form is unavailable/i)).toBeNull();
  });

  it("calls the form unavailable once plugin frontends settle without it", () => {
    const request = {
      pluginId: "secrets",
      rendererId: "secret-request",
      title: interaction.payload.title,
      data: interaction.payload.data,
    };
    const composer = (
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={interaction}
        request={request}
        origin="plugin"
      />
    );
    const { rerender } = renderComposer(composer);
    expect(screen.getByTestId("plugin-interaction-loading")).toBeDefined();

    markPluginFrontendsSettled();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        {composer}
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId("plugin-interaction-loading")).toBeNull();
    expect(screen.getByText(/form is unavailable/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
  });

  it("keeps cancel available when the renderer crashes", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    function Crashed(): never {
      throw new Error("boom");
    }
    setPluginSlotRegistrations(
      "secrets",
      registrations([{ id: "secret-request", component: Crashed }]),
    );
    renderComposer(
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={interaction}
        request={{
          pluginId: "secrets",
          rendererId: "secret-request",
          title: interaction.payload.title,
          data: interaction.payload.data,
        }}
        origin="plugin"
      />,
    );
    expect(screen.getByText(/form crashed/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
  });
});
