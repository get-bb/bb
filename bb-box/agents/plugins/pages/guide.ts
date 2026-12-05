import { VISUAL_MAX_HEIGHT } from "./contract.ts";

/**
 * How to write a page that reads as part of the app. It is durable-computer's guide for its
 * `visual` tool, with the variables the web app's frame sets on a page (`htmlRenderTheme` in
 * `packages/shared/src/htmlRender.ts`) in place of its own, and with no network.
 *
 * What holds for every page (the colours, what a page can do) is said once, in the prompt
 * section `PAGE_STYLE_SECTION`, which is there while `visual` or `panel` is offered; each
 * tool's description says only how its own frame is laid out.
 */
export const PAGE_STYLE_SECTION = "page-style";

/** What both kinds of page are held to. */
export const PAGE_STYLE = [
  "For every page you draw with `visual` or `panel`:",
  "- Colours are CSS variables set on :root that follow the person's theme and light or dark mode live; use them for every colour: --background, --foreground, --muted, --muted-foreground, --card, --card-foreground, --popover, --popover-foreground, --secondary, --secondary-foreground, --border, --input, --ring, --primary and --primary-foreground (solid buttons), --accent and --accent-foreground (the brand accent), --accent-surface, --accent-surface-foreground, --code-background, --code-foreground, --chart-1 to --chart-6 (a series for charts), --radius, --font-sans, --font-mono.",
  "- Status colours --destructive, --warning, --success and --info each have a -foreground and a -surface. The plain colour is for fills, borders, icons and chart marks, never under text; text is the -foreground, on --background, --card or the pale -surface (a success badge: color var(--success-foreground) on var(--success-surface)). Only --primary and --accent are solid fills that take text, in their -foreground.",
  "- Text is already --foreground in --font-sans at 14px, and body has no margin.",
  "- Scripts and styles run, and the page reaches nothing: no fetch, no script, stylesheet, font or image from another address, no form that goes anywhere, no storage. Draw a chart as inline SVG or on a canvas with your own script; give an image as a data: URL.",
].join("\n");

const SEE_STYLE = `Colours and what a page can do: the ${PAGE_STYLE_SECTION} section.`;

export const VISUAL_GUIDE = [
  "It is shown with no border on the thread's background, as wide as your reply (about 728px on a computer, 360px on a phone), its left edge where your text begins: so no background on html, body or the outermost element, a fluid width with no horizontal padding on the outermost element, and no card, frame or heading banner around the whole page.",
  "A box with a background of its own gets at least 16px of padding and var(--radius) corners.",
  `Let the content set the height: no 100vh, no height:100% on html or body; give a chart a fixed height in pixels. The frame fits the page up to \`height\` and scrolls past it, never taller than ${VISUAL_MAX_HEIGHT}px.`,
  SEE_STYLE,
].join(" ");

export const PANEL_GUIDE = [
  "A panel is a tall, narrow column beside the conversation (about 360 to 480px wide, the height of the window) that scrolls: one column, a fluid width, about 12px of padding, no fixed widths, and no background on html or body.",
  "It is a page and no more: it cannot call you or the thread. To change what it shows, update it.",
  SEE_STYLE,
].join(" ");
