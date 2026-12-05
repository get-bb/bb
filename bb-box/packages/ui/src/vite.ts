/**
 * For a page built with Vite that uses @bb-box/ui: Inter, the face its theme draws text in, asked
 * for as the page's HTML is read rather than once its stylesheet is, so that the page's first
 * text is drawn in Inter and not drawn again when the face arrives (no reflow on load). The
 * font is the page's own file, from bb box's own origin (docs/protocol/4-frames.md), the one
 * its stylesheet names, so it is fetched once.
 *
 *   import { preloadInter } from "@bb-box/ui/vite";
 *   export default defineConfig({ plugins: [react(), preloadInter()] });
 */
interface Asset {
  readonly type: string;
  readonly fileName: string;
}
interface Plugin {
  readonly name: string;
  readonly apply: "build";
  configResolved(config: { readonly base: string }): void;
  readonly transformIndexHtml: {
    readonly order: "post";
    handler(
      html: string,
      context: { readonly bundle?: Readonly<Record<string, Asset>> },
    ): ReadonlyArray<{
      tag: string;
      attrs: Record<string, string | boolean>;
      injectTo: "head";
    }>;
  };
}

/** The Latin letters of Inter's upright variable face: the file nearly every page draws with. */
const latin = /(^|\/)inter-latin-wght-normal-[^/]*\.woff2$/;

export function preloadInter(): Plugin {
  let base = "/";
  return {
    name: "bb-box-preload-inter",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        const font = Object.values(bundle ?? {}).find(
          (asset) => asset.type === "asset" && latin.test(asset.fileName),
        );
        if (font === undefined)
          throw new Error("bb box: Inter's Latin face is not in the build.");
        return [
          {
            tag: "link",
            attrs: {
              rel: "preload",
              href: base + font.fileName,
              as: "font",
              type: "font/woff2",
              // A font is fetched in CORS mode, so its preload must be too, or it is fetched twice.
              crossorigin: true,
            },
            injectTo: "head",
          },
        ];
      },
    },
  };
}
