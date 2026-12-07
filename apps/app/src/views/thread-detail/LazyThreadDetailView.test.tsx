// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LazyThreadPendingInteractionBanners } from "@/components/thread/pending-interactions/LazyThreadPendingInteractionBanners";
import { settleLazyModules } from "@/test/lazy-modules";
import { LazyThreadDetailView } from "./LazyThreadDetailView";

const htmlRenderer = vi.hoisted(() => ({ preloads: 0 }));
const bannerChunk = await vi.hoisted(async () => {
  const { createDeferredPromise } = await import("@bb/test-helpers");
  return createDeferredPromise<void>();
});
const approval = await vi.hoisted(async () => {
  const pending: import("@bb/domain").PendingInteraction = {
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
  return pending;
});

vi.mock("@/components/ui/lazy-markdown-html", () => ({
  LazyMarkdownHtml: {
    preload: () => {
      htmlRenderer.preloads += 1;
      return new Promise<void>(() => {});
    },
  },
}));
vi.mock(
  "@/components/thread/pending-interactions/ThreadPendingInteractionBanner",
  async () => {
    await bannerChunk.promise;
    return { ThreadPendingInteractionBanners: () => <p>Continue?</p> };
  },
);
vi.mock("./ThreadDetailView", async () => {
  const { LazyThreadPendingInteractionBanners: Banners } =
    await import("@/components/thread/pending-interactions/LazyThreadPendingInteractionBanners");
  return {
    ThreadDetailView: () => (
      <>
        <ol aria-label="Timeline">
          <li>Read the failing test</li>
          <li>Proposed the fix</li>
        </ol>
        <Banners interactions={[approval]} threadId="thr_1" />
      </>
    ),
  };
});

void LazyThreadPendingInteractionBanners.preload();

afterEach(cleanup);

it("opens the thread with its rows while the html renderer and the approval banner chunk are still downloading", async () => {
  await settleLazyModules(LazyThreadDetailView.preload());
  expect(LazyThreadDetailView.isLoaded()).toBe(true);

  render(<LazyThreadDetailView surface="page" />);
  expect(screen.getByText("Read the failing test")).toBeTruthy();
  expect(screen.getByText("Proposed the fix")).toBeTruthy();
  expect(screen.getByRole("status", { name: "Loading request" })).toBeTruthy();
  expect(LazyThreadPendingInteractionBanners.isLoaded()).toBe(false);

  await act(async () => bannerChunk.resolve());
  expect(await screen.findByText("Continue?")).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Loading request" })).toBeNull();
  expect(screen.getByText("Read the failing test")).toBeTruthy();
});
