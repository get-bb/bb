// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import { LocalOpenTargetSettingsSection } from "./SettingsView";

const CURSOR_TARGET: WorkspaceOpenTarget = {
  capabilities: { openDirectory: true, openFile: true, openFileAtLine: true },
  id: "cursor",
  label: "Cursor",
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSection({
  accessState,
  hasDaemon = false,
  isLoading = false,
  onRequestAccess = vi.fn(async () => true),
  targets = [],
}: {
  accessState:
    | "available"
    | "denied"
    | "permission-required"
    | "unavailable"
    | "unsupported";
  hasDaemon?: boolean;
  isLoading?: boolean;
  onRequestAccess?: () => Promise<boolean>;
  targets?: WorkspaceOpenTarget[];
}) {
  return render(
    <LocalOpenTargetSettingsSection
      accessState={accessState}
      directoryTargetId={null}
      fileTargetId={null}
      hasDaemon={hasDaemon}
      isLoading={isLoading}
      onDirectoryTargetChange={vi.fn()}
      onFileTargetChange={vi.fn()}
      onRequestAccess={onRequestAccess}
      targets={targets}
    />,
  );
}

describe("LocalOpenTargetSettingsSection", () => {
  it("requests local helper access only after the user clicks Enable", async () => {
    const onRequestAccess = vi.fn(async () => true);
    renderSection({ accessState: "permission-required", onRequestAccess });

    expect(onRequestAccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enable" }));
    await waitFor(() => expect(onRequestAccess).toHaveBeenCalledTimes(1));
  });

  it("explains denied access without retrying it", () => {
    const onRequestAccess = vi.fn(async () => true);
    renderSection({ accessState: "denied", onRequestAccess });

    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Blocked" })
        .disabled,
    ).toBe(true);
    expect(screen.queryByText(/allow local network access/i)).not.toBeNull();
    expect(onRequestAccess).not.toHaveBeenCalled();
  });
  it("holds each picker's icon and label slots while editors load, instead of claiming none are available", () => {
    const { container, rerender } = renderSection({
      accessState: "available",
      hasDaemon: true,
      isLoading: true,
    });

    const trigger = screen.getByRole<HTMLButtonElement>("button", {
      name: "Directory default",
    });
    expect(trigger.disabled).toBe(true);
    expect(screen.queryByText("Unavailable")).toBeNull();
    const pending = trigger.querySelector("[data-open-target-pending]");
    expect(pending?.children).toHaveLength(2);
    expect(pending?.firstElementChild?.className).toContain("size-5");

    rerender(
      <LocalOpenTargetSettingsSection
        accessState="available"
        directoryTargetId="cursor"
        fileTargetId={null}
        hasDaemon
        isLoading={false}
        onDirectoryTargetChange={vi.fn()}
        onFileTargetChange={vi.fn()}
        onRequestAccess={vi.fn(async () => true)}
        targets={[CURSOR_TARGET]}
      />,
    );
    expect(screen.getByRole("button", { name: "Directory default" })).toBe(
      trigger,
    );
    expect(trigger.disabled).toBe(false);
    expect(trigger.textContent).toContain("Cursor");
    expect(container.querySelector("[data-open-target-pending]")).toBeNull();
  });

  it("keeps the remembered Enable card in place, disabled, while access resolves", () => {
    renderSection({
      accessState: "permission-required",
      hasDaemon: false,
      isLoading: true,
    });

    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Enable" })
        .disabled,
    ).toBe(true);
    expect(screen.queryByText("Directory default")).toBeNull();
  });

  it("drops the section once access resolves as unavailable", () => {
    const { container } = renderSection({ accessState: "unavailable" });

    expect(container.textContent).toBe("");
  });
});
