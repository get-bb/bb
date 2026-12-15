export interface RasterOptions {
  scale: number;
  background: string;
}

interface SvgIntrinsicSize {
  height: number;
  width: number;
}

const SVG_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function parseFiniteNumber(value: string): number | null {
  if (!SVG_NUMBER_PATTERN.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const MAX_RASTER_DIMENSION = 8192;

export function svgIntrinsicSize(svg: string): SvgIntrinsicSize | null {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName("parsererror").length > 0) return null;

  const width = parseFiniteNumber(root.getAttribute("width") ?? "");
  const height = parseFiniteNumber(root.getAttribute("height") ?? "");
  if (width !== null && height !== null && width > 0 && height > 0) {
    return { width, height };
  }

  const viewBox =
    root
      .getAttribute("viewBox")
      ?.trim()
      .split(/[\s,]+/) ?? [];
  if (viewBox.length !== 4) return null;

  const originX = parseFiniteNumber(viewBox[0] ?? "");
  const originY = parseFiniteNumber(viewBox[1] ?? "");
  const viewBoxWidth = parseFiniteNumber(viewBox[2] ?? "");
  const viewBoxHeight = parseFiniteNumber(viewBox[3] ?? "");
  if (
    originX !== null &&
    originY !== null &&
    viewBoxWidth !== null &&
    viewBoxHeight !== null &&
    viewBoxWidth > 0 &&
    viewBoxHeight > 0
  ) {
    return { width: viewBoxWidth, height: viewBoxHeight };
  }
  return null;
}

export async function rasterizeSvgToPng(
  svg: string,
  options: RasterOptions,
): Promise<string> {
  const size = svgIntrinsicSize(svg);
  if (!size) {
    throw new Error("diagram SVG has no resolvable width/height");
  }
  if (!(options.scale > 0)) {
    throw new Error("raster scale must be positive");
  }

  const scale = Math.min(
    options.scale,
    MAX_RASTER_DIMENSION / Math.max(size.width, size.height),
  );

  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () =>
      reject(new Error("diagram SVG failed to decode for rasterization"));
    image.src = url;
  });

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(size.width * scale);
  canvas.height = Math.ceil(size.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context unavailable");
  if (options.background) {
    ctx.fillStyle = options.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}
