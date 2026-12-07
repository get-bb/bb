// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderCliInstallLogDialogHost } from "./provider-cli-install";
import {
  closeProviderCliInstallLog,
  openProviderCliInstallLog,
  resetProviderCliInstallStoreForTests,
} from "./provider-cli-install-store";

afterEach(() => {
  cleanup();
  resetProviderCliInstallStoreForTests();
});

function logState(log: string) {
  return {
    displayName: "Codex",
    title: "Codex setup log",
    message: "Command exited with code 1",
    log,
  };
}

describe("ProviderCliInstallLogDialogHost", () => {
  it("renders nothing until a log opens", () => {
    render(<ProviderCliInstallLogDialogHost />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens, follows a newer log, closes, and reopens the setup log", async () => {
    render(<ProviderCliInstallLogDialogHost />);

    act(() => openProviderCliInstallLog(logState("npm ERR! first attempt")));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Codex setup log");
    expect(dialog.textContent).toContain("npm ERR! first attempt");

    act(() => openProviderCliInstallLog(logState("npm ERR! second attempt")));
    expect(screen.getByRole("dialog").textContent).toContain(
      "npm ERR! second attempt",
    );

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => openProviderCliInstallLog(logState("npm ERR! third attempt")));
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "npm ERR! third attempt",
    );

    act(() => closeProviderCliInstallLog());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
