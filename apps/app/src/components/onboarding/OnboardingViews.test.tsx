// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStep, type OnboardingAgent } from "./OnboardingViews";

afterEach(cleanup);

function renderAgent(agent: OnboardingAgent) {
  const noop = () => undefined;
  render(
    <AgentStep
      machineName="Test Mac"
      agents={[agent]}
      loadFailed={null}
      onRecheck={noop}
      onSignIn={noop}
      onInstall={noop}
      onCancelSignIn={noop}
      onRetryCheck={noop}
    />,
  );
}

describe("Agent step error details", () => {
  it("shows the install output without terminal escape codes", () => {
    renderAgent({
      id: "codex",
      name: "Codex",
      provider: { id: "codex", logoUrl: null },
      state: {
        status: "installFailed",
        message: "Couldn't install.",
        canInstall: true,
      },
      installLog: "\u001b[31mnpm error\u001b[39m code ECONNREFUSED\r\n",
    });
    expect(screen.queryByText(/ECONNREFUSED/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show details/u }));
    expect(screen.getByText(/ECONNREFUSED/u).textContent).toBe(
      "npm error code ECONNREFUSED",
    );
    fireEvent.click(screen.getByRole("button", { name: /Hide details/u }));
    expect(screen.queryByText(/ECONNREFUSED/u)).toBeNull();
  });

  it("offers no details toggle when the log is only whitespace", () => {
    renderAgent({
      id: "codex",
      name: "Codex",
      provider: { id: "codex", logoUrl: null },
      state: {
        status: "checkFailed",
        message: "Couldn't load agent",
        detail: "\u001b[0m \n",
        retrying: false,
      },
    });
    expect(screen.queryByRole("button", { name: /details/u })).toBeNull();
  });
});
