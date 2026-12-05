/**
 * bb box's theme: BB's look as an Astryx theme, from the design in spikes/bb-look-opus
 * (docs/restyle.md). Every value is BB's own (apps/app/src/components/ui/theme.css in the
 * repository's root), mapped to the Astryx token that plays the same part. BB derives its
 * neutrals by mixing ink into the canvas; the mixes are written out here as the oklch they
 * resolve to, so the theme is plain values. A pair is [light, dark].
 *
 * This is the source. Pages take the built theme (`built/bb.js` and `built/bb.css`, as Astryx's
 * own theme packages ship theirs): after a change here, `pnpm build:theme` in packages/ui, and
 * commit what it writes. `pnpm typecheck` fails while the two differ.
 */
import {
  defineSyntaxTheme,
  defineTheme,
  type TokenValue,
} from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";
// Astryx's own icons for its components (a select's chevron, a dialog's close), as neutral has
// them. Named here so that the built theme takes them from neutral's built entry.
import { neutralIconRegistry } from "@astryxdesign/theme-neutral/built";

/** BB's canvas and ink, light and dark (--canvas, --ink). */
const canvas = { light: 1, dark: 0.195 };
const ink = { light: 0.3211, dark: 0.81 };

/** Gray at a lightness. */
const gray = (lightness: number, alpha?: number) =>
  `oklch(${lightness.toFixed(4)} 0 0${alpha === undefined ? "" : ` / ${alpha}`})`;

/**
 * `color-mix(in oklch, var(--ink) <light>%, var(--canvas))` and the dark one: BB's neutral
 * ramp. Achromatic, so the mix is a lightness between the two.
 */
const mix = (light: number, dark: number): [string, string] => [
  gray(canvas.light + (ink.light - canvas.light) * (light / 100)),
  gray(canvas.dark + (ink.dark - canvas.dark) * (dark / 100)),
];

/** Ink over whatever is under it, at an alpha (BB's --state-hover and the like). */
const inkAlpha = (light: number, dark: number): [string, string] => [
  gray(ink.light, light / 100),
  gray(ink.dark, dark / 100),
];

/** BB's colors, by its own names. */
export const bb = {
  canvas: [gray(canvas.light), gray(canvas.dark)],
  ink: [gray(ink.light), gray(ink.dark)],
  primary: [gray(0.27), gray(0.82)],
  primaryForeground: [gray(1), gray(0.2178)],
  secondary: mix(8, 13),
  muted: mix(11, 16),
  mutedForeground: [gray(0.44), gray(0.78)],
  subtleForeground: [gray(0.5), gray(0.68)],
  stateHover: inkAlpha(5.9, 13.8),
  stateActive: inkAlpha(11.8, 22.5),
  border: mix(14, 19.4),
  borderSeam: mix(9.5, 11),
  input: mix(29.5, 32.6),
  recessedSoft: mix(4.2, 4.2),
  sidebar: mix(2.2, 4.3),
  sidebarAccent: mix(8, 12),
  sidebarBorder: mix(14, 18.1),
  destructive: ["oklch(0.45 0.19 25.86)", "oklch(0.56 0.19 22.17)"],
  destructiveText: ["oklch(0.45 0.19 25.86)", "oklch(0.65 0.16 22)"],
  success: ["oklch(0.7 0.15 155)", "oklch(0.74 0.15 155)"],
  successText: ["oklch(0.53 0.14 155)", "oklch(0.74 0.15 155)"],
  warning: ["oklch(0.7 0.16 50)", "oklch(0.75 0.16 50)"],
  warningText: ["oklch(0.55 0.14 50)", "oklch(0.75 0.16 50)"],
  attention: ["oklch(0.74 0.15 80)", "oklch(0.8 0.15 80)"],
  accentBlue: ["oklch(0.55 0.1 250)", "oklch(0.72 0.09 250)"],
} satisfies Record<string, [string, string]>;

/** A color of BB's at an alpha, light and dark. */
const withAlpha = (
  [light, dark]: [string, string],
  alpha: number,
): TokenValue => [
  `color-mix(in oklab, ${light} ${alpha}%, transparent)`,
  `color-mix(in oklab, ${dark} ${alpha}%, transparent)`,
];

/**
 * BB's code colors (markdown-code-highlight.css there): identifiers in ink, signs and comments
 * in its gray tiers, a low-chroma hue only for keywords, strings, types and entities.
 */
const bbSyntax = defineSyntaxTheme({
  name: "bb",
  tokens: {
    keyword: ["oklch(0.5 0.16 18)", "oklch(0.74 0.14 18)"],
    string: ["oklch(0.46 0.1 150)", "oklch(0.78 0.12 150)"],
    comment: bb.subtleForeground,
    number: ["oklch(0.5 0.12 250)", "oklch(0.76 0.11 250)"],
    function: bb.ink,
    type: ["oklch(0.5 0.12 250)", "oklch(0.76 0.11 250)"],
    variable: bb.ink,
    operator: bb.mutedForeground,
    constant: ["oklch(0.5 0.12 250)", "oklch(0.76 0.11 250)"],
    tag: ["oklch(0.47 0.13 292)", "oklch(0.78 0.12 292)"],
    attribute: ["oklch(0.46 0.1 264)", "oklch(0.78 0.1 264)"],
    property: ["oklch(0.46 0.1 264)", "oklch(0.78 0.1 264)"],
    punctuation: bb.mutedForeground,
    background: ["transparent", "transparent"],
  },
});

/** BB's shadows (--shadow-xs, --shadow-md, --shadow-lg): a 2px drop under a soft blur. */
const shadow = (light: string, dark: string) =>
  `light-dark(${light}, ${dark})`.replace(/\s+/g, " ");

export const bbTheme = defineTheme({
  name: "bb",
  extends: neutralTheme,
  icons: neutralIconRegistry,

  // Inter, at BB's denser desktop sizes: 13px for text (Tailwind's text-sm there), 12px for
  // what supports it, 15px for a title in a message, 24px for a page's one heading.
  typography: {
    scale: { base: 13, ratio: 1.15 },
    body: {
      family: "Inter Variable",
      fallbacks: "Inter, -apple-system, BlinkMacSystemFont, sans-serif",
    },
    heading: { weight: "semibold", weights: { 3: "semibold", 4: "semibold" } },
    code: {
      family: "ui-monospace",
      fallbacks:
        'SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    },
  },
  motion: { fast: 150, medium: 220, slow: 500, ratio: 0.75 },
  syntax: bbSyntax,

  // BB's chrome, which Astryx has no role for: the sidebar a step into the canvas, the rail a
  // step further, the open row's fill, the faint seam under a header, a user's message.
  localTokens: {
    "--bb-sidebar": bb.sidebar,
    "--bb-sidebar-accent": bb.sidebarAccent,
    "--bb-sidebar-border": bb.sidebarBorder,
    "--bb-rail": [
      `color-mix(in oklab, ${bb.ink[0]} 6%, ${bb.sidebar[0]})`,
      `color-mix(in oklab, ${bb.ink[1]} 6%, ${bb.sidebar[1]})`,
    ],
    "--bb-border-seam": bb.borderSeam,
    "--bb-state-active": bb.stateActive,
    "--bb-muted": bb.muted,
    "--bb-muted-foreground": bb.mutedForeground,
    "--bb-message": inkAlpha(6, 6),
    "--bb-scrim": [gray(canvas.light, 0.92), gray(canvas.dark, 0.92)],
  },

  tokens: {
    // Surfaces: BB has one canvas for the page, its cards and its menus; depth is a border and
    // a shadow, not a lighter gray. The sidebar is a step of ink into the canvas.
    "--color-background-body": bb.canvas,
    "--color-background-surface": bb.canvas,
    "--color-background-card": bb.canvas,
    "--color-background-popover": bb.canvas,
    "--color-background-muted": bb.recessedSoft,
    "--color-background-inverted": bb.primary,

    "--color-accent": bb.primary,
    "--color-accent-muted": withAlpha(bb.primary, 14),
    "--color-on-accent": bb.primaryForeground,
    "--color-neutral": inkAlpha(8, 13),
    "--color-overlay": ["oklch(0 0 0 / 0.4)", "oklch(0 0 0 / 0.6)"],
    "--color-overlay-hover": bb.stateHover,
    "--color-overlay-pressed": bb.stateActive,

    // Text: ink, then BB's subtle tier for what is read but secondary.
    "--color-text-primary": bb.ink,
    "--color-text-secondary": bb.subtleForeground,
    "--color-text-disabled": inkAlpha(40, 40),
    "--color-text-accent": bb.primary,
    "--color-icon-primary": bb.ink,
    "--color-icon-secondary": bb.mutedForeground,
    "--color-icon-accent": bb.primary,
    "--color-icon-disabled": inkAlpha(40, 40),

    // Status: BB's own, which stay quiet beside the grays.
    "--color-success": bb.success,
    "--color-success-muted": withAlpha(bb.success, 14),
    "--color-text-success": bb.successText,
    "--color-on-success-muted": bb.successText,
    "--color-warning": bb.warning,
    "--color-warning-muted": withAlpha(bb.warning, 14),
    "--color-text-warning": bb.warningText,
    "--color-on-warning-muted": bb.warningText,
    "--color-error": bb.destructive,
    "--color-error-muted": withAlpha(bb.destructive, 8),
    "--color-text-error": bb.destructiveText,
    "--color-on-error-muted": bb.destructiveText,
    "--color-info": bb.accentBlue,
    "--color-info-muted": withAlpha(bb.accentBlue, 12),
    "--color-text-info": bb.accentBlue,
    "--color-on-info-muted": bb.accentBlue,

    // Lines: BB's border, and its input's stronger one.
    "--color-border": bb.border,
    "--color-border-emphasized": bb.input,
    "--color-skeleton": bb.secondary,
    "--color-track": bb.border,
    "--color-background-gray": withAlpha(bb.muted, 40),
    "--color-text-gray": bb.subtleForeground,
    "--color-border-gray": bb.border,

    // Radii: BB's --radius is 8px; a control is 6px (rounded-md), a card 8px (rounded-lg), a
    // message bubble and the composer 12px (rounded-xl).
    "--radius-inner": "4px",
    "--radius-element": "6px",
    "--radius-container": "8px",
    "--radius-page": "12px",
    "--radius-chat": "12px",

    // Type sizes, as BB's Tailwind scale with its overrides.
    "--font-size-2xs": "0.625rem",
    "--font-size-xs": "0.6875rem",
    "--font-size-sm": "0.75rem",
    "--font-size-base": "0.8125rem",
    "--font-size-lg": "0.9375rem",
    "--font-size-xl": "1.125rem",
    "--font-size-2xl": "1.5rem",
    "--text-heading-1-size": "var(--font-size-2xl)",
    "--text-heading-1-leading": "1.3333",
    "--text-heading-2-size": "var(--font-size-lg)",
    "--text-heading-2-leading": "1.4667",
    "--text-heading-3-size": "var(--font-size-base)",
    "--text-heading-3-leading": "1.4286",
    "--text-body-leading": "1.4286",
    "--text-supporting-size": "var(--font-size-sm)",
    "--text-supporting-leading": "1.3333",
    "--text-label-size": "var(--font-size-base)",
    "--text-code-size": "var(--font-size-sm)",

    "--shadow-low": shadow(
      "0px 2px 0px 0px hsl(0 0% 20% / 0.07)",
      "0px 2px 0px 0px hsl(0 0% 0% / 0.2)",
    ),
    "--shadow-med": shadow(
      "0px 2px 0px 0px hsl(0 0% 20% / 0.15), 0px 2px 4px -1px hsl(0 0% 20% / 0.15)",
      "0px 2px 0px 0px hsl(0 0% 0% / 0.3), 0px 2px 4px -1px hsl(0 0% 0% / 0.5)",
    ),
    "--shadow-high": shadow(
      "0px 2px 0px 0px hsl(0 0% 20% / 0.15), 0px 8px 10px -1px hsl(0 0% 20% / 0.15)",
      "0px 2px 0px 0px hsl(0 0% 0% / 0.35), 0px 8px 10px -1px hsl(0 0% 0% / 0.55)",
    ),
  },

  components: {
    // BB's buttons: 13px medium, 6px corners; the secondary one is an outline on the canvas
    // (BB's "outline"), the ghost one only a hover tint.
    button: {
      base: { fontWeight: "500", borderRadius: "var(--radius-element)" },
      "size:sm": { fontSize: "var(--font-size-sm)" },
      "variant:secondary": {
        backgroundColor: "var(--color-background-surface)",
        boxShadow: "inset 0 0 0 1px var(--color-border-emphasized)",
        ":hover": { backgroundColor: "var(--color-overlay-hover)" },
      },
      "variant:ghost": {
        ":hover": { backgroundColor: "var(--color-overlay-hover)" },
      },
    },
    // A quiet tag beside a name ("server", "Owner"): 10px, a hairline, a faint fill.
    badge: {
      base: {
        height: "auto",
        padding: "2px 6px",
        borderRadius: "var(--radius-inner)",
        fontSize: "var(--font-size-2xs)",
        lineHeight: "10px",
        fontWeight: "400",
        boxShadow: "inset 0 0 0 1px var(--color-border)",
      },
      "variant:neutral": {
        backgroundColor: "var(--color-background-gray)",
        color: "var(--color-text-secondary)",
      },
    },
    // Cards are flat: a border, no shadow (a menu keeps its shadow).
    card: {
      base: {
        boxShadow: "none",
        border: "1px solid var(--color-border)",
      },
    },
    // A field's label sits over it at text size, medium, as BB's.
    "field-label": {
      base: { fontWeight: "500" },
    },
    "text-input": {
      base: { borderRadius: "var(--radius-element)" },
    },
    // A fenced block in a message: one faint tinted box, its language small at the top.
    "code-block": {
      base: {
        backgroundColor: "var(--bb-message)",
        borderRadius: "var(--radius-element)",
      },
    },
    "code-block-header": {
      base: {
        backgroundColor: "transparent",
        padding: "4px 4px 0 12px",
        borderBottom: "0",
      },
    },
    "code-block-title": {
      base: {
        color: "var(--bb-muted-foreground)",
        fontWeight: "400",
        textTransform: "uppercase",
      },
    },
    switch: {
      base: { "--color-background-gray": "var(--color-border-emphasized)" },
    },
  },
});
