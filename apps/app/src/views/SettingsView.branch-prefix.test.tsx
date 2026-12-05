// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneralSettingsSection } from "./SettingsView";

afterEach(cleanup);

function renderSection(overrides?: {
  terminalCopyOnSelect?: boolean;
  onTerminalCopyOnSelectChange?: (enabled: boolean) => void;
  generalSettingsDisabled?: boolean;
  managedBranchPrefix?: string;
  onManagedBranchPrefixChange?: (prefix: string) => Promise<void> | void;
}) {
  return render(
    <GeneralSettingsSection
      resumeThreadsAfterRestart={false}
      onResumeThreadsAfterRestartChange={vi.fn()}
      confirmDesktopQuit={true}
      desktopQuitConfirmationAvailable={true}
      onConfirmDesktopQuitChange={vi.fn()}
      confirmThreadArchive={true}
      onConfirmThreadArchiveChange={vi.fn()}
      keepHistoryAfterContextClear={false}
      onKeepHistoryAfterContextClearChange={vi.fn()}
      summarizeShellCommands={true}
      onSummarizeShellCommandsChange={vi.fn()}
      desktopBrowserAvailable={false}
      generalSettingsDisabled={overrides?.generalSettingsDisabled ?? false}
      terminalCopyOnSelect={overrides?.terminalCopyOnSelect ?? true}
      onTerminalCopyOnSelectChange={
        overrides?.onTerminalCopyOnSelectChange ?? vi.fn()
      }
      managedBranchPrefix={overrides?.managedBranchPrefix ?? "bb/"}
      navigateToThreadAfterCreate={false}
      onManagedBranchPrefixChange={
        overrides?.onManagedBranchPrefixChange ?? vi.fn()
      }
      onNavigateToThreadAfterCreateChange={vi.fn()}
      onOpenLinksInAppBrowserChange={vi.fn()}
      onReplaySetupGuide={vi.fn()}
      onRewriteLocalhostLinksChange={vi.fn()}
      onSteerActiveThreadOnEnterChange={vi.fn()}
      openLinksInAppBrowser={false}
      rewriteLocalhostLinks={false}
      steerActiveThreadOnEnter={false}
    />,
  );
}

function branchPrefixInput() {
  const input = screen.getByLabelText("New branch prefix");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("New branch prefix control is not an input");
  }
  return input;
}

describe("new branch prefix setting", () => {
  it("restores the saved value when saving fails", async () => {
    const failedSave = Promise.reject(new Error("write failed"));
    void failedSave.catch(() => undefined);
    const onChange = vi.fn(() => failedSave);
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "team/" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input.value).toBe("bb/"));
  });

  it("refuses an invalid prefix and restores the saved value", () => {
    const onChange = vi.fn();
    renderSection({ onManagedBranchPrefixChange: onChange });
    const input = branchPrefixInput();
    fireEvent.change(input, { target: { value: "bad prefix/" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("bb/");
  });
});
