// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ActivityMotion } from "./activity-motion";

const observed = new Set<Element>();
let notify: (
  entries: { target: Element; isIntersecting: boolean }[],
) => void = () => {};

class FakeIntersectionObserver {
  constructor(
    callback: (entries: { target: Element; isIntersecting: boolean }[]) => void,
  ) {
    notify = callback;
  }
  observe(element: Element) {
    observed.add(element);
  }
  unobserve(element: Element) {
    observed.delete(element);
  }
  disconnect() {
    observed.clear();
  }
}

beforeAll(() => {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: FakeIntersectionObserver,
  });
});

afterEach(cleanup);

function motionElement(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>("[data-motion]");
  if (element === null) throw new Error("no motion element");
  return element;
}

describe("ActivityMotion", () => {
  it("marks the element off screen while it is outside the viewport", () => {
    const { container } = render(
      <ActivityMotion motion="spin" icon="Spinner" />,
    );
    const element = motionElement(container);
    expect(observed.has(element)).toBe(true);

    act(() => notify([{ target: element, isIntersecting: false }]));
    expect(element.hasAttribute("data-motion-offscreen")).toBe(true);

    act(() => notify([{ target: element, isIntersecting: true }]));
    expect(element.hasAttribute("data-motion-offscreen")).toBe(false);
  });

  it("stops observing and drops the motion when it turns inactive", () => {
    const { container, rerender } = render(
      <ActivityMotion motion="pulse">busy</ActivityMotion>,
    );
    const element = motionElement(container);
    act(() => notify([{ target: element, isIntersecting: false }]));

    rerender(
      <ActivityMotion motion="pulse" active={false}>
        busy
      </ActivityMotion>,
    );
    expect(observed.has(element)).toBe(false);
    expect(element.hasAttribute("data-motion")).toBe(false);
    expect(element.hasAttribute("data-motion-offscreen")).toBe(false);
    expect(element.className).not.toMatch(/bb-motion/);
  });

  it("stops observing on unmount", () => {
    const { container, unmount } = render(
      <ActivityMotion motion="shine">Working</ActivityMotion>,
    );
    const element = motionElement(container);
    unmount();
    expect(observed.has(element)).toBe(false);
  });

  it("flags the document while it is hidden", () => {
    render(<ActivityMotion motion="spin" icon="Spinner" />);
    const root = document.documentElement;
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: state,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    };

    setVisibility("hidden");
    expect(root.hasAttribute("data-bb-document-hidden")).toBe(true);
    setVisibility("visible");
    expect(root.hasAttribute("data-bb-document-hidden")).toBe(false);
  });
});
