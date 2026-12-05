// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectSelector } from "./ProjectSelector";
import { expectNonmodalPicker } from "@/test/nonmodal-picker";

const PROJECTS = [
  { id: "proj_alpha", name: "Alpha Web" },
  { id: "proj_bravo", name: "Bravo API" },
  { id: "proj_charlie", name: "Charlie Docs" },
  { id: "proj_delta", name: "Delta Mobile" },
  { id: "proj_echo", name: "Echo Infra" },
  { id: "proj_foxtrot", name: "Foxtrot Design" },
] as const;

afterEach(cleanup);

describe("ProjectSelector", () => {
  it("keeps the page interactive and closes when focus leaves", async () => {
    render(
      <ProjectSelector projects={PROJECTS} value={null} onChange={vi.fn()} />,
    );
    const trigger = screen.getByRole("button", { name: /^Project/ });
    await expectNonmodalPicker({
      trigger,
      open: () => fireEvent.click(trigger),
      content: () =>
        screen.queryByRole("combobox", { name: "Search projects" }),
    });
  });

  it("selects a searched project and returns to all projects without falling back to the first project", () => {
    function Picker() {
      const [value, setValue] = useState<string | null>("all");
      return (
        <ProjectSelector
          projects={PROJECTS}
          value={value}
          onChange={setValue}
          allProjectsValue="all"
          variant="outline"
          defaultOpen
          modal={false}
        />
      );
    }
    render(<Picker />);
    expect(
      screen.getByRole("button", { name: "Project: All projects" }),
    ).toBeTruthy();
    fireEvent.change(
      screen.getByRole("combobox", { name: "Search projects" }),
      {
        target: { value: "Charlie" },
      },
    );
    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Search projects" }),
      {
        key: "Enter",
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Project: Charlie Docs" }),
    );
    fireEvent.click(screen.getByRole("option", { name: "All projects" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Project: All projects" }),
    );
    expect(
      screen
        .getByRole("option", { name: "All projects" })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("reflects choosing no project in both trigger labels and its accessible name", () => {
    function Picker() {
      const [value, setValue] = useState<string | null>("proj_alpha");
      return (
        <ProjectSelector
          projects={PROJECTS}
          value={value}
          onChange={setValue}
          allowNoProject
          defaultOpen
          modal={false}
        />
      );
    }
    render(<Picker />);
    fireEvent.click(
      screen.getByRole("option", { name: "Don't work in a project" }),
    );
    const trigger = screen.getByRole("button", { name: "Project: No project" });
    expect(trigger.querySelector('[data-icon="FolderMinus"]')).not.toBeNull();
    expect(
      trigger.querySelector("[data-promptbox-full-label]")?.textContent,
    ).toBe("No project");
    expect(
      trigger.querySelector("[data-promptbox-compact-label]")?.textContent,
    ).toBe("No project");
    fireEvent.click(trigger);
    expect(
      screen
        .getByRole("option", { name: "Don't work in a project" })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it.each([
    {
      allowNoProject: false,
      value: null,
      projects: [],
      label: "Work in a project",
    },
    {
      allowNoProject: true,
      value: "missing",
      projects: PROJECTS,
      label: "Work in a project",
    },
    {
      allowNoProject: false,
      value: null,
      projects: PROJECTS,
      label: "Alpha Web",
    },
    {
      allowNoProject: true,
      value: null,
      projects: PROJECTS,
      label: "Loading projects…",
      isLoading: true,
    },
  ])(
    "preserves unresolved and loading labels: $label",
    ({ label, ...props }) => {
      render(<ProjectSelector {...props} onChange={() => {}} />);
      expect(
        screen.getByRole("button", { name: `Project: ${label}` }),
      ).toBeTruthy();
    },
  );

  it("exposes the current project separately from keyboard highlight", () => {
    render(
      <ProjectSelector
        projects={PROJECTS}
        value="proj_charlie"
        onChange={() => {}}
        defaultOpen
        modal={false}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Project: Charlie Docs" }),
    ).toBeTruthy();
    const search = screen.getByRole("combobox", { name: "Search projects" });
    const alpha = screen.getByRole("option", { name: "Alpha Web" });
    const bravo = screen.getByRole("option", { name: "Bravo API" });
    const charlie = screen.getByRole("option", { name: "Charlie Docs" });
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    expect(charlie.getAttribute("aria-selected")).toBe("false");
    expect(charlie.getAttribute("aria-current")).toBe("true");

    fireEvent.keyDown(search, { key: "ArrowDown" });

    expect(alpha.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(search, { key: "ArrowDown" });

    expect(bravo.getAttribute("aria-selected")).toBe("true");
    expect(charlie.getAttribute("aria-current")).toBe("true");
  });

  it("shows search only when there are more than five projects", () => {
    const result = render(
      <ProjectSelector
        projects={PROJECTS.slice(0, 5)}
        value="proj_alpha"
        onChange={() => {}}
        defaultOpen
        modal={false}
      />,
    );

    expect(
      screen.queryByRole("combobox", { name: "Search projects" }),
    ).toBeNull();

    result.rerender(
      <ProjectSelector
        projects={PROJECTS}
        value="proj_alpha"
        onChange={() => {}}
        defaultOpen
        modal={false}
      />,
    );

    expect(
      screen.getByRole("combobox", { name: "Search projects" }),
    ).toBeTruthy();
  });

  it("fuzzy-matches project names case-insensitively and selects the match", () => {
    const onChange = vi.fn();
    render(
      <ProjectSelector
        projects={PROJECTS}
        value="proj_alpha"
        onChange={onChange}
        defaultOpen
        modal={false}
      />,
    );

    fireEvent.change(
      screen.getByRole("combobox", { name: "Search projects" }),
      { target: { value: "CD" } },
    );

    expect(screen.queryByRole("option", { name: "Alpha Web" })).toBeNull();
    expect(screen.getByRole("option", { name: "Charlie Docs" })).toBeTruthy();
    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Search projects" }),
      { key: "Enter" },
    );

    expect(onChange).toHaveBeenCalledWith("proj_charlie");
    expect(screen.queryByRole("dialog", { name: "Project" })).toBeNull();
  });

  it("keeps keyboard selection for short project lists", () => {
    const onChange = vi.fn();
    render(
      <ProjectSelector
        projects={PROJECTS.slice(0, 5)}
        value="proj_alpha"
        onChange={onChange}
        defaultOpen
        modal={false}
      />,
    );

    const command = document.querySelector<HTMLElement>("[cmdk-root]");
    expect(command).not.toBeNull();
    expect(document.activeElement).toBe(command);

    if (command === null) return;
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    fireEvent.keyDown(command, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(command, { key: "ArrowDown" });
    fireEvent.keyDown(command, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("proj_alpha");
  });

  it("keeps project actions visible and resets search after closing", () => {
    const onCreate = vi.fn();
    render(
      <ProjectSelector
        projects={PROJECTS}
        value={null}
        onChange={() => {}}
        allowNoProject
        createProject={{ onCreate }}
        defaultOpen
        modal={false}
      />,
    );

    expect(
      screen
        .getByRole("option", { name: "Don't work in a project" })
        .getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.change(
      screen.getByRole("combobox", { name: "Search projects" }),
      { target: { value: "missing" } },
    );

    expect(screen.getByText("No projects found")).toBeTruthy();
    expect(screen.getByRole("option", { name: "New project" })).toBeTruthy();
    expect(
      screen.getByRole("option", { name: "Don't work in a project" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: "New project" }));
    expect(onCreate).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: "Project: No project" }),
    );
    expect(
      screen.getByRole<HTMLInputElement>("combobox", {
        name: "Search projects",
      }).value,
    ).toBe("");
    expect(screen.getByRole("option", { name: "Alpha Web" })).toBeTruthy();
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
  });

  it("keeps empty-list actions in the project group", () => {
    render(
      <ProjectSelector
        projects={[]}
        value={null}
        onChange={() => {}}
        allowNoProject
        createProject={{ onCreate: () => {} }}
        defaultOpen
        modal={false}
      />,
    );

    const groups = document.querySelectorAll("[cmdk-group]");
    expect(groups).toHaveLength(1);
    expect(groups[0]?.querySelector("[cmdk-group-heading]")?.textContent).toBe(
      "Project",
    );
    expect(groups[0]?.querySelectorAll("[cmdk-item]")).toHaveLength(2);
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
  });

  it("keeps the search fixed while the project results scroll", () => {
    render(
      <ProjectSelector
        projects={Array.from({ length: 20 }, (_, index) => ({
          id: `proj_${index}`,
          name: `Project ${index}`,
        }))}
        value="proj_0"
        onChange={() => {}}
        defaultOpen
        modal={false}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Project" });
    expect(dialog.className).toContain(
      "max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))]",
    );
    expect(dialog.className).toContain("overflow-hidden");

    const list = screen
      .getByRole("group", { name: "Project" })
      .querySelector<HTMLElement>(".overflow-y-auto");
    expect(list).not.toBeNull();
    expect(list?.className).toContain("overflow-y-auto");
    expect(list?.className).toContain("overscroll-contain");

    if (list === null) return;
    list.scrollTop = 120;
    fireEvent.change(
      screen.getByRole("combobox", { name: "Search projects" }),
      { target: { value: "Project 19" } },
    );
    expect(list.scrollTop).toBe(0);
  });

  it("reads the no-project option and its trigger as the label and icon it is given", () => {
    function Picker() {
      const [value, setValue] = useState<string | null>("proj_alpha");
      return (
        <ProjectSelector
          projects={PROJECTS}
          value={value}
          onChange={setValue}
          allowNoProject
          noProjectLabel="Agent chooses"
          noProjectIcon="FolderSearch"
          defaultOpen
          modal={false}
        />
      );
    }
    render(<Picker />);

    expect(
      screen.queryByRole("option", { name: "Don't work in a project" }),
    ).toBeNull();
    const option = screen.getByRole("option", { name: "Agent chooses" });
    expect(option.querySelector('[data-icon="FolderSearch"]')).not.toBeNull();
    expect(option.querySelector('[data-icon="FolderMinus"]')).toBeNull();
    fireEvent.click(option);

    const trigger = screen.getByRole("button", {
      name: "Project: Agent chooses",
    });
    expect(
      ["full", "compact"].map(
        (layout) =>
          trigger.querySelector(`[data-promptbox-${layout}-label]`)
            ?.textContent,
      ),
    ).toEqual(["Agent chooses", "Agent chooses"]);
    expect(trigger.querySelector('[data-icon="FolderSearch"]')).not.toBeNull();
    fireEvent.click(trigger);
    expect(
      screen
        .getByRole("option", { name: "Agent chooses" })
        .getAttribute("aria-current"),
    ).toBe("true");
  });
});
