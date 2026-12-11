// @vitest-environment jsdom

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LazyMarkdownHtml } from "./lazy-markdown-html";
import { MarkdownPreview } from "./markdown-preview";
import {
  recallMarkdownImageSize,
  rememberMarkdownImageSize,
  resetMarkdownImageSizesForTest,
} from "./markdown-image-sizes";

const SRC = "https://example.com/chart.png";

await LazyMarkdownHtml.preload();

function reservedSize(image: HTMLImageElement) {
  const width = image.style.getPropertyValue("--markdown-image-width");
  const height = image.style.getPropertyValue("--markdown-image-height");
  return width === "" && height === "" ? null : `${width}x${height}`;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetMarkdownImageSizesForTest();
});

function renderImage(content = `![chart](${SRC})`) {
  const view = render(<MarkdownPreview allowHtml content={content} />);
  const image = view.container.querySelector("img");
  if (image === null) throw new Error("image not rendered");
  return { ...view, image };
}

function load(image: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(image, "naturalWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(image, "naturalHeight", {
    configurable: true,
    value: height,
  });
  fireEvent.load(image);
}

function reload() {
  cleanup();
  resetMarkdownImageSizesForTest();
}

describe("remembered Markdown image sizes", () => {
  it("reserves an image's last loaded size after a reload, within the same limits as the loaded image", () => {
    const first = renderImage();
    expect(reservedSize(first.image)).toBeNull();
    load(first.image, 1600, 900);
    reload();

    const { image } = renderImage();
    expect(reservedSize(image)).toBe("1600x900");
  });

  it("takes no space until a never-seen image reports its size", () => {
    const { image } = renderImage();
    expect(image.className).toContain("[contain:size]");
    expect(image.className).toContain("[contain-intrinsic-size:0_0]");
    load(image, 1600, 900);
    expect(image.className).not.toContain("[contain-intrinsic-size:0_0]");
    expect(reservedSize(image)).toBe("1600x900");
  });

  it("shows a never-seen image at its own size when it fails or reports no size", () => {
    const failed = renderImage();
    fireEvent.error(failed.image);
    expect(failed.image.className).not.toContain("[contain:size]");
    reload();
    const unsized = renderImage();
    load(unsized.image, 0, 0);
    expect(unsized.image.className).not.toContain("[contain:size]");
  });

  it("follows the image when it loads at a different size", () => {
    rememberMarkdownImageSize(SRC, { width: 1600, height: 900 });
    const { image } = renderImage();
    load(image, 800, 800);
    expect(reservedSize(image)).toBe("800x800");
    reload();
    expect(recallMarkdownImageSize(SRC)).toEqual({ width: 800, height: 800 });
  });

  it("drops the reserved size of an image that fails to load", () => {
    rememberMarkdownImageSize(SRC, { width: 1600, height: 900 });
    const { image } = renderImage();
    fireEvent.error(image);
    expect(reservedSize(image)).toBeNull();
    reload();
    expect(recallMarkdownImageSize(SRC)).toBeNull();
  });

  it("gives a remembered image explicit dimensions before it loads lazily", () => {
    rememberMarkdownImageSize(SRC, { width: 1600, height: 900 });
    const { image } = renderImage();
    expect(image.getAttribute("width")).toBe("1600");
    expect(image.getAttribute("height")).toBe("900");
    expect(image.getAttribute("loading")).toBe("lazy");
  });

  it("loads a never-seen image right away instead of lazily into an unsized box", () => {
    const { image } = renderImage();
    expect(image.getAttribute("loading")).toBe("eager");
    expect(image.getAttribute("width")).toBeNull();
    load(image, 1600, 900);
    expect(image.getAttribute("width")).toBe("1600");
    expect(image.getAttribute("height")).toBe("900");
  });

  it("leaves images the author sized alone", () => {
    rememberMarkdownImageSize(SRC, { width: 1600, height: 900 });
    const { image } = renderImage(`<img src="${SRC}" width="320" alt="x">`);
    expect(reservedSize(image)).toBeNull();
    expect(image.getAttribute("width")).toBe("320");
  });

  it("keeps the 500 most recently learned sizes and skips inline data", () => {
    for (let index = 0; index <= 500; index += 1) {
      rememberMarkdownImageSize(`https://example.com/${index}.png`, {
        width: 10,
        height: 10,
      });
    }
    rememberMarkdownImageSize("data:image/png;base64,AAAA", {
      width: 10,
      height: 10,
    });
    reload();
    expect(recallMarkdownImageSize("https://example.com/0.png")).toBeNull();
    expect(recallMarkdownImageSize("https://example.com/1.png")).not.toBeNull();
    expect(
      recallMarkdownImageSize("https://example.com/500.png"),
    ).not.toBeNull();
    expect(recallMarkdownImageSize("data:image/png;base64,AAAA")).toBeNull();
  });
});
