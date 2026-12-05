import {
  MessageId,
  ThreadId,
  type AssistantCitation,
} from "@bb-box/agents-shared/types";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import {
  assistantCitationFromLocation,
  assistantCitationNavigation,
} from "./assistantCitationNavigation";

const citation: AssistantCitation = {
  version: 1,
  threadId: ThreadId.make("thread-one"),
  messageId: MessageId.make("assistant-one"),
  text: "first line\n\tsecond line (with a #hash & spaces) 🚀",
  start: 12,
  end: 59,
  prefix: "Before:\n",
  suffix: "\nAfter.",
};

// TanStack Router navigates only where there is a document (router-core 1.171): a router made
// without one takes itself for a server's, whose navigations do nothing.
function createCitationRouter(initialEntry = "/environment-one/thread-one") {
  const root = createRootRoute();
  const thread = createRoute({
    getParentRoute: () => root,
    path: "/$threadId",
  });
  return createRouter({
    routeTree: root.addChildren([thread]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("assistant citation navigation", () => {
  it("preserves encoded quote whitespace through router navigation and reload", async () => {
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(citation));

    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(
      citation,
    );
    let href = router.history.location.href;
    for (let reload = 0; reload < 3; reload++) {
      const reloaded = createCitationRouter(href);
      await reloaded.load();
      await reloaded.navigate({
        to: "/$threadId",
        params: { threadId: citation.threadId },
        hash: true,
        replace: true,
      });
      href = reloaded.history.location.href;
      expect(assistantCitationFromLocation(href)).toEqual(citation);
    }
  });

  it("reactivates an identical citation instead of deduplicating its navigation", async () => {
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(citation));
    const previous = router.state.location;
    await router.navigate(assistantCitationNavigation(citation));

    expect(router.state.location.href).toBe(previous.href);
    expect(router.state.location.state.assistantCitationActivation).not.toBe(
      previous.state.assistantCitationActivation,
    );
    expect(router.history.length).toBe(3);
    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(
      citation,
    );
  });

  it("ignores non-citation fragments and missing fragments", () => {
    expect(
      assistantCitationFromLocation("/environment-one/thread-one"),
    ).toBeNull();
    expect(
      assistantCitationFromLocation(
        "/environment-one/thread-one#ordinary-heading",
      ),
    ).toBeNull();
    expect(
      assistantCitationFromLocation("/a/b#assistant-citation=%invalid"),
    ).toBeNull();
    expect(
      assistantCitationFromLocation(
        `/a/b#assistant-citation=${"a".repeat(140_000)}`,
      ),
    ).toBeNull();
  });
});
