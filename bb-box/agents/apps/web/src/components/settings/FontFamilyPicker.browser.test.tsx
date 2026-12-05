import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

const families = vi.hoisted(() => {
  const families = [
    "Arial",
    "Courier New",
    "Fira Code",
    "Georgia",
    "Helvetica",
    "JetBrains Mono",
    "Menlo",
    "Times New Roman",
  ];
  // The picker decides at module load whether the engine can list fonts.
  Object.assign(window, {
    queryLocalFonts: async () => families.map((family) => ({ family })),
  });
  return families;
});

vi.mock("../../appearanceFonts", () => ({
  isMonospaceFamily: () => true,
  queryInstalledFontFamilies: async () => ({ status: "granted", families }),
}));

import { discoverInstalledFonts, FontFamilyPicker } from "./FontFamilyPicker";

describe("FontFamilyPicker", () => {
  it("filters the installed families and selects one", async () => {
    const onSelect = vi.fn();
    await act(() => discoverInstalledFonts());
    await using _screen = await render(
      <FontFamilyPicker
        ariaLabel="Code font"
        defaultFamily="Menlo"
        selectedFamily=""
        onSelect={onSelect}
      />,
    );

    await page.getByRole("button", { name: /Code font/ }).click();
    const input = document.querySelector<HTMLInputElement>(
      'input[placeholder="Search fonts…"]',
    );
    expect(input).not.toBeNull();
    await userEvent.type(input!, "co");
    await expect
      .poll(() =>
        [...document.querySelectorAll('[role="option"]')].map(
          (o) => o.textContent,
        ),
      )
      .toEqual(["Courier New", "Fira Code"]);

    await page.getByRole("option", { name: "Fira Code" }).click();
    expect(onSelect).toHaveBeenCalledWith("Fira Code");
  });
});
