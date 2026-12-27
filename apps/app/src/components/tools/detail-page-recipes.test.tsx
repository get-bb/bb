// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import type { SkillSummary } from "@bb/server-contract";
import { type PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { PluginDetail } from "./PluginDetail";
import { projectSkillsQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@bb/app-kit/sdk";
import {
  makePluginListItem,
  makePluginRegistrationSet,
} from "@/test/fixtures/plugins";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

function renderedRecipe(container: HTMLElement): Array<[string, string]> {
  return [...container.querySelectorAll("[data-resource-detail-section]")].map(
    (section) => [
      section.getAttribute("data-resource-detail-section") ?? "",
      section.querySelector("h2")?.textContent ?? "",
    ],
  );
}

const PLUGIN: PluginListItem = makePluginListItem({
  id: "github",
  source: "builtin:github",
  rootDir: "/managed/plugins/github",
  description: "Browse GitHub issues and pull requests in BB.",
  name: "GitHub",
  icon: "Github",
  provenance: "catalog",
  catalogEntryId: "github",
  publisherLabel: "BB Community",
  sourceDisplay: "BB Official · GitHub",
});

function renderPlugin(
  plugin: PluginListItem,
  options?: {
    skills?: SkillSummary[];
    seedSkillsCache?: boolean;
    skillsPanel?: boolean;
  },
) {
  const { wrapper: QueryClientWrapper, queryClient } =
    createQueryClientTestHarness();
  if (options?.skillsPanel) {
    setPluginSlotRegistrations(
      "bb--skills",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "library",
            path: "library",
            title: "Skills",
            icon: "BookOpen",
            component: () => null,
          },
        ],
      }),
    );
  }
  if (options?.seedSkillsCache !== false) {
    queryClient.setQueryData(projectSkillsQueryKey(PERSONAL_PROJECT_ID), {
      skills: options?.skills ?? [],
    });
  }
  const rendered = render(
    <MemoryRouter>
      <QueryClientWrapper>
        <PluginDetail
          isLoading={false}
          plugin={plugin}
          pending={false}
          openSourceDisabled
          onToggle={() => {}}
          onEdit={() => {}}
          onOpenSource={() => {}}
          onDelete={() => {}}
          catalogEntries={[]}
          onOpenPlugin={() => undefined}
        />
      </QueryClientWrapper>
    </MemoryRouter>,
  );
  return { ...rendered, queryClient };
}

describe("Plugin detail recipe", () => {
  it("links every capability with a stable destination to its owning surface", () => {
    const listSkills = vi
      .spyOn(sdk.skills, "list")
      .mockResolvedValue({ skills: [] });
    setPluginSlotRegistrations(
      "github",
      makePluginRegistrationSet({
        homepageSections: [
          {
            id: "dashboard",
            title: "GitHub dashboard",
            component: () => null,
          },
        ],
        settingsSections: [
          {
            id: "advanced",
            title: "Advanced settings",
            component: () => null,
          },
        ],
        navPanels: [
          {
            id: "issues",
            title: "Issues",
            icon: "Github",
            path: "issues",
            component: () => null,
          },
        ],
        threadPanelActions: [
          {
            id: "inspect",
            title: "Inspect issue",
            component: () => null,
          },
        ],
        sidebarFooterActions: [],
        threadLists: [
          {
            id: "github-threads",
            title: "GitHub threads",
            component: () => null,
          },
        ],
        threadHeaderActions: [
          {
            id: "sync",
            title: "Sync status",
            component: () => null,
          },
        ],
        fileOpeners: [
          {
            id: "markdown",
            title: "Markdown viewer",
            extensions: ["md"],
            filenames: [],
            component: () => null,
          },
        ],
      }),
    );
    const { container } = renderPlugin(
      {
        ...PLUGIN,
        app: { hasApp: true, bundle: null },
        capabilities: [
          {
            kind: "theme",
            id: "github.dark",
            label: "GitHub Dark",
            detail: null,
          },
          {
            kind: "skill",
            id: "review",
            label: "review",
            detail: "Reviews pull requests.",
          },
        ],
      },
      {
        skillsPanel: true,
        skills: [
          {
            id: `skill_${"a".repeat(64)}`,
            name: "review",
            description: "Reviews pull requests.",
            providers: [],
            scope: "plugin",
            pluginId: "github",
            filePath: "/plugins/github/skills/review/SKILL.md",
            manageable: false,
            registrySkillId: null,
          },
        ],
      },
    );

    const destinations = [
      ["Settings", "/settings/plugins/github"],
      ["Issues", "/plugins/github/issues"],
      ["GitHub dashboard", "/#plugin-homepage:github:dashboard"],
      ["GitHub threads", "/settings/appearance"],
      ["Markdown viewer", "/settings/files"],
      ["GitHub Dark", "/settings/appearance"],
      ["review", `/plugins/bb--skills/library/skill/skill_${"a".repeat(64)}`],
    ] as const;
    for (const [name, href] of destinations) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        href,
      );
    }
    expect(
      screen.getByRole("button", { name: "GitHub settings" }),
    ).toBeTruthy();
    expect(renderedRecipe(container).map(([kind]) => kind)).not.toContain(
      "configuration",
    );
    expect(screen.getAllByRole("link", { name: "Settings" })).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "Inspect issue" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sync status" })).toBeNull();
    expect(listSkills).not.toHaveBeenCalled();
  });

  it("links uncached plugin skills to the library without discovering skills", () => {
    const listSkills = vi
      .spyOn(sdk.skills, "list")
      .mockResolvedValue({ skills: [] });

    renderPlugin(
      {
        ...PLUGIN,
        capabilities: [
          {
            kind: "skill",
            id: "review",
            label: "review",
            detail: "Reviews pull requests.",
          },
        ],
      },
      { seedSkillsCache: false, skillsPanel: true },
    );

    expect(
      screen.getByRole("link", { name: "review" }).getAttribute("href"),
    ).toBe("/plugins/bb--skills/library/my-skills");
    expect(listSkills).not.toHaveBeenCalled();
  });

  it("links a plugin skill to its detail page once skills load after the page renders", async () => {
    const listSkills = vi
      .spyOn(sdk.skills, "list")
      .mockResolvedValue({ skills: [] });
    const { queryClient } = renderPlugin(
      {
        ...PLUGIN,
        capabilities: [
          {
            kind: "skill",
            id: "review",
            label: "review",
            detail: "Reviews pull requests.",
          },
        ],
      },
      { seedSkillsCache: false, skillsPanel: true },
    );
    expect(
      screen.getByRole("link", { name: "review" }).getAttribute("href"),
    ).toBe("/plugins/bb--skills/library/my-skills");

    act(() => {
      queryClient.setQueryData(projectSkillsQueryKey(PERSONAL_PROJECT_ID), {
        skills: [
          {
            id: `skill_${"b".repeat(64)}`,
            name: "review",
            description: "Reviews pull requests.",
            providers: [],
            scope: "plugin",
            pluginId: PLUGIN.id,
            filePath: `/plugins/${PLUGIN.id}/skills/review/SKILL.md`,
            manageable: false,
            registrySkillId: null,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(
        screen.getByRole("link", { name: "review" }).getAttribute("href"),
      ).toBe(`/plugins/bb--skills/library/skill/skill_${"b".repeat(64)}`);
    });
    expect(listSkills).not.toHaveBeenCalled();
  });
});
