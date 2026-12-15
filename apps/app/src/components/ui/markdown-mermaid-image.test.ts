// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { rasterizeSvgToPng, svgIntrinsicSize } from "./markdown-mermaid-image";

function stubRaster({ failLoad = false }: { failLoad?: boolean } = {}) {
  const ctx = {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    fillStyle: "",
  };
  const originalImage = globalThis.Image;
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;

  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      if (failLoad) this.onerror?.();
      else this.onload?.();
    }
  }
  vi.stubGlobal("Image", FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    "data:image/png;base64,RASTER",
  );

  return {
    ctx,
    restore: () => {
      globalThis.Image = originalImage;
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
      vi.unstubAllGlobals();
    },
  };
}

describe("svgIntrinsicSize", () => {
  it("prefers numeric width/height attributes", () => {
    expect(
      svgIntrinsicSize('<svg width="480" height="240" viewBox="0 0 10 10"/>'),
    ).toEqual({ width: 480, height: 240 });
  });

  it("falls back to viewBox when attributes are percentages", () => {
    expect(
      svgIntrinsicSize(
        '<svg width="100%" height="100%" viewBox="0 0 120 60"/>',
      ),
    ).toEqual({ width: 120, height: 60 });
  });

  it("accepts comma-separated viewBox", () => {
    expect(svgIntrinsicSize('<svg viewBox="0,0,80,40"/>')).toEqual({
      width: 80,
      height: 40,
    });
  });

  it("accepts finite negative and zero viewBox origins", () => {
    expect(svgIntrinsicSize('<svg viewBox="-10 -20 120 60"/>')).toEqual({
      width: 120,
      height: 60,
    });
    expect(svgIntrinsicSize('<svg viewBox="0 0 120 60"/>')).toEqual({
      width: 120,
      height: 60,
    });
  });

  it("rejects an SVG that pins no size", () => {
    expect(svgIntrinsicSize("<svg/>")).toBeNull();
    expect(svgIntrinsicSize('<svg width="100%"/>')).toBeNull();
  });

  it("rejects a parse-error document", () => {
    expect(svgIntrinsicSize("<svg")).toBeNull();
  });

  it.each([
    '<svg width="100px" height="50"/>',
    '<svg width="100junk" height="50"/>',
    '<svg width="100" height="50% junk"/>',
    '<svg viewBox="0 0 100px 50"/>',
    '<svg viewBox="0 0 100 50junk"/>',
    '<svg viewBox="0 0 100 50 trailing"/>',
  ])("rejects numeric parsing leftovers in %s", (svg) => {
    expect(svgIntrinsicSize(svg)).toBeNull();
  });

  it.each([
    '<svg viewBox="invalid 0 100 50"/>',
    '<svg viewBox="0 NaN 100 50"/>',
    '<svg viewBox="Infinity 0 100 50"/>',
    '<svg viewBox="0 -Infinity 100 50"/>',
  ])("rejects an invalid viewBox origin in %s", (svg) => {
    expect(svgIntrinsicSize(svg)).toBeNull();
  });
});

describe("rasterizeSvgToPng", () => {
  let restore: (() => void) | undefined;
  beforeEach(() => {
    restore?.();
    restore = undefined;
  });

  it("scales by the requested factor and paints the background", async () => {
    const { ctx, restore: done } = stubRaster();
    restore = done;
    const dataUrl = await rasterizeSvgToPng('<svg width="100" height="50"/>', {
      scale: 2,
      background: "#000",
    });
    expect(dataUrl).toBe("data:image/png;base64,RASTER");
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 200, 100);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      200,
      100,
    );
  });

  it("caps the longest side at 8192 px", async () => {
    const { ctx, restore: done } = stubRaster();
    restore = done;
    await rasterizeSvgToPng('<svg width="10000" height="100"/>', {
      scale: 2,
      background: "#000",
    });
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 8192, 82);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      8192,
      82,
    );
  });

  it("an empty background leaves the canvas unfilled", async () => {
    const { ctx, restore: done } = stubRaster();
    restore = done;
    await rasterizeSvgToPng('<svg width="10" height="10"/>', {
      scale: 2,
      background: "",
    });
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(ctx.fillStyle).toBe("");
  });

  it("rejects when the SVG pins no size", async () => {
    const { restore: done } = stubRaster();
    restore = done;
    await expect(
      rasterizeSvgToPng("<svg/>", { scale: 2, background: "#000" }),
    ).rejects.toThrow("no resolvable width/height");
  });

  it("rejects when a canvas 2d context is unavailable", async () => {
    const { restore: done } = stubRaster();
    restore = done;
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);

    await expect(
      rasterizeSvgToPng('<svg width="10" height="10"/>', {
        scale: 2,
        background: "#000",
      }),
    ).rejects.toThrow("canvas 2d context unavailable");
  });

  it("rejects when the image fails to decode", async () => {
    const { restore: done } = stubRaster({ failLoad: true });
    restore = done;
    await expect(
      rasterizeSvgToPng('<svg width="10" height="10"/>', {
        scale: 2,
        background: "#000",
      }),
    ).rejects.toThrow("failed to decode");
  });
});
