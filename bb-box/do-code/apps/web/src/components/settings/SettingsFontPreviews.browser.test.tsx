import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";

import { CodeFontPreview } from "./SettingsFontPreviews";

// do-code: no blue in the chrome. The diff preview on Appearance marks its file as modified in
// ink, as every diff does, not in the diff theme's #009fff (light) or #69b1ff (dark). Syntax
// colours are the theme's and stay.
describe("Appearance's diff preview", () => {
  it.each(["light", "dark"] as const)(
    "marks a modified file in ink (%s)",
    async (scheme) => {
      document.documentElement.style.colorScheme = scheme;
      await using screen = await render(<CodeFontPreview />, { router: false });
      const mark = await expect
        .poll(
          () =>
            [...screen.container.querySelectorAll("*")]
              .map(
                (el) =>
                  el.shadowRoot?.querySelector("[data-change-icon]") ?? null,
              )
              .find((el) => el !== null) ?? null,
          { timeout: 15_000 },
        )
        .not.toBeNull()
        .then(() =>
          [...screen.container.querySelectorAll("*")]
            .map(
              (el) =>
                el.shadowRoot?.querySelector("[data-change-icon]") ?? null,
            )
            .find((el) => el !== null)!,
        );
      expect(["rgb(0, 159, 255)", "rgb(105, 177, 255)"]).not.toContain(
        getComputedStyle(mark).color,
      );
      document.documentElement.style.colorScheme = "";
    },
  );
});
