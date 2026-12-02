import { describe, expect, it } from "vite-plus/test";

import { readBundle } from "./PluginsInstall";

describe("readBundle", () => {
  it("reads the file `docode plugin pack` writes", () => {
    const bundle = readBundle(
      JSON.stringify({
        manifest: { id: "word-count", name: "Word count", version: "0.1.0" },
        code: "export default () => {}",
        frames: { "panel.html": "<p>hi</p>" },
      }),
    );
    expect(bundle.manifest.id).toBe("word-count");
    expect(Object.keys(bundle.frames ?? {})).toEqual(["panel.html"]);
  });

  it("says plainly what is wrong with a file that is not a plugin", () => {
    expect(() => readBundle("not json")).toThrow(/not JSON/);
    expect(() => readBundle("{}")).toThrow(/no manifest/);
    expect(() => readBundle(JSON.stringify({ manifest: { id: "Has Spaces" } }))).toThrow(/no id/);
    expect(() => readBundle(JSON.stringify({ manifest: { id: "ok" }, code: 3 }))).toThrow(
      /not one module/,
    );
  });
});
