// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import type { PluginBoundThreadAction } from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { ThreadActionMenuRows } from "./ThreadActionMenuItems";
import {
  toNativeChromeMenu,
  type ThreadActionMenuEntry,
  type ThreadActionMenuModel,
} from "./thread-action-menu-model";

function action(
  fields: Partial<PluginBoundThreadAction> & { label: string },
): PluginBoundThreadAction {
  return { icon: "Pin", run: vi.fn(async () => undefined), ...fields };
}

const notifications: ThreadActionMenuEntry = {
  key: "push-notifications/notifications",
  group: "1_state",
  action: action({
    label: "Notifications",
    detail: "Needs input only",
    icon: "BellDot",
    choices: {
      heading: "Notify me about",
      hint: "Limited by a parent thread",
      items: [
        { id: "default", label: "Same as default", selected: true },
        { id: "all", label: "All activity" },
        { id: "muted", label: "Muted", disabled: true },
      ],
    },
  }),
};

const model: ThreadActionMenuModel = {
  target: "thread:thr_1",
  sections: [
    [
      {
        key: "bb--core/copyLink",
        group: "0_open",
        action: action({ label: "Copy link", icon: "Copy" }),
      },
      {
        key: "bb--core/newThreadInEnvironment",
        group: "0_open",
        action: action({
          label: "New thread in environment",
          experimental_shortLabel: "New thread here",
          icon: "MessageSquarePlus",
        }),
      },
    ],
    [
      {
        key: "bb--core/pin",
        group: "1_state",
        action: action({ label: "Pin" }),
      },
      notifications,
    ],
    [
      {
        key: "bb--core/delete",
        group: "9_danger",
        action: action({
          label: "Delete",
          icon: "Trash2",
          variant: "destructive",
        }),
      },
      {
        key: "bb--core/archive",
        group: "9_danger",
        action: action({ label: "Archive", icon: "Archive", disabled: true }),
      },
    ],
  ],
};

function renderWebMenu(drawerStep: string | null) {
  render(
    <CompactViewportOverrideProvider isCompactViewport={false}>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Thread actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <ThreadActionMenuRows
            groups={model.sections}
            surface="dropdown"
            isDrawer
            drawerStep={drawerStep}
            onDrawerStepChange={() => undefined}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </CompactViewportOverrideProvider>,
  );
  return screen.getByRole("menu");
}

describe("thread menu parity between the web and native renderers", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the same rows, states and accessible names", () => {
    const menu = renderWebMenu(null);
    const webRows = within(menu)
      .getAllByRole("menuitem")
      .map((row) => ({
        name: row.textContent?.replace(/\s+/gu, " ").trim(),
        disabled: row.getAttribute("aria-disabled") === "true",
      }));
    const nativeRows = toNativeChromeMenu(model)
      .flat()
      .map((row) => ({
        name: row.accessibilityLabel ?? row.label,
        disabled: row.disabled === true,
        hasChoices: row.children !== undefined,
      }));

    expect(nativeRows.map((row) => row.disabled)).toEqual(
      webRows.map((row) => row.disabled),
    );
    expect(webRows.map((row) => row.name)).toEqual([
      "Copy link",
      "New thread in environment",
      "Pin",
      "Notifications, Needs input only",
      "Delete",
      "Archive",
    ]);
    expect(nativeRows.map((row) => row.name)).toEqual(
      webRows.map((row) => row.name),
    );
    expect(toNativeChromeMenu(model).map((section) => section.length)).toEqual(
      model.sections.map((section) => section.length),
    );
    const [newThread] = toNativeChromeMenu(model)[0]?.slice(1) ?? [];
    expect(newThread?.label).toBe("New thread here");
    expect(
      toNativeChromeMenu(model)
        .flat()
        .find((row) => row.key === "bb--core/delete")?.destructive,
    ).toBe(true);
  });

  it("shows a choice list's heading, picks, selection and hint on both", () => {
    const menu = renderWebMenu(notifications.key);
    const web = {
      heading: within(menu).getByText("Notify me about").textContent,
      choices: within(menu)
        .getAllByRole("menuitem")
        .filter((row) => row.textContent !== "Back")
        .map((row) => ({
          label: row.textContent?.trim(),
          selected: row.getAttribute("aria-current") === "true",
          disabled: row.getAttribute("aria-disabled") === "true",
        })),
      hint: within(menu).getByText("Limited by a parent thread").textContent,
    };
    const row = toNativeChromeMenu(model)
      .flat()
      .find((entry) => entry.key === notifications.key);
    const native = {
      heading: row?.heading,
      choices: row?.children?.map((child) => ({
        label: child.label,
        selected: child.selected === true,
        disabled: child.disabled === true,
      })),
      hint: row?.hint,
    };
    expect(native).toEqual(web);
    expect(row?.detail).toBe("Needs input only");

    row?.children?.[1]?.onPick();
    expect(notifications.action.run).toHaveBeenCalledWith("all");
  });
});
