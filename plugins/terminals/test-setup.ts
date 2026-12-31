/// <reference types="vitest/jsdom" />
import { installTestPluginRuntime } from "@get-bb/plugin/bb-only/testing/app";

installTestPluginRuntime();

if (typeof window !== "undefined" && window.matchMedia === undefined) {
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  });
}
