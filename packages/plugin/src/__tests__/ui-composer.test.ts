import {
  createComposerHandleBinding,
  OFF_SCREEN_EDITOR_STATE,
} from "@get-bb/plugin-sdk/internal/composer-handle";
import { expect, it, vi } from "vitest";
import { definePlugin } from "../app.js";
import { loadPluginApp } from "../bb-only/testing/app.js";
import { experimental_makeActionContext } from "../bb-only/testing/index.js";
import { Composer, Shell } from "../index.js";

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
        projectId: "p1",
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
  return {
    input: { ...experimental_makeActionContext(), composer },
    openPopup,
  };
}

it("edits the composer that an item was picked in, and opens its popup there", async () => {
  const seen = vi.fn();
  const app = await loadPluginApp(
    definePlugin({
      inject: [Composer],
      apply({ composer }) {
        composer.customization.add({
          id: "edit",
          scopes: ["thread"],
          popups: [{ id: "search", label: "Search", component: () => null }],
          plusMenu: [
            {
              id: "edit",
              label: "Edit",
              run(input) {
                seen(input);
                input.composer.replace((draft) => ({
                  ...draft,
                  text: "edited " + draft.text,
                }));
                expect(input.composer.draft.text).toBe("edited first");
              },
            },
          ],
          sendMenu: [
            {
              id: "open",
              label: "Open",
              disabled: ({ isEmpty }) => isEmpty,
              run(input) {
                seen(input);
                input.composer.openPopup("search");
              },
            },
          ],
        });
        composer.command.add({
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
    { pluginId: "notes" },
  );
  const first = editor("first");
  const second = editor("second");
  const empty = editor("");
  const menu = app.composerCustomizations[0]!;
  expect(menu.experimental_popups?.map(({ id }) => id)).toEqual(["search"]);
  await menu.plusMenu![0]!.run(first.input);
  expect(first.input.composer.draft.text).toBe("edited first");
  expect(second.input.composer.draft.text).toBe("second");

  const send = menu.sendMenu![0]!;
  const disabled = send.disabled as (composer: object) => boolean;
  expect(disabled(second.input.composer)).toBe(false);
  expect(disabled(empty.input.composer)).toBe(true);
  await send.run(second.input);

  const find = app.composerCommands[0]!;
  expect(find.isAvailable!(first.input)).toBe(false);
  expect(find.isAvailable!(second.input)).toBe(true);
  await find.run(second.input);
  expect(first.openPopup).not.toHaveBeenCalled();
  expect(second.openPopup.mock.calls).toEqual([
    ["notes", "search"],
    ["notes", "search"],
  ]);
  expect(seen).toHaveBeenCalledTimes(5);
  for (const [input] of seen.mock.calls) {
    expect(Object.keys(input)).toEqual(["composer", "panel"]);
    expect(input.composer).not.toHaveProperty("experimental_openPopup");
  }
});

it("lists commands of the app and of a composer together, so they need their own IDs", async () => {
  const command = { id: "edit", title: "Edit", run() {} };
  await expect(
    loadPluginApp(
      definePlugin({
        inject: [Composer, Shell],
        apply({ composer, shell }) {
          shell.command.add(command);
          composer.command.add(command);
        },
      }),
    ),
  ).rejects.toThrow(/duplicate id/);
  await expect(
    loadPluginApp(
      definePlugin({
        inject: [Composer],
        apply: ({ composer }) =>
          composer.command.add({ ...command, run: null as never }),
      }),
    ),
  ).rejects.toThrow(/"run" must be a function/);
});

it("leaves out only the wrong parts of a customization", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const app = await loadPluginApp(
      definePlugin({
        inject: [Composer],
        apply({ composer }) {
          const popup = { id: "find", label: "Find", component: () => null };
          composer.customization.add({ id: "one", popups: [popup] });
          composer.customization.add({
            id: "two",
            popups: [popup],
            plusMenu: [
              { id: "a", label: "Missing run", run: null as never },
              null as never,
              { id: "a", label: "Valid", run() {} },
            ],
          });
        },
      }),
    );
    const [one, two] = app.composerCustomizations;
    expect(one?.experimental_popups).toHaveLength(1);
    expect(two?.experimental_popups).toEqual([]);
    expect(two?.plusMenu?.map(({ label }) => label)).toEqual(["Valid"]);
    expect(warning.mock.calls.flat().join(" ")).toMatch(/duplicate id "find"/);
  } finally {
    warning.mockRestore();
  }
});
