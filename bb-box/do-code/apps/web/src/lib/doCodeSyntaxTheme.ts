// do-code: the syntax themes. They are @pierre/theme's pierre-light and pierre-dark with the
// token colours that are hard to read on Do Code's code blocks moved, in the same hue, until
// they reach 4.8:1: in the light theme its yellows, cyans, oranges and greens (2:1 to 3:1 on
// white) are darkened; in the dark one its greys (comments) are lightened. Registered under
// their own names before anything highlights: every highlighter (the shared one in
// syntaxHighlighting.ts and the diff worker pool, which resolves themes here and sends them to
// its workers) resolves them by those names.
import { registerCustomTheme, resolveTheme } from "@pierre/diffs";

export const DO_CODE_LIGHT_SYNTAX_THEME = "do-code-light";
export const DO_CODE_DARK_SYNTAX_THEME = "do-code-dark";

/** What the colours are read against: a code block over the pane, light and dark. */
const LIGHT_CODE_BACKGROUND = "#f4f4f7";
const DARK_CODE_BACKGROUND = "#1d1e27";
const MINIMUM_CONTRAST = 4.8;
const DESATURATE = 0.2;

function channels(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})/i.exec(hex);
  if (match === null) return null;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function luminance([r, g, b]: [number, number, number]): number {
  const linear = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(
  a: [number, number, number],
  b: [number, number, number],
): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const hex = (rgb: [number, number, number]) =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

/**
 * The colour, moved in its own hue (toward black on a light background, toward white on a dark
 * one) until it reads on that background.
 */
export function readableOn(color: string, scheme: "light" | "dark"): string {
  const raw = channels(color);
  const background = channels(
    scheme === "light" ? LIGHT_CODE_BACKGROUND : DARK_CODE_BACKGROUND,
  )!;
  if (raw === null) return color;
  // A fifth less saturated than the editor theme, so code sits under the prose around it.
  const grey = 0.299 * raw[0] + 0.587 * raw[1] + 0.114 * raw[2];
  const rgb = raw.map((c) => grey + (c - grey) * (1 - DESATURATE)) as [
    number,
    number,
    number,
  ];
  if (contrast(rgb, background) >= MINIMUM_CONTRAST)
    return hex(rgb) + color.slice(7);
  let step = 0;
  let next = rgb;
  while (step < 1 && contrast(next, background) < MINIMUM_CONTRAST) {
    step += 0.02;
    next =
      scheme === "light"
        ? [rgb[0] * (1 - step), rgb[1] * (1 - step), rgb[2] * (1 - step)]
        : [
            rgb[0] + (255 - rgb[0]) * step,
            rgb[1] + (255 - rgb[1]) * step,
            rgb[2] + (255 - rgb[2]) * step,
          ];
  }
  return hex(next) + color.slice(7);
}

type TokenRule = { settings?: { foreground?: string } };

function withReadableTokens<T extends TokenRule>(
  rules: readonly T[] | undefined,
  scheme: "light" | "dark",
): T[] | undefined {
  return rules?.map((rule) =>
    rule.settings?.foreground === undefined
      ? rule
      : {
          ...rule,
          settings: {
            ...rule.settings,
            foreground: readableOn(rule.settings.foreground, scheme),
          },
        },
  );
}

function register(
  name: string,
  base: "pierre-light" | "pierre-dark",
  scheme: "light" | "dark",
) {
  registerCustomTheme(name, async () => {
    const theme = await resolveTheme(base);
    const settings = withReadableTokens(
      theme.settings as TokenRule[] | undefined,
      scheme,
    );
    const tokenColors = withReadableTokens(
      theme.tokenColors as TokenRule[] | undefined,
      scheme,
    );
    return {
      ...theme,
      name,
      ...(settings === undefined ? {} : { settings }),
      ...(tokenColors === undefined ? {} : { tokenColors }),
    } as typeof theme;
  });
}

let registered = false;

export function registerDoCodeSyntaxThemes(): void {
  if (registered) return;
  registered = true;
  register(DO_CODE_LIGHT_SYNTAX_THEME, "pierre-light", "light");
  register(DO_CODE_DARK_SYNTAX_THEME, "pierre-dark", "dark");
}

registerDoCodeSyntaxThemes();
