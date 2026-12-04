// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chunk = vi.hoisted(() => ({
  ready: Promise.resolve(),
  release: () => {},
  loaded: Promise.resolve<unknown>(undefined),
}));

function delayChunk() {
  chunk.ready = new Promise((resolve) => {
    chunk.release = resolve;
  });
}

async function loadHeroWindow() {
  vi.resetModules();
  vi.doMock("./hero-window-stage", (importOriginal) => {
    chunk.loaded = chunk.ready.then(() => importOriginal());
    return chunk.loaded;
  });
  return (await import("./hero-window")).HeroWindow;
}

async function serverHtml(): Promise<string> {
  const HeroWindow = await loadHeroWindow();
  const { prerender } = await import("react-dom/static");
  const { prelude } = await prerender(
    <HeroWindow ref={null} active={false} />,
    { progressiveChunkSize: Number.POSITIVE_INFINITY },
  );
  return new Response(prelude).text();
}

const FIRST_SCENE = "Sentry errors";

describe("hero window first frame", () => {
  beforeEach(() => {
    chunk.ready = Promise.resolve();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      })),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    chunk.release();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("keeps the server frame while the chunk loads", async () => {
    const html = await serverHtml();
    const errors: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => {
      errors.push(args);
    });
    delayChunk();
    const HeroWindow = await loadHeroWindow();
    const { hydrateRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(container, <HeroWindow ref={null} active={false} />, {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    await act(async () => {
      root.render(<HeroWindow ref={null} active />);
    });
    const win = container.querySelector(".rhb-win");
    expect(win?.querySelector(".rhb-stage")).not.toBeNull();
    expect(win?.textContent).toContain(FIRST_SCENE);
    expect(container.querySelector(".rhb")?.className).toContain("is-paused");

    await act(async () => {
      chunk.release();
      await chunk.loaded;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector(".rhb")?.className).not.toContain(
      "is-paused",
    );
    expect(errors).toEqual([]);
    expect(container.querySelector(".rhb-stage")?.className).toContain(
      "rhb-scene-sentry",
    );
    await act(async () => root.unmount());
  });
});
