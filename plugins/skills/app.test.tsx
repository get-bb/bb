// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { SkillSummary } from "@bb/server-contract";
import { afterEach, expect, it, vi } from "vitest";

const app = await loadPluginApp(() => import("./app"));
const panel = app.navPanels.find((entry) => entry.id === "library");
if (!panel || !panel.experimental_sidebar)
  throw new Error("Missing Skills page or sidebar");
const sidebar = { component: panel.experimental_sidebar };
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

it.each([
  ["", "Browse skills"],
  ["my-skills", "My skills"],
  ["registry/o%2Fr%2Fname", "Browse skills"],
  ["skill/my-skills", "My skills"],
])("marks the correct collection active at %s", (subPath, label) => {
  renderSlot(sidebar, { subPath });
  expect(
    screen.getByRole("link", { name: label }).getAttribute("aria-current"),
  ).toBe("page");
  expect(
    screen.getByRole("link", { name: "My skills" }).getAttribute("href"),
  ).toBe("/plugins/bb--skills/library/my-skills");
});

it("opens a local skill inside the panel", async () => {
  const slot = renderSlot(
    panel,
    { subPath: "my-skills" },
    { sdk: { skills: { list: async () => ({ skills: [skill] }) } } },
  );
  fireEvent.click(await screen.findByText("triage"));
  expect(slot.inspection.navigateCalls).toEqual([
    {
      method: "toPluginPanel",
      path: "library",
      options: { subPath: "skill/skill_test" },
    },
  ]);
});

it("edits via a seeded compose draft and returns to My skills after a confirmed delete", async () => {
  const remove = vi.fn(async () => ({ deletedPath: skill.filePath }));
  const slot = renderSlot(
    panel,
    { subPath: "skill/skill_test" },
    {
      sdk: {
        hosts: { list: async () => [] },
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

const useTitle = panel.experimental_usePageTitle!;
function TitleProbe({ subPath }: { subPath: string }) {
  const title = useTitle({ subPath });
  const ancestor = title?.breadcrumbs?.[0];
  return (
    <>
      <a href={ancestor?.to}>{ancestor?.label}</a>
      <span>{title?.breadcrumbs?.at(-1)?.label}</span>
      <output>{title?.windowTitle}</output>
    </>
  );
}

it("uses the local skill name rather than its opaque ID", async () => {
  renderSlot(
    { component: TitleProbe },
    { subPath: "skill/" + skill.id },
    { sdk: { skills: { list: async () => ({ skills: [skill] }) } } },
  );
  expect(screen.queryByText(skill.id)).toBeNull();
  expect(await screen.findByText("triage")).toBeTruthy();
  expect(screen.getByText("triage · Skills")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "My skills" }).getAttribute("href"),
  ).toBe("/plugins/bb--skills/library/my-skills");
});

it("uses the registry entry name, not the last segment of its encoded ID", async () => {
  const entry = {
    id: "a/b/c",
    source: "a/b",
    skillId: "c",
    name: "Registry display name",
    installs: 0,
    stars: null,
    installUrl: null,
    url: "https://skills.sh/a/b/c",
    summary: null,
    topic: null,
  };
  const get = vi.fn(async () => entry);
  renderSlot(
    { component: TitleProbe },
    { subPath: "registry/a%2Fb%2Fc" },
    { sdk: { skills: { registry: { get } } } },
  );
  expect(await screen.findByText(entry.name)).toBeTruthy();
  expect(screen.getByText(entry.name + " · Skills")).toBeTruthy();
  expect(get).toHaveBeenCalledWith(
    expect.objectContaining({ registrySkillId: entry.id }),
  );
  expect(
    screen.getByRole("link", { name: "Browse" }).getAttribute("href"),
  ).toBe("/plugins/bb--skills/library");
});

it("does not fetch detail metadata to title a collection", () => {
  const list = vi.fn(async () => ({ skills: [skill] }));
  const get = vi.fn();
  renderSlot(
    { component: TitleProbe },
    { subPath: "my-skills" },
    { sdk: { skills: { list, registry: { get } } } },
  );
  expect(screen.getByText("My skills · Skills")).toBeTruthy();
  expect(list).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});
