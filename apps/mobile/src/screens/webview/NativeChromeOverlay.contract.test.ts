import type { ChromeSnapshot } from "@bb/mobile-bridge";
import {
  CHROME_MENU_CONTRACT,
  type ChromeMenuContractRow,
} from "@bb/mobile-bridge/testing";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

interface NativeNode {
  name: string;
  props: Record<string, unknown>;
  label: NativeTree;
  children: NativeTree;
}

type NativeTree = (NativeNode | string)[];

const PRIMITIVES = vi.hoisted(() => new Map<unknown, string>());

function primitive(name: string) {
  const component = () => null;
  PRIMITIVES.set(component, name);
  return component;
}

vi.mock("@expo/ui/swift-ui", () => ({
  Button: primitive("Button"),
  ConfirmationDialog: Object.assign(primitive("ConfirmationDialog"), {
    Trigger: primitive("Trigger"),
    Actions: primitive("Actions"),
    Message: primitive("Message"),
  }),
  Divider: primitive("Divider"),
  Host: primitive("Host"),
  Image: primitive("Image"),
  Menu: primitive("Menu"),
  Section: primitive("Section"),
  Text: primitive("Text"),
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => {
  const modifier =
    (name: string) =>
    (...args: unknown[]) => ({ modifier: name, args });
  return {
    accessibilityLabel: modifier("accessibilityLabel"),
    buttonStyle: modifier("buttonStyle"),
    contentShape: modifier("contentShape"),
    disabled: modifier("disabled"),
    frame: modifier("frame"),
    glassEffect: modifier("glassEffect"),
    menuIndicator: modifier("menuIndicator"),
    menuStyle: modifier("menuStyle"),
    onTapGesture: modifier("onTapGesture"),
    shapes: { circle: () => ({ shape: "circle" }) },
  };
});

vi.mock("expo-glass-effect", () => ({
  isGlassEffectAPIAvailable: () => true,
  isLiquidGlassAvailable: () => true,
}));

vi.mock("react-native", () => ({
  StyleSheet: { absoluteFill: {}, create: <T>(styles: T) => styles },
  View: primitive("View"),
}));

const { NativeChromeOverlay } = await import("./NativeChromeOverlay.ios");

function isElement(node: ReactNode): node is ReactElement<{
  children?: ReactNode;
}> {
  return typeof node === "object" && node !== null && "type" in node;
}

function expand(node: ReactNode): NativeTree {
  if (node === null || node === undefined || typeof node === "boolean") {
    return [];
  }
  if (typeof node === "string" || typeof node === "number") {
    return [String(node)];
  }
  if (Array.isArray(node))
    return node.flatMap((child: ReactNode) => expand(child));
  if (!isElement(node)) return [];
  const props = node.props as Record<string, unknown> & {
    children?: ReactNode;
  };
  if (node.type === Fragment) return expand(props.children);
  const name = PRIMITIVES.get(node.type);
  if (name !== undefined) {
    const label = props.label;
    return [
      {
        name,
        props,
        label: isElement(label as ReactNode)
          ? expand(label as ReactNode)
          : typeof label === "string"
            ? [label]
            : [],
        children: expand(props.children),
      },
    ];
  }
  if (typeof node.type === "function") {
    return expand((node.type as (props: unknown) => ReactNode)(props));
  }
  return [];
}

function nodes(tree: NativeTree): NativeNode[] {
  return tree.filter((node): node is NativeNode => typeof node !== "string");
}

function texts(tree: NativeTree): string[] {
  return tree.flatMap((node) =>
    typeof node === "string"
      ? [node]
      : [...texts(node.label), ...texts(node.children)],
  );
}

function modifierArgs(node: NativeNode, name: string): unknown[] | undefined {
  const modifiers = (node.props.modifiers ?? []) as {
    modifier: string;
    args: unknown[];
  }[];
  return modifiers.find((entry) => entry.modifier === name)?.args;
}

function rowName(node: NativeNode): string {
  const accessible = modifierArgs(node, "accessibilityLabel")?.[0];
  if (typeof accessible === "string") return accessible;
  const shown = node.name === "Button" ? texts(node.children) : [];
  return [...texts(node.label), ...shown].join(", ");
}

const SNAPSHOT: ChromeSnapshot = {
  revision: 1,
  colorScheme: "light",
  items: [
    {
      id: "thread-menu",
      label: "Thread actions",
      symbol: "ellipsis",
      frame: { x: 302, y: 68, width: 36, height: 36 },
      hidden: false,
      menu: CHROME_MENU_CONTRACT.wire,
    },
  ],
};

function renderedMenuRows(
  onActivate: (revision: number, itemId: string, entryId?: string) => void,
): NativeNode[] {
  const tree = expand(
    NativeChromeOverlay({
      snapshot: SNAPSHOT,
      actionSheet: null,
      onActivate,
      onActionSheetResult: () => undefined,
    }),
  );
  const host = nodes(tree)
    .flatMap(function walk(node): NativeNode[] {
      return [node, ...nodes(node.children).flatMap(walk)];
    })
    .find((node) => node.name === "Host");
  const menu = nodes(host?.children ?? []).find((node) => node.name === "Menu");
  return nodes(menu?.children ?? []);
}

function renderedRows(): ChromeMenuContractRow[] {
  let section = 0;
  const rows: ChromeMenuContractRow[] = [];
  const ids = CHROME_MENU_CONTRACT.wire.flatMap((wireSection) =>
    wireSection.entries.map((entry) => entry.id),
  );
  for (const node of renderedMenuRows(() => undefined)) {
    if (node.name === "Divider") {
      section += 1;
      continue;
    }
    const row: ChromeMenuContractRow = {
      id: ids[rows.length] ?? "",
      section,
      name: rowName(node),
      disabled: modifierArgs(node, "disabled")?.[0] === true,
      destructive: node.props.role === "destructive",
    };
    if (node.name === "Menu") {
      const sections = nodes(node.children).filter(
        (child) => child.name === "Section",
      );
      const titled = sections.find(
        (child) => typeof child.props.title === "string",
      );
      const footer = sections.find((child) => child.props.title === undefined);
      const choices = nodes(titled?.children ?? node.children).filter(
        (child) => child.name === "Button",
      );
      row.choices = {
        heading:
          typeof titled?.props.title === "string" ? titled.props.title : null,
        items: choices.map((choice) => ({
          label: texts(choice.label).join(" "),
          selected: choice.props.systemImage === "checkmark",
          disabled: modifierArgs(choice, "disabled")?.[0] === true,
        })),
        hint: footer === undefined ? null : texts(footer.children).join(" "),
      };
    }
    rows.push(row);
  }
  return rows;
}

describe("native thread menu rendering", () => {
  it("renders the contract's rows, states, names, headings and hints", () => {
    expect(renderedRows()).toEqual(CHROME_MENU_CONTRACT.rows);
  });

  it("shows the Notifications subtitle and reports the picked choice's wire id", () => {
    const onActivate = vi.fn();
    const notifications = renderedMenuRows(onActivate).find(
      (node) =>
        node.name === "Menu" &&
        modifierArgs(node, "accessibilityLabel")?.[0] ===
          "Notifications, Needs input only",
    );
    expect(notifications).toBeDefined();
    expect(texts(notifications?.label ?? [])).toEqual([
      "Notifications",
      "Needs input only",
    ]);
    const choice = nodes(notifications?.children ?? [])
      .flatMap((node) => [node, ...nodes(node.children)])
      .find(
        (node) =>
          node.name === "Button" &&
          texts(node.label).join("") === "All activity",
      );
    const press = choice?.props.onPress;
    expect(typeof press).toBe("function");
    (press as () => void)();
    expect(onActivate).toHaveBeenCalledExactlyOnceWith(
      1,
      "thread-menu",
      "push-notifications%2Fnotifications/all",
    );
  });
});
