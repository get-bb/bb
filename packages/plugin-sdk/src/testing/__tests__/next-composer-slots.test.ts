import { expect, it, vi } from "vitest";
import { definePlugin } from "../../next.js";
import {
  command,
  composerCommand,
  composerCustomization,
} from "../../slot-contracts.js";
import {
  createComposerHandleBinding,
  OFF_SCREEN_EDITOR_STATE,
} from "../../internal/composer-handle.js";
import { collectPluginAppRegistrations as collect } from "../../internal/plugin-app-collector.js";
import { makeActionContext } from "../fixtures.js";
import { loadPluginApp } from "../app.js";

function editor(key: string) {
  const openPopup = vi.fn(() => true);
  let text = key;
  const { handle: composer } = createComposerHandleBinding(key, {
    pluginId: "notes",
    target: {
      key,
      scope: {
        kind: "thread",
        threadId: key,
        projectId: "p",
        environmentId: null,
      },
      getDraft: () => ({ text, mentions: [], attachments: [] }),
      setDraft: (next) => {
        text = next.text;
      },
      getSelection: () => null,
      getAttachmentCount: () => 0,
      getEditorState: () => OFF_SCREEN_EDITOR_STATE,
      subscribeEditorState: () => () => {},
      addQuote() {},
      insertAtCursor: () => false,
      isAvailable: () => true,
      focus() {},
      editorSubmit: () => null,
      openPopup,
    },
    mentionText: () => "",
    setTextEffect() {},
    setInputLock() {},
    onSubmitted: () => () => {},
  });
  return { input: { ...makeActionContext(), composer }, openPopup };
}

it("edits the handling composer and opens its own popup without passing through the V1 context", async () => {
  const seen = vi.fn();
  const app = await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply({ slots }) {
        slots.register(composerCustomization, {
          id: "edit",
          scopes: ["thread"],
          popups: [{ id: "search", label: "Search", component: () => null }],
          plusMenu: [
            {
              id: "edit",
              label: "Edit",
              run(input) {
                seen(input);
                const { composer } = input;
                composer.replace((previous) => ({
                  ...previous,
                  text: "edited " + previous.text,
                }));
                expect(composer.draft.text).toBe("edited first");
              },
            },
          ],
          sendMenu: [
            {
              id: "open",
              label: "Open",
              disabled: (composer) => {
                expect(composer).not.toHaveProperty("submit");
                return composer.isEmpty;
              },
              run(input) {
                seen(input);
                input.composer.openPopup("search");
              },
            },
          ],
        });
        slots.register(composerCommand, {
          id: "find",
          title: "Find",
          scopes: ["thread"],
          isAvailable(input) {
            seen(input);
            return input.composer.key === "second";
          },
          run(input) {
            seen(input);
            input.composer.openPopup("search");
          },
        });
      },
    }),
  );
  const first = editor("first"),
    second = editor("second");
  const menu = app.composerCustomizations[0]!;
  expect(menu.experimental_popups?.[0]?.id).toBe("search");
  await menu.plusMenu![0]!.run(first.input);
  expect(first.input.composer.draft.text).toBe("edited first");
  expect(second.input.composer.draft.text).toBe("second");
  const row = menu.sendMenu![0]!;
  expect(
    typeof row.disabled === "function" && row.disabled(second.input.composer),
  ).toBe(false);
  await row.run(second.input);
  const find = app.composerCommands[0]!;
  expect(find.isAvailable!(second.input)).toBe(true);
  await find.run(second.input);
  expect(first.openPopup).not.toHaveBeenCalled();
  expect(second.openPopup.mock.calls).toEqual([
    ["notes", "search"],
    ["notes", "search"],
  ]);
  expect(seen).toHaveBeenCalledTimes(4);
  for (const [input] of seen.mock.calls) {
    expect(Object.keys(input)).toEqual(["composer"]);
    expect(input.composer).not.toHaveProperty("submit");
    expect(input.composer).not.toHaveProperty("experimental_openPopup");
  }
});

it("shares the palette namespace across command targets", () => {
  expect(() =>
    collect(
      definePlugin({
        runtime: "app",
        inject: ["slots"],
        apply({ slots }) {
          const row = { id: "edit", title: "Edit", run() {} };
          slots.register(command, row);
          slots.register(composerCommand, row);
        },
      }),
    ),
  ).toThrow(/duplicate id/);
});

it("keeps malformed menu rows isolated and rejects duplicate popup ids across V1 and Next", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const app = await loadPluginApp(
      definePlugin({
        runtime: "app",
        inject: ["slots", "legacy"],
        apply({ slots, legacy }) {
          const popup = { id: "find", label: "Find", component: () => null };
          legacy.composer.customize({
            id: "old",
            experimental_popups: [popup],
          });
          slots.register(composerCustomization, {
            id: "new",
            popups: [popup],
            plusMenu: [
              { id: "one", label: "Missing run", run: null as never },
              { id: "one", label: "Valid", run() {} },
            ],
          });
        },
      }),
    );
    expect(
      app.composerCustomizations[1]?.plusMenu?.map((i) => i.label),
    ).toEqual(["Valid"]);
    expect(app.composerCustomizations[1]?.experimental_popups).toEqual([]);
    expect(warning.mock.calls.flat().join(" ")).toMatch(/duplicate id "find"/);
  } finally {
    warning.mockRestore();
  }
});
