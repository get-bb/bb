import { describe, expect, it } from "vitest";
import { createBrowserBbSdk } from "../src/browser.js";
import { createGuideArea } from "../src/areas/guide.js";
import { createNodeBbSdk } from "../src/node.js";

describe("guide area attachment", () => {
  it("attaches a working local guide to the Node SDK", () => {
    const sdk = createNodeBbSdk({ baseUrl: "http://server" });

    expect(Object.hasOwn(sdk, "guide")).toBe(true);
    expect(sdk.guide.render({ chapter: "threads" }).content).toContain(
      "thread",
    );
  });

  it("does not attach the guide to the browser SDK", () => {
    const sdk = createBrowserBbSdk({ baseUrl: "http://server" });

    expect(Object.hasOwn(sdk, "guide")).toBe(false);
    expect(typeof sdk.threads.list).toBe("function");
  });

  it("serves Japanese guide content when the locale is Japanese", () => {
    const guide = createGuideArea();

    const overview = guide.render({ locale: "ja" }).content;
    expect(overview).toContain("中心となる概念");
    expect(overview).not.toContain("Core concepts");

    const chapter = guide.render({ chapter: "env", locale: "ja-JP" }).content;
    expect(chapter).toContain("環境");
    expect(chapter).not.toContain("Environment commands");
  });

  it("keeps the English guide as the default", () => {
    const guide = createGuideArea();

    expect(guide.render().content).toContain("Core concepts");
    expect(guide.render({ chapter: "threads" }).content).not.toContain(
      "中心となる概念",
    );
  });

  it("localizes the unknown chapter error", () => {
    expect(() =>
      createGuideArea().render({ chapter: "nope", locale: "ja" }),
    ).toThrow(/不明なガイド章/);
  });
});
