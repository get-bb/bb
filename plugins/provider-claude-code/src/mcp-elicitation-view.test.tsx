// @vitest-environment jsdom
import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import type { PendingInteractionProps } from "@get-bb/plugin/ui";

const app = await loadPluginApp(() => import("../app.js"));

afterEach(cleanup);

it("renders Claude Code's MCP form and submits the typed answer", () => {
  const registration = app.pendingInteractions.find(
    (interaction) => interaction.id === "mcp-elicitation",
  );
  if (!registration) throw new Error("Missing MCP elicitation renderer");
  const submit = vi.fn<PendingInteractionProps["submit"]>(async () => {});
  const view = renderSlot(registration, {
    interaction: {
      id: "pint_claude_form",
      threadId: "thr_test",
      title: "Choose a deployment",
      payload: {
        kind: "form",
        serverName: "deploy",
        message: "Choose a deployment",
        fields: [
          {
            name: "retries",
            title: "Retries",
            description: null,
            required: true,
            kind: "integer",
            defaultValue: null,
            minimum: 1,
            maximum: 5,
          },
        ],
      },
      createdAt: 0,
      expiresAt: null,
    },
    submit,
    cancel: vi.fn<PendingInteractionProps["cancel"]>(async () => {}),
  });

  expect(view.getByText("deploy")).toBeTruthy();
  fireEvent.change(view.getByLabelText("Retries"), { target: { value: "9" } });
  fireEvent.click(view.getByRole("button", { name: "Submit response" }));
  expect(view.getByText("Enter a value of at most 5.")).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();

  fireEvent.change(view.getByLabelText("Retries"), { target: { value: "3" } });
  fireEvent.click(view.getByRole("button", { name: "Submit response" }));
  expect(submit).toHaveBeenCalledWith({
    action: "accept",
    content: { retries: 3 },
  });
});
