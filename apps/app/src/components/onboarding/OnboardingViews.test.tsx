// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentInstallErrorDetails } from "./OnboardingViews";

afterEach(cleanup);

describe("Agent step header and install details", () => {
  it("shows the install output without terminal escape codes and wraps long lines", () => {
    render(
      <AgentInstallErrorDetails
        log={"\u001b[31mnpm error\u001b[39m code ECONNREFUSED\r\n"}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Show details/u }));
    const output = screen.getByText(/npm error code ECONNREFUSED/u);
    expect(output.textContent).toBe("npm error code ECONNREFUSED\n");
    expect(output.className).toContain("wrap-anywhere");
  });
});
