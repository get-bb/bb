// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { lazy, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getLastPluginSlotCrash,
  PluginSlotMount,
  resetAllCrashedPluginSlotsForTest,
  resetCrashedPluginSlots,
} from "./PluginSlotMount";
import { applyPluginCss, resetPluginCssForTest } from "@/lib/plugin-css";

function Bomb(): never {
  throw new Error("kaboom");
}

function Healthy() {
  return <div>healthy slot</div>;
}

describe("PluginSlotMount", () => {
  beforeEach(() => {
    resetAllCrashedPluginSlotsForTest();
    resetPluginCssForTest();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    resetPluginCssForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("collapses a throwing slot to a crash chip and keeps siblings alive", () => {
    render(
      <>
        <PluginSlotMount
          pluginId="broken"
          slotKind="homepageSection"
          slotId="a"
        >
          <Bomb />
        </PluginSlotMount>
        <PluginSlotMount pluginId="fine" slotKind="homepageSection" slotId="b">
          <Healthy />
        </PluginSlotMount>
      </>,
    );

    expect(screen.getByText("plugin broken crashed")).toBeDefined();
    expect(screen.getByText("healthy slot")).toBeDefined();
  });

  it("suspends only its own slot while a lazy surface chunk loads, and crashes into onCrash when the chunk fails", async () => {
    let rejectChunk: (error: Error) => void = () => {};
    const LazySurface = lazy(
      () =>
        new Promise<{ default: () => ReactNode }>((_resolve, reject) => {
          rejectChunk = reject;
        }),
    );
    const onCrash = vi.fn();
    render(
      <>
        <PluginSlotMount
          pluginId="split"
          slotKind="threadPanelTab"
          slotId="diff"
          onCrash={onCrash}
        >
          <LazySurface />
        </PluginSlotMount>
        <PluginSlotMount pluginId="fine" slotKind="threadPanelTab" slotId="b">
          <Healthy />
        </PluginSlotMount>
      </>,
    );

    expect(screen.getByText("healthy slot")).toBeDefined();
    expect(onCrash).not.toHaveBeenCalled();

    await act(async () => {
      rejectChunk(new Error("Failed to fetch dynamically imported module"));
    });

    expect(onCrash).toHaveBeenCalledWith("split", {
      name: "Error",
      message: "Failed to fetch dynamically imported module",
      stack: expect.stringContaining(
        "Failed to fetch dynamically imported module",
      ),
    });
    expect(getLastPluginSlotCrash("split")).toMatchObject({
      slotKind: "threadPanelTab",
      slotId: "diff",
      message: "Failed to fetch dynamically imported module",
    });
    expect(screen.getByText("plugin split crashed")).toBeDefined();
    expect(screen.getByText("healthy slot")).toBeDefined();
  });

  it("keeps one sheet through simultaneous mounts and a portal until the final route unmount", async () => {
    vi.useFakeTimers();
    void applyPluginCss("demo", "/demo.css?h=v1");
    function PortalContent() {
      return createPortal(<div>portalled plugin content</div>, document.body);
    }
    const view = render(
      <>
        <PluginSlotMount pluginId="demo" slotKind="navPanel" slotId="main">
          <Healthy />
        </PluginSlotMount>
        <PluginSlotMount
          pluginId="demo"
          slotKind="threadPanelAction"
          slotId="details"
        >
          <PortalContent />
        </PluginSlotMount>
      </>,
    );
    const pluginSheets = () =>
      document.head.querySelectorAll('link[data-bb-plugin-css="demo"]');
    expect(pluginSheets()).toHaveLength(1);
    expect(screen.getByText("portalled plugin content")).toBeDefined();

    view.rerender(
      <PluginSlotMount
        pluginId="demo"
        slotKind="threadPanelAction"
        slotId="details"
      >
        <PortalContent />
      </PluginSlotMount>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(pluginSheets()).toHaveLength(1);

    view.unmount();
    await act(async () => {});
    expect(pluginSheets()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(pluginSheets()).toHaveLength(0);
  });

  it("keeps a crashed slot instance disabled for the session across remounts", () => {
    const first = render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Bomb />
      </PluginSlotMount>,
    );
    first.unmount();

    const childRender = vi.fn(() => <div>should not render</div>);
    function Child() {
      return childRender();
    }
    render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Child />
      </PluginSlotMount>,
    );
    expect(screen.getByText("plugin broken crashed")).toBeDefined();
    expect(childRender).not.toHaveBeenCalled();
  });

  it("re-enables a plugin's slots after resetCrashedPluginSlots (reload path)", () => {
    const first = render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Bomb />
      </PluginSlotMount>,
    );
    first.unmount();
    resetCrashedPluginSlots("broken");

    render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Healthy />
      </PluginSlotMount>,
    );
    expect(screen.getByText("healthy slot")).toBeDefined();
  });

  it("passes the caught exception to onCrash and keeps it after the slot is reloaded", () => {
    const onCrash = vi.fn();
    const first = render(
      <PluginSlotMount
        pluginId="broken"
        slotKind="navPanel"
        slotId="board"
        onCrash={onCrash}
      >
        <Bomb />
      </PluginSlotMount>,
    );
    const crash = {
      name: "Error",
      message: "kaboom",
      stack: expect.stringContaining("kaboom"),
    };
    expect(onCrash).toHaveBeenCalledWith("broken", crash);

    first.unmount();
    resetCrashedPluginSlots("broken");
    render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Healthy />
      </PluginSlotMount>,
    );

    expect(screen.getByText("healthy slot")).toBeDefined();
    expect(getLastPluginSlotCrash("broken")).toEqual({
      slotKind: "navPanel",
      slotId: "board",
      ...crash,
    });
  });

  it("caps the recorded stack and tolerates non-Error throws", () => {
    function LongStackBomb(): never {
      const error = new TypeError("deep");
      error.stack = "x".repeat(50_000);
      throw error;
    }
    function StringBomb(): never {
      throw "plain string";
    }
    const onCrash = vi.fn();
    render(
      <>
        <PluginSlotMount
          pluginId="long"
          slotKind="homepageSection"
          slotId="a"
          onCrash={onCrash}
        >
          <LongStackBomb />
        </PluginSlotMount>
        <PluginSlotMount
          pluginId="string"
          slotKind="homepageSection"
          slotId="b"
          onCrash={onCrash}
        >
          <StringBomb />
        </PluginSlotMount>
      </>,
    );

    const long = getLastPluginSlotCrash("long");
    expect(long?.name).toBe("TypeError");
    expect(long?.message).toBe("deep");
    expect(long?.stack?.length).toBeLessThanOrEqual(4_000);
    expect(onCrash).toHaveBeenCalledWith("string", {
      name: "Error",
      message: "plain string",
      stack: null,
    });
    expect(screen.getByText("plugin string crashed")).toBeDefined();
  });

  it("records a safe summary when the thrown value fights back", () => {
    function StackGetterBomb(): never {
      const error = new Error("getter");
      Object.defineProperty(error, "stack", {
        get() {
          throw new Error("no stack for you");
        },
      });
      throw error;
    }
    function NullProtoBomb(): never {
      throw Object.create(null);
    }
    function ObjectMessageBomb(): never {
      const error = new Error("replaced");
      Reflect.set(error, "message", { secret: "props" });
      throw error;
    }
    function ForeignBomb(): never {
      throw {
        name: "TypeError",
        message: "foreign",
        stack: "TypeError: foreign",
      };
    }
    const onCrash = vi.fn();
    render(
      <>
        {[
          ["getter", StackGetterBomb],
          ["nullproto", NullProtoBomb],
          ["objmsg", ObjectMessageBomb],
          ["foreign", ForeignBomb],
        ].map(([pluginId, Thrower]) => (
          <PluginSlotMount
            key={String(pluginId)}
            pluginId={String(pluginId)}
            slotKind="homepageSection"
            slotId="a"
            onCrash={onCrash}
          >
            {typeof Thrower === "function" ? <Thrower /> : null}
          </PluginSlotMount>
        ))}
        <Healthy />
      </>,
    );

    expect(screen.getByText("healthy slot")).toBeDefined();
    expect(onCrash).toHaveBeenCalledWith("getter", {
      name: "Error",
      message: "getter",
      stack: null,
    });
    expect(onCrash).toHaveBeenCalledWith("nullproto", {
      name: "Error",
      message: "Unknown error",
      stack: null,
    });
    expect(onCrash).toHaveBeenCalledWith("objmsg", {
      name: "Error",
      message: "Error: [object Object]",
      stack: expect.any(String),
    });
    expect(onCrash).toHaveBeenCalledWith("foreign", {
      name: "TypeError",
      message: "foreign",
      stack: "TypeError: foreign",
    });
  });
});
