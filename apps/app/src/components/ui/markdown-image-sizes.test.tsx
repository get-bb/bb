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

  it("keeps a first-view frame through decode and uses the learned size on reopen", () => {
    const { image } = renderImage();
    const frame = image.parentElement;
    expect(frame?.className).toContain("aspect-video");
    expect(frame?.className).not.toContain("cursor-zoom-in");
    expect(image.className).toContain("cursor-zoom-in");
    expect(image.classList.contains("w-full")).toBe(false);
    expect(image.getAttribute("loading")).toBe("eager");
    load(image, 180, 180);
    expect(image.parentElement).toBe(frame);
    expect(reservedSize(image)).toBeNull();
    reload();
    expect(reservedSize(renderImage().image)).toBe("180x180");
  });

  it("keeps the first-view frame even when loading fails", () => {
    const { image } = renderImage();
    fireEvent.error(image);
    expect(image.parentElement?.className).toContain("aspect-video");
    expect(recallMarkdownImageSize(SRC)).toBeNull();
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
