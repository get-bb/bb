// @vitest-environment jsdom

import { defineService, slot } from "@get-bb/plugin";
import { createStore, getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  publishUiServiceChoices,
  readUiServicePicks,
  subscribeUiServicePicks,
} from "@/lib/plugin-ui-service-choices";
import {
  codeFencePicksAtom,
  messageDirectivePicksAtom,
  pluginPartPickAtom,
} from "@/lib/plugin-choice-picks";
import {
  resetPluginSlotStoreForTest,
  setBuiltinPluginIds,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import type { JotaiStore } from "./observables";
import { createPluginChoices } from "./plugin-choices";

const SHELLS = ["bash", "sh", "shell", "zsh", "console", "terminal"];

afterEach(() => {
  window.localStorage.clear();
  resetPluginSlotStoreForTest();
});

function choicesOf(store: JotaiStore = createStore()) {
  const { rows, choose } = createPluginChoices(store);
  const all = () => rows.getSnapshot().data;
  const find = (menuLabel: string) =>
    all().find((row) => row.menuLabel === menuLabel);
  return {
    all,
    find,
    selected(menuLabel: string) {
      const row = find(menuLabel);
      return row?.options.find(({ key }) => key === row.selected)?.title;
    },
    choose(menuLabel: string, title: string) {
      const row = find(menuLabel);
      const option = row?.options.find((entry) => entry.title === title);
      if (!row || !option) throw new Error(`No "${title}" in "${menuLabel}"`);
      choose(row.id, option.key);
    },
  };
}

describe("plugin choices", () => {
  it("switches every language two shell renderers share from one row", () => {
    for (const pluginId of ["bang-shell", "inline-terminal"]) {
      setPluginSlotRegistrations(
        pluginId,
        makePluginRegistrationSet({
          codeFenceRenderers: [
            { id: "run", languages: SHELLS, component: () => null },
          ],
        }),
      );
    }
    const store = createStore();
    const choices = choicesOf(store);
    const name =
      "Plugin for bash, console, sh, shell, terminal, zsh code blocks";
    expect(choices.all().map(({ menuLabel }) => menuLabel)).toContain(name);
    expect(
      choices.all().filter(({ group }) => group === "markdown"),
    ).toHaveLength(1);
    expect(choices.selected(name)).toBe("Automatic");

    choices.choose(name, "inline-terminal");

    expect(store.get(codeFencePicksAtom)).toEqual(
      Object.fromEntries(
        SHELLS.map((language) => [language, "inline-terminal/run"]),
      ),
    );
  });

  it("lets the user choose which plugin provides a UI service", () => {
    const entry = {
      inject: [],
      provides: [defineService("board/view", { note: slot() }, { on: "app" })],
    };
    const store = getDefaultStore();
    const listener = vi.fn();
    const stop = subscribeUiServicePicks(listener);
    const choices = choicesOf(store);
    publishUiServiceChoices(new Map([["board", entry]]));
    expect(choices.find("board: board/view")).toBeUndefined();
    publishUiServiceChoices(
      new Map([
        ["board", entry],
        ["team", entry],
      ]),
    );
    expect(choices.selected("board: board/view")).toBe("Automatic");
    choices.choose("board: board/view", "team");
    expect(readUiServicePicks()).toEqual(new Map([["board/view", "team"]]));
    expect(listener).toHaveBeenCalledTimes(1);
    choices.choose("board: board/view", "Automatic");
    expect(readUiServicePicks()).toEqual(new Map());
    stop();
    publishUiServiceChoices(new Map());
  });

  it("lets the user choose who draws a part of another plugin", () => {
    const part = {
      kind: "outlet",
      id: "view_card",
      mode: "list",
      token: Symbol("card"),
      replaceable: { title: "Card" },
    } as const;
    setPluginSlotRegistrations(
      "board",
      makePluginRegistrationSet({ appSlots: [part] }),
    );
    const store = createStore();
    const choices = choicesOf(store);
    expect(choices.find("board: Card")).toBeUndefined();
    setPluginSlotRegistrations(
      "compact",
      makePluginRegistrationSet({
        appSlots: [
          {
            kind: "contribution",
            target: "board:view_card",
            id: "card",
            order: 0,
            title: "Compact card",
            component: () => null,
          },
        ],
      }),
    );
    expect(choices.selected("board: Card")).toBe("Automatic");
    choices.choose("board: Card", "board (original)");
    expect(store.get(pluginPartPickAtom("board:view_card"))).toBe(
      "__builtin__",
    );
    choices.choose("board: Card", "Automatic");
    expect(store.get(pluginPartPickAtom("board:view_card"))).toBe(
      "__automatic__",
    );
  });

  it("lists a directive several plugins claim as not chosen until the user picks one", () => {
    setBuiltinPluginIds(["tasks"]);
    for (const pluginId of ["tasks", "tasks-plus"]) {
      setPluginSlotRegistrations(
        pluginId,
        makePluginRegistrationSet({
          messageDirectives: [{ id: "task", component: () => null }],
        }),
      );
    }
    const store = createStore();
    const choices = choicesOf(store);
    expect(choices.selected("Plugin for ::task directives")).toBe("Not chosen");

    choices.choose("Plugin for ::task directives", "tasks (from bb)");

    expect(store.get(messageDirectivePicksAtom)).toEqual({
      task: "tasks/task",
    });
  });

  it("offers a row for a code block or directive only one plugin draws, so the user can switch it back to bb's own", () => {
    setPluginSlotRegistrations(
      "bang-shell",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "run", languages: ["bash"], component: () => null },
        ],
        messageDirectives: [{ id: "run", component: () => null }],
      }),
    );
    const store = createStore();
    const choices = choicesOf(store);
    const fence = "Plugin for bash code blocks";
    const directive = "Plugin for ::run directives";
    expect(choices.find(fence)?.group).toBe("markdown");
    expect(choices.selected(fence)).toBe("Automatic");
    expect(choices.selected(directive)).toBe("Automatic");

    choices.choose(fence, "bb (built-in)");
    choices.choose(directive, "Show as text");

    expect(store.get(codeFencePicksAtom)).toEqual({ bash: "__builtin__" });
    expect(store.get(messageDirectivePicksAtom)).toEqual({
      run: "__builtin__",
    });
  });
});
