// @vitest-environment jsdom
import "@/test/thread-detail-prompt-area-harness";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResolvedThreadExecutionOptions } from "@bb/domain";
import type { SystemExecutionOptionsResponse } from "@bb/server-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import {
  makeProviderInfo,
  makeThreadWithRuntime,
} from "@bb/test-helpers/domain-fixtures";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { sdk } from "@bb/app-kit/sdk";
import type { ExecutionControlsProps } from "@/components/promptbox/ExecutionControls";

vi.doUnmock("@/hooks/useThreadCreationOptions");
vi.doUnmock("@/hooks/queries/thread-default-execution-options-query");
vi.doMock("@/components/promptbox/FollowUpPromptBox", async () => {
  const { ExecutionControls } =
    await import("@/components/promptbox/ExecutionControls");
  return {
    FollowUpPromptBox: ({
      execution,
    }: {
      execution: ExecutionControlsProps;
    }) => <ExecutionControls {...execution} />,
  };
});
const { ThreadDetailPromptArea } = await import("./ThreadDetailPromptArea");

const providerId = "claude-code";
const catalog: SystemExecutionOptionsResponse = {
  providers: [makeProviderInfo({ id: providerId, displayName: "Claude Code" })],
  models: ["Opus", "Sonnet"].map((name) => ({
    id: name,
    model: "claude-" + name.toLowerCase() + "-5",
    displayName: name + " 5",
    description: "",
    reasoningDiscovery: "known",
    supportedReasoningEfforts: [
      { reasoningEffort: "medium", description: "" },
      { reasoningEffort: "high", description: "" },
    ],
    defaultReasoningEffort: "medium",
    isDefault: name === "Opus",
  })),
  selectedOnlyModels: [],
  permissionCeiling: "full",
  modelLoadError: null,
};
const selection: ResolvedThreadExecutionOptions = {
  model: "claude-sonnet-5",
  reasoningLevel: "high",
  permissionMode: "full",
  serviceTier: "default",
  source: "client/turn/start",
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

it.each(["catalog", "thread"])(
  "keeps a cold composer neutral when %s data arrives first",
  async (first) => {
    const models = createDeferredPromise<SystemExecutionOptionsResponse>();
    const defaults = createDeferredPromise<ResolvedThreadExecutionOptions>();
    vi.spyOn(sdk.system, "executionOptions").mockReturnValue(models.promise);
    vi.spyOn(sdk.threads, "defaultExecutionOptions").mockReturnValue(
      defaults.promise,
    );
    const { wrapper, queryClient } = createQueryClientTestHarness();
    const prompt = () => (
      <ThreadDetailPromptArea
        activeBackgroundCommands={[]}
        activePromptMode={null}
        activeWorkflows={[]}
        childThreadsSection={null}
        composerFocusRequestKey={0}
        composerId="startup"
        isPrimaryComposer
        permissionPolicy="editable"
        canRestoreEnvironment={false}
        environmentGoneStatus={null}
        providerCommands={null}
        sessionOptions={null}
        modelFallback={null}
        failedTurnNotice={null}
        pendingInteractions={[]}
        queuedMessageCount={0}
        pendingTodos={null}
        projectId="proj_1"
        contextEnvironmentId={null}
        resolveMentionLink={() => null}
        sendMessage={{ isPending: false, mutateAsync: vi.fn() }}
        steerActiveThreadOnEnter={false}
        thread={makeThreadWithRuntime({
          id: "thr_cold",
          projectId: "proj_1",
          providerId,
          environmentId: null,
        })}
      />
    );
    const view = render(prompt(), { wrapper });
    const button = () =>
      screen.getByRole("button", { name: /Provider, model/ });
    expect(button().textContent).toBe("Loading models");
    if (first === "catalog") models.resolve(catalog);
    else defaults.resolve(selection);
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .some(
            (q) => q.state.data === (first === "catalog" ? catalog : selection),
          ),
      ).toBe(true),
    );
    view.rerender(prompt());
    expect(button().textContent).toBe("Loading models");
    if (first === "catalog") defaults.resolve(selection);
    else models.resolve(catalog);
    await waitFor(() => expect(button().textContent).toContain("Sonnet 5"));
    expect(button().textContent).toContain("High");
  },
);
