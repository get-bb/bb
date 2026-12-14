// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { SkillSummary } from "@bb/server-contract";
import { afterEach, expect, it, vi } from "vitest";

const pending = { status: "loading", data: null } as const;
const roster = { status: "ready", data: [] } as const;
function unexpected(): never {
  throw new Error("Unexpected provider lookup");
}
const hostList = { subscribe: () => () => {}, getSnapshot: () => roster };
function observeHosts(): typeof hostList;
function observeHosts(id: string): never;
function observeHosts(id?: string) {
  if (id !== undefined) throw new Error("Unexpected lookup");
  return hostList;
}
const app = await loadPluginApp(() => import("./app"), {
  system: {
    observe: () => ({ subscribe: () => () => {}, getSnapshot: () => pending }),
  },
  hosts: {
    observe: observeHosts,
  },
  providers: {
    observe: () => ({ subscribe: () => () => {}, getSnapshot: () => roster }),
    models: unexpected,
    state: unexpected,
    usage: unexpected,
  },
});
const panel = app.navPanels.find((entry) => entry.id === "library");
if (!panel || !panel.experimental_sidebar)
  throw new Error("Missing Skills page or sidebar");
const skill: SkillSummary = {
  id: "skill_test",
  name: "triage",
  filePath: "/home/u/.bb/skills/triage/SKILL.md",
  description: null,
  scope: "bb-user",
  providers: [],
  manageable: true,
  pluginId: null,
  registrySkillId: null,
};
afterEach(cleanup);

it("edits via a seeded compose draft and returns to My skills after a confirmed delete", async () => {
  const remove = vi.fn(async () => ({ deletedPath: skill.filePath }));
  const slot = renderSlot(
    panel,
    { subPath: "skill/skill_test" },
    {
      sdk: {
        skills: {
          list: async () => ({ skills: [skill] }),
          listFiles: async () => ({ files: ["SKILL.md"], truncated: false }),
          getContent: async () => ({ content: "# Triage", revision: "test" }),
          remove,
        },
      },
    },
  );
  const actions = await screen.findByRole("button", { name: "triage actions" });
  fireEvent.pointerDown(actions);
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  expect(slot.inspection.navigateCalls).toContainEqual({
    method: "toCompose",
    options: {
      focusPrompt: true,
      experimental_replacePrompt: true,
      initialPrompt: [
        'Edit the bb skill "triage" (ID skill_test) at ',
        expect.objectContaining({
          kind: "path",
          path: skill.filePath,
          entryKind: "file",
        }),
        expect.stringContaining("bb skill update"),
      ],
    },
  });
  fireEvent.pointerDown(actions);
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete skill" }));
  await waitFor(() =>
    expect(slot.inspection.navigateCalls).toContainEqual({
      method: "toPluginPanel",
      path: "library",
      options: { subPath: "my-skills" },
    }),
  );
  expect(remove).toHaveBeenCalledWith({
    projectId: "proj_personal",
    skillId: "skill_test",
    environmentId: null,
  });
});
