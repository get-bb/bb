// @vitest-environment jsdom
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { PI_EXTENSION_UI_KIND } from "./src/extension-ui-contract.js";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

function render(
  data: unknown,
  handlers: {
    submit?: (value: unknown) => Promise<void>;
    cancel?: () => Promise<void>;
  } = {},
  payload: unknown = data,
) {
  return renderSlot(app.pendingInteractions[0]!, {
    interaction: {
      id: "pint_test",
      threadId: "thr_test",
      title: "Allow access?",
      payload: payload as never,
      createdAt: 0,
      expiresAt: null,
    },
    submit: handlers.submit ?? (async () => undefined),
    cancel: handlers.cancel ?? (async () => undefined),
  });
}

describe("pi extension ui interaction", () => {
  it("lets a select dialog retry after a failed submit", async () => {
    const submit = vi
      .fn<(value: unknown) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined);
    const view = render(
      { requestId: "ui-1", method: "select", options: ["Allow once", "Deny"] },
      { submit },
    );
    fireEvent.click(view.getByText("Allow once"));
    fireEvent.click(view.getByText("Submit answer"));
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(
        (view.getByText("Submit answer").closest("button") as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(view.getByText("Submit answer"));
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  });

  it("keeps an input dialog locked after a successful submit and retryable after a failure", async () => {
    const submit = vi
      .fn<(value: unknown) => Promise<void>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined);
    const view = render(
      { requestId: "ui-3", method: "input", placeholder: "type here" },
      { submit },
    );
    const input = view.getByPlaceholderText("type here") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(view.getByText("Submit"));
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(input.disabled).toBe(false));

    fireEvent.click(view.getByText("Submit"));
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(input.disabled).toBe(true);
    expect(input.value).toBe("hello");
  });

  it("still renders the wrapped stored-payload shape for robustness", async () => {
    const submit = vi.fn(async () => undefined);
    const view = render(
      undefined,
      { submit },
      {
        kind: PI_EXTENSION_UI_KIND,
        title: "Allow access?",
        data: { requestId: "ui-1", method: "select", options: ["A"] },
      },
    );
    fireEvent.click(view.getByText("A"));
    fireEvent.click(view.getByText("Submit answer"));
    await vi.waitFor(() => expect(submit).toHaveBeenCalledWith("A"));
  });

  it("offers cancel for an unrenderable payload", async () => {
    const cancel = vi.fn(async () => undefined);
    const view = render({ broken: true }, { cancel });
    expect(view.getByText(/could not be displayed/)).toBeDefined();
    fireEvent.click(view.getByText("Cancel"));
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  });
});
