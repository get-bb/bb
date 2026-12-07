// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PendingInteraction } from "@bb/domain";
import { settleLazyModules } from "@/test/lazy-modules";
import {
  LazyThreadPendingInteractionBanners,
  usePreloadPendingInteractionBanners,
} from "./LazyThreadPendingInteractionBanners";

const banners = vi.hoisted(() => ({ imports: 0 }));

vi.mock("./ThreadPendingInteractionBanner", () => {
  banners.imports += 1;
  return {
    ThreadPendingInteractionBanners: ({
      interactions,
    }: {
      interactions: readonly PendingInteraction[];
    }) => <p>{`${interactions.length} waiting for you`}</p>,
  };
});

afterEach(cleanup);

const approval: PendingInteraction = {
  id: "pint_1",
  threadId: "thr_1",
  turnId: "turn_1",
  providerId: "codex",
  providerThreadId: "pt_1",
  providerRequestId: "req_1",
  origin: {
    kind: "provider",
    providerId: "codex",
    providerThreadId: "pt_1",
    providerRequestId: "req_1",
  },
  payload: {
    kind: "user_question",
    questions: [
      {
        id: "q_1",
        prompt: "Continue?",
        multiSelect: false,
        allowFreeText: true,
        required: true,
      },
    ],
  },
  resolution: null,
  status: "pending",
  statusReason: null,
  createdAt: 1,
  resolvedAt: null,
};

function Thread({
  pendingInShellData,
  interactions,
}: {
  pendingInShellData: boolean;
  interactions: readonly PendingInteraction[];
}) {
  usePreloadPendingInteractionBanners(pendingInShellData);
  return (
    <LazyThreadPendingInteractionBanners
      interactions={interactions}
      threadId="thr_1"
    />
  );
}

it("loads the banners only once thread data shows a request, so a cold approval draws without a loading pass", async () => {
  const view = render(<Thread pendingInShellData={false} interactions={[]} />);
  await settleLazyModules();
  expect(banners.imports).toBe(0);
  expect(LazyThreadPendingInteractionBanners.isLoaded()).toBe(false);
  expect(view.container.textContent).toBe("");

  view.rerender(<Thread pendingInShellData interactions={[]} />);
  await settleLazyModules();
  expect(banners.imports).toBe(1);
  expect(LazyThreadPendingInteractionBanners.isLoaded()).toBe(true);
  expect(view.container.textContent).toBe("");

  view.rerender(<Thread pendingInShellData interactions={[approval]} />);
  expect(screen.queryByRole("status", { name: "Loading request" })).toBeNull();
  expect(screen.getByText("1 waiting for you")).toBeTruthy();
});
