import { describe, expect, it, vi } from "vite-plus/test";

import { render, type Screen } from "../../../test/render";
import "../../index.css";
import { frame, setFrameForTests } from "~/frame";
import { useMeStore } from "./me";

// What the server answers, by door.
const answers: Record<string, unknown> = {
  "/skills": {
    skills: [
      {
        name: "browsing-the-web",
        description: "Open web pages.",
        source: "bundled",
        origin: null,
        enabled: true,
        files: ["SKILL.md"],
      },
    ],
  },
  "/skills?person": {
    skills: [
      {
        name: "browsing-the-web",
        description: "Open web pages.",
        source: "bundled",
        origin: null,
        enabled: true,
        files: ["SKILL.md"],
      },
      {
        name: "bea-deploys",
        description: "How Bea deploys.",
        source: "agent",
        origin: null,
        enabled: true,
        files: ["SKILL.md"],
      },
    ],
  },
  "/memory": {
    notes: "Everyone's note.",
    places: [{ name: "shared-repo", machine: "server", path: "/srv/repo" }],
    limits: { notes: 2200 },
  },
  "/memory?person": {
    notes: "Bea's note.",
    places: [
      { name: "bea-repo", machine: "bea-laptop", path: "/home/bea/repo" },
    ],
    limits: { notes: 2200 },
  },
  "/schedules": {
    schedules: [
      {
        id: "s1",
        title: "Ada's check",
        prompt: "",
        schedule: "every 2h",
        enabled: true,
        nextRunAt: null,
        running: false,
        lastRun: null,
        runCount: 0,
        createdBy: "user_ada",
      },
      {
        id: "s2",
        title: "Bea's check",
        prompt: "",
        schedule: "every 1h",
        enabled: true,
        nextRunAt: null,
        running: false,
        lastRun: null,
        runCount: 0,
        createdBy: "user_bea",
      },
    ],
  },
};
vi.mock(import("./api"), async (original) => {
  const actual = await original();
  const get = async (
    path: string,
    options?: { query?: Record<string, unknown> },
  ) => {
    const key = options?.query?.scope === "person" ? `${path}?person` : path;
    if (!(key in answers))
      throw new actual.ApiError(`Nothing for ${key}`, 404, null);
    return answers[key];
  };
  return {
    ...actual,
    api: { ...actual.api, get: get as typeof actual.api.get },
  };
});
// bb box serves no connectors, MCP server, API tokens or webhooks.
const unserved = ["/connectors", "/mcp/clients", "/tokens", "/webhooks"];
vi.mock(import("~/served"), async (original) => ({
  ...(await original()),
  servesDoor: (_method: string, path: string) => !unserved.includes(path),
}));

import { ApiSettings } from "./ApiSettings";
import { MemorySettings } from "./MemorySettings";
import { SchedulesSettings } from "./SchedulesSettings";
import { SkillsSettings } from "./SkillsSettings";

/** Bea, a member, for one test: the frame says who owns the server. */
function asBea(): Disposable {
  const owners = frame();
  setFrameForTests({
    ...owners,
    me: {
      id: "user_bea",
      name: "Bea",
      email: "bea@example.com",
      role: "member",
    },
  });
  useMeStore.setState({
    status: "ready",
    error: null,
    me: { id: "user_bea" } as never,
  });
  return { [Symbol.dispose]: () => setFrameForTests(owners) };
}

const control = (screen: Screen, label: string) => {
  const found = screen.container.querySelector<HTMLElement>(
    `[aria-label="${label}"], button[aria-label="${label}"]`,
  );
  if (found !== null) return found;
  // A switch is named by its label.
  const labelled = [...screen.container.querySelectorAll("label")].find(
    (one) => one.textContent === label,
  );
  if (labelled !== undefined) return document.getElementById(labelled.htmlFor)!;
  const byText = [
    ...screen.container.querySelectorAll<HTMLElement>("button, textarea"),
  ].find((one) => one.textContent?.trim() === label);
  expect(byText, label).toBeDefined();
  return byText!;
};
const disabled = (element: HTMLElement) =>
  element.matches(":disabled") ||
  element.getAttribute("aria-disabled") === "true";
const notice = (screen: Screen) =>
  screen.container.querySelector("[data-docode-member-notice]")?.textContent ??
  "";

// do-code: what a member sees on the Workspace pages the server keeps for the owner, and on a
// page bb box does not serve.
describe("Settings, for a member", () => {
  it("API: offers nothing to copy or fill where nothing is served", async () => {
    using _bea = asBea();
    await using screen = await render(<ApiSettings />, {
      router: "/settings/api",
    });
    await expect
      .poll(() => screen.container.textContent)
      .toContain("cannot reach Do Code here");
    expect(
      screen.container.querySelectorAll("input, button, select, textarea"),
    ).toHaveLength(0);
    expect(screen.container.textContent).not.toContain("claude mcp add");
    expect(screen.container.textContent).not.toContain("/mcp");
    // Nothing here is the owner's alone to change.
    expect(notice(screen)).toBe("");
  });

  it("Skills and connectors: the workspace's are the owner's, her own are hers", async () => {
    using _bea = asBea();
    await using screen = await render(<SkillsSettings />, {
      router: "/settings/skills",
    });
    await expect
      .poll(() => screen.container.querySelector('[data-skill="bea-deploys"]'))
      .not.toBeNull();
    expect(notice(screen)).toContain("Your own skills are yours to change");

    const workspace = screen.container.querySelectorAll(
      '[data-skill="browsing-the-web"]',
    );
    // Listed once: what comes with Do Code is everyone's.
    expect(workspace).toHaveLength(1);
    expect(disabled(control(screen, "Remove browsing-the-web"))).toBe(true);
    expect(
      disabled(
        control(screen, "browsing-the-web on for the workspace's threads"),
      ),
    ).toBe(true);
    expect(disabled(control(screen, "View browsing-the-web"))).toBe(false);

    expect(disabled(control(screen, "Remove bea-deploys"))).toBe(false);
    expect(disabled(control(screen, "bea-deploys on for your threads"))).toBe(
      false,
    );

    // Connectors are not served: no form to fill in.
    expect(screen.container.textContent).toContain(
      "This is not available here yet.",
    );
    expect(
      screen.container.querySelectorAll(
        "input[type=text], input[type=password], input:not([type])",
      ),
    ).toHaveLength(0);
    expect(screen.container.textContent).not.toContain("Add connector");
  });

  it("Memory: the workspace's notes are the owner's, her own are hers", async () => {
    using _bea = asBea();
    await using screen = await render(<MemorySettings />, {
      router: "/settings/memory",
    });
    await expect
      .poll(() =>
        screen.container.querySelector('[data-docode-place="bea-repo"]'),
      )
      .not.toBeNull();
    expect(notice(screen)).toContain("Your own memory is yours to change");
    const workspace = screen.container.querySelector<HTMLElement>(
      '[data-docode-memory="workspace"] textarea',
    )!;
    const own = screen.container.querySelector<HTMLElement>(
      '[data-docode-memory="person"] textarea',
    )!;
    expect(
      workspace.textContent ?? (workspace as HTMLTextAreaElement).value,
    ).toContain("Everyone's note.");
    expect(disabled(workspace)).toBe(true);
    expect(disabled(own)).toBe(false);
    expect(disabled(control(screen, "Forget shared-repo"))).toBe(true);
    expect(disabled(control(screen, "Forget bea-repo"))).toBe(false);
  });

  it("Schedules: her own threads' schedules are hers, the others the owner's", async () => {
    using _bea = asBea();
    await using screen = await render(<SchedulesSettings />, {
      router: "/settings/schedules",
    });
    await expect
      .poll(() => screen.container.querySelector('[data-docode-schedule="s2"]'))
      .not.toBeNull();
    expect(notice(screen)).toContain(
      "The schedules of your own threads are yours to change.",
    );
    expect(disabled(control(screen, "Ada's check: runs on schedule"))).toBe(
      true,
    );
    expect(disabled(control(screen, "More actions for Ada's check"))).toBe(
      true,
    );
    expect(disabled(control(screen, "Bea's check: runs on schedule"))).toBe(
      false,
    );
    expect(disabled(control(screen, "More actions for Bea's check"))).toBe(
      false,
    );
  });
});
