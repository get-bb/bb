// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CREATE_PLUGIN_PROMPT } from "@bb/client-core";
import { BROWSE_ARCHETYPES, briefPrompt } from "@bb/client-core";
import { BrowseHeroCarousel } from "./BrowseHeroCarousel";

const openComposer = vi.fn<(seed: string | undefined) => void>();

vi.mock("@/components/plugin/PluginNewThreadComposer", () => ({
  PluginNewThreadComposer: ({ initialPrompt }: { initialPrompt?: string }) => {
    openComposer(initialPrompt);
    return <div data-testid="real-composer">{initialPrompt}</div>;
  },
}));
vi.mock("@/hooks/mutations/thread-runtime-mutations", () => ({
  useCreateThread: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));

afterEach(() => {
  cleanup();
  openComposer.mockClear();
});

describe("BrowseHeroCarousel", () => {
  it("moves between slides from the tablist and wraps at both ends", () => {
    render(<BrowseHeroCarousel autoplay={false} />);

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(BROWSE_ARCHETYPES.length);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(tabs[0] as HTMLElement, { key: "ArrowRight" });
    expect(screen.getAllByRole("tab")[1]?.getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.keyDown(screen.getAllByRole("tab")[1] as HTMLElement, {
      key: "ArrowLeft",
    });
    fireEvent.keyDown(screen.getAllByRole("tab")[0] as HTMLElement, {
      key: "ArrowLeft",
    });
    const last = BROWSE_ARCHETYPES.length - 1;
    expect(
      screen.getAllByRole("tab")[last]?.getAttribute("aria-selected"),
    ).toBe("true");

    fireEvent.keyDown(screen.getAllByRole("tab")[last] as HTMLElement, {
      key: "ArrowRight",
    });
    expect(screen.getAllByRole("tab")[0]?.getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("opens blank-seeded and closes through the openRequest channel", () => {
    const { rerender } = render(
      <BrowseHeroCarousel autoplay={false} openRequest={null} />,
    );
    expect(screen.queryByTestId("real-composer")).toBeNull();

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 1, seed: CREATE_PLUGIN_PROMPT }}
      />,
    );
    expect(screen.getByTestId("real-composer")).toBeTruthy();
    expect(openComposer).toHaveBeenCalledWith(CREATE_PLUGIN_PROMPT);
    expect(screen.queryByRole("tab")).toBeNull();

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 2, close: true }}
      />,
    );
    expect(screen.queryByTestId("real-composer")).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(BROWSE_ARCHETYPES.length);
  });

  it("reports composing transitions exactly once each", () => {
    const onComposingChange = vi.fn();
    const { rerender } = render(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={null}
        onComposingChange={onComposingChange}
      />,
    );

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 1, seed: CREATE_PLUGIN_PROMPT }}
        onComposingChange={onComposingChange}
      />,
    );
    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 2, seed: briefPrompt(BROWSE_ARCHETYPES[0]!) }}
        onComposingChange={onComposingChange}
      />,
    );
    expect(onComposingChange).toHaveBeenCalledTimes(1);
    expect(onComposingChange).toHaveBeenLastCalledWith(true);

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 3, close: true }}
        onComposingChange={onComposingChange}
      />,
    );
    expect(onComposingChange).toHaveBeenCalledTimes(2);
    expect(onComposingChange).toHaveBeenLastCalledWith(false);
  });

  it("opens and re-seeds from external requests, ignoring stale nonces", () => {
    const first = BROWSE_ARCHETYPES[0]!;
    const second = BROWSE_ARCHETYPES[1]!;
    const { rerender } = render(
      <BrowseHeroCarousel autoplay={false} openRequest={null} />,
    );
    expect(screen.queryByTestId("real-composer")).toBeNull();

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 1, seed: briefPrompt(first) }}
      />,
    );
    expect(openComposer).toHaveBeenLastCalledWith(briefPrompt(first));

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 2, seed: briefPrompt(second) }}
      />,
    );
    expect(openComposer).toHaveBeenLastCalledWith(briefPrompt(second));

    rerender(
      <BrowseHeroCarousel
        autoplay={false}
        openRequest={{ nonce: 2, seed: briefPrompt(first) }}
      />,
    );
    expect(openComposer).toHaveBeenLastCalledWith(briefPrompt(second));
    expect(screen.getByTestId("real-composer").textContent).toBe(
      briefPrompt(second),
    );
  });
});
