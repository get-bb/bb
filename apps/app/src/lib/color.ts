interface SrgbColor {
  alpha: number;
  blue: number;
  green: number;
  red: number;
}

let srgbCanvasContext: CanvasRenderingContext2D | null | undefined;

export function toSrgbColor(color: string): string {
  if (srgbCanvasContext === undefined) {
    srgbCanvasContext =
      document.createElement("canvas").getContext("2d", {
        willReadFrequently: true,
      }) ?? null;
  }
  const ctx = srgbCanvasContext;
  if (!ctx) return color;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a === 255
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

export function opaqueColorLuminance(color: string): number | null {
  const rgbPattern = /^rgb\((\d+), (\d+), (\d+)\)$/u;
  const rgb =
    rgbPattern.exec(color) ??
    (globalThis.CSS?.supports("color", color)
      ? rgbPattern.exec(toSrgbColor(color))
      : null);
  if (!rgb) return null;
  const [red, green, blue] = rgb.slice(1).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function toSrgbRgba(color: string): SrgbColor {
  const normalized = toSrgbColor(color);
  const match = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/u.exec(
    normalized,
  );
  if (!match) return { alpha: 1, blue: 0, green: 0, red: 0 };
  return {
    alpha: Number(match[4] ?? 1),
    red: Number(match[1]),
    green: Number(match[2]),
    blue: Number(match[3]),
  };
}

function compositeOver(top: SrgbColor, bottom: SrgbColor): SrgbColor {
  const alpha = top.alpha + bottom.alpha * (1 - top.alpha);
  if (alpha === 0) return { alpha: 0, blue: 0, green: 0, red: 0 };
  return {
    alpha,
    red:
      (top.red * top.alpha + bottom.red * bottom.alpha * (1 - top.alpha)) /
      alpha,
    green:
      (top.green * top.alpha + bottom.green * bottom.alpha * (1 - top.alpha)) /
      alpha,
    blue:
      (top.blue * top.alpha + bottom.blue * bottom.alpha * (1 - top.alpha)) /
      alpha,
  };
}

export function resolveElementBackgroundColor(host?: Element | null): string {
  const chain: SrgbColor[] = [];
  let element: HTMLElement | null =
    host instanceof HTMLElement ? host : document.body;
  while (element !== null) {
    const color = toSrgbRgba(getComputedStyle(element).backgroundColor);
    chain.push(color);
    if (color.alpha === 1) break;
    element = element.parentElement;
  }
  const result = chain
    .reverse()
    .reduce((bottom, top) => compositeOver(top, bottom), {
      alpha: 0,
      blue: 0,
      green: 0,
      red: 0,
    });
  return `rgb(${Math.round(result.red)}, ${Math.round(result.green)}, ${Math.round(result.blue)})`;
}
