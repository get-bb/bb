import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellBackGesture } from "./useShellBackGesture";

const hookState = vi.hoisted(() => ({
  initialized: false,
  value: undefined as unknown,
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      if (!hookState.initialized) {
        hookState.initialized = true;
        hookState.value = initial;
      }
      const setValue = (next: unknown) => {
        hookState.value =
          typeof next === "function" ? next(hookState.value) : next;
      };
      return [hookState.value, setValue];
    },
  };
});

const scope = "profile#https://bb.example##0";

function useRenderedBackGesture(pageScope = scope) {
  return useShellBackGesture("ios", pageScope);
}

beforeEach(() => {
  hookState.initialized = false;
  hookState.value = undefined;
});

describe("useShellBackGesture", () => {
  it("passes the page's arming to the WebView", () => {
    useRenderedBackGesture().onBackGesture(true);
    expect(useRenderedBackGesture().webViewProps).toMatchObject({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: true,
    });
  });

  it("disarms the WebView when a main-frame load starts", () => {
    useRenderedBackGesture().onBackGesture(true);
    useRenderedBackGesture().webViewProps.onLoadStart();
    expect(useRenderedBackGesture().webViewProps).toMatchObject({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: false,
    });
  });

  it("ignores a report from another page scope", () => {
    useRenderedBackGesture().onBackGesture(true);
    expect(
      useRenderedBackGesture("other#https://bb.example##0").webViewProps,
    ).toMatchObject({
      allowsBackForwardNavigationGestures: false,
      backForwardNavigationGesturesEnabled: false,
    });
  });
});
