import { describe, expect, it } from "vitest";
import {
  builtInPaletteCodeThemes,
  parseVscodeThemeJson,
  resolveCodeTheme,
} from "../src/code-theme.js";

describe("code theme resolution", () => {
  it("gives every built-in palette a distinct light code theme", () => {
    for (const id of Object.keys(builtInPaletteCodeThemes)) {
      const resolved = resolveCodeTheme(null, id);
      expect(resolved.light, id).not.toBe(resolved.dark);
      const shipped = resolved.files[resolved.light];
      if (shipped !== undefined) {
        expect(shipped, id).toMatchObject({
          name: resolved.light,
          type: "light",
        });
      }
    }
    const dracula = resolveCodeTheme(null, "dracula");
    expect(dracula.light).toBe("bb:dracula:light");
    expect(dracula.files["bb:dracula:light"]).toMatchObject({
      type: "light",
      colors: { "editor.background": "#f8f8f2" },
    });
  });

  it("uses the UI theme declaration over the palette fallback", () => {
    expect(
      resolveCodeTheme(
        {
          dark: { name: "bb:ocean:dark", file: { name: "Ocean Dark" } },
          light: { name: "github-light" },
        },
        "nord",
      ),
    ).toEqual({
      dark: "bb:ocean:dark",
      light: "github-light",
      files: { "bb:ocean:dark": { name: "bb:ocean:dark" } },
    });
  });

  it("stamps the registered id onto file JSON so Pierre can resolve it", () => {
    expect(
      resolveCodeTheme({
        dark: {
          name: "bb:ocean:dark",
          file: { name: "Ocean Dark", type: "dark" },
        },
      }).files["bb:ocean:dark"],
    ).toEqual({ name: "bb:ocean:dark", type: "dark" });
  });

  it("rejects theme JSON that has no name", () => {
    expect(parseVscodeThemeJson({ type: "dark" })).toBeNull();
    expect(parseVscodeThemeJson({ name: "Ocean Dark", type: "dark" })).toEqual({
      name: "Ocean Dark",
      type: "dark",
    });
  });

  it("rejects deeply nested theme JSON instead of throwing", () => {
    let nested: unknown = { name: "Deep" };
    for (let depth = 0; depth < 64; depth += 1) {
      nested = { child: nested };
    }
    expect(parseVscodeThemeJson(nested)).toBeNull();
  });
});
