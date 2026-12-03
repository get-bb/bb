// @vitest-environment jsdom

import { expect, it, vi } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";
import { LazyThreadDetailView } from "./LazyThreadDetailView";

const htmlRenderer = vi.hoisted(() => ({ preloads: 0 }));

vi.mock("@/components/ui/lazy-markdown-html", () => ({
  LazyMarkdownHtml: {
    preload: () => {
      htmlRenderer.preloads += 1;
      return new Promise<void>(() => {});
    },
  },
}));
vi.mock("./ThreadDetailView", () => ({
  ThreadDetailView: () => null,
}));

it("opens the thread view as soon as its own module is ready, while the html renderer is still downloading", async () => {
  await settleLazyModules(LazyThreadDetailView.preload());
  expect(LazyThreadDetailView.isLoaded()).toBe(true);
});
