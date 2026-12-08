// @vitest-environment jsdom

import type { SystemCliCommandStatus } from "@bb/server-contract";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CliCommandSettingsSectionContent } from "./CliCommandSettingsSection";

afterEach(() => {
  cleanup();
});

const NOT_INSTALLED: SystemCliCommandStatus = {
  installedPath: null,
  onPath: false,
  shadowedBy: null,
  supported: true,
};

function renderSection(
  status: SystemCliCommandStatus,
  pending = false,
): ("install" | "remove")[] {
  const changes: ("install" | "remove")[] = [];
  render(
    <CliCommandSettingsSectionContent
      status={status}
      pending={pending}
      onChange={(change) => changes.push(change)}
    />,
  );
  return changes;
}

function button(name: string): HTMLButtonElement {
  const element = screen.getByRole("button", { name });
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error(`${name} is not a button`);
  }
  return element;
}

describe("CliCommandSettingsSectionContent", () => {
  it("does not offer to install behind another bb that runs first", () => {
    renderSection({
      ...NOT_INSTALLED,
      shadowedBy: { path: "/usr/local/bin/bb", source: "other" },
    });

    expect(button("Install bb CLI").disabled).toBe(true);
    expect(
      screen.getByText(
        "Another bb at /usr/local/bin/bb comes first on your PATH. Remove it to install this one.",
      ),
    ).toBeDefined();
  });

  it("offers to replace the bb a bb machine install added", () => {
    const changes = renderSection({
      ...NOT_INSTALLED,
      shadowedBy: { path: "/home/me/.local/bin/bb", source: "machine" },
    });

    fireEvent.click(button("Install bb CLI"));

    expect(changes).toEqual(["install"]);
  });

  it("blocks a second change while one is running", () => {
    renderSection(NOT_INSTALLED, true);

    expect(button("Install bb CLI").disabled).toBe(true);
  });
});
