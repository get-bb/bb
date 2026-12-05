import { describe, expect, it } from "vite-plus/test";
import type { ResolvedKeybindingsConfig } from "@bb-box/agents-shared/types";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@bb-box/agents-shared/keybindings";

import {
  buildKeybindingRows,
  buildKeybindingCommandOptions,
  commandLabel,
  filterKeybindingRows,
  groupKeybindingRows,
  keybindingConflictLabels,
} from "./KeybindingsSettings.logic";

describe("KeybindingsSettings.logic", () => {
  it("lists composer, provider, and pull request commands with editable defaults", () => {
    const rows = buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS);
    for (const command of [
      "composer.sendAlternate",
      "composer.sendBackground",
      "thread.steerQueuedMessage",
      "thread.editQueuedMessage",
      "composer.host",
      "composer.effort",
      "composer.workspace",
      "composer.branch",
      "composer.previousWorktree",
      "modelPicker.previousProvider",
      "modelPicker.nextProvider",
      "thread.copyReference",
      "pullRequest.copyNumber",
    ]) {
      expect(rows.find((row) => row.command === command)).toMatchObject({
        source: "Default",
        conflicts: [],
      });
    }
  });
  it("finds the editable shortcut for sending the first queued message", () => {
    expect(
      filterKeybindingRows(
        buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS),
        "first queued",
      ),
    ).toContainEqual(
      expect.objectContaining({
        command: "thread.steerQueuedMessage",
        key: "mod+shift+enter",
      }),
    );
  });
  it("filtering keeps the row objects so unchanged rows skip rendering", () => {
    const rows = buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS);
    const filtered = filterKeybindingRows(rows, "terminal");
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.length).toBeLessThan(rows.length);
    for (const row of filtered) expect(rows).toContain(row);
    expect(filterKeybindingRows(rows, "  ")).toBe(rows);
  });
  it.each(["pu", "pull request", "copy link", "thread id"])(
    "finds the copy link shortcut with %s",
    (query) => {
      const rows = filterKeybindingRows(
        buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS),
        query,
      );
      expect(rows).toContainEqual(
        expect.objectContaining({
          command: "thread.copyReference",
          key: "mod+shift+c",
        }),
      );
    },
  );
  it("groups rows by command area in page order and drops empty groups", () => {
    const groups = groupKeybindingRows(
      buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS),
    );
    expect(groups.map((group) => group.title)).toEqual([
      "Navigation",
      "Threads",
      "Composer",
      "Terminal",
      "Preview & diff",
      "Appearance",
      "Other",
    ]);
    const composer = groups.find((group) => group.id === "composer");
    expect(composer?.rows.map((row) => row.command)).toEqual(
      expect.arrayContaining(["composer.host", "modelPicker.toggle"]),
    );
    expect(
      groupKeybindingRows(
        filterKeybindingRows(
          buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS),
          "split",
        ),
      ),
    ).toEqual([expect.objectContaining({ id: "terminal" })]);
  });
  it("orders Usage bindings and command choices like the page", () => {
    const expected = [
      "usage.open",
      "usage.cost",
      "usage.tokens",
      "usage.limits",
      "usage.period.day",
      "usage.period.week",
      "usage.period.month",
      "usage.period.quarter",
    ];
    for (const bindings of [
      DEFAULT_RESOLVED_KEYBINDINGS,
      DEFAULT_RESOLVED_KEYBINDINGS.toReversed(),
    ]) {
      expect(
        filterKeybindingRows(buildKeybindingRows(bindings), "usage").map(
          (row) => row.command,
        ),
      ).toEqual(expected);
      expect(
        buildKeybindingCommandOptions(bindings).filter((command) =>
          command.startsWith("usage."),
        ),
      ).toEqual(expected);
    }
  });

  it("keeps sibling row identities when a saved binding moves to the end", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "chat.new", key: "mod+n" },
      { command: "terminal.toggle", key: "mod+j" },
      { command: "terminal.toggle", key: "mod+k", when: "terminalFocus" },
    ]);
    const before = buildKeybindingRows(bindings);
    const after = buildKeybindingRows([
      ...bindings.slice(1),
      ...compileResolvedKeybindingsConfig([
        { command: "chat.new", key: "mod+shift+n" },
      ]),
    ]);

    expect(
      after
        .filter((row) => row.command === "terminal.toggle")
        .map((row) => row.id),
    ).toEqual(
      before
        .filter((row) => row.command === "terminal.toggle")
        .map((row) => row.id),
    );
    expect(after.find((row) => row.command === "chat.new")?.id).not.toBe(
      before.find((row) => row.command === "chat.new")?.id,
    );
  });

  it("shares a stable editor for resolved duplicates but separates commands, shortcuts, and conditions", () => {
    const bindings = compileResolvedKeybindingsConfig([
      { command: "terminal.toggle", key: "mod+esc", when: "terminalFocus" },
      {
        command: "terminal.toggle",
        key: "mod+escape",
        when: "(terminalFocus)",
      },
      { command: "terminal.toggle", key: "mod+esc", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
      { command: "chat.new", key: "mod+esc", when: "terminalFocus" },
    ]);
    const rows = buildKeybindingRows(bindings);
    expect(
      rows.map(({ command, key, when }) => ({ command, key, when })),
    ).toEqual([
      { command: "chat.new", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+esc", when: "terminalFocus" },
      { command: "terminal.toggle", key: "mod+esc", when: "!terminalFocus" },
      { command: "terminal.toggle", key: "mod+j", when: "terminalFocus" },
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
    expect(rows.find((row) => row.command === "chat.new")?.conflicts).toEqual([
      "Terminal: Toggle",
    ]);
    expect(buildKeybindingRows(bindings.slice(1)).map((row) => row.id)).toEqual(
      rows.map((row) => row.id),
    );
  });

  it("builds searchable rows with readable key and when values", () => {
    const rows = filterKeybindingRows(
      buildKeybindingRows([
        {
          command: "terminal.toggle",
          shortcut: {
            key: "j",
            modKey: true,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            shiftKey: false,
          },
          whenAst: {
            type: "not",
            node: { type: "identifier", name: "terminalFocus" },
          },
        },
      ] satisfies ResolvedKeybindingsConfig),
      "terminal",
    );

    expect(rows).toEqual([
      expect.objectContaining({
        command: "terminal.toggle",
        key: "mod+j",
        when: "!terminalFocus",
        defaultKey: "mod+j",
        defaultWhen: "",
        source: "Custom",
      }),
    ]);
  });

  it("formats static and project script command labels", () => {
    expect(commandLabel("commandPalette.toggle")).toBe(
      "Command Palette: Toggle",
    );
    expect(commandLabel("themeEditor.toggle")).toBe("Theme Editor: Toggle");
    expect(commandLabel("view.reopenClosed")).toBe("Reopen Closed Tab");
    expect(commandLabel("preview.focusUrl")).toBe("Preview: Focus URL");
    expect(commandLabel("script.setup-db.run")).toBe("Run Script: Setup Db");
  });

  it("builds command options from all static commands and resolved project bindings", () => {
    const options = buildKeybindingCommandOptions([
      {
        command: "script.setup-db.run",
        shortcut: {
          key: "r",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
      },
    ] satisfies ResolvedKeybindingsConfig);

    expect(options).toEqual(
      expect.arrayContaining([
        "chat.new",
        "threadPanel.toggle",
        "rightPanel.toggleMaximized",
        "composer.cycleHost",
        "thread.stop",
        "usage.open",
        "script.setup-db.run",
      ]),
    );
    for (const command of ["thread.stop", "composer.cycleHost"]) {
      expect(
        DEFAULT_RESOLVED_KEYBINDINGS.some(
          (binding) => binding.command === command,
        ),
      ).toBe(false);
    }
  });

  it("marks each default shortcut for multi-binding commands as default", () => {
    const rows = buildKeybindingRows([
      {
        command: "chat.new",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
      {
        command: "chat.new",
        shortcut: {
          key: "o",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
    ] satisfies ResolvedKeybindingsConfig);

    expect(rows.map((row) => row.source)).toEqual(["Default", "Default"]);
  });

  it("reports conflicting shortcuts that share an active when context", () => {
    const rows = buildKeybindingRows([
      {
        command: "chat.new",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
      {
        command: "chat.newLocal",
        shortcut: {
          key: "n",
          modKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        whenAst: {
          type: "not",
          node: { type: "identifier", name: "terminalFocus" },
        },
      },
    ] satisfies ResolvedKeybindingsConfig);

    expect(rows[0]?.conflicts).toEqual(["Chat: New Local"]);
    expect(
      keybindingConflictLabels(rows, {
        rowId: rows[0]?.id ?? "",
        key: "mod+n",
        when: "",
      }),
    ).toEqual(["Chat: New Local"]);
  });
});
