import { describe, expect, it } from "vite-plus/test";

import {
  HTML_RENDER_MAX_FIT_HEIGHT,
  htmlRenderFrameHeight,
  htmlRenderReferencesEqual,
  htmlRenderTheme,
  htmlRenderThemeFragment,
  injectHtmlRenderBootstrap,
  htmlRenderThemeMessage,
  readHtmlRenderContentHeight,
  readHtmlRenderImageRequest,
  readHtmlRenderKeyDown,
  readHtmlRenderLinkRequest,
  readHtmlRenderReference,
} from "./htmlRender.ts";
import {
  DEFAULT_DARK_THEME_COLORS,
  DEFAULT_LIGHT_THEME_COLORS,
} from "./themePalettes.ts";
import { htmlRenderFromToolItem } from "./toolOutput.ts";

const reference = {
  attachmentId: "thread-abc-123.html",
  title: "Chart",
  height: 420,
};

describe("injectHtmlRenderBootstrap", () => {
  it("puts the theme ahead of the page's own head content", () => {
    const html =
      "<!doctype html><html><head><style>:root{--background:red}</style></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    const themeAt = injected.indexOf('<style id="do-code-theme">');
    expect(themeAt).toBeGreaterThan(injected.indexOf("<head>"));
    expect(themeAt).toBeLessThan(injected.indexOf(":root{--background:red}"));
    expect(injected).toContain('<meta charset="utf-8">');
    expect(injected).toContain('name="viewport"');
  });

  it("wraps fragments without a head and keeps existing meta tags", () => {
    const fragment =
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><p>hi</p>';
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.match(/charset/g)).toHaveLength(1);
    expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    expect(injected.endsWith("<p>hi</p>")).toBe(true);
  });

  it.each([
    "textarea",
    "title",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "noscript",
    "plaintext",
  ])("keeps the bootstrap outside %s content", (tag) => {
    const fragment = `<${tag}><head><meta name="viewport"></head></${tag}>`;
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.indexOf('<style id="do-code-theme">')).toBeLessThan(
      injected.indexOf(`<${tag}>`),
    );
    expect(injected).toContain(
      '<meta name="viewport" content="width=device-width',
    );
    expect(injected.endsWith(fragment)).toBe(true);
  });

  it.each([
    '<template><head><meta name="viewport"></head></template>',
    '<template><template>inner</template><head><meta name="viewport"></head></template>',
  ])("keeps the bootstrap outside inert template content: %s", (fragment) => {
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.indexOf('<style id="do-code-theme">')).toBeLessThan(
      injected.indexOf("<template>"),
    );
    expect(injected).toContain(
      '<meta name="viewport" content="width=device-width',
    );
    expect(injected.endsWith(fragment)).toBe(true);
  });

  it("ignores tags written inside comments and scripts", () => {
    const html =
      '<!-- copy <head> and <meta name="viewport"> here --><html><head>' +
      "<script>const tag = '<meta name=\"viewport\">';</script></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    expect(injected.indexOf('<style id="do-code-theme">')).toBeGreaterThan(
      injected.indexOf("<html><head>"),
    );
    expect(injected).toContain(
      '<meta name="viewport" content="width=device-width',
    );
  });
});

describe("readHtmlRenderLinkRequest", () => {
  it("accepts only http(s) URLs in an MCP Apps ui/open-link request", () => {
    const link = (url: unknown, modifiers = {}) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url, ...modifiers },
    });
    expect(readHtmlRenderLinkRequest(link("https://example.com/a"))).toEqual({
      id: 1,
      url: "https://example.com/a",
      metaKey: false,
      ctrlKey: false,
    });
    expect(
      readHtmlRenderLinkRequest(
        link("https://example.com/a", { metaKey: true, ctrlKey: "yes" }),
      ),
    ).toEqual({
      id: 1,
      url: "https://example.com/a",
      metaKey: true,
      ctrlKey: false,
    });
    expect(
      readHtmlRenderLinkRequest(link("javascript:alert(1)")),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest(link("file:///etc/passwd")),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({
        jsonrpc: "2.0",
        method: "ui/open-link",
        params: { url: "https://example.com" },
      }),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({
        type: "do-code-html-render-link",
        url: "https://example.com",
      }),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderImageRequest", () => {
  it("accepts http(s) and inline image URLs in an open-image notification", () => {
    const image = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "do-code/notifications/open-image",
      params,
    });
    expect(
      readHtmlRenderImageRequest(
        image({ src: "data:image/png;base64,AA", name: " Chart " }),
      ),
    ).toEqual({
      src: "data:image/png;base64,AA",
      name: "Chart",
    });
    expect(
      readHtmlRenderImageRequest(image({ src: "https://example.com/a.png" })),
    ).toEqual({
      src: "https://example.com/a.png",
      name: "Image",
    });
    expect(
      readHtmlRenderImageRequest(image({ src: "javascript:alert(1)" })),
    ).toBeUndefined();
    expect(
      readHtmlRenderImageRequest(image({ src: "data:text/html,<p>" })),
    ).toBeUndefined();
    expect(
      readHtmlRenderImageRequest(image({ src: "blob:null/1" })),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderKeyDown", () => {
  it("reads the key of a keydown notification and nothing else", () => {
    const notification = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "do-code/notifications/keydown",
      params,
    });
    expect(
      readHtmlRenderKeyDown(
        notification({ key: "k", code: "KeyK", metaKey: true }),
      ),
    ).toEqual({
      key: "k",
      code: "KeyK",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
    });
    expect(
      readHtmlRenderKeyDown(notification({ key: 1, code: "KeyK" })),
    ).toBeUndefined();
    expect(
      readHtmlRenderKeyDown({
        jsonrpc: "2.0",
        method: "ui/open-link",
        params: { key: "k" },
      }),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderContentHeight", () => {
  it("reads only the height of an MCP Apps size-changed notification", () => {
    const notification = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params,
    });
    expect(readHtmlRenderContentHeight(notification({ height: 412 }))).toBe(
      412,
    );
    expect(readHtmlRenderContentHeight(notification({ height: "412" }))).toBe(
      undefined,
    );
    expect(readHtmlRenderContentHeight(notification({ height: 0 }))).toBe(
      undefined,
    );
    expect(
      readHtmlRenderContentHeight({
        ...notification({ height: 412 }),
        method: "x",
      }),
    ).toBe(undefined);
  });
});

describe("htmlRenderThemeMessage", () => {
  it("is an MCP Apps host-context-changed notification carrying the theme variables", () => {
    const theme = htmlRenderTheme(DEFAULT_DARK_THEME_COLORS, "dark");
    expect(htmlRenderThemeMessage(theme)).toEqual({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: { theme: "dark", styles: { variables: theme.variables } },
    });
  });
});

describe("htmlRenderTheme", () => {
  it("exposes the brand accent as --accent and keeps the fragment decodable", () => {
    const theme = htmlRenderTheme(DEFAULT_LIGHT_THEME_COLORS, "light");
    expect(theme.variables["--accent"]).toBe(DEFAULT_LIGHT_THEME_COLORS.accent);
    expect(theme.variables["--chart-1"]).toBe(
      DEFAULT_LIGHT_THEME_COLORS.accent,
    );
    expect(theme.variables["--chart-6"]).toBeDefined();
    const fragment = htmlRenderThemeFragment(theme);
    expect(
      JSON.parse(decodeURIComponent(fragment.slice("#do-code-theme=".length))),
    ).toEqual(theme);
    expect(fragment).not.toContain("&");
    expect(
      htmlRenderTheme(DEFAULT_DARK_THEME_COLORS, "dark").variables[
        "--background"
      ],
    ).toBe(DEFAULT_DARK_THEME_COLORS.canvas);
  });
});

// WCAG contrast of two #rrggbb colors.
function contrastRatio(first: string, second: string): number {
  const luminance = (hex: string) => {
    const [red, green, blue] = [1, 3, 5].map((start) => {
      const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [lighter, darker] = [luminance(first), luminance(second)].sort(
    (a, b) => b - a,
  );
  return (lighter! + 0.05) / (darker! + 0.05);
}

describe("htmlRenderTheme status colors", () => {
  // Pages pair each status -foreground with the page, a card, or that status's
  // own -surface, as HTML_RENDER_STATUS_COLOR_GUIDE tells agents to.
  it.each([
    ["light", DEFAULT_LIGHT_THEME_COLORS],
    ["dark", DEFAULT_DARK_THEME_COLORS],
  ] as const)(
    "keeps success and info text readable on its backgrounds in %s",
    (appearance, colors) => {
      const variables = htmlRenderTheme(colors, appearance).variables;
      for (const status of ["success", "info"]) {
        const foreground = variables[`--${status}-foreground`]!;
        for (const background of [
          `--${status}-surface`,
          "--background",
          "--card",
        ]) {
          expect(
            contrastRatio(foreground, variables[background]!),
            `--${status}-foreground on ${background}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );
});

describe("readHtmlRenderReference", () => {
  it("clamps height and rejects malformed references", () => {
    expect(
      readHtmlRenderReference({ ...reference, height: 99_999 })?.height,
    ).toBe(2000);
    expect(readHtmlRenderReference({ ...reference, title: "  " })?.title).toBe(
      "HTML",
    );
    expect(
      readHtmlRenderReference({ ...reference, attachmentId: 4 }),
    ).toBeUndefined();
    expect(
      readHtmlRenderReference({ ...reference, height: Number.NaN }),
    ).toBeUndefined();
  });
});

describe("htmlRenderFromToolItem", () => {
  const result = {
    htmlRender: reference,
    message: "Rendered above your reply.",
  };

  it("reads the reference from each result envelope", () => {
    for (const output of [
      [{ type: "text", text: JSON.stringify(result) }],
      { structuredContent: result, content: [] },
      JSON.stringify(result),
      result,
    ]) {
      expect(
        htmlRenderFromToolItem({ toolName: "html_render", output }),
      ).toEqual(reference);
    }
  });

  it("ignores other tools and failed calls", () => {
    expect(
      htmlRenderFromToolItem({ toolName: "html_preview", output: result }),
    ).toBe(undefined);
    expect(
      htmlRenderFromToolItem({
        toolName: "mcp__other__html_render",
        output: result,
      }),
    ).toBe(undefined);
    expect(
      htmlRenderFromToolItem({
        toolName: "html_render",
        output: { ...result, isError: true },
      }),
    ).toBeUndefined();
  });
});

describe("htmlRenderFrameHeight", () => {
  const measured = readHtmlRenderReference({
    ...reference,
    height: 1500,
    heights: [
      [728, 1403],
      [390, 1290],
      [1000, 1660],
    ],
  })!;

  it("takes the taller neighbor between measured widths and holds the ends", () => {
    expect(measured.heights?.map(([width]) => width)).toEqual([390, 728, 1000]);
    expect(htmlRenderFrameHeight(measured, 728)).toBe(1403);
    expect(htmlRenderFrameHeight(measured, 559)).toBe(1403);
    expect(htmlRenderFrameHeight(measured, 320)).toBe(1290);
  });

  it("takes the taller layout when a breakpoint falls between measured widths", () => {
    const responsive = readHtmlRenderReference({
      ...reference,
      height: 2000,
      heights: [
        [520, 900],
        [640, 450],
      ],
    })!;
    expect(htmlRenderFrameHeight(responsive, 590)).toBe(900);
    expect(htmlRenderFrameHeight(responsive, 640)).toBe(450);
  });

  it("fits a page the client lays out taller than the server measured", () => {
    const fitted = { ...measured, height: 1403 };
    expect(htmlRenderFrameHeight(fitted, 728, 1415)).toBe(1415);
    expect(htmlRenderFrameHeight(fitted, 1400)).toBe(1660);
    expect(htmlRenderFrameHeight(fitted, 728, 5000)).toBe(5000);
    expect(htmlRenderFrameHeight(fitted, 728, 99_999)).toBe(
      HTML_RENDER_MAX_FIT_HEIGHT,
    );
  });

  it("fits the client's measured content over a shorter agent height", () => {
    const scrolling = { ...measured, height: 600 };
    expect(htmlRenderFrameHeight(scrolling, 728, 1415)).toBe(1415);
    expect(htmlRenderFrameHeight(reference, 728, 900)).toBe(900);
    expect(htmlRenderFrameHeight(reference, 728, 300)).toBe(300);
  });

  it("keeps the agent's height without a client measurement", () => {
    expect(htmlRenderFrameHeight({ ...measured, height: 600 }, 1400)).toBe(600);
    expect(htmlRenderFrameHeight(reference, 728)).toBe(reference.height);
  });

  it("drops a malformed table and compares tables by value", () => {
    expect(
      readHtmlRenderReference({ ...reference, heights: [[728, "x"]] })?.heights,
    ).toBe(undefined);
    const copy = readHtmlRenderReference(JSON.parse(JSON.stringify(measured)))!;
    expect(htmlRenderReferencesEqual(measured, copy)).toBe(true);
    expect(
      htmlRenderReferencesEqual(measured, { ...copy, heights: [[390, 1290]] }),
    ).toBe(false);
  });
});
