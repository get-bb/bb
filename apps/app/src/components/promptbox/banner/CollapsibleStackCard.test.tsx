// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { CollapsibleStackCard } from "./CollapsibleStackCard";

vi.mock("@/lib/mutation-errors", () => ({
  showMutationErrorToast: vi.fn(),
}));

function PlanCard({ exit }: { exit: () => Promise<void> }) {
  return (
    <CollapsibleStackCard
      label="Plan"
      title="Plan"
      icon="ListTodo"
      isActive
      dismiss={{
        label: "Exit plan mode",
        failureMessage: "Failed to exit Plan mode.",
        onDismiss: exit,
      }}
    >
      inspect the failing command
    </CollapsibleStackCard>
  );
}

afterEach(() => {
  cleanup();
  vi.mocked(showMutationErrorToast).mockClear();
});

describe("CollapsibleStackCard", () => {
  it("shows its body only after it is expanded", () => {
    render(<PlanCard exit={async () => {}} />);

    const toggle = screen.getByRole("button", { name: "Plan" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const body = document.getElementById(
      toggle.getAttribute("aria-controls") ?? "",
    );
    expect(body?.getAttribute("aria-hidden")).toBe("false");
    expect(body?.textContent).toContain("inspect the failing command");
  });

  it("keeps the dismiss button disabled until it settles", () => {
    const onExitPlanMode = vi.fn(() => new Promise<void>(() => {}));
    render(<PlanCard exit={onExitPlanMode} />);

    const exit = screen.getByRole("button", { name: "Exit plan mode" });
    expect(exit.parentElement).toBe(
      screen.getByRole("group", { name: "Plan controls" }),
    );
    fireEvent.click(exit);
    fireEvent.click(exit);

    expect(exit.hasAttribute("disabled")).toBe(true);
    expect(onExitPlanMode).toHaveBeenCalledOnce();
  });

  it("toasts the failure and re-enables the dismiss button", async () => {
    const error = new Error("provider unavailable");
    render(<PlanCard exit={() => Promise.reject(error)} />);

    fireEvent.click(screen.getByRole("button", { name: "Exit plan mode" }));

    await vi.waitFor(() =>
      expect(showMutationErrorToast).toHaveBeenCalledWith({
        error,
        fallbackMessage: "Failed to exit Plan mode.",
      }),
    );
    expect(
      screen
        .getByRole("button", { name: "Exit plan mode" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});
