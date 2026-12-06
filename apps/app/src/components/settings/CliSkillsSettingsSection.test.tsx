// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  CliSkillsSettingsSectionContent,
  summarizeMachineStatuses,
} from "./CliSkillsSettingsSection";

afterEach(() => {
  cleanup();
});

function installButton(): HTMLButtonElement {
  const button = screen.getByRole("button", { name: "Install bb CLI skills" });
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("Install control is not a button");
  }
  return button;
}

describe("CliSkillsSettingsSectionContent", () => {
  it("blocks reopening the picker while an install is running", () => {
    render(
      <CliSkillsSettingsSectionContent
        hasConnectedMachine={true}
        onOpenPicker={() => undefined}
        pending={true}
        statusBadge="Installed"
      />,
    );

    expect(installButton().disabled).toBe(true);
    expect(installButton().textContent).toBe("Installing…");
  });
});

describe("summarizeMachineStatuses", () => {
  it("ignores machines it could not ask, and shows nothing if that is all of them", () => {
    expect(summarizeMachineStatuses(["installed", "unknown"])).toBe(
      "Installed",
    );
    expect(summarizeMachineStatuses(["unknown", "unknown"])).toBe(null);
    expect(summarizeMachineStatuses([])).toBe(null);
  });
});
