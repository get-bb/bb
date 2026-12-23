// @vitest-environment jsdom

import { makeThreadWithRuntime } from "@bb/test-helpers/domain-fixtures";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PluginComposerHostScopeProvider } from "@/components/plugin/plugin-composer-host";
import { useComposer } from "@/lib/plugin-sdk-hooks";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { registerComposerPlugin } from "@/test/fixtures/composer-plugin";
import { ComposerTestProviders } from "@/test/fixtures/composer-test-providers";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

import { ThreadDetailPromptArea } from "./ThreadDetailPromptArea";

const mocks = await vi.hoisted(async () => {
  const { promptAreaMocks } =
    await import("@/test/thread-detail-prompt-area-harness");
  vi.doUnmock("@/components/promptbox/FollowUpPromptBox");
  vi.doMock("@/components/promptbox/ExecutionControls", () => ({
    ExecutionControls: () => null,
  }));
  vi.doMock("@/hooks/queries/thread-queries", () => ({
    useThread: () => ({ data: undefined }),
    orderPendingInteractions: () => [],
  }));
  return promptAreaMocks;
});

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  window.localStorage.clear();
  vi.clearAllMocks();
});

it.each([
  ["idle", true, false, "queue-if-active"],
  ["active", true, false, "steer-if-active"],
  ["active", false, true, "steer-if-active"],
  ["active", false, false, "queue-if-active"],
] as const)(
  "submits a new plugin draft in one click (%s, steer on Enter: %s, explicit steer: %s)",
  async (status, steerOnEnter, explicitSteer, mode) => {
    const thread = makeThreadWithRuntime({
      id: `thr_submit_${status}_${steerOnEnter}_${explicitSteer}`,
      projectId: "proj_submit",
      environmentId: null,
      status,
      runtime: { displayStatus: status, failure: null },
    });
    const text = "Inspect the latest changes";
    const send = mocks.sendMessageMutateAsync.mockResolvedValue(undefined);
    let result: Promise<void> | undefined;
    function DraftAction() {
      const composer = useComposer();
      return (
        <button
          type="button"
          onClick={() => {
            composer.replace({ text, mentions: [] });
            result = composer.submit(
              explicitSteer
                ? { experimental_mode: "steer-if-active" }
                : undefined,
            );
          }}
        >
          Review changes
        </button>
      );
    }
    await registerComposerPlugin();
    setPluginSlotRegistrations(
      "review",
      makePluginRegistrationSet({
        composerCustomizations: [
          { id: "review", actions: [{ id: "draft", component: DraftAction }] },
        ],
      }),
    );
    render(
      <PluginComposerHostScopeProvider>
        <ThreadDetailPromptArea
          activeBackgroundCommands={[]}
          activePromptMode={null}
          activeWorkflows={[]}
          childThreadsSection={null}
          composerFocusRequestKey={0}
          composerId="thread-detail-follow-up-composer"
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
          projectId={thread.projectId}
          contextEnvironmentId={null}
          resolveMentionLink={() => null}
          sendMessage={{ isPending: false, mutateAsync: send }}
          steerActiveThreadOnEnter={steerOnEnter}
          thread={thread}
        />
      </PluginComposerHostScopeProvider>,
      { wrapper: ComposerTestProviders },
    );
    const action = await screen.findByRole("button", {
      name: "Review changes",
    });
    await act(async () => {
      fireEvent.click(action);
      await expect(result).resolves.toBeUndefined();
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      mode,
      input: [{ type: "text", text, mentions: [] }],
    });
  },
);
