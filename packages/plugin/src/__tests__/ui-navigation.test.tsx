// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { BbNavigate, PluginComposerApi } from "@get-bb/plugin-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { definePlugin, useService } from "../app.js";
import {
  loadPluginApp,
  renderSlot,
  type LoadPluginAppOptions,
} from "../bb-only/testing/app.js";
import { Composer, Navigate, Shell, Workspace, type Client } from "../index.js";

afterEach(cleanup);

const services = [Composer, Navigate, Shell, Workspace] as const;
type Context = {
  [S in (typeof services)[number] as S["id"]]: Client<S, "app">;
};

async function start(navigate: object) {
  const stop = new AbortController();
  const options: LoadPluginAppOptions = {
    pluginId: "notes",
    navigate: navigate as BbNavigate,
    remote: { signal: stop.signal, call: vi.fn() },
  };
  let ctx!: Context;
  const app = await loadPluginApp(
    definePlugin({
      inject: services,
      apply(context) {
        ctx = context;
        context.shell.homepageSection.add({
          id: "links",
          title: "Links",
          component: function Links() {
            const composer = useService(Composer);
            const go = useService(Navigate);
            return (
              <button
                onClick={() => {
                  go.toPluginPanel("list", { search: "one=1" });
                  composer.open({ initialPrompt: "Hi" });
                }}
              >
                Go
              </button>
            );
          },
        });
      },
    }),
    options,
  );
  return { app, ctx, options, stop: () => stop.abort() };
}

it("goes from the place where a component is, and from the app for an action", async () => {
  const toPluginPanel = vi.fn();
  const { app, ctx, stop } = await start({ toPluginPanel });
  const { inspection } = renderSlot(app.homepageSections[0]!, {
    projectId: null,
  });
  fireEvent.click(screen.getByText("Go"));
  expect(inspection.navigateCalls).toEqual([
    {
      method: "toPluginPanel",
      path: "list",
      options: { experimental_search: "one=1" },
    },
    { method: "toCompose", options: { initialPrompt: "Hi" } },
  ]);
  expect(toPluginPanel).not.toHaveBeenCalled();
  ctx.navigate.toPluginPanel("list");
  expect(toPluginPanel.mock.calls).toEqual([["list", undefined]]);
  stop();
  expect(() => ctx.navigate.toPluginPanel("list")).toThrow("aborted");
  expect(toPluginPanel).toHaveBeenCalledOnce();
});

it("opens a draft, and writes in the composer that is there now", async () => {
  const toCompose = vi.fn();
  const { ctx, options, stop } = await start({ toCompose });
  const { composer } = ctx;
  composer.open();
  composer.open({ initialPrompt: "draft", replacePrompt: true });
  expect(toCompose.mock.calls).toEqual([
    [undefined],
    [{ initialPrompt: "draft", experimental_replacePrompt: true }],
  ]);
  expect(composer.active()).toBeNull();
  expect(composer.focus()).toBe(false);
  expect(composer.insert([])).toBe(false);

  const native = { key: "thread:t1", focus: vi.fn(), insert: vi.fn() };
  options.composer = native as unknown as PluginComposerApi;
  expect(composer.active()?.key).toBe("thread:t1");
  expect(composer.focus()).toBe(true);
  expect(native.focus).toHaveBeenCalledOnce();
  expect(composer.insert([])).toBe(true);
  expect(native.insert).toHaveBeenCalledWith([]);

  delete options.composer;
  expect(composer.insert([])).toBe(false);
  stop();
  expect(() => composer.open()).toThrow("aborted");
  expect(() => composer.active()).toThrow("aborted");
});

it("shows a thread next to the current one, or in its place", async () => {
  const toThread = vi.fn();
  const { ctx, stop } = await start({ toThread });
  const thread = ctx.workspace.thread("t1");
  thread.open();
  thread.focus();
  expect(toThread.mock.calls).toEqual([["t1"], ["t1", { split: true }]]);
  expect(() => ctx.workspace.thread(" ")).toThrow("Expected a thread id");
  stop();
  expect(() => thread.focus()).toThrow("aborted");
  expect(toThread).toHaveBeenCalledTimes(2);
});

it("says whether a file or a terminal opened, and opens nothing after it stops", async () => {
  const preview = vi.fn(() => true);
  const external = vi.fn(() => false);
  const terminal = vi.fn(async () => true);
  const { ctx, stop } = await start({
    experimental_openFilePreview: preview,
    experimental_openFileExternally: external,
    experimental_openTerminal: terminal,
  });
  const { navigate } = ctx;
  const file = {
    target: {
      kind: "workspace" as const,
      environmentId: "e1",
      path: "a.md",
      ref: "HEAD",
    },
    location: null,
  };
  const native = {
    location: null,
    target: expect.objectContaining({ experimental_ref: "HEAD" }) as object,
  };
  expect(navigate.openFilePreview({ ...file, opener: "pdf" })).toBe(true);
  expect(preview).toHaveBeenCalledWith({ ...native, opener: "pdf" });
  expect(navigate.openFileExternally(file)).toBe(false);
  expect(external).toHaveBeenCalledWith(native);
  expect(await navigate.openTerminal({ terminalId: "x" })).toBe(true);
  stop();
  await expect(navigate.openTerminal({ terminalId: "x" })).rejects.toThrow(
    "aborted",
  );
  expect(terminal).toHaveBeenCalledOnce();
});
