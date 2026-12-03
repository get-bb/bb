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
import {
  CHROME_MENU_CONTRACT,
  type ChromeMenuContractRow,
} from "@bb/mobile-bridge/testing";
import {
  encodeChromeKey,
  toChromeMenuWire,
} from "@/lib/native-chrome/native-chrome-store";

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

function entryKey(id: string): string {
  const entry = model.sections
    .flat()
    .find((candidate) => encodeChromeKey(candidate.key) === id);
  if (entry === undefined) throw new Error(`no menu entry for ${id}`);
  return entry.key;
}

function webChoices(id: string): ChromeMenuContractRow["choices"] {
  const menu = renderWebMenu(entryKey(id));
  const rows = within(menu)
    .getAllByRole("menuitem")
    .filter((row) => row.textContent !== "Back");
  const separators = within(menu).getAllByRole("separator");
  const lastRow = rows.at(-1);
  const hintSeparator = separators.at(-1);
  const hint =
    hintSeparator !== undefined &&
    lastRow !== undefined &&
    lastRow.compareDocumentPosition(hintSeparator) &
      Node.DOCUMENT_POSITION_FOLLOWING
      ? hintSeparator.nextElementSibling?.textContent?.trim()
      : undefined;
  const heading = separators[0]?.nextElementSibling?.textContent?.trim();
  cleanup();
  return {
    heading: heading ?? null,
    items: rows.map((row) => ({
      label: row.textContent?.trim() ?? "",
      selected: row.getAttribute("aria-current") === "true",
      disabled: row.getAttribute("aria-disabled") === "true",
    })),
    hint: hint ?? null,
  };
}

function webRows(): ChromeMenuContractRow[] {
  const menu = renderWebMenu(null);
  let section = 0;
  const rows: Omit<ChromeMenuContractRow, "id">[] = [];
  for (const node of menu.querySelectorAll(
    '[role="menuitem"], [role="separator"]',
  )) {
    if (node.getAttribute("role") === "separator") {
      section += 1;
      continue;
    }
    rows.push({
      section,
      name: node.textContent?.replace(/\s+/gu, " ").trim() ?? "",
      disabled: node.getAttribute("aria-disabled") === "true",
      destructive: node.classList.contains("text-destructive"),
    });
  }
  cleanup();
  return rows.map((row, index) => {
    const id = CHROME_MENU_CONTRACT.rows[index]?.id ?? "";
    const contract = CHROME_MENU_CONTRACT.rows[index];
    return {
      id,
      ...row,
      ...(contract?.choices === undefined ? {} : { choices: webChoices(id) }),
    };
  });
}

describe("thread menu parity between the web and native renderers", () => {
  afterEach(() => {
    cleanup();
  });

  it("projects the menu model to the contract's wire rows", () => {
    expect(toChromeMenuWire(toNativeChromeMenu(model))).toEqual(
      CHROME_MENU_CONTRACT.wire,
    );
  });

  it("renders the contract's rows, states, names, headings and hints on the web", () => {
    expect(webRows()).toEqual(CHROME_MENU_CONTRACT.rows);
  });

  it("runs the picked choice's action", () => {
    const row = toNativeChromeMenu(model)
      .flat()
      .find((entry) => entry.key === notifications.key);
    row?.children?.[1]?.onPick();
    expect(notifications.action.run).toHaveBeenCalledWith("all");
  });
});
