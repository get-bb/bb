import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  htmlRenderTheme,
  HTML_RENDER_DEFAULT_FONTS,
} from "@bb-box/agents-shared/htmlRender";
import { DEFAULT_DARK_THEME_COLORS } from "@bb-box/agents-shared/themePalettes";
import { ThreadId } from "@bb-box/agents-shared/types";

import "~/index.css";

import { act, render as renderUi } from "../../../test/render";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

const { cachedUrl, refresh, showError, openLink } = vi.hoisted(() => ({
  cachedUrl: { lifeMs: 60 * 60_000 },
  refresh: vi.fn(),
  showError: vi.fn(),
  openLink: vi.fn(),
}));
vi.mock(import("~/browser/useOpenLink"), async (original) => ({
  ...(await original()),
  useOpenLink: () => openLink,
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: () => ({
    _tag: "Success",
    url: "https://environment.test/original.html",
    expiresAt: Date.now() + cachedUrl.lifeMs,
  }),
  useAssetUrlRefresh: () => refresh,
}));
vi.mock(import("~/toasts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: { ...actual.toastManager, add: showError },
  };
});
vi.mock(import("~/hooks/useHtmlRenderTheme"), async (original) => ({
  ...(await original()),
  useHtmlRenderTheme: () =>
    htmlRenderTheme(
      DEFAULT_DARK_THEME_COLORS,
      "dark",
      HTML_RENDER_DEFAULT_FONTS,
    ),
}));

const onClose = vi.fn();

function setup() {
  refresh.mockReset();
  cachedUrl.lifeMs = 60 * 60_000;
  openLink.mockReset().mockResolvedValue(undefined);
  showError.mockClear();
  onClose.mockClear();
}

function renderDialog() {
  return renderUi(
    <HtmlRenderDialog
      src="https://environment.test/page.html"
      title="Diagram"
      onClose={onClose}
    />,
  );
}

function button(label: string) {
  return page.getByRole("button", { name: label, exact: true });
}

// A trusted click, so the page also gets the user activation the link handler requires.
async function click(label: string) {
  await button(label).click();
}

it("zooms the loaded page within bounds and resets without reloading it", async () => {
  setup();
  await using _screen = await renderDialog();
  const frame = document.querySelector("iframe")!;
  const src = frame.src;
  // Zoom needs no user activation: each step is a click in the page, not a trusted click through
  // the test's browser (13 of those, each with its own round trip and actionability wait, could
  // outlast the 15 s a test has when the suite loads the machine; one took 7 s in a whole run).
  const press = async (label: string, times: number) => {
    for (let step = 0; step < times; step += 1) {
      const shown = (button("Reset zoom").element() as HTMLElement).textContent;
      (button(label).element() as HTMLButtonElement).click();
      await expect
        .poll(() => (button("Reset zoom").element() as HTMLElement).textContent)
        .not.toBe(shown);
    }
  };
  await press("Zoom in", 4);
  await expect.element(button("Zoom in")).toBeDisabled();
  expect(frame.parentElement!.style.getPropertyValue("zoom")).toBe("2");
  await press("Zoom out", 6);
  await expect.element(button("Zoom out")).toBeDisabled();
  expect(frame.parentElement!.style.getPropertyValue("zoom")).toBe("0.5");
  await click("Reset zoom");
  await expect
    .poll(() => frame.parentElement!.style.getPropertyValue("zoom"))
    .toBe("1");
  expect(document.querySelector("iframe")).toBe(frame);
  expect(frame.src).toBe(src);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
});

it("closes with the close button or Escape", async () => {
  setup();
  await using _screen = await renderDialog();
  await click("Close");
  expect(onClose).toHaveBeenCalledOnce();
  onClose.mockClear();
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledOnce();
});

async function renderInline() {
  return renderUi(
    <HtmlRenderFrame
      htmlRender={{ attachmentId: "html", title: "Diagram", height: 400 }}
      threadRef={{
        threadId: ThreadId.make("thread"),
      }}
    />,
  );
}

it("offers only full screen and opens with the inline URL while keeping the inline page loaded", async () => {
  setup();
  await using _screen = await renderInline();
  expect(document.querySelector('[aria-label="Open in panel"]')).toBeNull();
  const inlineFrame = document.querySelector("iframe")!;
  const originalSrc = inlineFrame.src;
  const expandButton = document.querySelector<HTMLButtonElement>(
    '[aria-label="Open full screen"]',
  )!;
  expandButton.focus();
  await click("Open full screen");
  expect(refresh).not.toHaveBeenCalled();
  expect(
    document.querySelector("dialog[open] iframe")?.getAttribute("src"),
  ).toContain("https://environment.test/original.html#");
  expect(inlineFrame.src).toBe(originalSrc);
  await click("Close");
  expect(document.querySelector("dialog[open]")).toBeNull();
  expect(document.querySelector("iframe")).toBe(inlineFrame);
  expect(document.activeElement).toBe(expandButton);
});

async function renderInlineNearExpiry() {
  cachedUrl.lifeMs = 60_000;
  refresh.mockResolvedValueOnce("https://environment.test/inline.html");
  await using stack = new AsyncDisposableStack();
  stack.use(await renderInline());
  expect(refresh).toHaveBeenCalledOnce();
  return stack.move();
}

it("opens full screen with a fresh URL when the inline one is near expiry", async () => {
  setup();
  await using _screen = await renderInlineNearExpiry();
  refresh.mockResolvedValue("https://environment.test/renewed.html");
  await click("Open full screen");
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(
    document.querySelector("dialog[open] iframe")?.getAttribute("src"),
  ).toContain("https://environment.test/renewed.html#");
});

it("opens links from the expanded page", async () => {
  setup();
  await using _screen = await renderInline();
  await click("Open full screen");
  const frame = document.querySelector<HTMLIFrameElement>(
    "dialog[open] iframe",
  )!;
  frame.focus();
  const url = "https://github.com/acme/widgets/pull/17561";
  await act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          jsonrpc: "2.0",
          id: "link",
          method: "ui/open-link",
          params: { url },
        },
      }),
    );
  });
  expect(openLink).toHaveBeenCalledWith(url, expect.anything());
});

it.each([null, new Error("Disconnected")])(
  "reports an unavailable URL instead of opening a blank page: %s",
  async (failure) => {
    setup();
    await using _screen = await renderInlineNearExpiry();
    if (failure === null) refresh.mockResolvedValue(null);
    else refresh.mockRejectedValue(failure);
    await click("Open full screen");
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(showError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Page unavailable" }),
    );
  },
);
