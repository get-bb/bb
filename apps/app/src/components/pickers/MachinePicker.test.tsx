// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Host } from "@bb/domain";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachinePickerUI } from "./MachinePicker";
import type { MachineProviderPresentation } from "@/components/plugin/MachineProviderIcon";

const HOUR_MS = 60 * 60 * 1000;

const thisMachine = makeHost({
  id: "host_local",
  name: "MacBook Pro",
});
const studio = makeHost({
  ...thisMachine,
  id: "host_studio",
  name: "Mac Studio",
});
const devVm = makeHost({
  ...thisMachine,
  id: "host_vm",
  name: "dev-vm",
  status: "disconnected",
  lastSeenAt: Date.now() - 2 * HOUR_MS,
});
const manyHosts = [
  thisMachine,
  studio,
  devVm,
  makeHost({ ...thisMachine, id: "host_build", name: "Build server" }),
  makeHost({ ...thisMachine, id: "host_office", name: "Office Mac Studio" }),
  makeHost({ ...thisMachine, id: "host_travel", name: "Travel laptop" }),
] as const;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderMachineMenu(overrides?: {
  hosts?: readonly Host[];
  selectedHostId?: string | null;
  onChange?: (hostId: string) => void;
  machineProviders?: readonly MachineProviderPresentation[];
}) {
  render(
    <MachinePickerUI
      hosts={overrides?.hosts ?? [thisMachine, studio, devVm]}
      localDaemonHostId={thisMachine.id}
      primaryHostId={thisMachine.id}
      selectedHostId={overrides?.selectedHostId ?? thisMachine.id}
      onChange={overrides?.onChange ?? vi.fn()}
      modal={false}
      machineProviders={overrides?.machineProviders}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Machine" }));
}

describe("MachinePickerUI", () => {
  it("fuzzy-searches machine names and host ids, then resets after selection", () => {
    const onChange = vi.fn();
    renderMachineMenu({ hosts: manyHosts, onChange });
    const search = screen.getByRole("combobox", { name: "Search machines" });

    fireEvent.change(search, { target: { value: "OMS" } });
    expect(screen.queryByRole("option", { name: /^Mac Studio$/u })).toBeNull();
    expect(
      screen.getByRole("option", { name: /Office Mac Studio/u }),
    ).toBeTruthy();

    fireEvent.change(search, { target: { value: "host_travel" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("host_travel");

    fireEvent.click(screen.getByRole("button", { name: "Machine" }));
    expect(
      screen.getByRole<HTMLInputElement>("combobox", {
        name: "Search machines",
      }).value,
    ).toBe("");
  });

  it("disables an offline machine and shows when it was last seen", () => {
    renderMachineMenu();

    const offlineItem = screen.getByRole("option", { name: /dev-vm/u });
    expect(offlineItem.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/last seen 2h ago/u)).toBeTruthy();
  });
});
