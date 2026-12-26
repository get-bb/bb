// @vitest-environment jsdom
import { createElement, useEffect } from "react";
import { render } from "@testing-library/react";
import { expect, expectTypeOf, it, vi } from "vitest";
import { definePlugin } from "../../next.js";
import * as t from "../../slot-contracts.js";
import { collectPluginAppRegistrations as collect } from "../../internal/plugin-app-collector.js";

const component = () => null;
const view = { id: "sample", title: "Sample", component };
const card = { ...view, group: "demo" };

it("keeps the native collector responsible for every placement and provider form", () => {
  const captured = collect(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply({ slots }) {
        slots.register(t.composerRenderer, view);
        slots.register(t.sourceCodeRenderer, view);
        slots.register(t.browserRenderer, view);
        slots.register(t.terminalRenderer, view);
        slots.register(t.threadContextCardRow, card);
        slots.register(t.threadContextCardSection, card);
        slots.register(t.threadContextSegment, {
          id: "seg",
          title: "Details",
          group: "demo",
          summary: component,
        });
        slots.register(t.threadHeaderTitle, view);
        slots.register(t.threadHeaderRow, view);
        slots.register(t.threadRail, view);
        slots.register(t.threadRailOutline, view);
        slots.register(t.messageMetadata, { ...view, placement: "actionRow" });
        slots.register(t.providerIcon, {
          providerId: "demo",
          providerKind: "machine",
          icon: component,
        });
        slots.register(t.icon, { name: "Demo", component });
        slots.register(t.timelineRenderer, { kind: "tool", component });
        slots.register(t.environmentProviderInputs, {
          environmentProviderId: "demo",
          component,
        });
        slots.register(t.machineProviderInputs, {
          machineProviderId: "demo",
          component,
        });
      },
    }),
  );
  for (const entries of [
    captured.composers,
    captured.sourceCodeRenderers,
    captured.browserRenderers,
    captured.terminalRenderers,
    captured.threadContextCardRows,
    captured.threadContextCardSections,
    captured.threadHeaderTitles,
    captured.threadHeaderRows,
    captured.threadRails,
    captured.threadRailOutlines,
    captured.messageMetadata,
    captured.icons,
    captured.timelineRenderers,
    captured.environmentProviderInputs,
    captured.machineProviderInputs,
  ]) {
    expect(entries).toHaveLength(1);
    expect(entries[0]?.component).toBe(component);
  }
  expect(captured.providerIcons[0]?.icon).toBe(component);
  expect(captured.threadContextSegments[0]?.summary).toBe(component);
  expect(captured.messageMetadata[0]?.placement).toBe("actionRow");
});

it("renames view props without copying the page, DOM node, diff contents or fallback", () => {
  const captured = collect(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply({ slots }) {
        slots.register(t.sidebarNavigation, view);
        slots.register(t.threadList, view);
        slots.register(t.diffRenderer, view);
        slots.register(t.browserToolbarAction, view);
      },
    }),
  );
  for (const [registration, key] of [
    [captured.experimentalSidebarNavigations[0], "Original"],
    [captured.threadLists[0], "scrollElement"],
    [captured.diffRenderers[0], "fullFileContents"],
    [captured.browserToolbarActions[0], "page"],
  ] as const) {
    const value = {};
    if (typeof registration?.component !== "function")
      throw Error("Missing view");
    const element: unknown = Reflect.apply(registration.component, null, [
      { ["experimental_" + key]: value, other: "ok" },
    ]);
    expect(element).toMatchObject({
      type: component,
      props: { [key]: value, other: "ok" },
    });
    if (
      !element ||
      typeof element !== "object" ||
      !("props" in element) ||
      !element.props ||
      typeof element.props !== "object"
    )
      throw Error("Expected element");
    expect(element.props).not.toHaveProperty("experimental_" + key);
    expect(Reflect.get(element.props, key)).toBe(value);
  }
});

it("projects item, selection and panel actions without leaking the browser SDK", () => {
  const seen: unknown[] = [];
  const captured = collect(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply({ slots }) {
        slots.register(t.newThreadPanelAction, {
          ...view,
          run(input) {
            seen.push(input);
          },
        });
        slots.register(t.messageAction, {
          id: "run",
          title: "Run",
          run(input) {
            seen.push(input);
          },
        });
        slots.register<number>(t.messageAction, {
          id: "item",
          title: "Item",
          useData: () => 7,
          item(input) {
            expectTypeOf(input.data).toEqualTypeOf<number>();
            seen.push(input);
            return null;
          },
          selectionItem(input) {
            seen.push(input);
            return null;
          },
        });
      },
    }),
  );
  const panel = {};
  const message = { id: "m" };
  const selection = { text: "ok", markdown: "ok" };
  const extra = { sdk: {}, threadRequests: {}, navigate: vi.fn() };
  const item = {
    panel,
    composer: null,
    message,
    data: 7,
    requestEdit: null,
  };
  const input = {
    ...extra,
    ...item,
    selection,
    projectId: "p",
    threadId: "t",
    composer: null,
    selectedText: "ok",
  };
  const [run, items] = captured.messageActions;
  for (const callback of [
    captured.newThreadPanelActions[0]?.run,
    run?.run,
    items?.experimental_item,
    items?.experimental_selectionItem,
  ]) {
    if (!callback) throw Error("Missing action");
    Reflect.apply(callback, undefined, [input]);
  }
  expect(seen).toEqual([
    { projectId: "p", panel },
    { threadId: "t", panel, composer: null, message, selectedText: "ok" },
    item,
    { ...item, selection },
  ]);
});
it("rejects duplicate icons and invalid actions in the same transaction", () => {
  for (const duplicate of [true, false]) {
    const entry = definePlugin({
      runtime: "app",
      inject: ["legacy", "slots"],
      apply(ctx) {
        if (duplicate) {
          ctx.legacy.experimental_icons.register({ name: "Demo", component });
          ctx.slots.register(t.icon, { name: "Demo", component });
        } else {
          ctx.slots.register(t.messageAction, {
            id: "bad",
            title: "Bad",
            item: () => null,
            run() {},
          });
        }
      },
    });
    expect(() => collect(entry)).toThrow(
      duplicate ? /duplicate icon/ : /run.*alone/,
    );
  }
});

it("keeps page events on the mounted tab and unsubscribes on replacement", () => {
  const receive = vi.fn();
  const captured = collect(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply({ slots }) {
        slots.register(t.browserToolbarAction, {
          id: "listen",
          title: "Listen",
          component: function Listen({ page }) {
            useEffect(() => page?.onMessage(receive), [page]);
            return null;
          },
        });
      },
    }),
  );
  const PageAction = captured.browserToolbarActions[0]!.component;
  const off = vi.fn();
  const page = () => ({
    evaluate: async () => null,
    onMessage: vi.fn(() => off),
  });
  const first = page(),
    second = page();
  const props = { threadId: "t", isCompactViewport: false, url: "about:blank" };
  const mounted = render(
    createElement(PageAction, {
      ...props,
      tabId: "a",
      experimental_page: first,
    }),
  );
  expect(first.onMessage).toHaveBeenCalledWith(receive);
  mounted.rerender(
    createElement(PageAction, {
      ...props,
      tabId: "b",
      experimental_page: second,
    }),
  );
  expect(off).toHaveBeenCalledTimes(1);
  expect(second.onMessage).toHaveBeenCalledWith(receive);
  mounted.unmount();
  expect(off).toHaveBeenCalledTimes(2);
});
