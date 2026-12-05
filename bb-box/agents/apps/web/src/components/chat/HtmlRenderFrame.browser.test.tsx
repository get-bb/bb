import { expect, it, vi } from "vite-plus/test";
import {
  htmlRenderTheme,
  HTML_RENDER_DEFAULT_FONTS,
  injectHtmlRenderBootstrap,
} from "@bb-box/agents-shared/htmlRender";
import { DEFAULT_DARK_THEME_COLORS } from "@bb-box/agents-shared/themePalettes";

import "~/index.css";

import { render as renderUi } from "../../../test/render";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

const page = vi.hoisted(() => ({ url: "" }));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: () => ({
    _tag: "Success",
    url: page.url,
    expiresAt: Date.now() + 60 * 60_000,
  }),
  useAssetUrlRefresh: () => vi.fn(),
}));
vi.mock(import("~/hooks/useHtmlRenderTheme"), async (original) => ({
  ...(await original()),
  useHtmlRenderTheme: () =>
    htmlRenderTheme(
      DEFAULT_DARK_THEME_COLORS,
      "dark",
      HTML_RENDER_DEFAULT_FONTS,
    ),
}));

function setup() {
  page.url = "";
}

it("grows past the agent's height to fit the page the client lays out", async () => {
  setup();
  page.url = URL.createObjectURL(
    new Blob([injectHtmlRenderBootstrap('<div style="height:2345px"></div>')], {
      type: "text/html",
    }),
  );
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(page.url) };
  await using screen = await renderUi(
    <HtmlRenderFrame
      htmlRender={{ attachmentId: "html", title: "Tall page", height: 400 }}
      threadRef={undefined}
    />,
  );
  const { container } = screen;

  const box = container.firstElementChild as HTMLElement;
  await expect.poll(() => box.style.height).toBe("2345px");
  expect(box.querySelector("iframe")?.clientHeight).toBe(2345);
});
