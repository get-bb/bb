import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import "../index.css";

import { ComposerControl } from "./chat/ComposerControl";

// do-code: a keyboard user sees where she is. Two places showed no ring:
// - the composer's controls, which Settings, General's default model picker is drawn with:
//   Tailwind's `outline-none` leaves `--tw-outline-style: none`, which `outline-2` then reads;
// - the open thread's row in the sidebar: its shadow, `none`, made the row's whole box-shadow
//   (the ring is one of its layers) invalid.
async function tabTo(container: HTMLElement, target: HTMLElement) {
  container.querySelector<HTMLButtonElement>("[data-before]")!.focus();
  await userEvent.tab();
  expect(document.activeElement).toBe(target);
  expect(target.matches(":focus-visible")).toBe(true);
}

describe("Focus rings", () => {
  it("on the composer's controls (the default model picker)", async () => {
    await using screen = await render(
      <div>
        <button type="button" data-before>
          before
        </button>
        <ComposerControl data-target>Echo</ComposerControl>
      </div>,
      { router: false },
    );
    const target =
      screen.container.querySelector<HTMLElement>("[data-target]")!;
    await tabTo(screen.container, target);
    const style = getComputedStyle(target);
    expect(style.outlineStyle).toBe("solid");
    expect(style.outlineWidth).toBe("2px");
  });

  it("on the open thread's row in the sidebar", async () => {
    // The open row's classes, as Sidebar.tsx gives them (rowSurfaceClassName, isActive).
    await using screen = await render(
      <div className="bg-sidebar">
        <button type="button" data-before>
          before
        </button>
        <div
          role="button"
          tabIndex={0}
          aria-current="page"
          data-target
          className="group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-lg text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring bg-sidebar-row-active text-sidebar-foreground shadow-(--sidebar-row-active-shadow)"
        >
          Plan the pricing cache
        </div>
      </div>,
      { router: false },
    );
    const target =
      screen.container.querySelector<HTMLElement>("[data-target]")!;
    await tabTo(screen.container, target);
    const shadow = getComputedStyle(target).boxShadow;
    expect(shadow).not.toBe("none");
    // The ring: 2px, inset, in the focus colour (not a transparent layer).
    expect(shadow).toMatch(
      /(oklab|rgb)\([^)]*\/ 0\.\d+\) 0px 0px 0px 2px inset/,
    );
  });
});
