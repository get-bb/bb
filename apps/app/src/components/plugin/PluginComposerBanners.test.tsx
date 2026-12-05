// @vitest-environment jsdom

import { useEffect, type ReactNode } from "react";
import { cleanup, screen } from "@testing-library/react";
import { render } from "@/test/render-with-query-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import { ComposerBannersSlot } from "./PluginComposerBanners";
import { resetAllCrashedPluginSlotsForTest } from "./PluginSlotMount";
import {
  createComposerDraftStore,
  PluginComposerViewProvider,
  type ComposerDraftStore,
  type PluginComposerStaticView,
} from "./plugin-composer-host";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

function composerView(threadId: string): PluginComposerStaticView {
  return {
    scope: {
      kind: "thread",
      threadId,
      projectId: "proj_test",
      environmentId: null,
    },
    layout: "expanded",
    run: { isRunning: false, isSubmitting: false },
  };
}

function draftStore(text = ""): ComposerDraftStore {
  return createComposerDraftStore({ text, mentions: [], attachments: [] });
}

function inComposer(
  ui: ReactNode,
  view = composerView("t1"),
  draft = draftStore(),
) {
  return (
    <PluginComposerViewProvider view={view} draft={draft}>
      {ui}
    </PluginComposerViewProvider>
  );
}

function registrations(
  composerCustomizations: PluginRegistrationSet["composerCustomizations"],
): PluginRegistrationSet {
  return makePluginRegistrationSet({
    composerCustomizations,
  });
}

beforeEach(() => {
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
});

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

describe("ComposerBannersSlot", () => {
  it("collapses only the crashing banner", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    function Crash(): never {
      throw new Error("banner exploded");
    }
    setPluginSlotRegistrations(
      "isolated-plugin",
      registrations([
        {
          id: "isolation",
          banners: [
            { id: "broken", component: Crash },
            { id: "healthy", component: () => <div>healthy banner</div> },
          ],
        },
      ]),
    );

    render(inComposer(<ComposerBannersSlot />));

    expect(screen.queryByText("plugin isolated-plugin crashed")).toBeNull();
    expect(screen.getByText("healthy banner")).toBeDefined();
  });

  it("remounts banners when the scope identity changes", () => {
    const mounted = vi.fn();
    const unmounted = vi.fn();
    function StatefulBanner() {
      useEffect(() => {
        mounted();
        return unmounted;
      }, []);
      return <div>stateful banner</div>;
    }
    setPluginSlotRegistrations(
      "stateful-plugin",
      registrations([
        {
          id: "stateful",
          banners: [{ id: "banner", component: StatefulBanner }],
        },
      ]),
    );

    const draft = draftStore();
    const view = render(
      inComposer(<ComposerBannersSlot />, composerView("t1"), draft),
    );
    view.rerender(
      inComposer(<ComposerBannersSlot />, composerView("t2"), draft),
    );

    expect(mounted).toHaveBeenCalledTimes(2);
    expect(unmounted).toHaveBeenCalledTimes(1);
  });

  it("preserves deterministic plugin and registration ordering", () => {
    setPluginSlotRegistrations(
      "zeta",
      registrations([
        {
          id: "last-plugin",
          banners: [{ id: "z", component: () => <div>zeta</div> }],
        },
      ]),
    );
    setPluginSlotRegistrations(
      "alpha",
      registrations([
        {
          id: "first-registration",
          banners: [
            { id: "a1", component: () => <div>alpha one</div> },
            { id: "a2", component: () => <div>alpha two</div> },
          ],
        },
        {
          id: "second-registration",
          banners: [{ id: "a3", component: () => <div>alpha three</div> }],
        },
      ]),
    );

    render(inComposer(<ComposerBannersSlot />));

    expect(
      screen
        .getAllByText(/^(alpha|zeta)/)
        .map((element) => element.textContent),
    ).toEqual(["alpha one", "alpha two", "alpha three", "zeta"]);
  });
});
