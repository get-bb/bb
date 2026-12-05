import { vi } from "vitest";
import "@bb/shared-ui/icon-extended";
import { createBrowserBbSdk } from "@bb/sdk/browser";
import {
  getPluginPanelRoutePath,
  MARKETPLACE_PLUGIN_ID,
} from "@bb/client-core";
import { useNavigate } from "react-router-dom";

vi.mock("@get-bb/plugin-sdk/app", () => ({
  UrlLink: "a",
  useSdk: () =>
    createBrowserBbSdk({ fetch: (input, init) => fetch(input, init) }),
  useBbNavigate: () => {
    const navigate = useNavigate();
    return {
      toPluginPanel: (
        path: string,
        options: {
          subPath?: string;
          experimental_search?: string;
          replace?: boolean;
        } = {},
      ) =>
        navigate(
          {
            pathname: getPluginPanelRoutePath({
              pluginId: MARKETPLACE_PLUGIN_ID,
              path,
              subPath: options.subPath,
            }),
            search: options.experimental_search,
          },
          { replace: options.replace },
        ),
      experimental_toPluginManagement: (id: string) =>
        navigate("/settings/plugins/" + encodeURIComponent(id)),
    };
  },
  experimental_NewThreadComposer: ({
    initialPrompt,
  }: {
    initialPrompt?: string;
  }) => <div data-testid="inline-composer">{initialPrompt}</div>,
}));

if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

if (typeof window !== "undefined" && !window.ResizeObserver) {
  window.ResizeObserver = class ResizeObserverPolyfill {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (
  typeof Element !== "undefined" &&
  typeof Element.prototype.scrollIntoView !== "function"
) {
  Element.prototype.scrollIntoView = function scrollIntoViewPolyfill() {};
}

if (typeof window !== "undefined" && !window.IntersectionObserver) {
  class IntersectionObserverPolyfill {
    readonly root: Element | Document | null = null;
    readonly rootMargin: string = "";
    readonly thresholds: readonly number[] = [];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  window.IntersectionObserver =
    IntersectionObserverPolyfill as unknown as typeof IntersectionObserver;
}
