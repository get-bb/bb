// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import type { NewThreadRequest } from "@get-bb/plugin-sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeProjectWithThreadsResponse } from "@/test/fixtures/projects";
import { NewThreadComposer } from "./NewThreadComposer";
import type { NewThreadPromptBoxProps } from "./NewThreadPromptBox";

const promptBox = vi.hoisted(() =>
  vi.fn((_props: NewThreadPromptBoxProps) => null),
);
vi.mock("./mentions/initial-prompt-draft", () => ({
  useInitialPromptDraft: () => null,
}));
vi.mock("./NewThreadPromptBox", () => ({ NewThreadPromptBox: promptBox }));
vi.mock("@/components/onboarding/onboarding-telemetry", () => ({
  recordTelemetryEvent: vi.fn(),
}));
vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    isSuccess: true,
    data: {
      projects: [
        makeProjectWithThreadsResponse({
          id: "project",
          sources: [],
          threads: [],
          defaultExecutionOptions: {
            providerId: "devin",
            model: "host-model",
            serviceTier: "default",
            permissionMode: "auto",
            reasoningLevel: "medium",
          },
        }),
      ],
    },
  }),
}));
vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({ data: [] }),
  selectHosts: () => [],
  selectPrimaryHost: () => null,
}));
vi.mock("@/hooks/queries/environment-provider-queries", () => ({
  useSystemEnvironmentProviders: () => ({ providers: [] }),
}));
vi.mock("@/hooks/queries/machine-provider-queries", () => ({
  useSystemMachineProviders: () => ({ providers: [] }),
}));
vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironment: () => ({ isPending: true }),
}));
vi.mock("@/hooks/queries/plugin-shell-summary-queries", () => ({
  usePluginShellSummary: () => ({ data: [] }),
}));
vi.mock("@/hooks/queries/project-queries", () => ({
  stripProjectThreads: (project: unknown) => project,
  useProjectPromptHistory: () => ({ data: [] }),
}));
vi.mock("@/hooks/queries/thread-queries", () => ({
  useThreads: () => ({ data: [] }),
}));
vi.mock("@/hooks/usePromptMentions", () => ({
  usePromptMentionTriggers: () => [],
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({ data: undefined }),
  useKnownProviderModelCatalogScope: () => undefined,
  useSystemProviderStates: () => ({ isPending: false }),
  useSystemExecutionOptions: ({ providerId }: { providerId: string }) => {
    const model = providerId === "devin-cloud" ? "cloud-model" : "host-model";
    return {
      isLoading: false,
      isError: false,
      isPlaceholderData: false,
      data: {
        providers: [
          makeProviderInfo({ id: "devin", displayName: "Devin" }),
          makeProviderInfo({
            id: "devin-cloud",
            displayName: "Devin",
            placement: "server",
            pickerParentId: "devin",
          }),
        ],
        models: [
          {
            id: model,
            model,
            displayName: model,
            supportedReasoningEfforts: [],
            isDefault: true,
          },
        ],
        selectedOnlyModels: [],
        modelLoadError: null,
      },
    };
  },
}));

function current() {
  const props = promptBox.mock.calls.at(-1)?.[0];
  if (!props) throw new Error("Missing composer");
  return props;
}

afterEach(() => {
  cleanup();
  promptBox.mockClear();
  localStorage.clear();
  sessionStorage.clear();
});

it.each(["new-thread", "component-local"] as const)(
  "returns the actual variant, ignores a pending checkout, and only resets after a successful %s send",
  async (scope) => {
    const onSubmit = vi
      .fn<(request: NewThreadRequest) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <NewThreadComposer
          projectId="project"
          onProjectChange={vi.fn()}
          draftStorage={{ kind: "plugin-new-thread", key: scope }}
          selectionScope={scope}
          seed={
            scope === "component-local"
              ? { environment: { type: "reuse", environmentId: "pending" } }
              : undefined
          }
          onSubmit={onSubmit}
        >
          {({ renderPromptBox }) =>
            renderPromptBox({ mentionMenuPlacement: "top" })
          }
        </NewThreadComposer>
      </MemoryRouter>,
      { wrapper: createQueryClientTestHarness().wrapper },
    );
    const host = current().pluginComposerHost;
    if (!host?.setSelection) throw new Error("Missing composer selection API");
    expect(host.getSelection?.()?.providerId).toBe("devin");
    const selected = vi.fn();
    void host.setSelection({ providerId: "devin-cloud" }).then(selected);
    await waitFor(() =>
      expect(selected).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "devin-cloud",
          model: "cloud-model",
          environment: { type: "project-default" },
        }),
      ),
    );
    if (scope === "new-thread") {
      const toggled = vi.fn();
      void host.setSelection({ providerId: "devin" }).then(toggled);
      await waitFor(() =>
        expect(toggled).toHaveBeenCalledWith(
          expect.objectContaining({ providerId: "devin", model: "host-model" }),
        ),
      );
      void host.setSelection({ providerId: "devin-cloud" }).then(toggled);
      await waitFor(() =>
        expect(toggled).toHaveBeenLastCalledWith(
          expect.objectContaining({ providerId: "devin-cloud" }),
        ),
      );
    }
    expect(current().modeConfig.environment.hidden).toBe(true);
    expect(current().execution.provider.options?.map((p) => p.value)).toEqual([
      "devin-cloud",
    ]);
    act(() =>
      current().draft.setDraft({
        text: "hello",
        attachments: [],
        mentions: [],
      }),
    );
    expect(current().disabled).toBe(false);
    await act(async () => {
      await expect(current().onSubmit()).rejects.toThrow("Disconnected");
    });
    expect(current().draft.getCurrent().text).toBe("hello");
    expect(current().pluginComposerHost?.getSelection?.()?.providerId).toBe(
      "devin-cloud",
    );
    await act(async () => current().onSubmit());
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        providerId: "devin-cloud",
        model: "cloud-model",
        environment: { type: "project-default" },
      }),
    );
    expect(current().pluginComposerHost?.getSelection?.()?.providerId).toBe(
      "devin",
    );
    expect(current().modeConfig.environment.hidden).toBe(false);
    expect(current().draft.getCurrent().text).toBe("");
  },
);
